package com.bqsqwad.tv.data.producer

import com.bqsqwad.tv.BuildConfig
import com.bqsqwad.tv.data.auth.freshIdToken
import com.bqsqwad.tv.data.security.FirebaseAppCheckInterceptor
import com.google.firebase.auth.FirebaseAuth
import com.squareup.moshi.Moshi
import com.squareup.moshi.kotlin.reflect.KotlinJsonAdapterFactory
import okhttp3.OkHttpClient
import retrofit2.Retrofit
import retrofit2.converter.moshi.MoshiConverterFactory

class ProducerRepository {
    private val api: ProducerApi by lazy {
        require(!BuildConfig.API_BASE_URL.contains(".invalid")) { "Producer service is not configured." }
        Retrofit
            .Builder()
            .baseUrl(
                BuildConfig.API_BASE_URL.trimEnd('/') + "/",
            ).client(
                OkHttpClient.Builder().addInterceptor(FirebaseAppCheckInterceptor()).build(),
            ).addConverterFactory(
                MoshiConverterFactory.create(Moshi.Builder().add(KotlinJsonAdapterFactory()).build()),
            ).build()
            .create(ProducerApi::class.java)
    }

    private suspend fun bearer(): String {
        val user = FirebaseAuth.getInstance().currentUser ?: error("Sign in required")
        val token = user.freshIdToken() ?: error("Authentication expired")
        return "Bearer " + token
    }

    /** Fails with HTTP 403 when the account is not a producer. */
    suspend fun summary(): ProducerSummary = api.summary(bearer())

    suspend fun access(): AccountAccess = api.access(bearer())

    /** A website link that opens [path] already signed in as this account. Valid once, for two minutes. */
    suspend fun webHandoffUrl(path: String): String = api.webHandoff(bearer(), WebHandoffRequest(path)).url
}
