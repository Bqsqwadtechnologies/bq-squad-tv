package com.bqsqwad.tv.ui.player

import android.app.Activity
import android.content.pm.ActivityInfo
import android.view.WindowManager
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.ui.AspectRatioFrameLayout
import androidx.media3.ui.PlayerView
import com.bqsqwad.tv.data.catalog.CatalogRepository
import com.bqsqwad.tv.data.catalog.LivePlaybackException
import com.bqsqwad.tv.data.catalog.LivePlaybackResponse
import com.bqsqwad.tv.domain.live.LiveErrorCopy
import com.bqsqwad.tv.domain.live.LiveFailoverPolicy
import com.bqsqwad.tv.domain.live.LiveRecovery
import com.bqsqwad.tv.domain.live.StreamFormat
import com.bqsqwad.tv.domain.live.StreamKind
import kotlinx.coroutines.launch

private fun mediaItemFor(
    url: String,
    protocol: String?,
): MediaItem {
    val mime =
        when (StreamFormat.kindFor(url, protocol)) {
            StreamKind.HLS -> MimeTypes.APPLICATION_M3U8
            StreamKind.DASH -> MimeTypes.APPLICATION_MPD
            StreamKind.PROGRESSIVE -> MimeTypes.VIDEO_MP4
        }
    return MediaItem
        .Builder()
        .setUri(url)
        .setMimeType(mime)
        .build()
}

/**
 * Live channel player for provider links and OBS/Cloudflare broadcasts. It uses the same
 * server endpoint as the website, so a link changed in the Zillionaire dashboard plays here
 * the next time a viewer presses play (or immediately after a stream error).
 */
@Composable
fun LivePlayerScreen(
    channelId: String,
    title: String? = null,
    onExit: () -> Unit,
) {
    val context = LocalContext.current
    val activity = context as? Activity
    DisposableEffect(activity) {
        activity?.window?.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        onDispose { activity?.window?.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON) }
    }
    val scope = rememberCoroutineScope()
    val repo = remember(context) { CatalogRepository(context) }
    val player = remember { ExoPlayer.Builder(context).build().apply { playWhenReady = true } }
    var playback by remember(channelId) { mutableStateOf<LivePlaybackResponse?>(null) }
    var policy by remember(channelId) { mutableStateOf<LiveFailoverPolicy?>(null) }
    var error by remember(channelId) { mutableStateOf<String?>(null) }
    var loading by remember(channelId) { mutableStateOf(true) }
    var buffering by remember { mutableStateOf(false) }
    var attempt by remember(channelId) { mutableIntStateOf(0) }
    var fullscreen by remember { mutableStateOf(false) }

    // Full screen hides the system bars and turns the phone sideways; leaving restores both.
    fun setFullscreen(on: Boolean) {
        fullscreen = on
        activity?.let {
            val ctl = WindowCompat.getInsetsController(it.window, it.window.decorView)
            if (on) {
                ctl.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
                ctl.hide(WindowInsetsCompat.Type.systemBars())
                it.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
            } else {
                ctl.show(WindowInsetsCompat.Type.systemBars())
                it.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
            }
        }
    }
    BackHandler(enabled = fullscreen) { setFullscreen(false) }
    DisposableEffect(activity) {
        onDispose {
            activity?.let {
                WindowCompat
                    .getInsetsController(it.window, it.window.decorView)
                    .show(WindowInsetsCompat.Type.systemBars())
                it.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
            }
        }
    }

    fun play(
        url: String,
        protocol: String?,
    ) {
        player.setMediaItem(mediaItemFor(url, protocol))
        player.prepare()
        player.playWhenReady = true
    }

    suspend fun requestLink(resetPolicy: Boolean) {
        loading = true
        error = null
        runCatching { repo.startLive(channelId) }
            .onSuccess { response ->
                playback = response
                if (resetPolicy || policy == null) policy = LiveFailoverPolicy(response.playbackUrl, response.failoverUrl)
                play(response.playbackUrl, response.protocol)
            }.onFailure { failure ->
                player.stop()
                error =
                    if (failure is LivePlaybackException) {
                        LiveErrorCopy.forCode(failure.code, failure.httpStatus)
                    } else {
                        LiveErrorCopy.GENERIC
                    }
            }
        loading = false
    }

    LaunchedEffect(channelId, attempt) { requestLink(resetPolicy = true) }

    DisposableEffect(player) {
        val listener =
            object : Player.Listener {
                override fun onPlaybackStateChanged(playbackState: Int) {
                    buffering = playbackState == Player.STATE_BUFFERING
                }

                override fun onPlayerError(failure: PlaybackException) {
                    val current = playback
                    when (val next = policy?.next() ?: LiveRecovery.GiveUp) {
                        is LiveRecovery.SwitchTo -> play(next.url, current?.protocol)
                        LiveRecovery.RequestFreshLink -> scope.launch { requestLink(resetPolicy = false) }
                        LiveRecovery.GiveUp -> {
                            player.stop()
                            error =
                                if (failure.errorCode == PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_FAILED ||
                                    failure.errorCode == PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_TIMEOUT
                                ) {
                                    LiveErrorCopy.NETWORK
                                } else {
                                    LiveErrorCopy.STREAM_FAILED
                                }
                        }
                    }
                }
            }
        player.addListener(listener)
        onDispose {
            player.removeListener(listener)
            player.release()
        }
    }

    Column(Modifier.fillMaxSize().background(Color.Black)) {
        if (!fullscreen) {
            Row(
                Modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 6.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                TextButton(onClick = onExit) { Text("← Back", color = Color.White) }
                Spacer(Modifier.weight(1f))
                if (error == null && !loading) {
                    Text(
                        "● LIVE",
                        color = Color(0xFFFF5368),
                        style = MaterialTheme.typography.labelLarge,
                        fontWeight = FontWeight.Bold,
                        modifier = Modifier.padding(end = 12.dp),
                    )
                }
            }
        }
        if (!fullscreen && !title.isNullOrBlank()) {
            Text(
                title,
                color = Color.White,
                style = MaterialTheme.typography.titleMedium,
                modifier = Modifier.padding(horizontal = 16.dp, vertical = 4.dp),
            )
        }
        Box(
            (if (fullscreen) Modifier.fillMaxSize() else Modifier.fillMaxWidth().aspectRatio(16f / 9f))
                .background(Color.Black),
            contentAlignment = Alignment.Center,
        ) {
            AndroidView(
                factory = { viewContext ->
                    PlayerView(viewContext).apply {
                        useController = true
                        setShowBuffering(PlayerView.SHOW_BUFFERING_WHEN_PLAYING)
                        // Fill the box edge to edge (crop, never stretch) like the main player.
                        resizeMode = AspectRatioFrameLayout.RESIZE_MODE_ZOOM
                        this.player = player
                    }
                },
                update = { view ->
                    view.setFullscreenButtonState(fullscreen)
                    view.setFullscreenButtonClickListener { on -> setFullscreen(on) }
                },
                modifier = Modifier.fillMaxSize(),
            )
            if (loading || (buffering && error == null)) {
                CircularProgressIndicator(color = Color.White)
            }
            if (error != null) {
                Column(
                    Modifier.fillMaxSize().background(Color.Black.copy(alpha = 0.85f)).padding(20.dp),
                    verticalArrangement = Arrangement.Center,
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    Text(error.orEmpty(), color = Color.White, textAlign = TextAlign.Center)
                    Spacer(Modifier.height(12.dp))
                    Button(onClick = { attempt++ }) { Text("Try again") }
                }
            }
        }
    }
}
