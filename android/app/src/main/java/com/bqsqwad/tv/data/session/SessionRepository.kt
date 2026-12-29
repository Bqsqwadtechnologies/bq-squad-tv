package com.bqsqwad.tv.data.session

import android.content.Context
import com.bqsqwad.tv.BuildConfig
import com.bqsqwad.tv.data.auth.awaitResult
import com.bqsqwad.tv.data.auth.freshIdToken
import com.bqsqwad.tv.data.security.FirebaseAppCheckInterceptor
import com.google.android.play.core.integrity.IntegrityManagerFactory
import com.google.android.play.core.integrity.IntegrityTokenRequest
import com.google.firebase.auth.FirebaseAuth
import com.squareup.moshi.Moshi
import com.squareup.moshi.kotlin.reflect.KotlinJsonAdapterFactory
import kotlinx.coroutines.withTimeoutOrNull
import okhttp3.OkHttpClient
import org.json.JSONObject
import retrofit2.HttpException
import retrofit2.Retrofit
import retrofit2.converter.moshi.MoshiConverterFactory
import java.io.IOException
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit

class SessionRepository {
    private val leaseTokens = ConcurrentHashMap<String, String>()
    private val api: SessionApi by lazy {
        require(
            !BuildConfig.API_BASE_URL.contains(".invalid"),
        ) { "Session API is not configured. Set API_BASE_URL in android/local.properties." }
        Retrofit
            .Builder()
            .baseUrl(BuildConfig.API_BASE_URL.trimEnd('/') + "/")
            .client(
                OkHttpClient
                    .Builder()
                    .addInterceptor(FirebaseAppCheckInterceptor())
                    .connectTimeout(15, TimeUnit.SECONDS)
                    .readTimeout(20, TimeUnit.SECONDS)
                    .build(),
            ).addConverterFactory(
                MoshiConverterFactory.create(Moshi.Builder().add(KotlinJsonAdapterFactory()).build()),
            ).build()
            .create(SessionApi::class.java)
    }

    private suspend fun bearer(): String {
        // Signed-out visitors play free titles as guests; the server asks them to sign in for paid ones.
        val user = FirebaseAuth.getInstance().currentUser ?: return ""
        // A cached token can be minutes from expiry; fall back to a forced refresh so a signed-in
        // viewer is never told to sign in just because the cached token went stale.
        val token =
            runCatching { user.freshIdToken() }.getOrNull()
                ?: runCatching { user.getIdToken(true).awaitResult().token }.getOrNull()
                ?: throw PlaybackStartException("Check your connection and try again.", "NETWORK")
        return "Bearer " + token
    }

    suspend fun start(
        context: Context,
        channelId: String,
        contentAssetId: String? = null,
        watchPartyId: String? = null,
        payOwn: Boolean = false,
    ): SessionSnapshot {
        val auth = bearer()
        val guest = auth.isEmpty()
        val nonce =
            if (guest) {
                UUID.randomUUID().toString()
            } else {
                try {
                    api.integrityChallenge(auth).nonce
                } catch (error: HttpException) {
                    throw PlaybackStartException(PlaybackStartException.messageFor(null, error.code()), null)
                } catch (error: IOException) {
                    throw PlaybackStartException("Check your connection and try again.", "NETWORK")
                }
            }
        val integrity =
            if (guest) {
                PlaybackStartException.PLAY_INTEGRITY_UNAVAILABLE_TOKEN
            } else {
                try {
                    // Never let Google Play hold the video up for long; the server decides what to accept.
                    withTimeoutOrNull(6_000) {
                        IntegrityManagerFactory
                            .create(context)
                            .requestIntegrityToken(IntegrityTokenRequest.builder().setNonce(nonce).build())
                            .awaitResult()
                            .token()
                    } ?: PlaybackStartException.PLAY_INTEGRITY_UNAVAILABLE_TOKEN
                } catch (error: Exception) {
                    if (error is kotlin.coroutines.cancellation.CancellationException) throw error
                    // Google Play could not vouch for this install (for example, the APK was sideloaded
                    // or Play services are missing). The server decides: while Play Integrity is not set
                    // up it allows playback, and once it is set up it refuses this placeholder and the
                    // viewer is told to install from Google Play.
                    PlaybackStartException.PLAY_INTEGRITY_UNAVAILABLE_TOKEN
                }
            }
        val session =
            try {
                api.start(
                    auth,
                    StartSessionRequest(
                        channelId,
                        integrity,
                        nonce,
                        UUID.randomUUID().toString(),
                        "android",
                        contentAssetId,
                        watchPartyId,
                        if (payOwn) true else null,
                    ),
                )
            } catch (error: HttpException) {
                val code =
                    runCatching {
                        JSONObject(
                            error
                                .response()
                                ?.errorBody()
                                ?.string()
                                .orEmpty(),
                        ).optString("code").ifBlank { null }
                    }.getOrNull()
                throw PlaybackStartException(PlaybackStartException.messageFor(code, error.code()), code)
            } catch (error: IOException) {
                throw PlaybackStartException("Check your connection and try again.", "NETWORK")
            }
        leaseTokens[session.sessionId] =
            requireNotNull(session.leaseToken) {
                "The playback service did not return a secure session lease."
            }
        return session
    }

