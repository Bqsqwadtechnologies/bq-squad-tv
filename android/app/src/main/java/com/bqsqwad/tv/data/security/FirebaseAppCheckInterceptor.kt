package com.bqsqwad.tv.data.security

import com.google.android.gms.tasks.Tasks
import com.google.firebase.appcheck.FirebaseAppCheck
import okhttp3.Interceptor
import okhttp3.Response
import java.util.concurrent.TimeUnit

/**
 * Adds Play Integrity-backed Firebase App Check attestation to API calls when it is available.
 * The server rollout flag remains disabled until the web and Android providers are registered.
 *
 * Copies of the app that Google Play cannot attest (for example a downloaded APK) never get a
 * token. Earlier every request waited up to three seconds for one, which made the whole app slow.
 * Now a failed attempt pauses App Check for ten minutes, and the wait is capped at one second.
 */
class FirebaseAppCheckInterceptor : Interceptor {
    override fun intercept(chain: Interceptor.Chain): Response {
        val requestBuilder = chain.request().newBuilder()
        appCheckToken()?.let { requestBuilder.header("X-Firebase-AppCheck", it) }
        return chain.proceed(requestBuilder.build())
    }

    private companion object {
        private const val RETRY_AFTER_FAILURE_MS = 10 * 60 * 1000L

        @Volatile private var unavailableUntil = 0L

        fun appCheckToken(): String? {
            if (System.currentTimeMillis() < unavailableUntil) return null
            val token =
                runCatching {
                    Tasks.await(FirebaseAppCheck.getInstance().getAppCheckToken(false), 1, TimeUnit.SECONDS).token
                }.getOrNull()
            if (token.isNullOrBlank()) {
                unavailableUntil = System.currentTimeMillis() + RETRY_AFTER_FAILURE_MS
                return null
            }
            return token
        }
    }
}
