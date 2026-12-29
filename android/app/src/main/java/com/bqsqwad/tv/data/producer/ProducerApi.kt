package com.bqsqwad.tv.data.producer
import retrofit2.http.Body
import retrofit2.http.GET
import retrofit2.http.Header
import retrofit2.http.POST

/** Matches GET v1/producer/mobile-summary (only producers and the owner can read it). */
data class ProducerChannel(
    val id: String,
    val title: String = "Untitled channel",
    val status: String = "DRAFT",
)

data class ProducerSummary(
    val producerStatus: String = "UNKNOWN",
    val earningsBalanceMinor: Long = 0,
    val earningsLifetimeMinor: Long = 0,
    val currency: String = "NGN",
    val channelCount: Int = 0,
    val publishedChannelCount: Int = 0,
    val channels: List<ProducerChannel> = emptyList(),
)

/** Matches GET v1/auth/web/me: which roles and dashboards the account has. */
data class AccountAccess(
    val uid: String = "",
    val email: String? = null,
    val emailVerified: Boolean = false,
    val roles: List<String> = emptyList(),
    val isOwner: Boolean = false,
    val producerPlanActive: Boolean = false,
    val providerId: String? = null,
)

/** Matches POST v1/auth/web/handoff: a one-time website link that signs this account in. */
data class WebHandoffRequest(
    val next: String,
)

data class WebHandoffResponse(
    val url: String = "",
)

interface ProducerApi {
    @POST("v1/auth/web/handoff")
    suspend fun webHandoff(
        @Header("Authorization") bearer: String,
        @Body request: WebHandoffRequest,
    ): WebHandoffResponse

    @GET("v1/producer/mobile-summary")
    suspend fun summary(
        @Header("Authorization") bearer: String,
    ): ProducerSummary

    @GET("v1/auth/web/me")
    suspend fun access(
        @Header("Authorization") bearer: String,
    ): AccountAccess
}
