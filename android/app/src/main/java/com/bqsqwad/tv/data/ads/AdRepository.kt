package com.bqsqwad.tv.data.ads

import com.bqsqwad.tv.BuildConfig
import com.bqsqwad.tv.data.auth.freshIdToken
import com.bqsqwad.tv.data.security.FirebaseAppCheckInterceptor
import com.google.firebase.auth.FirebaseAuth
import com.squareup.moshi.Moshi
import com.squareup.moshi.kotlin.reflect.KotlinJsonAdapterFactory
import okhttp3.OkHttpClient
import retrofit2.Retrofit
import retrofit2.converter.moshi.MoshiConverterFactory
import java.util.concurrent.TimeUnit

class AdRepository {
    private val api: AdApi by lazy {
        require(!BuildConfig.API_BASE_URL.contains(".invalid")) { "Ad service is not configured." }
        Retrofit
            .Builder()
            .baseUrl(
                BuildConfig.API_BASE_URL.trimEnd('/') + "/",
            ).client(
                OkHttpClient
                    .Builder()
                    .addInterceptor(FirebaseAppCheckInterceptor())
                    .connectTimeout(12, TimeUnit.SECONDS)
                    .readTimeout(15, TimeUnit.SECONDS)
                    .build(),
            ).addConverterFactory(
                MoshiConverterFactory.create(Moshi.Builder().add(KotlinJsonAdapterFactory()).build()),
            ).build()
            .create(AdApi::class.java)
    }

    private suspend fun bearer(): String {
        val user = FirebaseAuth.getInstance().currentUser ?: error("Sign in required")
        return "Bearer " + (user.freshIdToken() ?: error("Authentication expired"))
    }

    /** Signed-out visitors see ads too, so the token is optional here. */
    private suspend fun optionalBearer(): String? {
        val user = FirebaseAuth.getInstance().currentUser ?: return null
        return runCatching { user.freshIdToken() }.getOrNull()?.let { "Bearer $it" }
    }

    /** Approved BQ SQWAD Ads for one app placement: "app_banner" or "interstitial". */
    suspend fun serve(slot: String): AdPayload = api.serve(optionalBearer(), slot)

    /** Counts a view (charged at the viewer's country price) or a tap, using the server's signed token. */
    suspend fun report(
        ad: ServedAd,
        event: String,
    ): AdViewResponse? {
        val token = ad.viewToken ?: return null
        return runCatching { api.view(optionalBearer(), AdViewRequest(token, event)) }.getOrNull()
    }

    suspend fun next(
        channelId: String,
        slot: String,
    ) = api.next(bearer(), channelId, slot)

    suspend fun track(
        adId: String,
        event: String,
        position: Int = 0,
        slot: String = "pre_roll",
    ) = api.event(bearer(), adId, AdEventRequest(event, position, "android", slot))
}
