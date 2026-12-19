package com.bqsqwad.tv.domain.session

object HeartbeatPolicy {
    // Every 60 s: a quarter of the Firestore reads of a 15 s beat; billing stays per second watched.
    const val INTERVAL_MILLIS = 60_000L
    const val MAX_RETRIES = 2

    fun retryDelayMillis(attempt: Int): Long = 1_000L shl attempt.coerceIn(0, 3)

    fun mustPauseAfterFailures(consecutiveFailures: Int) = consecutiveFailures >= 2
}
