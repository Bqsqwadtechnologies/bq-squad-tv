package com.bqsqwad.tv.domain.session

object HeartbeatPolicy {
    // First beat 5 s in marks playback as started; then the wallet is debited every 30 s
    // for the seconds actually watched (the server bills only between two "playing" beats).
    const val FIRST_BEAT_MILLIS = 5_000L
    const val INTERVAL_MILLIS = 30_000L
    const val MAX_RETRIES = 2

    fun retryDelayMillis(attempt: Int): Long = 1_000L shl attempt.coerceIn(0, 3)

    fun mustPauseAfterFailures(consecutiveFailures: Int) = consecutiveFailures >= 2
}
