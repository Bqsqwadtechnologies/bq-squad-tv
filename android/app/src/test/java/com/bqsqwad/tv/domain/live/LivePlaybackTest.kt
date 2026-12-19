package com.bqsqwad.tv.domain.live

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class LivePlaybackTest {
    @Test fun serverProtocolWins() {
        assertEquals(StreamKind.PROGRESSIVE, StreamFormat.kindFor("https://cdn.example/live", "progressive"))
        assertEquals(StreamKind.HLS, StreamFormat.kindFor("https://cdn.example/clip.mp4", "hls"))
    }

    @Test fun extensionlessAndTokenisedLinksAreHls() {
        assertEquals(StreamKind.HLS, StreamFormat.kindFor("https://provider.example/live/abc?token=x.mp4"))
        assertEquals(StreamKind.HLS, StreamFormat.kindFor("https://provider.example/master.m3u8?auth=1"))
    }

    @Test fun uploadedMp4AndDashAreDetectedFromPath() {
        val uploaded = "https://tv.bqsqwad.com/api/public/v1/streaming/hls/a/b/movie.MP4?sid=1&token=2"
        assertEquals(StreamKind.PROGRESSIVE, StreamFormat.kindFor(uploaded))
        assertEquals(StreamKind.DASH, StreamFormat.kindFor("https://cdn.example/manifest.mpd"))
    }

    @Test fun errorCopyIsFriendly() {
        assertEquals(LiveErrorCopy.OFFLINE, LiveErrorCopy.forCode("CHANNEL_OFFLINE"))
        assertEquals(LiveErrorCopy.NOT_SET_UP, LiveErrorCopy.forCode("channel_stream_not_configured"))
        assertEquals(LiveErrorCopy.SIGN_IN, LiveErrorCopy.forCode(null, 401))
        assertEquals(LiveErrorCopy.GENERIC, LiveErrorCopy.forCode("SOMETHING_INTERNAL", 500))
    }

    @Test fun failoverThenFreshLinkThenGiveUp() {
        val policy = LiveFailoverPolicy("https://a.example/live.m3u8", "https://b.example/live.m3u8")
        assertEquals(LiveRecovery.SwitchTo("https://b.example/live.m3u8"), policy.next())
        assertEquals(LiveRecovery.RequestFreshLink, policy.next())
        assertEquals(LiveRecovery.GiveUp, policy.next())
    }

    @Test fun insecureOrDuplicateBackupIsSkipped() {
        assertEquals(LiveRecovery.RequestFreshLink, LiveFailoverPolicy("https://a.example/x", "http://b.example/x").next())
        assertEquals(LiveRecovery.RequestFreshLink, LiveFailoverPolicy("https://a.example/x", "https://a.example/x").next())
        assertEquals(LiveRecovery.RequestFreshLink, LiveFailoverPolicy("https://a.example/x", null).next())
    }

    @Test fun consoleAccessMirrorsWebsite() {
        val owner = ConsoleAccess.from(emptyList(), isOwner = true, emailVerified = true)
        assertTrue(owner.zillionaire && owner.producer && owner.provider)
        val unverifiedOwner = ConsoleAccess.from(emptyList(), isOwner = true, emailVerified = false)
        assertFalse(unverifiedOwner.zillionaire)
        val producer = ConsoleAccess.from(listOf("viewer", "Producer"), isOwner = false, emailVerified = true)
        assertTrue(producer.producer)
        assertFalse(producer.provider || producer.zillionaire)
    }
}
