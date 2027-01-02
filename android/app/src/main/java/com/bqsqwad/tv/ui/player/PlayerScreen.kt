package com.bqsqwad.tv.ui.player
import com.bqsqwad.tv.ui.ErrorMessages

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.content.pm.ActivityInfo
import android.view.TextureView
import android.view.WindowManager
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Audiotrack
import androidx.compose.material.icons.filled.Bookmark
import androidx.compose.material.icons.filled.ClosedCaption
import androidx.compose.material.icons.filled.Forward10
import androidx.compose.material.icons.filled.Fullscreen
import androidx.compose.material.icons.filled.FullscreenExit
import androidx.compose.material.icons.filled.Groups
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material.icons.filled.NotificationsActive
import androidx.compose.material.icons.outlined.NotificationsNone
import androidx.compose.material.icons.filled.LockOpen
import androidx.compose.material.icons.filled.Pause
import androidx.compose.material.icons.filled.PictureInPictureAlt
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.filled.Replay10
import androidx.compose.material.icons.filled.Share
import androidx.compose.material.icons.filled.ThumbDown
import androidx.compose.material.icons.filled.ThumbUp
import androidx.compose.material.icons.outlined.BookmarkBorder
import androidx.compose.material.icons.outlined.Flag
import androidx.compose.material.icons.outlined.ThumbDown
import androidx.compose.material.icons.outlined.ThumbUp
import androidx.compose.ui.Alignment
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.text.style.TextOverflow
import androidx.core.view.WindowInsetsControllerCompat
import com.bqsqwad.tv.data.session.PlaybackStartException
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.detectTransformGestures
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import com.bqsqwad.tv.data.catalog.CatalogRepository
import com.bqsqwad.tv.data.catalog.LiveChatMessage
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.draw.clip
import androidx.compose.foundation.clickable
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.Player
import androidx.media3.common.TrackSelectionParameters
import androidx.media3.exoplayer.DefaultLoadControl
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.ui.TrackSelectionDialogBuilder
import androidx.mediarouter.app.MediaRouteButton
import com.bqsqwad.tv.data.security.DeviceSecurity
import com.bqsqwad.tv.data.session.SessionRepository
import com.bqsqwad.tv.data.session.SessionSnapshot
import com.bqsqwad.tv.domain.billing.DisplayMeter
import com.bqsqwad.tv.domain.live.StreamFormat
import com.bqsqwad.tv.domain.live.StreamKind
import com.google.android.gms.cast.framework.CastButtonFactory
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.withLock
import java.math.BigDecimal
import java.math.RoundingMode
import java.util.Currency
import java.util.Locale
import kotlin.math.max

