package com.bqsqwad.tv.domain.live

import java.util.Locale

/** How a playback URL should be handed to the player. Kept free of Android types so it is unit-tested. */
enum class StreamKind { HLS, DASH, PROGRESSIVE }

object StreamFormat {
    /**
     * Picks the stream kind for a URL. The server's [protocol] wins; otherwise the URL path decides.
     * Provider links are often extensionless or tokenised, so anything unknown is treated as HLS,
     * matching the website player.
     */
    fun kindFor(
        url: String,
        protocol: String? = null,
    ): StreamKind {
        when (protocol?.trim()?.lowercase(Locale.US)) {
            "progressive", "mp4" -> return StreamKind.PROGRESSIVE
            "dash" -> return StreamKind.DASH
            "hls" -> return StreamKind.HLS
        }
        val path = url.substringBefore('#').substringBefore('?').lowercase(Locale.US)
        return when {
            path.endsWith(".mpd") -> StreamKind.DASH
            path.endsWith(".mp4") || path.endsWith(".m4v") || path.endsWith(".mov") || path.endsWith(".webm") ->
                StreamKind.PROGRESSIVE
            else -> StreamKind.HLS
        }
    }
}

/** Plain-language copy for live playback problems. Never shows server internals. */
object LiveErrorCopy {
    const val OFFLINE = "This channel is not broadcasting right now. Check the schedule and come back."
    const val NOT_SET_UP = "This channel has no live stream set up yet."
    const val PAID = "Paid live channels are not open yet. Free live channels can be watched now."
    const val SIGN_IN = "We couldn't confirm your account just now. You're still signed in. Try again in a moment."
    const val VERIFY = "Verify your email address to watch live TV."
    const val KIDS = "This channel is not available in Kids mode."
    const val AGE = "This channel is for adults only."
    const val NOT_FOUND = "This channel is not available in your region or has been removed."
    const val BUSY = "Too many attempts. Wait a minute and try again."
    const val NETWORK = "You seem to be offline. Turn on mobile data or Wi-Fi and try again."
    const val STREAM_FAILED = "The live stream stopped responding. Try again in a moment."
    const val GENERIC = "We could not start this channel. Try again."

    fun forCode(
        code: String?,
        httpStatus: Int? = null,
    ): String =
        when (code?.uppercase(Locale.US)) {
            "CHANNEL_OFFLINE" -> OFFLINE
            "CHANNEL_STREAM_NOT_CONFIGURED" -> NOT_SET_UP
            "LIVE_PAID_NOT_AVAILABLE" -> PAID
            "UNAUTHENTICATED", "AUTH_EXPIRED", "SESSION_REVOKED" -> SIGN_IN
            "EMAIL_NOT_VERIFIED", "EMAIL_VERIFICATION_REQUIRED" -> VERIFY
            "KIDS_MODE_RESTRICTED" -> KIDS
            "ADULT_CONTENT_RESTRICTED", "AGE_RESTRICTED", "AGE_VERIFICATION_REQUIRED" -> AGE
            "CHANNEL_NOT_FOUND" -> NOT_FOUND
            "RATE_LIMITED" -> BUSY
            "NETWORK", "TIMEOUT" -> NETWORK
            else ->
                when (httpStatus) {
                    401 -> SIGN_IN
                    404 -> NOT_FOUND
                    409 -> OFFLINE
                    429 -> BUSY
                    else -> GENERIC
                }
        }
}

/** What the player should do after the current stream fails. */
sealed class LiveRecovery {
    data class SwitchTo(
        val url: String,
    ) : LiveRecovery()

    object RequestFreshLink : LiveRecovery()

    object GiveUp : LiveRecovery()
}

/**
 * Recovery order after a stream error: the channel's backup link once, then one fresh link from the
 * server (signed links expire and providers rotate tokens), then a visible error with Retry.
 */
class LiveFailoverPolicy(
    private val primaryUrl: String,
    private val failoverUrl: String?,
) {
    private var usedFailover = false
    private var refreshed = false

    fun next(): LiveRecovery {
        val backup = failoverUrl?.takeIf { it.startsWith("https://") && it != primaryUrl }
        if (!usedFailover && backup != null) {
            usedFailover = true
            return LiveRecovery.SwitchTo(backup)
        }
        if (!refreshed) {
            refreshed = true
            return LiveRecovery.RequestFreshLink
        }
        return LiveRecovery.GiveUp
    }
}

/** Which web consoles the signed-in account may open, mirroring the website's account page. */
data class ConsoleAccess(
    val zillionaire: Boolean,
    val producer: Boolean,
    val provider: Boolean,
) {
    companion object {
        fun from(
            roles: List<String>,
            isOwner: Boolean,
            emailVerified: Boolean,
        ): ConsoleAccess {
            val normalized = roles.map { it.lowercase(Locale.US) }
            return ConsoleAccess(
                zillionaire = isOwner && emailVerified,
                producer = isOwner || "producer" in normalized,
                provider = isOwner || "provider" in normalized,
            )
        }
    }
}
