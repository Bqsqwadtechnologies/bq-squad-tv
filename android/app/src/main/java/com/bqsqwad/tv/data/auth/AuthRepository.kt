package com.bqsqwad.tv.data.auth

import com.bqsqwad.tv.BuildConfig
import com.bqsqwad.tv.data.security.FirebaseAppCheckInterceptor
import com.google.firebase.auth.FirebaseAuth
import com.google.firebase.auth.GoogleAuthProvider
import com.google.firebase.messaging.FirebaseMessaging
import com.squareup.moshi.Moshi
import com.squareup.moshi.kotlin.reflect.KotlinJsonAdapterFactory
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeout
import okhttp3.OkHttpClient
import retrofit2.Retrofit
import retrofit2.converter.moshi.MoshiConverterFactory
import java.util.concurrent.TimeUnit

data class EmailAuthResult(
    val emailVerified: Boolean,
    val verificationEmailSent: Boolean,
)

class AuthRepository(
    private val auth: FirebaseAuth = FirebaseAuth.getInstance(),
) {
    private val profileApi: ProfileApi by lazy {
        require(!BuildConfig.API_BASE_URL.contains(".invalid")) {
            "Set API_BASE_URL in android/local.properties to the deployed BQ SQWAD TV API."
        }
        val moshi = Moshi.Builder().add(KotlinJsonAdapterFactory()).build()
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
            ).addConverterFactory(MoshiConverterFactory.create(moshi))
            .build()
            .create(ProfileApi::class.java)
    }

    /** Fetched once per app run and reused, so the Google button is ready immediately. */
    suspend fun googleWebClientId(): String {
        cachedGoogleClientId?.let { return it }
        val id = profileApi.googleAuthConfig().googleClientId.trim()
        if (id.isNotBlank()) cachedGoogleClientId = id
        return id
    }

    fun cachedGoogleWebClientId(): String = cachedGoogleClientId.orEmpty()

    companion object {
        @Volatile private var cachedGoogleClientId: String? = null

        /** Work that should never hold up signing in (push token, country check). */
        private val backgroundScope =
            kotlinx.coroutines.CoroutineScope(kotlinx.coroutines.SupervisorJob() + kotlinx.coroutines.Dispatchers.IO)
    }

    suspend fun publicClientConfig(): PublicClientConfigResponse = profileApi.publicClientConfig()

    private suspend fun currentBearerToken(): String {
        val user = auth.currentUser ?: error("Sign in before continuing.")
        // Keep the viewer signed in: fall back to a forced token refresh instead of failing.
        val token =
            runCatching { user.freshIdToken() }.getOrNull()
                ?: runCatching { user.getIdToken(true).awaitResult().token }.getOrNull()
        return "Bearer " + (token ?: error("Check your connection and try again. You're still signed in."))
    }

    suspend fun loadThemePreference(): String? =
        runCatching {
            profileApi
                .getPreferences(currentBearerToken())
                .themeMode
                .takeIf { it == "system" || it == "light" || it == "dark" }
        }.getOrNull()

    suspend fun saveThemePreference(themeMode: String): Boolean {
        require(themeMode == "system" || themeMode == "light" || themeMode == "dark")
        return profileApi
            .saveThemePreference(
                currentBearerToken(),
                ThemePreferenceRequest(themeMode),
            ).saved
    }

    private suspend fun detectCountryForCurrentAccount() {
        try {
            profileApi.profileCountry(currentBearerToken())
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            // Country detection is best-effort; sign-in must remain available.
        }
    }

    private suspend fun registerPushTokenIfAvailable() {
        try {
            withTimeout(8_000) {
                val token = FirebaseMessaging.getInstance().token.awaitResult()
                // Every two days: 10 trending or new movies (one send to the "trending" topic).
                runCatching { FirebaseMessaging.getInstance().subscribeToTopic("trending") }
                if (!token.isNullOrBlank()) {
                    profileApi.registerPushToken(
                        currentBearerToken(),
                        PushTokenRequest(token),
                    )
                }
            }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            // Push registration is best-effort and must not block sign-in.
        }
    }

    suspend fun signInEmail(
        email: String,
        password: String,
        createAccount: Boolean,
    ): EmailAuthResult {
        val normalizedEmail = email.trim()
        val user =
            kotlinx.coroutines.withTimeoutOrNull(30_000) {
                if (createAccount) {
                    auth.createUserWithEmailAndPassword(normalizedEmail, password).awaitResult().user
                } else {
                    auth.signInWithEmailAndPassword(normalizedEmail, password).awaitResult().user
                }
            } ?: throw IllegalStateException(
                "Signing in is taking too long. Check your internet connection and try again.",
            )

        // Refreshing the email-verified flag is quick; a slow one uses what we already have.
        kotlinx.coroutines.withTimeoutOrNull(8_000) { runCatching { user.reload().awaitResult() } }
        backgroundScope.launch {
            registerPushTokenIfAvailable()
            detectCountryForCurrentAccount()
        }
        val verified = user.isEmailVerified
        val verification =
            if (verified) {
                null
            } else {
                profileApi.sendEmailVerificationCode(currentBearerToken())
            }
        return EmailAuthResult(
            emailVerified = verified || verification?.alreadyVerified == true,
            verificationEmailSent = verification?.sent == true,
        )
    }

    suspend fun resendEmailVerification(): Boolean {
        val user = auth.currentUser ?: error("Sign in before requesting email verification.")
        user.reload().awaitResult()
        if (user.isEmailVerified) return true
        val response = profileApi.sendEmailVerificationCode(currentBearerToken())
        return response.alreadyVerified == true
    }

    suspend fun verifyEmailCode(code: String): Boolean {
        require(Regex("^\\d{6}$").matches(code)) { "Enter the six-digit code from your email." }
        val result =
            profileApi.verifyEmailCode(
                currentBearerToken(),
                VerifyEmailOtpRequest(code),
            )
        return result.verified
    }

    suspend fun sendPasswordReset(email: String) {
        require(email.trim().isNotEmpty()) { "Enter your email address first." }
        auth.sendPasswordResetEmail(email.trim()).awaitResult()
    }

    suspend fun isProfileComplete(): Boolean {
        val user = auth.currentUser ?: return false
        user.reload().awaitResult()
        if (!user.isEmailVerified) return false
        return profileApi.webAccount(currentBearerToken()).profileComplete
    }

    suspend fun signInGoogle(idToken: String) {
        val credential = GoogleAuthProvider.getCredential(idToken, null)
        // A stuck connection must not leave the button spinning forever.
        kotlinx.coroutines.withTimeoutOrNull(30_000) { auth.signInWithCredential(credential).awaitResult() }
            ?: throw IllegalStateException(
                "Signing in with Google is taking too long. Check your internet connection and try again.",
            )
        // Signed in. Finish the extras in the background so the viewer is not kept waiting.
        backgroundScope.launch {
            registerPushTokenIfAvailable()
            detectCountryForCurrentAccount()
        }
    }

    suspend fun ensurePublicLegalPagesPublished() {
        profileApi.publicLegalPage("terms")
        profileApi.publicLegalPage("privacy-policy")
    }

    suspend fun needsLegalAcceptance(): Boolean = profileApi.legalStatus(currentBearerToken(), "public").acceptanceRequired

    /** Every legal document the person must accept for [audience], with its full text. */
    suspend fun legalDocuments(audience: String = "public"): List<LegalPageStatus> =
        profileApi.legalStatus(currentBearerToken(), audience).pages

    suspend fun acceptLegalPages(
        audience: String,
        slugs: List<String>,
    ): Boolean =
        profileApi
            .acceptLegalPages(
                currentBearerToken(),
                LegalAcceptanceRequest(audience = audience, acceptedSlugs = slugs),
            ).accepted

    suspend fun acceptLegalPages(): Boolean =
        profileApi
            .acceptLegalPages(
                currentBearerToken(),
                LegalAcceptanceRequest(acceptedSlugs = listOf("terms", "privacy-policy")),
            ).accepted

    suspend fun completeProfile(
        dateOfBirth: String,
        parentalPin: String?,
    ): CompleteProfileResponse =
        profileApi.completeProfile(
            currentBearerToken(),
            CompleteProfileRequest(dateOfBirth = dateOfBirth, parentalPin = parentalPin),
        )

    fun signOut() = auth.signOut()
}