@Composable
fun PlayerScreen(
    channelId: String,
    onExit: () -> Unit,
    onTopUp: () -> Unit = {},
    contentAssetId: String? = null,
    onSignIn: () -> Unit = {},
    /** Opens the next episode's player (channelId, assetId) when this one finishes. */
    onPlayNext: (String, String) -> Unit = { _, _ -> },
    /** Opens the watch party room (shared player, video call, chat) by its room id. */
    onOpenParty: ((String) -> Unit)? = null,
    /** Searches for a tagged actor's other titles. */
    onSearchPerson: ((String) -> Unit)? = null,
) {
    val context = LocalContext.current
    val activity = context as? Activity
  DisposableEffect(activity) {
      activity?.window?.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
      onDispose { activity?.window?.clearFlags(WindowManager.LayoutParams.FLAG_SECURE) }
  }
    val scope = rememberCoroutineScope()
    val repo = remember { SessionRepository() }
    var session by remember { mutableStateOf<SessionSnapshot?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var zoom by remember { mutableFloatStateOf(1f) }
    var panX by remember { mutableFloatStateOf(0f) }
    var panY by remember { mutableFloatStateOf(0f) }
    var locked by remember { mutableStateOf(false) }
    // Every video fills the whole screen by default (like a TV), whatever shape it was filmed in.
    // "Fit" shows the whole picture with bars; pinch or double-tap still zooms in either mode.
    var fillScreen by remember { mutableStateOf(true) }
    var videoAspect by remember { mutableFloatStateOf(16f / 9f) }
    var quality by remember { mutableStateOf("Auto") }
    var playing by remember { mutableStateOf(false) }
    var position by remember { mutableLongStateOf(0L) }
    var duration by remember { mutableLongStateOf(0L) }
    var fullscreen by remember { mutableStateOf(false) }
    var heartbeatSequence by remember { mutableLongStateOf(0L) }
    // One heartbeat at a time, numbered only after the server accepts it. Overlapping or failed
    // beats used to skip numbers; the server then refused every later beat and stopped billing.
    val heartbeatLock = remember { kotlinx.coroutines.sync.Mutex() }
    var heartbeatSessionId by remember { mutableStateOf<String?>(null) }
    var localElapsed by remember { mutableLongStateOf(0L) }
    var showTopUp by remember { mutableStateOf(false) }
    var showSignIn by remember { mutableStateOf(false) }
    // Signing in on the sign-in page and coming back restarts playback with the account.
    val viewerUid = com.google.firebase.auth.FirebaseAuth.getInstance().currentUser?.uid
    var retryCount by remember(channelId) { mutableIntStateOf(0) }
    val chatRepo = remember(context) { CatalogRepository(context) }
    // Series: the next approved episode plays automatically after a 5-second countdown.
    var nextEpisode by remember(contentAssetId) {
        mutableStateOf<com.bqsqwad.tv.data.catalog.NextEpisode?>(null)
    }
    var videoEnded by remember(contentAssetId) { mutableStateOf(false) }
    var nextCountdown by remember(contentAssetId) { mutableIntStateOf(-1) }
    var castMembers by remember(contentAssetId) {
        mutableStateOf<List<com.bqsqwad.tv.data.catalog.CastMember>>(emptyList())
    }
    LaunchedEffect(contentAssetId) {
        val id = contentAssetId ?: return@LaunchedEffect
        // One request gives both the tagged cast and the next episode.
        val response = runCatching { chatRepo.titleResponse(id) }.getOrNull()
        nextEpisode = response?.nextEpisode?.takeIf { it.id.isNotBlank() && it.channelId.isNotBlank() }
        castMembers = response?.content?.castMembers.orEmpty().filter { it.actorName.isNotBlank() }
    }
    LaunchedEffect(videoEnded, nextEpisode) {
        val next = nextEpisode ?: return@LaunchedEffect
        if (!videoEnded) return@LaunchedEffect
        nextCountdown = 5
        while (nextCountdown > 0) {
            delay(1000L)
            if (nextCountdown < 0) return@LaunchedEffect
            nextCountdown--
        }
        if (nextCountdown == 0) {
            nextCountdown = -1
            session?.let { s -> runCatching { repo.end(s.sessionId) } }
            onPlayNext(next.channelId, next.id)
        }
    }
    var chatEnabled by remember(channelId) { mutableStateOf(false) }
    var chatMessages by remember(channelId) { mutableStateOf<List<LiveChatMessage>>(emptyList()) }
    var chatDraft by remember(channelId) { mutableStateOf("") }
    var chatNote by remember(channelId) { mutableStateOf("") }
    var chatPosting by remember { mutableStateOf(false) }
    // Subtitle and audio choices are saved on the account and shared with the website.
    var playbackPrefs by remember { mutableStateOf(com.bqsqwad.tv.data.catalog.PlaybackPreferences()) }
    var hasSubtitles by remember(contentAssetId) { mutableStateOf(false) }
    var captionUri by remember(contentAssetId) { mutableStateOf<Uri?>(null) }
    var captionNote by remember(contentAssetId) { mutableStateOf("") }
    var cueText by remember { mutableStateOf("") }
    var showCaptionMenu by remember { mutableStateOf(false) }
    val player = remember {
      val loadControl = DefaultLoadControl.Builder()
          // Start as soon as half a second is buffered so tapping a title plays at once.
          .setBufferDurationsMs(15_000, 50_000, 500, 2_000)
          .setPrioritizeTimeOverSizeThresholds(true)
          .build()
      ExoPlayer.Builder(context).setLoadControl(loadControl).build().apply { playWhenReady = true }
  }
    LaunchedEffect(session?.playbackUrl, captionUri) {
        val url = session?.playbackUrl ?: return@LaunchedEffect
        val resumeAt = player.currentPosition.coerceAtLeast(0L)
        val resumePlayback = if (player.mediaItemCount == 0) true else player.playWhenReady
        // Uploaded titles are often plain MP4 files; forcing HLS on them made playback fail.
        val mime =
            when (StreamFormat.kindFor(url)) {
                StreamKind.DASH -> MimeTypes.APPLICATION_MPD
                StreamKind.PROGRESSIVE -> MimeTypes.VIDEO_MP4
                StreamKind.HLS -> MimeTypes.APPLICATION_M3U8
            }
        player.setMediaItem(
            MediaItem
                .Builder()
                .setUri(url)
                .setMimeType(mime)
                .setSubtitleConfigurations(
                    listOfNotNull(
                        captionUri?.let { uri ->
                            MediaItem.SubtitleConfiguration
                                .Builder(uri)
                                .setMimeType(MimeTypes.TEXT_VTT)
                                .setLanguage(playbackPrefs.subtitleLanguage.takeIf { it != "original" })
                                .setLabel("Captions")
                                .setSelectionFlags(C.SELECTION_FLAG_DEFAULT)
                                .build()
                        },
                    ),
                ).build(),
            resumeAt,
        )
        player.prepare()
        player.playWhenReady = resumePlayback
    }
    LaunchedEffect(channelId, session?.sessionId) {
        // Movies and episodes have no live chat; only poll for channel playback.
        if (session == null || contentAssetId != null) return@LaunchedEffect
        while (isActive) {
            runCatching { chatRepo.liveChat(channelId) }.onSuccess { result ->
                chatEnabled = result.enabled
                chatMessages = result.messages
                chatNote = if (result.enabled) "" else "Live chat is turned off for this profile or channel."
            }.onFailure { chatNote = "Live chat is unavailable right now." }
            delay(30_000) // fewer Firestore reads
        }
    }
    LaunchedEffect(channelId, contentAssetId, retryCount, viewerUid) {
        runCatching { repo.start(context, channelId, contentAssetId) }
            .onSuccess {
                session = it
                error = null
                showSignIn = false
            }.onFailure {
                error = (it as? PlaybackStartException)?.message ?: ErrorMessages.TRY_AGAIN
                showSignIn = (it as? PlaybackStartException)?.code == "SIGN_IN_REQUIRED"
            }
    }
    DisposableEffect(session?.sessionId) {
        val sessionId = session?.sessionId
        onDispose { if (sessionId != null)scope.launch { runCatching { repo.end(sessionId) } } }
    }
    DisposableEffect(player) {
        val listener =
            object : Player.Listener {
                override fun onIsPlayingChanged(isPlaying: Boolean) {
                    playing = isPlaying
                }

                override fun onPlaybackStateChanged(playbackState: Int) {
                    duration = player.duration.coerceAtLeast(0L)
                    if (playbackState == Player.STATE_ENDED) videoEnded = true
                }

                override fun onCues(cueGroup: androidx.media3.common.text.CueGroup) {
                    cueText = cueGroup.cues.mapNotNull { it.text?.toString() }.joinToString("\n")
                }

                override fun onVideoSizeChanged(videoSize: androidx.media3.common.VideoSize) {
                    if (videoSize.width > 0 && videoSize.height > 0) {
                        videoAspect = videoSize.width * videoSize.pixelWidthHeightRatio / videoSize.height
                    }
                }
            }
        player.addListener(listener)
        onDispose {
            player.removeListener(listener)
            player.release()
        }
    }
    LaunchedEffect(player) {
        while (isActive) {
            position = player.currentPosition.coerceAtLeast(0L)
            duration = player.duration.coerceAtLeast(0L)
            delay(500)
        }
    }
    LaunchedEffect(session?.sessionId) {
        val active = session ?: return@LaunchedEffect
        while (isActive) {
            delay(10 * 60 * 1000L)
            runCatching { repo.refresh(active.sessionId) }
                .onSuccess { refreshed ->
                    session = session?.copy(playbackUrl = refreshed.playbackUrl)
                }.onFailure {
                    player.pause()
                    error = ErrorMessages.TRY_AGAIN
                }
        }
    }
    suspend fun sendHeartbeat(sessionId: String): SessionSnapshot? =
        heartbeatLock.withLock {
            if (heartbeatSessionId != sessionId) {
                heartbeatSessionId = sessionId
                heartbeatSequence = 0L
            }
            val sequence = heartbeatSequence + 1
            var attempt = 0
            var result: SessionSnapshot? = null
            while (attempt < 3 && result == null) {
                runCatching {
                    repo.heartbeat(
                        sessionId,
                        sequence,
                        reportedPlaybackState(player),
                        player.currentPosition.coerceAtLeast(0L),
                    )
                }.onSuccess { result = it }
                    .onFailure {
                        if (it is kotlinx.coroutines.CancellationException) throw it
                        attempt++
                        if (attempt < 3) delay(1000L shl attempt)
                    }
            }
            if (result != null) heartbeatSequence = sequence
            result
        }
    LaunchedEffect(session?.sessionId) {
        val active = session ?: return@LaunchedEffect
        var first = true
        while (isActive) {
            delay(
                if (first) {
                    com.bqsqwad.tv.domain.session.HeartbeatPolicy.FIRST_BEAT_MILLIS
                } else {
                    com.bqsqwad.tv.domain.session.HeartbeatPolicy.INTERVAL_MILLIS
                },
            )
            first = false
            val updated = sendHeartbeat(active.sessionId)
            if (updated == null) {
                player.pause()
                error = ErrorMessages.TRY_AGAIN
            } else {
                session = updated
                error = null
                localElapsed = 0L
                val paidAndEmpty = updated.ratePerMinuteMinor > 0L && updated.walletBalanceMinor <= 0L
                if (!updated.active || paidAndEmpty) {
                    player.pause()
                    showTopUp = true
                }
            }
        }
    }
    LaunchedEffect(session?.sessionId) {
        while (isActive) {
            delay(1000)
            if (playing)localElapsed++
        }
    }
    DisposableEffect(activity) {
        activity?.window?.addFlags(android.view.WindowManager.LayoutParams.FLAG_SECURE)
        onDispose {
            activity?.window?.clearFlags(android.view.WindowManager.LayoutParams.FLAG_SECURE)
            activity?.requestedOrientation =
                ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
            activity?.let { WindowCompat.getInsetsController(it.window, it.window.decorView).show(WindowInsetsCompat.Type.systemBars()) }
        }
    }
    DisposableEffect(session?.sessionId) {
        val owner = androidx.lifecycle.ProcessLifecycleOwner.get()
        val observer =
            androidx.lifecycle.LifecycleEventObserver { _, event ->
                if (event == androidx.lifecycle.Lifecycle.Event.ON_START) {
                    scope.launch {
                        session?.let { s ->
                            val updated = sendHeartbeat(s.sessionId)
                            if (updated != null) session = updated else player.pause()
                        }
                    }
                }
                if (event == androidx.lifecycle.Lifecycle.Event.ON_STOP) {
                    scope.launch {
                        session?.let { s -> sendHeartbeat(s.sessionId)?.let { session = it } }
                    }
                }
            }
        owner.lifecycle.addObserver(observer)
        onDispose { owner.lifecycle.removeObserver(observer) }
    }
    val uriHandler = LocalUriHandler.current
    var controlsVisible by remember { mutableStateOf(true) }
    var titleName by remember(contentAssetId) { mutableStateOf("") }
    var posterUrl by remember(contentAssetId) { mutableStateOf<String?>(null) }
    var likeCount by remember(contentAssetId) { mutableIntStateOf(0) }
    var dislikeCount by remember(contentAssetId) { mutableIntStateOf(0) }
    var userReaction by remember(contentAssetId) { mutableStateOf<String?>(null) }
    var inWatchlist by remember(contentAssetId) { mutableStateOf(false) }
    var reminderAt by remember(contentAssetId) { mutableStateOf<String?>(null) }
    var reminderDialogOpen by remember { mutableStateOf(false) }
    var actionBusy by remember { mutableStateOf(false) }
    var actionNote by remember { mutableStateOf("") }
    LaunchedEffect(contentAssetId) {
        val id = contentAssetId ?: return@LaunchedEffect
        runCatching { chatRepo.title(id) }.onSuccess { detail ->
            if (detail != null) {
                titleName = detail.title
                posterUrl = detail.posterUrl
                hasSubtitles = detail.hasSubtitles
            }
        }
        runCatching { chatRepo.reactions(id) }.onSuccess {
            likeCount = it.likeCount
            dislikeCount = it.dislikeCount
            userReaction = it.userReaction
        }
        runCatching { chatRepo.isInWatchlist(id) }.onSuccess { inWatchlist = it }
        runCatching { chatRepo.titleReminder(id) }.onSuccess { reminderAt = it?.remindAt }
    }
    LaunchedEffect(Unit) {
        playbackPrefs = chatRepo.playbackPreferences()
    }
    // Loads captions as uploaded, or translated automatically into the chosen language.
    LaunchedEffect(contentAssetId, hasSubtitles, playbackPrefs.subtitlesEnabled, playbackPrefs.subtitleLanguage) {
        val id = contentAssetId
        if (id == null || !hasSubtitles || !playbackPrefs.subtitlesEnabled) {
            captionUri = null
            captionNote = ""
            cueText = ""
            return@LaunchedEffect
        }
        val language = playbackPrefs.subtitleLanguage
        captionNote =
            if (language == "original") {
                "Loading captions…"
            } else {
                "Translating captions to " + com.bqsqwad.tv.data.catalog.CaptionLanguages.nameOf(language) + "…"
            }
        runCatching { chatRepo.captionsFile(id, language) }
            .onSuccess {
                captionUri = Uri.fromFile(it)
                captionNote = ""
            }.onFailure {
                captionUri = null
                captionNote = (it as? com.bqsqwad.tv.data.catalog.CaptionLoadException)?.message
                    ?: "Captions could not be loaded right now."
            }
    }
    // Applies the saved audio language and caption on/off to the player's track choice.
    LaunchedEffect(playbackPrefs.audioLanguage, playbackPrefs.subtitlesEnabled, captionUri) {
        player.trackSelectionParameters =
            player.trackSelectionParameters
                .buildUpon()
                .setPreferredAudioLanguage(playbackPrefs.audioLanguage.takeIf { it != "original" })
                .setPreferredTextLanguage(playbackPrefs.subtitleLanguage.takeIf { it != "original" })
                .setTrackTypeDisabled(C.TRACK_TYPE_TEXT, !playbackPrefs.subtitlesEnabled || captionUri == null)
                .build()
        if (!playbackPrefs.subtitlesEnabled) cueText = ""
    }
    // Synced progress: a title started on the website or another phone resumes from the same place.
    LaunchedEffect(contentAssetId, session?.sessionId) {
        val id = contentAssetId ?: return@LaunchedEffect
        if (session == null) return@LaunchedEffect
        val seconds = runCatching { chatRepo.resumeSeconds(id) }.getOrDefault(0L)
        if (seconds > 5L && player.currentPosition < 5_000L) {
            val target = seconds * 1000L
            if (player.duration <= 0L || target < player.duration - 10_000L) {
                player.seekTo(target)
                actionNote = "Resumed from " + formatClock(target)
            }
        }
    }
    // Saves where the viewer is every 15 seconds while playing, when they pause and when they leave.
    LaunchedEffect(contentAssetId, session?.sessionId) {
        val id = contentAssetId ?: return@LaunchedEffect
        if (session == null) return@LaunchedEffect
        var lastSaved = -1L
        var wasPlaying = false
        var sinceSave = 0
        while (isActive) {
            delay(1_000)
            sinceSave++
            val isPlayingNow = player.isPlaying
            val pausedNow = wasPlaying && !isPlayingNow
            wasPlaying = isPlayingNow
            if ((isPlayingNow && sinceSave >= 15) || pausedNow) {
                sinceSave = 0
                val at = player.currentPosition.coerceAtLeast(0L)
                if (kotlin.math.abs(at - lastSaved) >= 5_000L) {
                    lastSaved = at
                    runCatching {
                        chatRepo.saveResumePosition(id, titleName, at, player.duration.coerceAtLeast(0L), posterUrl)
                    }
                }
            }
        }
    }
    DisposableEffect(contentAssetId, session?.sessionId) {
        val id = contentAssetId
        val active = session != null
        onDispose {
            if (id != null && active) {
                val at = runCatching { player.currentPosition.coerceAtLeast(0L) }.getOrDefault(0L)
                val total = runCatching { player.duration.coerceAtLeast(0L) }.getOrDefault(0L)
                val name = titleName
                val poster = posterUrl
                // Leaving the player cancels its own scope, so save on a short-lived background one.
                kotlinx.coroutines.CoroutineScope(kotlinx.coroutines.Dispatchers.IO).launch {
                    runCatching { chatRepo.saveResumePosition(id, name, at, total, poster) }
                }
            }
        }
    }
    LaunchedEffect(actionNote) {
        if (actionNote.isNotBlank()) {
            delay(3_000)
            actionNote = ""
        }
    }
    // Free titles have no per-minute rate, so an empty wallet must not pause them.
    LaunchedEffect(session) {
        val s = session ?: return@LaunchedEffect
        if (s.ratePerMinuteMinor > 0L && (s.walletBalanceMinor <= 0L || s.timeRemainingSeconds <= 0L)) {
            player.pause()
            showTopUp = true
        }
    }
    val shareLink =
        if (contentAssetId != null) {
            "https://tv.bqsqwad.com/content/$contentAssetId"
        } else {
            "https://tv.bqsqwad.com/watch/$channelId"
        }

    fun shareText(text: String) {
        val intent =
            Intent(Intent.ACTION_SEND).apply {
                type = "text/plain"
                putExtra(Intent.EXTRA_SUBJECT, titleName.ifBlank { "BQ SQWAD TV" })
                putExtra(Intent.EXTRA_TEXT, text)
            }
        runCatching { context.startActivity(Intent.createChooser(intent, "Share")) }
    }

    fun react(vote: String) {
        val id = contentAssetId ?: return
        val next = if (userReaction == vote) "none" else vote
        scope.launch {
            runCatching { chatRepo.react(id, next, titleName.ifBlank { null }, posterUrl) }
                .onSuccess {
                    likeCount = it.likeCount
                    dislikeCount = it.dislikeCount
                    userReaction = it.userReaction
                }.onFailure { actionNote = "Your reaction was not saved. Try again." }
        }
    }

    // Full screen from the button turns the phone to match the video (sideways for wide
    // videos, upright for vertical ones). Turning the phone sideways also fills the screen,
    // and turning it back upright returns to the normal view.
    var fullscreenFromRotation by remember { mutableStateOf(false) }
    var holdPortraitUntil by remember { mutableLongStateOf(0L) }
    fun setFullscreen(on: Boolean, fromRotation: Boolean = false) {
        fullscreen = on
        fullscreenFromRotation = on && fromRotation
        activity?.let {
            val ctl = WindowCompat.getInsetsController(it.window, it.window.decorView)
            if (on) {
                ctl.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
                ctl.hide(WindowInsetsCompat.Type.systemBars())
                if (!fromRotation) {
                    val size = player.videoSize
                    val verticalVideo = size.width > 0 && size.height > size.width
                    it.requestedOrientation =
                        if (verticalVideo) ActivityInfo.SCREEN_ORIENTATION_SENSOR_PORTRAIT
                        else ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
                }
            } else {
                ctl.show(WindowInsetsCompat.Type.systemBars())
                if (fromRotation) {
                    it.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
                } else {
                    // Leaving with the button while held sideways: stand the screen up, then
                    // free rotation again shortly after so turning sideways works next time.
                    it.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_SENSOR_PORTRAIT
                    holdPortraitUntil = System.currentTimeMillis() + 2_500L
                    scope.launch {
                        delay(2_500L)
                        if (!fullscreen) it.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
                    }
                }
            }
        }
    }
    val screenOrientation = LocalConfiguration.current.orientation
    LaunchedEffect(screenOrientation) {
        val landscape = screenOrientation == android.content.res.Configuration.ORIENTATION_LANDSCAPE
        if (landscape && !fullscreen && System.currentTimeMillis() > holdPortraitUntil) {
            setFullscreen(true, fromRotation = true)
        } else if (!landscape && fullscreen && fullscreenFromRotation) {
            setFullscreen(false, fromRotation = true)
        }
    }

    fun exitPlayer() {
        scope.launch {
            session?.let { s -> runCatching { repo.end(s.sessionId) } }
            onExit()
        }
    }
    BackHandler(enabled = true) {
        if (fullscreen) setFullscreen(false) else exitPlayer()
    }

    val videoArea: @Composable (Modifier) -> Unit = { areaModifier ->
        Box(
            areaModifier
                .background(Color.Black)
                .pointerInput(locked) {
                    detectTransformGestures { _, pan, scale, _ ->
                        if (!locked) {
                            zoom = (zoom * scale).coerceIn(1f, 4f)
                            panX += pan.x
                            panY += pan.y
                            if (zoom == 1f) {
                                panX = 0f
                                panY = 0f
                            }
                        }
                    }
                }.pointerInput(locked) {
                    detectTapGestures(
                        // One tap clears the screen; the next tap brings every control back.
                        onTap = { controlsVisible = !controlsVisible },
                        onDoubleTap = {
                            if (!locked) {
                                zoom = if (zoom > 1f) 1f else 2f
                                if (zoom == 1f) {
                                    panX = 0f
                                    panY = 0f
                                }
                            }
                        },
                    )
                },
            contentAlignment = Alignment.Center,
        ) {
            if (session == null) {
                Column(horizontalAlignment = Alignment.CenterHorizontally, modifier = Modifier.padding(16.dp)) {
                    if (error == null) CircularProgressIndicator(color = Color.White)
                    Text(
                        error ?: "Getting this video ready…",
                        Modifier.padding(top = 12.dp),
                        color = Color.White,
                    )
                    if (error != null) {
                        Button(
                            onClick = {
                                error = null
                                retryCount++
                            },
                            modifier = Modifier.padding(top = 12.dp),
                        ) {
                            Text("Try again")
                        }
                    }
                }
            } else {
                BoxWithConstraints(
                    Modifier.fillMaxSize().clipToBounds(),
                    contentAlignment = Alignment.Center,
                ) {
                    // Size the picture to its real shape, then grow it to cover the screen (Fill)
                    // or to fit inside it (Fit). Nothing is stretched or squashed.
                    val boxAspect = if (maxHeight.value > 0f) maxWidth.value / maxHeight.value else videoAspect
                    val widerThanBox = videoAspect > boxAspect
                    val coverByHeight = if (fillScreen) widerThanBox else !widerThanBox
                    val pictureWidth = if (coverByHeight) maxHeight * videoAspect else maxWidth
                    val pictureHeight = if (coverByHeight) maxHeight else maxWidth / videoAspect
                    AndroidView(
                        factory = { TextureView(it) },
                        modifier =
                            Modifier.requiredSize(pictureWidth, pictureHeight).graphicsLayer {
                                scaleX = zoom
                                scaleY = zoom
                                translationX = panX
                                translationY = panY
                            },
                        update = { player.setVideoTextureView(it) },
                    )
                }
            }
            if (cueText.isNotBlank() && playbackPrefs.subtitlesEnabled) {
                val captionSp =
                    when (playbackPrefs.captionSize) {
                        "small" -> 14
                        "large" -> 24
                        else -> 18
                    }
                Text(
                    cueText,
                    color = Color.White,
                    fontSize = androidx.compose.ui.unit.TextUnit(captionSp.toFloat(), androidx.compose.ui.unit.TextUnitType.Sp),
                    textAlign = androidx.compose.ui.text.style.TextAlign.Center,
                    modifier =
                        Modifier
                            .align(Alignment.BottomCenter)
                            .padding(start = 24.dp, end = 24.dp, bottom = if (controlsVisible) 96.dp else 28.dp)
                            .background(Color.Black.copy(alpha = 0.72f), RoundedCornerShape(6.dp))
                            .padding(horizontal = 10.dp, vertical = 4.dp),
                )
            }
            Image(
                painter = painterResource(com.bqsqwad.tv.R.drawable.bq_sqwad_tv_mark),
                contentDescription = "BQ SQWAD TV watermark",
                modifier =
                    Modifier
                        .align(Alignment.TopEnd)
                        .padding(12.dp)
                        .size(width = 76.dp, height = 42.dp)
                        .graphicsLayer { alpha = 0.42f },
            )
            if (controlsVisible) {
                Box(Modifier.fillMaxSize().background(Color.Black.copy(alpha = 0.38f)))
                // Top: back, title and the same actions as the website, in the same order.
                Column(
                    Modifier
                        .align(Alignment.TopStart)
                        .fillMaxWidth()
                        .padding(horizontal = 6.dp, vertical = 4.dp),
                ) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        IconButton(onClick = { if (fullscreen) setFullscreen(false) else exitPlayer() }) {
                            Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back", tint = Color.White)
                        }
                        Text(
                            titleName.ifBlank { "Now playing" },
                            color = Color.White,
                            style = MaterialTheme.typography.titleSmall,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f),
                        )
                        // Casting is optional: a phone without a working Cast service just hides the button.
                        AndroidView(factory = { ctx ->
                            runCatching {
                                MediaRouteButton(ctx).also { CastButtonFactory.setUpMediaRouteButton(ctx, it) }
                            }.getOrElse { android.view.View(ctx) }
                        }, modifier = Modifier.size(44.dp))
                    }
                    Row(
                        Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        if (contentAssetId != null) {
                            OverlayChip(
                                icon = if (userReaction == "like") Icons.Filled.ThumbUp else Icons.Outlined.ThumbUp,
                                label = likeCount.toString(),
                                active = userReaction == "like",
                                onClick = { react("like") },
                            )
                            OverlayChip(
                                icon = if (userReaction == "dislike") Icons.Filled.ThumbDown else Icons.Outlined.ThumbDown,
                                label = dislikeCount.toString(),
                                active = userReaction == "dislike",
                                onClick = { react("dislike") },
                            )
                            OverlayChip(icon = Icons.Filled.Groups, label = "Watch Party", onClick = {
                                if (!actionBusy) {
                                    actionBusy = true
                                    scope.launch {
                                        runCatching { chatRepo.createWatchParty(contentAssetId, titleName) }
                                            .onSuccess { link ->
                                                // Take the host straight into the room; it has the invite link to share.
                                                val partyId = Uri.parse(link).lastPathSegment.orEmpty()
                                                val open = onOpenParty
                                                if (open != null && partyId.isNotBlank()) {
                                                    player.pause()
                                                    open(partyId)
                                                } else {
                                                    shareText("Join my BQ SQWAD TV watch party: $link")
                                                }
                                            }
                                            .onFailure { actionNote = "The watch party could not be created. Try again." }
                                        actionBusy = false
                                    }
                                }
                            })
                            OverlayChip(
                                icon = if (reminderAt != null) Icons.Filled.NotificationsActive else Icons.Outlined.NotificationsNone,
                                label = if (reminderAt != null) "Reminder On" else "Remind Me",
                                active = reminderAt != null,
                                onClick = { reminderDialogOpen = true },
                            )
                            OverlayChip(
                                icon = if (inWatchlist) Icons.Filled.Bookmark else Icons.Outlined.BookmarkBorder,
                                label = if (inWatchlist) "In Watchlist" else "Add to Watchlist",
                                active = inWatchlist,
                                onClick = {
                                    val next = !inWatchlist
                                    inWatchlist = next
                                    scope.launch {
                                        runCatching { chatRepo.setInWatchlist(contentAssetId, titleName.ifBlank { null }, next) }
                                            .onFailure {
                                                inWatchlist = !next
                                                actionNote = "Your watchlist was not updated. Try again."
                                            }
                                    }
                                },
                            )
                        }
                        OverlayChip(icon = Icons.Filled.Share, label = "Share", onClick = {
                            shareText(titleName.ifBlank { "Watch on BQ SQWAD TV" } + " " + shareLink)
                        })
                        if (contentAssetId != null) {
                            OverlayChip(icon = Icons.Outlined.Flag, label = "Report", onClick = {
                                runCatching { uriHandler.openUri("https://tv.bqsqwad.com/copyright-report?assetId=$contentAssetId") }
                            })
                        }
                    }
                }
                // Centre: rewind, play/pause, forward.
                Row(
                    Modifier.align(Alignment.Center),
                    horizontalArrangement = Arrangement.spacedBy(28.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    IconButton(onClick = { player.seekTo((player.currentPosition - 10_000L).coerceAtLeast(0L)) }) {
                        Icon(Icons.Filled.Replay10, contentDescription = "Back 10 seconds", tint = Color.White, modifier = Modifier.size(36.dp))
                    }
                    IconButton(
                        onClick = { if (playing) player.pause() else player.play() },
                        modifier = Modifier.size(64.dp).background(Color.Black.copy(alpha = 0.35f), CircleShape),
                    ) {
                        Icon(
                            if (playing) Icons.Filled.Pause else Icons.Filled.PlayArrow,
                            contentDescription = if (playing) "Pause" else "Play",
                            tint = Color.White,
                            modifier = Modifier.size(44.dp),
                        )
                    }
                    IconButton(onClick = { player.seekTo(player.currentPosition + 10_000L) }) {
                        Icon(Icons.Filled.Forward10, contentDescription = "Forward 10 seconds", tint = Color.White, modifier = Modifier.size(36.dp))
                    }
                }
                // Bottom: progress bar and playback options.
                Column(
                    Modifier
                        .align(Alignment.BottomStart)
                        .fillMaxWidth()
                        .padding(horizontal = 10.dp, vertical = 4.dp),
                ) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text(formatClock(position), color = Color.White, style = MaterialTheme.typography.labelSmall)
                        Slider(
                            value = if (duration > 0) position.toFloat().coerceIn(0f, duration.toFloat()) else 0f,
                            onValueChange = { player.seekTo(it.toLong()) },
                            valueRange = 0f..max(1f, duration.toFloat()),
                            enabled = duration > 0,
                            modifier = Modifier.weight(1f).padding(horizontal = 8.dp),
                        )
                        Text(formatClock(duration), color = Color.White, style = MaterialTheme.typography.labelSmall)
                        // Always on screen (not in the scrolling row), so viewers can find it.
                        IconButton(
                            onClick = { setFullscreen(!fullscreen) },
                            modifier = Modifier.padding(start = 4.dp).background(Color.White.copy(alpha = 0.18f), RoundedCornerShape(10.dp)),
                        ) {
                            Icon(
                                if (fullscreen) Icons.Filled.FullscreenExit else Icons.Filled.Fullscreen,
                                contentDescription = if (fullscreen) "Exit full screen" else "Full screen",
                                tint = Color.White,
                                modifier = Modifier.size(28.dp),
                            )
                        }
                    }
                    Row(
                        Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
                        horizontalArrangement = Arrangement.spacedBy(2.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        IconButton(onClick = { runCatching { TrackSelectionDialogBuilder(context, "Audio", player, C.TRACK_TYPE_AUDIO).build().show() } }) {
                            Icon(Icons.Filled.Audiotrack, contentDescription = "Audio", tint = Color.White)
                        }
                        IconButton(onClick = { showCaptionMenu = true }) {
                            Icon(Icons.Filled.ClosedCaption, contentDescription = "Subtitles", tint = Color.White)
                        }
                        TextButton(onClick = {
                            val options = listOf("Auto", "1080p", "720p", "480p")
                            val next = options[(options.indexOf(quality) + 1) % options.size]
                            quality = next
                            val b = player.trackSelectionParameters.buildUpon()
                            when (next) {
                                "1080p" -> b.setMaxVideoSize(1920, 1080)
                                "720p" -> b.setMaxVideoSize(1280, 720)
                                "480p" -> b.setMaxVideoSize(854, 480)
                                else -> b.setMaxVideoSize(Int.MAX_VALUE, Int.MAX_VALUE)
                            }
                            player.trackSelectionParameters = b.build()
                        }) { Text(quality, color = Color.White) }
                        TextButton(onClick = {
                            fillScreen = !fillScreen
                            zoom = 1f
                            panX = 0f
                            panY = 0f
                        }) { Text(if (fillScreen) "Fit" else "Fill", color = Color.White) }
                        if (contentAssetId == null) {
                            TextButton(onClick = { player.seekToDefaultPosition() }) { Text("Go Live", color = Color.White) }
                        }
                        IconButton(onClick = { locked = !locked }) {
                            Icon(
                                if (locked) Icons.Filled.Lock else Icons.Filled.LockOpen,
                                contentDescription = if (locked) "Unlock zoom" else "Lock zoom",
                                tint = Color.White,
                            )
                        }
                        IconButton(onClick = {
                            if (android.os.Build.VERSION.SDK_INT >= 26 && activity != null) {
                                runCatching {
                                    activity.enterPictureInPictureMode(android.app.PictureInPictureParams.Builder().build())
                                }
                            }
                        }) {
                            Icon(Icons.Filled.PictureInPictureAlt, contentDescription = "Picture in picture", tint = Color.White)
                        }
                        session?.let { s ->
                            if (s.ratePerMinuteMinor > 0L) {
                                Text(
                                    "Wallet " + formatMoney(s.walletBalanceMinor, s.currency),
                                    color = Color.White,
                                    style = MaterialTheme.typography.labelSmall,
                                    modifier = Modifier.padding(start = 8.dp),
                                )
                            }
                        }
                    }
                }
                if (actionNote.isNotBlank()) {
                    Text(
                        actionNote,
                        color = Color.White,
                        style = MaterialTheme.typography.bodySmall,
                        modifier =
                            Modifier
                                .align(Alignment.Center)
                                .padding(top = 120.dp)
                                .background(Color.Black.copy(alpha = 0.7f), RoundedCornerShape(8.dp))
                                .padding(horizontal = 10.dp, vertical = 6.dp),
                    )
                }
            }
        }
    }

    if (fullscreen) {
        videoArea(Modifier.fillMaxSize())
    } else {
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
            videoArea(Modifier.fillMaxWidth().aspectRatio(16f / 9f))
            Column(Modifier.fillMaxWidth().padding(12.dp)) {
                session?.let { s ->
                    if (s.ratePerMinuteMinor > 0L) {
                        val meter = DisplayMeter.estimate(s.sessionTotalMinor, s.exactRatePerMinuteMinor, localElapsed)
                        val warning = DisplayMeter.warning(s.timeRemainingSeconds)
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                            Column {
                                Text("RATE / MIN", style = MaterialTheme.typography.labelSmall)
                                Text(formatRate(s.exactRatePerMinuteMinor, s.currency))
                            }
                            Column {
                                Text("SESSION ESTIMATE", style = MaterialTheme.typography.labelSmall)
                                Text(formatMoney(meter.estimatedTotalMinor, s.currency), color = MaterialTheme.colorScheme.primary)
                            }
                            Column {
                                Text("WALLET", style = MaterialTheme.typography.labelSmall)
                                Text(formatMoney(s.walletBalanceMinor, s.currency))
                            }
                            Column {
                                Text("TIME LEFT", style = MaterialTheme.typography.labelSmall)
                                Text(s.timeRemainingSeconds.toString() + "s")
                            }
                        }
                        if (warning != null) {
                            Text(
                                if (warning == 60L) "One minute of balance remaining." else "Five minutes of balance remaining.",
                                color = MaterialTheme.colorScheme.secondary,
                            )
                        }
                    } else {
                        Text("Free to watch", style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.primary)
                    }
                }
                if (chatEnabled) {
                    Text("Live chat", style = MaterialTheme.typography.titleMedium, modifier = Modifier.padding(top = 8.dp))
                    Column(Modifier.fillMaxWidth().heightIn(max = 180.dp).verticalScroll(rememberScrollState())) {
                        chatMessages.forEach { message ->
                            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                Text("${message.author}: ${message.body}", Modifier.weight(1f), style = MaterialTheme.typography.bodySmall)
                                TextButton(onClick = {
                                    scope.launch {
                                        runCatching { chatRepo.reportLiveChat(channelId, message.id) }
                                            .onSuccess { chatNote = "Report submitted." }
                                            .onFailure { chatNote = "Could not report this message." }
                                    }
                                }) { Text("Report") }
                            }
                        }
                    }
                    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                        OutlinedTextField(
                            chatDraft,
                            { chatDraft = it.take(500) },
                            Modifier.weight(1f),
                            singleLine = true,
                            label = { Text("Message") },
                            keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences, imeAction = ImeAction.Send),
                        )
                        TextButton(enabled = chatDraft.isNotBlank() && !chatPosting, onClick = {
                            scope.launch {
                                chatPosting = true
                                val text = chatDraft.trim()
                                runCatching { chatRepo.sendLiveChat(channelId, text) }
                                    .onSuccess {
                                        chatDraft = ""
                                        chatNote = ""
                                    }.onFailure { chatNote = "Message was not sent." }
                                chatPosting = false
                            }
                        }) { Text("Send") }
                    }
                }
                if (chatNote.isNotBlank()) {
                    Text(chatNote, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                if (castMembers.isNotEmpty()) {
                    CastRow(castMembers, onSearchPerson)
                }
                DeviceSecurity.inspect().warning?.let {
                    Text(it, color = MaterialTheme.colorScheme.secondary, style = MaterialTheme.typography.bodySmall)
                }
                if (session != null) {
                    error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
                }
            }
        }
    }
    if (showCaptionMenu) {
        CaptionMenu(
            hasSubtitles = hasSubtitles,
            prefs = playbackPrefs,
            note = captionNote,
            onChange = { next ->
                playbackPrefs = next
                scope.launch { chatRepo.savePlaybackPreferences(next) }
            },
            onTitleAudio = {
                showCaptionMenu = false
                runCatching { TrackSelectionDialogBuilder(context, "Audio in this title", player, C.TRACK_TYPE_AUDIO).build().show() }
            },
            onDismiss = { showCaptionMenu = false },
        )
    }
    if (showSignIn) {
        AlertDialog(
            onDismissRequest = { showSignIn = false },
            title = { Text("Sign in to watch") },
            text = { Text("This is a paid title. Sign in or create an account to watch it. Free titles play without an account.") },
            confirmButton = { TextButton(onClick = { showSignIn = false; onSignIn() }) { Text("Sign in") } },
            dismissButton = { TextButton(onClick = { showSignIn = false }) { Text("Not now") } },
        )
    }
    val upNext = nextEpisode
    if (upNext != null && nextCountdown >= 0) {
        AlertDialog(
            onDismissRequest = { nextCountdown = -1 },
            title = { Text("Next episode in ${nextCountdown}s") },
            text = {
                val label =
                    if (upNext.seasonNumber != null && upNext.episodeNumber != null) {
                        "S${upNext.seasonNumber} E${upNext.episodeNumber} · ${upNext.title}"
                    } else {
                        upNext.title
                    }
                Text(label)
            },
            confirmButton = {
                TextButton(onClick = {
                    nextCountdown = -1
                    scope.launch {
                        session?.let { s -> runCatching { repo.end(s.sessionId) } }
                        onPlayNext(upNext.channelId, upNext.id)
                    }
                }) { Text("Play now") }
            },
            dismissButton = { TextButton(onClick = { nextCountdown = -1 }) { Text("Cancel") } },
        )
    }
    if (showTopUp) {
        AlertDialog(onDismissRequest = {
        }, title = {
            Text(
                "Not enough balance",
            )
        }, text = { Text("You don't have enough balance to keep watching. Top up your wallet to continue.") }, confirmButton = {
            TextButton(onClick = {
                scope.launch {
                    session?.let { s ->
                        runCatching { repo.end(s.sessionId) }
                    }
                    onTopUp()
                }
            }) { Text("Top up wallet") }
        })
    }
    if (reminderDialogOpen && contentAssetId != null) {
        // java.util dates so this works on every supported Android version (API 24+).
        fun at(days: Int, hour: Int): java.util.Date =
            java.util.Calendar.getInstance().apply {
                add(java.util.Calendar.DAY_OF_YEAR, days)
                set(java.util.Calendar.HOUR_OF_DAY, hour)
                set(java.util.Calendar.MINUTE, 0)
                set(java.util.Calendar.SECOND, 0)
                set(java.util.Calendar.MILLISECOND, 0)
            }.time
        val nowMs = System.currentTimeMillis()
        val tonight = at(0, 20)
        val today = java.util.Calendar.getInstance().get(java.util.Calendar.DAY_OF_WEEK)
        val daysToSaturday = ((java.util.Calendar.SATURDAY - today + 7) % 7).let { if (it == 0) 7 else it }
        val presets = buildList {
            add("In 1 hour" to java.util.Date(nowMs + 60 * 60_000L))
            if (tonight.time - nowMs > 30 * 60_000L) add("Tonight, 8 PM" to tonight)
            add("Tomorrow, 8 PM" to at(1, 20))
            add("Saturday, 10 AM" to at(daysToSaturday, 10))
        }
        val shownFormat = java.text.SimpleDateFormat("EEE d MMM, h:mm a", java.util.Locale.getDefault())
        val isoFormat =
            java.text.SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", java.util.Locale.US).apply {
                timeZone = java.util.TimeZone.getTimeZone("UTC")
            }
        AlertDialog(
            onDismissRequest = { reminderDialogOpen = false },
            title = { Text(if (reminderAt != null) "Change reminder" else "Remind me to watch") },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    reminderAt?.let { iso ->
                        val shown = runCatching { shownFormat.format(isoFormat.parse(iso)!!) }.getOrDefault(iso)
                        Text("Reminder set for $shown", style = MaterialTheme.typography.bodyMedium)
                    }
                    presets.forEach { (label, at) ->
                        TextButton(
                            enabled = !actionBusy,
                            onClick = {
                                actionBusy = true
                                scope.launch {
                                    runCatching {
                                        chatRepo.scheduleTitleReminder(contentAssetId, isoFormat.format(at), titleName.ifBlank { null })
                                    }.onSuccess { saved ->
                                        reminderAt = saved?.remindAt ?: isoFormat.format(at)
                                        inWatchlist = true
                                        actionNote = "Reminder set for " + shownFormat.format(at) + "."
                                        reminderDialogOpen = false
                                    }.onFailure { actionNote = "The reminder could not be set. Try again." }
                                    actionBusy = false
                                }
                            },
                        ) { Text(label) }
                    }
                }
            },
            confirmButton = {
                TextButton(onClick = { reminderDialogOpen = false }) { Text("Close") }
            },
            dismissButton = {
                if (reminderAt != null) {
                    TextButton(
                        enabled = !actionBusy,
                        onClick = {
                            actionBusy = true
                            scope.launch {
                                runCatching { chatRepo.cancelTitleReminder(contentAssetId) }
                                    .onSuccess {
                                        reminderAt = null
                                        actionNote = "Reminder cancelled."
                                        reminderDialogOpen = false
                                    }.onFailure { actionNote = "The reminder could not be cancelled. Try again." }
                                actionBusy = false
                            }
                        },
                    ) { Text("Cancel reminder") }
                }
            },
        )
    }
}

