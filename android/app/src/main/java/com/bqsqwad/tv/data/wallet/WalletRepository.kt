package com.bqsqwad.tv.data.wallet

import com.bqsqwad.tv.BuildConfig
import com.bqsqwad.tv.data.auth.awaitResult
import com.bqsqwad.tv.data.auth.freshIdToken
import com.bqsqwad.tv.data.security.FirebaseAppCheckInterceptor
import com.google.firebase.auth.FirebaseAuth
import com.squareup.moshi.Moshi
import com.squareup.moshi.kotlin.reflect.KotlinJsonAdapterFactory
import okhttp3.OkHttpClient
import retrofit2.Retrofit
import retrofit2.converter.moshi.MoshiConverterFactory
import java.util.concurrent.TimeUnit

class WalletRepository {
    private val api: WalletApi by lazy {
        require(!BuildConfig.API_BASE_URL.contains(".invalid")) {
            "Wallet service is not configured. Set API_BASE_URL in android/local.properties."
        }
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
            .create(WalletApi::class.java)
    }

    private suspend fun bearer(): String {
        val user = FirebaseAuth.getInstance().currentUser ?: error("Sign in is required.")
        // Keep the viewer signed in: fall back to a forced token refresh instead of failing.
        val token =
            runCatching { user.freshIdToken() }.getOrNull()
                ?: runCatching { user.getIdToken(true).awaitResult().token }.getOrNull()
                ?: error("Check your connection and try again. You're still signed in.")
        return "Bearer " + token
    }

    suspend fun wallet() = api.wallet(bearer())

    suspend fun ledger() = api.ledger(bearer())

    suspend fun products() = api.products(bearer())

    suspend fun verify(
        productId: String,
        token: String,
        orderId: String?,
    ) = api.verify(bearer(), VerifyPlayPurchaseRequest(productId, token, orderId))

    suspend fun verifyAmazon(
        productId: String,
        receiptId: String,
        amazonUserId: String,
    ) = api.verifyAmazon(bearer(), VerifyAmazonPurchaseRequest(productId, receiptId, amazonUserId))
}
