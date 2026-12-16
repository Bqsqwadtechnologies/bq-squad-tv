package com.bqsqwad.tv.data.auth

import com.google.firebase.FirebaseNetworkException
import com.google.firebase.auth.FirebaseUser
import kotlinx.coroutines.delay

/**
 * Firebase keeps the signed-in account on the device; only the one-hour ID token is
 * refreshed. A refresh can fail on a weak or switching network, which must never look like
 * being signed out. Network failures are retried a few times with a short back-off; the
 * account itself is only lost when the user signs out or Firebase reports it is invalid.
 */
suspend fun FirebaseUser.freshIdToken(): String? {
    var lastNetworkError: FirebaseNetworkException? = null
    for (attempt in 0 until 3) {
        try {
            return getIdToken(false).awaitResult().token
        } catch (network: FirebaseNetworkException) {
            lastNetworkError = network
            delay(1_000L * (attempt + 1))
        }
    }
    throw lastNetworkError ?: IllegalStateException("Could not refresh the sign-in token.")
}