@Composable
private fun OverlayChip(
    icon: ImageVector,
    label: String,
    onClick: () -> Unit,
    active: Boolean = false,
) {
    Surface(
        onClick = onClick,
        shape = RoundedCornerShape(12.dp),
        color = if (active) Color(0xFF22D3EE) else Color.Black.copy(alpha = 0.5f),
        contentColor = if (active) Color(0xFF020617) else Color.White,
        border = BorderStroke(1.dp, Color.White.copy(alpha = 0.2f)),
    ) {
        Row(
            Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Icon(icon, contentDescription = null, modifier = Modifier.size(16.dp))
            Text(label, style = MaterialTheme.typography.labelMedium)
        }
    }
}

private fun formatClock(ms: Long): String {
    val totalSeconds = (ms / 1000L).coerceAtLeast(0L)
    val hours = totalSeconds / 3600
    val minutes = (totalSeconds % 3600) / 60
    val seconds = totalSeconds % 60
    return if (hours > 0) {
        String.format(Locale.US, "%d:%02d:%02d", hours, minutes, seconds)
    } else {
        String.format(Locale.US, "%d:%02d", minutes, seconds)
    }
}

private fun formatMoney(
    minor: Long,
    currency: String,
): String {
    val fractionDigits =
        runCatching { Currency.getInstance(currency).defaultFractionDigits }
            .getOrDefault(2)
            .coerceAtLeast(0)
    val rawAmount = BigDecimal.valueOf(minor)
    val shiftedAmount = rawAmount.movePointLeft(fractionDigits)
    val formattedAmount = shiftedAmount.setScale(fractionDigits, RoundingMode.DOWN)
    return currency + " " + formattedAmount.toPlainString()
}