    suspend fun heartbeat(
        sessionId: String,
        sequence: Long,
        playbackState: String,
        playbackPositionMs: Long,
    ): SessionSnapshot {
        val leaseToken =
            requireNotNull(leaseTokens[sessionId]) {
                "The secure playback lease expired. Restart playback to continue."
            }
        val response =
            try {
                api.heartbeat(
                    bearer(),
                    sessionId,
                    HeartbeatRequest(sequence, playbackState, playbackPositionMs, leaseToken),
                )
            } catch (error: HttpException) {
                val code =
                    runCatching {
                        JSONObject(
                            error
                                .response()
                                ?.errorBody()
                                ?.string()
                                .orEmpty(),
                        ).optString("code").ifBlank { null }
                    }.getOrNull()
                // The watch-party payer stopped paying: the caller switches to the viewer's wallet.
                if (code == "SPONSOR_ENDED") {
                    leaseTokens.remove(sessionId)
                    throw SponsorEndedException()
                }
                throw error
            }
        if (response.active) {
            leaseTokens[sessionId] =
                requireNotNull(response.leaseToken) {
                    "The playback service did not renew the secure session lease."
                }
        } else {
            leaseTokens.remove(sessionId)
        }
        return response
    }

    suspend fun refresh(sessionId: String) = api.refresh(bearer(), sessionId)

    suspend fun end(sessionId: String) {
        try {
            api.end(bearer(), sessionId)
        } finally {
            leaseTokens.remove(sessionId)
        }
    }
}

/** The person paying for this viewer's watch-party stream stopped paying. */
class SponsorEndedException : Exception("The person paying for you stopped. Switching to your own wallet.")

/** A playback start failure with copy that is safe to show to the viewer. */
class PlaybackStartException(
    message: String,
    val code: String?,
) : Exception(message) {
    companion object {
        /** Sent when Google Play cannot attest this install; the server accepts it only while Play Integrity is not set up. */
        const val PLAY_INTEGRITY_UNAVAILABLE_TOKEN = "play-integrity-unavailable"

        fun messageFor(
            code: String?,
            httpStatus: Int?,
        ): String =
            when (code?.uppercase()) {
                "PLAY_INTEGRITY_APP_UNRECOGNIZED", "PLAY_INTEGRITY_LICENSE_REQUIRED",
                "PLAY_INTEGRITY_TOKEN_INVALID", "PLAY_INTEGRITY_REQUEST_INVALID",
                ->
                    "Install BQ SQWAD TV from Google Play to watch on this phone."
                "PLAY_INTEGRITY_DEVICE_UNTRUSTED" -> "This device can't play protected videos."
                "PLAY_INTEGRITY_NOT_CONFIGURED", "PLAY_INTEGRITY_AUTH_FAILED" ->
                    "Playback on the app is being set up. Try again shortly."
                "EMAIL_NOT_VERIFIED", "EMAIL_VERIFICATION_REQUIRED" -> "Verify your email address to watch."
                "LOW_BALANCE", "INSUFFICIENT_FUNDS", "WALLET_EMPTY" -> "Your balance is not enough. Top up to watch."
                "GEO_BLOCKED" -> "This video is not available in your country."
                "RATE_LIMITED" -> "Too many attempts. Wait a minute and try again."
                "AGE_RESTRICTED", "ADULT_CONTENT_RESTRICTED", "AGE_VERIFICATION_REQUIRED" -> "This video is for adults only."
                "KIDS_MODE_RESTRICTED" -> "This video is not available in Kids mode."
                "SIGN_IN_REQUIRED" -> "Sign in to watch this title. Free titles play without an account."
                "UNAUTHENTICATED", "AUTH_EXPIRED", "SESSION_REVOKED" ->
                    "We couldn't confirm your account just now. You're still signed in. Try again in a moment."
                else ->
                    when (httpStatus) {
                        401 -> "We couldn't confirm your account just now. You're still signed in. Try again in a moment."
                        402 -> "Your balance is not enough. Top up to watch."
                        404 -> "This video is not available right now."
                        429 -> "Too many attempts. Wait a minute and try again."
                        else -> "We could not start this video. Try again."
                    }
            }
    }
}
