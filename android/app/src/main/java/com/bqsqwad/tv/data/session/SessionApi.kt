package com.bqsqwad.tv.data.session
import retrofit2.http.*

data class IntegrityChallenge(
    val nonce: String,
)

data class StartSessionRequest(
    val channelId: String,
    val integrityToken: String,
    val integrityNonce: String,
    val idempotencyKey: String,
    val clientPlatform: String = "android",
    /** Set when playing an uploaded title; Moshi omits it when null so channel playback is unchanged. */
    val contentAssetId: String? = null,
)

data class SessionSnapshot(
    val sessionId: String,
    val playbackUrl: String,
    val ratePerMinuteMinor: Long,
    val walletBalanceMinor: Long,
    val currency: String = "NGN",
    val timeRemainingSeconds: Long,
    val sessionTotalMinor: Long,
    val active: Boolean = true,
    val leaseToken: String? = null,
)

data class HeartbeatRequest(
    val clientSequence: Long,
    val playbackState: String,
    val playbackPositionMs: Long,
    val leaseToken: String,
)

data class PlaybackRefreshResponse(
    val sessionId: String,
    val playbackUrl: String,
    val expiresInSeconds: Int,
)

interface SessionApi {
    @GET("v1/security/integrity/challenge")
    suspend fun integrityChallenge(
        @Header("Authorization") bearer: String,
    ): IntegrityChallenge

    @POST("v1/sessions/start")
    suspend fun start(
        @Header("Authorization") bearer: String,
        @Body body: StartSessionRequest,
    ): SessionSnapshot

    @POST("v1/sessions/{sessionId}/heartbeat")
    suspend fun heartbeat(
        @Header("Authorization") bearer: String,
        @Path("sessionId") sessionId: String,
        @Body body: HeartbeatRequest,
    ): SessionSnapshot

    @POST("v1/sessions/{sessionId}/refresh")
    suspend fun refresh(
        @Header("Authorization") bearer: String,
        @Path("sessionId") sessionId: String,
    ): PlaybackRefreshResponse

    @POST("v1/sessions/{sessionId}/end")
    suspend fun end(
        @Header("Authorization") bearer: String,
        @Path("sessionId") sessionId: String,
    )
}