/** Per-minute price, keeping up to 8 decimals beyond the currency's own decimals. */
private fun formatRate(
    minor: Double,
    currency: String,
): String {
    val fractionDigits =
        runCatching { Currency.getInstance(currency).defaultFractionDigits }
            .getOrDefault(2)
            .coerceAtLeast(0)
    val amount =
        BigDecimal
            .valueOf(minor)
            .movePointLeft(fractionDigits)
            .setScale(fractionDigits + 8, RoundingMode.HALF_UP)
            .stripTrailingZeros()
    val shown = if (amount.scale() < fractionDigits) amount.setScale(fractionDigits) else amount
    return currency + " " + shown.toPlainString()
}

private fun reportedPlaybackState(player: ExoPlayer): String =
    when {
        player.isPlaying -> "playing"
        player.playbackState == Player.STATE_BUFFERING -> "buffering"
        player.playbackState == Player.STATE_ENDED -> "ended"
        player.playbackState == Player.STATE_IDLE -> "idle"
        else -> "paused"
    }


/** The real people tagged in this title. Tapping one searches their other titles. */
@Composable
private fun CastRow(
    members: List<com.bqsqwad.tv.data.catalog.CastMember>,
    onSearchPerson: ((String) -> Unit)?,
) {
    Column(Modifier.fillMaxWidth().padding(top = 12.dp)) {
        Text("Cast", style = MaterialTheme.typography.titleMedium)
        Row(
            Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(top = 8.dp),
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            members.forEach { member ->
                Column(
                    Modifier
                        .width(76.dp)
                        .clickable(enabled = onSearchPerson != null) { onSearchPerson?.invoke(member.actorName) },
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    Box(
                        Modifier
                            .size(64.dp)
                            .clip(CircleShape)
                            .background(MaterialTheme.colorScheme.surfaceVariant),
                        contentAlignment = Alignment.Center,
                    ) {
                        if (!member.photoUrl.isNullOrBlank()) {
                            coil.compose.AsyncImage(
                                model = member.photoUrl,
                                contentDescription = member.actorName,
                                contentScale = androidx.compose.ui.layout.ContentScale.Crop,
                                modifier = Modifier.fillMaxSize(),
                            )
                        } else {
                            Text(
                                member.actorName.take(1).uppercase(),
                                style = MaterialTheme.typography.titleMedium,
                                color = MaterialTheme.colorScheme.primary,
                            )
                        }
                    }
                    Text(
                        member.actorName,
                        style = MaterialTheme.typography.labelMedium,
                        maxLines = 2,
                        textAlign = androidx.compose.ui.text.style.TextAlign.Center,
                        modifier = Modifier.padding(top = 4.dp),
                    )
                    if (member.characterName.isNotBlank()) {
                        Text(
                            member.characterName,
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            maxLines = 2,
                            textAlign = androidx.compose.ui.text.style.TextAlign.Center,
                        )
                    }
                }
            }
        }
    }
}


