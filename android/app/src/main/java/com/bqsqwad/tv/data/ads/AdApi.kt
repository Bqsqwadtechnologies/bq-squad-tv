package com.bqsqwad.tv.data.ads
import retrofit2.http.*

data class AdBreak(
    val id: String,
    val campaignId: String,
    val title: String,
    val creativeUrl: String,
    val videoUrl: String? = null,
    val skipAfterSeconds: Int? = null,
    val durationSeconds: Int,
    val clickUrl: String? = null,
    val rewardEnabled: Boolean = false,
)

data class AdEventRequest(
    val event: String,
    val positionSeconds: Int = 0,
    val platform: String = "android",
    val slot: String = "pre_roll",
)

/** A BQ SQWAD Ads campaign served to this viewer (signed in or not). */
data class ServedAd(
    val id: String,
    val format: String,
    /** Producer promotions: "banner" (poster) or "video" (the title's free trailer). */
    val promoStyle: String? = null,
    val title: String,
    val advertiserName: String,
    val creativeUrl: String,
    val videoUrl: String? = null,
    val durationSeconds: Int = 15,
    val clickUrl: String? = null,
    val assetId: String? = null,
    val viewToken: String? = null,
    /** Button text the advertiser picked, such as "Watch now" or "Buy now". */
    val ctaLabel: String? = null,
    /** Set when the ad points at a BQ SQWAD TV title or channel: open it inside the app. */
    val appAssetId: String? = null,
    val appChannelId: String? = null,
    val approvedAt: String? = null,
)

/**
 * One ad place the Zillionaire set up: a wide banner in a gap of a page, or a video ad card in
 * a row of titles. [place] of [places] picks this place's own share of the ads.
 */
data class AdSpot(
    val id: String = "",
    val platform: String = "android",
    val page: String = "home",
    val kind: String = "banner",
    val position: Int = 0,
    val at: String = "start",
    val enabled: Boolean = true,
    val place: Int = 0,
    val places: Int = 1,
)

data class AdSetting(
    val enabled: Boolean = true,
    val anchor: String = "top",
    val size: String = "standard",
    val rotateSeconds: Int = 4,
    val showSponsoredLabel: Boolean = true,
    val maxAdsInRotation: Int = 5,
    val frequencyMinutes: Int = 30,
    val closeAfterSeconds: Int = 5,
)

data class AdPayload(
    val setting: AdSetting,
    val ads: List<ServedAd> = emptyList(),
    val spots: List<AdSpot> = emptyList(),
)

data class AdViewRequest(
    val token: String,
    val event: String,
)

data class AdViewResponse(
    val recorded: Boolean = false,
    val charged: Boolean = false,
    val completed: Boolean = false,
)

interface AdApi {
    @GET("v1/ads/serve")
    suspend fun serve(
        @Header("Authorization") bearer: String?,
        @Query("slot") slot: String,
        @Query("platform") platform: String = "android",
    ): AdPayload

    @POST("v1/ads/view")
    suspend fun view(
        @Header("Authorization") bearer: String?,
        @Body body: AdViewRequest,
    ): AdViewResponse

    @GET("v1/ads/next")
    suspend fun next(
        @Header("Authorization") bearer: String,
        @Query("channelId") channelId: String,
        @Query("slot") slot: String,
        @Query("platform") platform: String = "android",
    ): AdBreak?

    @POST("v1/ads/{adId}/events")
    suspend fun event(
        @Header("Authorization") bearer: String,
        @Path("adId") adId: String,
        @Body body: AdEventRequest,
    )
}