/** Captions (as uploaded or translated), caption size and preferred audio, synced with the website. */
@Composable
private fun CaptionMenu(
    hasSubtitles: Boolean,
    prefs: com.bqsqwad.tv.data.catalog.PlaybackPreferences,
    note: String,
    onChange: (com.bqsqwad.tv.data.catalog.PlaybackPreferences) -> Unit,
    onTitleAudio: () -> Unit,
    onDismiss: () -> Unit,
) {
    val languages = com.bqsqwad.tv.data.catalog.CaptionLanguages.all
    var audioOpen by remember { mutableStateOf(false) }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(if (audioOpen) "Preferred audio" else "Subtitles & audio") },
        text = {
            androidx.compose.foundation.lazy.LazyColumn(Modifier.heightIn(max = 420.dp)) {
                if (audioOpen) {
                    item {
                        Text(
                            "Used whenever a title has this language. Saved to your account for the app and website.",
                            style = MaterialTheme.typography.bodySmall,
                        )
                    }
                    item {
                        CaptionChoice("Original audio", prefs.audioLanguage == "original") {
                            onChange(prefs.copy(audioLanguage = "original"))
                        }
                    }
                    items(languages.size) { index ->
                        val (code, name) = languages[index]
                        CaptionChoice(name, prefs.audioLanguage == code) { onChange(prefs.copy(audioLanguage = code)) }
                    }
                    return@LazyColumn
                }
                if (!hasSubtitles) {
                    item {
                        Text(
                            "This title has no captions yet. Your choice is kept for titles that do.",
                            style = MaterialTheme.typography.bodySmall,
                        )
                    }
                }
                if (note.isNotBlank()) {
                    item { Text(note, color = MaterialTheme.colorScheme.primary, style = MaterialTheme.typography.bodySmall) }
                }
                item {
                    CaptionChoice("Off", !prefs.subtitlesEnabled) { onChange(prefs.copy(subtitlesEnabled = false)) }
                }
                item {
                    CaptionChoice("On (as uploaded)", prefs.subtitlesEnabled && prefs.subtitleLanguage == "original") {
                        onChange(prefs.copy(subtitlesEnabled = true, subtitleLanguage = "original"))
                    }
                }
                item {
                    Text(
                        "Caption size",
                        fontWeight = androidx.compose.ui.text.font.FontWeight.Bold,
                        modifier = Modifier.padding(top = 10.dp, bottom = 4.dp),
                    )
                    Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        listOf("small" to "Small", "medium" to "Medium", "large" to "Large").forEach { (value, label) ->
                            FilterChip(
                                selected = prefs.captionSize == value,
                                onClick = { onChange(prefs.copy(captionSize = value)) },
                                label = { Text(label) },
                            )
                        }
                    }
                }
                item {
                    Row(horizontalArrangement = Arrangement.spacedBy(6.dp), modifier = Modifier.padding(top = 6.dp)) {
                        TextButton(onClick = { audioOpen = true }) {
                            Text(
                                "Audio: " +
                                    if (prefs.audioLanguage == "original") {
                                        "Original"
                                    } else {
                                        com.bqsqwad.tv.data.catalog.CaptionLanguages.nameOf(prefs.audioLanguage)
                                    },
                            )
                        }
                        TextButton(onClick = onTitleAudio) { Text("Tracks in this title") }
                    }
                }
                item {
                    Text(
                        "Translate automatically",
                        fontWeight = androidx.compose.ui.text.font.FontWeight.Bold,
                        modifier = Modifier.padding(top = 10.dp, bottom = 4.dp),
                    )
                }
                items(languages.size) { index ->
                    val (code, name) = languages[index]
                    CaptionChoice(name, prefs.subtitlesEnabled && prefs.subtitleLanguage == code) {
                        onChange(prefs.copy(subtitlesEnabled = true, subtitleLanguage = code))
                    }
                }
            }
        },
        confirmButton = {
            TextButton(onClick = { if (audioOpen) audioOpen = false else onDismiss() }) {
                Text(if (audioOpen) "Back" else "Done")
            }
        },
    )
}

@Composable
private fun CaptionChoice(
    label: String,
    selected: Boolean,
    onClick: () -> Unit,
) {
    Row(
        Modifier.fillMaxWidth().clickable(onClick = onClick).padding(vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        RadioButton(selected = selected, onClick = onClick)
        Text(label)
    }
}
