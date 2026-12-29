package com.bqsqwad.tv.ui.party

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.content.pm.ActivityInfo
import android.content.res.Configuration
import android.view.TextureView
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.Chat
import androidx.compose.material.icons.automirrored.filled.QueueMusic
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.material.icons.filled.AccountBalanceWallet
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Bookmark
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.Forward10
import androidx.compose.material.icons.filled.Fullscreen
import androidx.compose.material.icons.filled.FullscreenExit
import androidx.compose.material.icons.filled.Groups
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material.icons.filled.Mic
import androidx.compose.material.icons.filled.Pause
import androidx.compose.material.icons.filled.PersonAdd
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.filled.Replay10
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.outlined.BookmarkBorder
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Slider
import androidx.compose.material3.SliderDefaults
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.Player
import androidx.media3.exoplayer.ExoPlayer
import coil.compose.AsyncImage
import com.bqsqwad.tv.data.catalog.CatalogRepository
import com.bqsqwad.tv.data.party.PartyChatMessage
import com.bqsqwad.tv.data.party.PartyException
import com.bqsqwad.tv.data.party.PartyState
import com.bqsqwad.tv.data.party.SearchTitle
import com.bqsqwad.tv.data.party.WatchPartyRepository
import com.bqsqwad.tv.data.session.PlaybackStartException
import com.bqsqwad.tv.data.session.SessionRepository
import com.bqsqwad.tv.data.session.SessionSnapshot
import com.bqsqwad.tv.data.session.SponsorEndedException
import com.bqsqwad.tv.domain.live.StreamFormat
import com.bqsqwad.tv.domain.live.StreamKind
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlin.math.abs

private const val PARTY_POLL_MS = 5_000L
private const val HEARTBEAT_MS = 30_000L
private const val PRESENCE_MS = 40_000L

/**
 * The watch party room in the app, matching the website: everyone streams on their own wallet
 * (or a payer's), the host or allowed people play, pause and skip for the room, chat, Up next,
 * Watch later and paying for others. Who pays switches by itself, with no restart.
 */
@Composable
fun WatchPartyScreen(
    partyId: String,
    onExit: () -> Unit,
    onTopUp: () -> Unit,
    onSignIn: () -> Unit,
) {
    val context = LocalContext.current
    val activity = context as? Activity
    val scope = rememberCoroutineScope()
    val partyRepo = remember { WatchPartyRepository() }
    val sessionRepo = remember { SessionRepository() }
    val catalogRepo = remember(context) { CatalogRepository(context) }
    val uid = partyRepo.currentUid

    var party by remember { mutableStateOf<PartyState?>(null) }
    var loadError by remember { mutableStateOf<String?>(null) }
    var session by remember { mutableStateOf<SessionSnapshot?>(null) }
    var streamTitleKey by remember { mutableStateOf("") }
    var streamNote by remember { mutableStateOf("") }
    var needsTopUp by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var switching by remember { mutableStateOf(false) }
    var heartbeatSeq by remember { mutableLongStateOf(0L) }
    var lastAppliedSync by remember { mutableStateOf("") }
    var lastOwnSyncAt by remember { mutableLongStateOf(0L) }
    var playing by remember { mutableStateOf(false) }
    var tab by remember { mutableIntStateOf(0) }
    var note by remember { mutableStateOf("") }
    var confirmPayFor by remember { mutableStateOf<List<String>?>(null) }
    val savedLater = remember { mutableStateMapOf<String, Boolean>() }

    val player =
        remember {
            ExoPlayer.Builder(context).build().apply { playWhenReady = false }
        }
    DisposableEffect(player) {
        val listener =
            object : Player.Listener {
                override fun onIsPlayingChanged(isPlaying: Boolean) {
                    playing = isPlaying
                }
            }
        player.addListener(listener)
        onDispose {
            player.removeListener(listener)
            player.release()
        }
    }
    // Protected video: no screenshots or screen recording, like the main player.
    DisposableEffect(activity) {
        activity?.window?.addFlags(android.view.WindowManager.LayoutParams.FLAG_SECURE)
        onDispose { activity?.window?.clearFlags(android.view.WindowManager.LayoutParams.FLAG_SECURE) }
    }

    fun play(
        url: String,
        atMs: Long,
        autoPlay: Boolean,
    ) {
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
                .build(),
            atMs.coerceAtLeast(0L),
        )
        player.prepare()
        player.playWhenReady = autoPlay
    }

    fun payerName(payerUid: String?): String =
        party
            ?.sponsors
            ?.values
            ?.firstOrNull { it.payerUid == payerUid }
            ?.payerName ?: "Someone"

    /** Starts this viewer's own stream. With [resume], it carries on from the same moment. */
    suspend fun startStream(
        payOwn: Boolean = false,
        resume: Boolean = false,
    ) {
        val room = party ?: return
        if (room.channelId.isBlank()) return
        val atMs = if (resume) player.currentPosition else (room.currentTime * 1000).toLong()
        val autoPlay = if (resume) player.playWhenReady else room.playbackState == "playing"
        busy = true
        needsTopUp = false
        try {
            val started = sessionRepo.start(context, room.channelId, room.contentAssetId, room.id, payOwn)
            session = started
            heartbeatSeq = 0L
            streamTitleKey = room.titleKey
            play(started.playbackUrl, atMs, autoPlay)
            val free = started.ratePerMinuteMinor <= 0L
            val payer = started.payerUid ?: uid
            streamNote =
                when {
                    free -> "Free to watch. No charges will be applied."
                    payer != uid -> "${payerName(payer)} is paying for your viewing."
                    else -> "You pay for your own viewing at this title's normal rate."
                }
        } catch (error: PlaybackStartException) {
            val empty = error.code in setOf("INSUFFICIENT_FUNDS", "LOW_BALANCE", "WALLET_EMPTY", "INSUFFICIENT_AVAILABLE_BALANCE")
            if (resume) {
                session = null
                player.stop()
            }
            needsTopUp = empty
            streamNote =
                if (resume && empty) {
                    "Nobody is paying for you now and your wallet is empty. Top up to keep watching."
                } else {
                    error.message ?: "The stream could not be started."
                }
            if (error.code == "SIGN_IN_REQUIRED") onSignIn()
        } catch (error: Exception) {
            if (error is kotlin.coroutines.cancellation.CancellationException) throw error
            streamNote = "The stream could not be started. Try again."
        } finally {
            busy = false
        }
    }

    /** Ends the current stream and starts one billed to the right wallet, at the same moment. */
    suspend fun switchPayer(
        payOwn: Boolean,
        message: String,
    ) {
        val current = session ?: return
        if (switching) return
        switching = true
        streamNote = message
        try {
            runCatching { sessionRepo.end(current.sessionId) }
            session = null
            startStream(payOwn = payOwn, resume = true)
        } finally {
            switching = false
        }
    }

    // Load the room and join it.
    LaunchedEffect(partyId) {
        runCatching { partyRepo.load(partyId) }
            .onSuccess {
                party = it
                lastAppliedSync = it.syncedAt
            }.onFailure { loadError = it.message ?: "This watch party could not be opened." }
        if (uid.isBlank()) return@LaunchedEffect
        runCatching { partyRepo.join(partyId) }.onFailure { error ->
            loadError = (error as? PartyException)?.message ?: "Could not join the watch party."
        }
    }

    // Follow the room: playback, who pays, and the next movie.
    LaunchedEffect(partyId, uid) {
        var lastPresence = System.currentTimeMillis()
        while (isActive) {
            delay(PARTY_POLL_MS)
            val fresh = runCatching { partyRepo.load(partyId) }.getOrNull() ?: continue
            party = fresh
            if (fresh.syncedAt != lastAppliedSync && System.currentTimeMillis() - lastOwnSyncAt > 4_000) {
                lastAppliedSync = fresh.syncedAt
                if (session != null) {
                    if (fresh.playbackState == "playing" && !player.playWhenReady) player.play()
                    if (fresh.playbackState == "paused" && player.playWhenReady) player.pause()
                    val targetMs = (fresh.currentTime * 1000).toLong()
                    if (abs(player.currentPosition - targetMs) > 3_000) player.seekTo(targetMs)
                }
            }
            val active = session
            if (active != null && !switching) {
                if (streamTitleKey.isNotBlank() && fresh.titleKey != streamTitleKey) {
                    // The host played the next movie: start it from the top.
                    runCatching { sessionRepo.end(active.sessionId) }
                    session = null
                    player.stop()
                    streamNote = "Now playing ${fresh.title}. Starting your stream…"
                    startStream()
                } else {
                    val expected = fresh.payerFor(uid)
                    val currentPayer = active.payerUid ?: uid
                    if (currentPayer != expected) {
                        val msg =
                            if (expected == uid) {
                                "Switching to your own wallet."
                            } else {
                                "${fresh.sponsors[uid]?.payerName ?: "Someone"} is paying for you now."
                            }
                        switchPayer(false, msg)
                    }
                }
            }
            // The server records presence about once a minute, so it is only sent that often.
            if (uid.isNotBlank() && System.currentTimeMillis() - lastPresence > PRESENCE_MS) {
                lastPresence = System.currentTimeMillis()
                runCatching { partyRepo.presence(partyId) }
            }
        }
    }

    // Keep this viewer's own stream alive; the server bills from these.
    LaunchedEffect(session?.sessionId) {
        val active = session ?: return@LaunchedEffect
        // Numbered from 1 for each new stream, and only moved on once the server accepts it.
        heartbeatSeq = 0L
        var first = true
        while (isActive) {
            delay(
                if (first) com.bqsqwad.tv.domain.session.HeartbeatPolicy.FIRST_BEAT_MILLIS else HEARTBEAT_MS,
            )
            first = false
            if (session?.sessionId != active.sessionId) return@LaunchedEffect
            try {
                val updated =
                    sessionRepo.heartbeat(
                        active.sessionId,
                        heartbeatSeq + 1,
                        if (player.isPlaying) "playing" else "paused",
                        player.currentPosition.coerceAtLeast(0L),
                    )
                heartbeatSeq += 1
                if (updated.switchToOwnWallet) {
                    // The payer ran out of balance: carry on, on this viewer's own wallet.
                    switchPayer(true, updated.message ?: "Switching to your own wallet.")
                    return@LaunchedEffect
                }
                if (!updated.active) {
                    player.pause()
                    session = null
                    needsTopUp = true
                    streamNote = updated.message ?: "Your stream stopped. Top up your wallet to keep watching."
                    return@LaunchedEffect
                }
                session = updated.copy(playbackUrl = active.playbackUrl, payerUid = updated.payerUid ?: active.payerUid)
            } catch (error: SponsorEndedException) {
                switchPayer(false, error.message ?: "Switching to your own wallet.")
                return@LaunchedEffect
            } catch (error: Exception) {
                if (error is kotlin.coroutines.cancellation.CancellationException) throw error
                // A missed beat is fine; the server's lease lasts longer than one interval.
            }
        }
    }

    // Settle the stream when the viewer leaves the room.
    DisposableEffect(Unit) {
        onDispose {
            val id = session?.sessionId
            if (id != null) {
                kotlinx.coroutines.CoroutineScope(kotlinx.coroutines.Dispatchers.IO).launch { runCatching { sessionRepo.end(id) } }
            }
        }
    }

    fun sendSync(
        playNow: Boolean,
        seconds: Double,
    ) {
        lastOwnSyncAt = System.currentTimeMillis()
        scope.launch {
            runCatching { partyRepo.sync(partyId, playNow, seconds) }
                .onFailure { note = it.message ?: "Only people the host allows can play, pause or skip." }
        }
    }

    // People blocked in this room are hidden at once; the server keeps them hidden after that.
    val hiddenSenders = remember { mutableStateMapOf<String, Boolean>().let { HiddenSenders(it) } }

    fun act(block: suspend () -> Unit) {
        scope.launch {
            note = ""
            try {
                block()
                party = runCatching { partyRepo.load(partyId) }.getOrNull() ?: party
            } catch (error: Exception) {
                if (error is kotlin.coroutines.cancellation.CancellationException) throw error
                note = error.message ?: "That did not work. Try again."
            }
        }
    }

    fun watchLater(
        id: String,
        title: String,
    ) {
        scope.launch {
            runCatching { catalogRepo.setInWatchlist(id, title, true) }
                .onSuccess { savedLater[id] = true }
                .onFailure { note = "Could not save to Watch later. Try again." }
        }
    }

    // The room turns with the phone, like a TV: sideways fills the screen with the movie and the
    // faces around it, upright shows the chat and the rest of the room under the movie.
    val configuration = LocalConfiguration.current
    val landscape = configuration.orientation == Configuration.ORIENTATION_LANDSCAPE
    var lockedLandscape by remember { mutableStateOf(false) }
    DisposableEffect(activity) {
        activity?.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_FULL_SENSOR
        onDispose {
            activity?.let { a ->
                a.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
                WindowCompat.getInsetsController(a.window, a.window.decorView).show(WindowInsetsCompat.Type.systemBars())
            }
        }
    }
    LaunchedEffect(landscape) {
        activity?.let { a ->
            val ctl = WindowCompat.getInsetsController(a.window, a.window.decorView)
            if (landscape) {
                ctl.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
                ctl.hide(WindowInsetsCompat.Type.systemBars())
            } else {
                ctl.show(WindowInsetsCompat.Type.systemBars())
            }
        }
    }

    fun toggleFullscreen() {
        val a = activity ?: return
        if (landscape) {
            // Stand the screen up, then let it turn freely again.
            lockedLandscape = false
            a.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_SENSOR_PORTRAIT
            scope.launch {
                delay(2_500L)
                if (!lockedLandscape) a.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_FULL_SENSOR
            }
        } else {
            lockedLandscape = true
            a.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
        }
    }

    fun shareRoom(room: PartyState) {
        val link = "https://tv.bqsqwad.com/watch-party/${room.id}?code=${room.roomCode}"
        context.startActivity(
            Intent.createChooser(
                Intent(Intent.ACTION_SEND)
                    .setType("text/plain")
                    .putExtra(Intent.EXTRA_TEXT, "Watch ${room.title} with me on BQ SQWAD TV. Room code ${room.roomCode}: $link"),
                "Invite to watch party",
            ),
        )
    }

    // Where the movie is, for the progress bar.
    var posMs by remember { mutableLongStateOf(0L) }
    var durMs by remember { mutableLongStateOf(0L) }
    LaunchedEffect(session?.sessionId) {
        while (isActive) {
            posMs = player.currentPosition.coerceAtLeast(0L)
            durMs = player.duration.takeIf { it > 0 } ?: 0L
            delay(500L)
        }
    }
    var controlsVisible by remember { mutableStateOf(true) }
    var touchedAt by remember { mutableLongStateOf(0L) }
    LaunchedEffect(controlsVisible, touchedAt, playing) {
        if (controlsVisible && playing) {
            delay(4_000L)
            controlsVisible = false
        }
    }
    var chatOpen by remember { mutableStateOf(false) }
    var seenChat by remember { mutableIntStateOf(0) }

    // Voice notes.
    val recorder = remember { VoiceNoteRecorder(context) }
    val voicePlayer = remember(partyId) { VoiceNotePlayer(context, partyRepo, partyId) }
    DisposableEffect(Unit) {
        onDispose {
            recorder.release()
            voicePlayer.stop()
        }
    }

    fun sendVoice() {
        val recorded = recorder.stop(keep = true)
        if (recorded == null) {
            note = "That voice note was too short. Tap the microphone and speak, then tap send."
            return
        }
        act { partyRepo.voiceNote(partyId, recorded.first, recorded.second) }
    }
    recorder.onLimitReached = { sendVoice() }
    val micPermission =
        rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { ok ->
            if (!ok) {
                note = "Allow microphone access to send voice notes."
            } else if (!recorder.start()) {
                note = "Could not start recording. Try again."
            }
        }

    fun startVoice() {
        voicePlayer.stop()
        if (hasPermission(context, Manifest.permission.RECORD_AUDIO)) {
            if (!recorder.start()) note = "Could not start recording. Try again."
        } else {
            micPermission.launch(Manifest.permission.RECORD_AUDIO)
        }
    }

    val room = party
    if (room == null) {
        Box(
            Modifier.fillMaxSize().background(PartyNight).windowInsetsPadding(WindowInsets.safeDrawing),
            contentAlignment = Alignment.Center,
        ) {
            Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(12.dp)) {
                if (loadError == null) CircularProgressIndicator(color = PartyGold)
                Text(loadError ?: "Opening the watch party…", color = Color.White)
                if (loadError != null) TextButton(onClick = onExit) { Text("Go back", color = PartyGold) }
            }
        }
        return
    }
    val call = rememberPartyCall(partyId, room, uid, partyRepo)
    val canControl = room.canControl(uid)
    val isHost = room.hostUid == uid
    val faces = callFaces(room, uid, call)
    val chatCount = room.chat.size
    if ((!landscape && tab == 0) || (landscape && chatOpen)) seenChat = chatCount
    val unread = (chatCount - seenChat).coerceAtLeast(0)

    fun seekBy(deltaMs: Long) {
        val target = (player.currentPosition + deltaMs).coerceAtLeast(0L)
        player.seekTo(target)
        sendSync(player.playWhenReady, target / 1000.0)
    }

    fun togglePlay() {
        val playNow = !player.playWhenReady
        if (playNow) player.play() else player.pause()
        sendSync(playNow, player.currentPosition / 1000.0)
    }

    @Composable
    fun Movie(modifier: Modifier) {
        Box(
            modifier
                .background(Color.Black)
                .pointerInput(session != null, canControl) {
                    detectTapGestures(
                        onTap = {
                            touchedAt = System.currentTimeMillis()
                            controlsVisible = !controlsVisible
                        },
                        onDoubleTap = { offset ->
                            if (session != null && canControl) seekBy(if (offset.x < size.width / 2) -10_000L else 10_000L)
                        },
                    )
                },
            contentAlignment = Alignment.Center,
        ) {
            if (session != null) {
                AndroidView(
                    factory = { TextureView(it) },
                    modifier = Modifier.fillMaxSize(),
                    update = { player.setVideoTextureView(it) },
                )
            } else {
                StartCard(
                    room = room,
                    signedIn = uid.isNotBlank(),
                    busy = busy,
                    onStart = { scope.launch { startStream() } },
                    onSignIn = onSignIn,
                )
            }
            if (session != null) {
                MovieControls(
                    visible = controlsVisible,
                    playing = playing,
                    canControl = canControl,
                    posMs = posMs,
                    durMs = durMs,
                    landscape = landscape,
                    title = room.title,
                    onBack = onExit,
                    onTogglePlay = {
                        touchedAt = System.currentTimeMillis()
                        togglePlay()
                    },
                    onSeekBy = {
                        touchedAt = System.currentTimeMillis()
                        seekBy(it)
                    },
                    onSeekTo = { target ->
                        touchedAt = System.currentTimeMillis()
                        player.seekTo(target)
                        posMs = target
                        sendSync(player.playWhenReady, target / 1000.0)
                    },
                    onFullscreen = { toggleFullscreen() },
                    extra = {
                        if (landscape) {
                            CallButtons(call, room)
                            Box {
                                RoundButton(
                                    icon = Icons.AutoMirrored.Filled.Chat,
                                    label = "Chat",
                                    background = if (chatOpen) PartyGold else Color.White.copy(alpha = 0.16f),
                                    tint = if (chatOpen) Color(0xFF1A1300) else Color.White,
                                    onClick = { chatOpen = !chatOpen },
                                )
                                if (unread > 0 && !chatOpen) CountBadge(unread, Modifier.align(Alignment.TopEnd))
                            }
                        }
                    },
                )
            }
        }
    }

    val chatPanel: @Composable (Modifier) -> Unit = { modifier ->
        PartyChat(
            room = room,
            uid = uid,
            voicePlayer = voicePlayer,
            recorder = recorder,
            modifier = modifier,
            onSend = { text -> act { partyRepo.chat(partyId, text) } },
            onBlock = { m ->
                act {
                    hiddenSenders.add(m.senderUid)
                    note = partyRepo.blockChatSender(partyId, m.id)
                }
            },
            hiddenSenders = hiddenSenders,
            onStartVoice = { startVoice() },
            onSendVoice = { sendVoice() },
            onCancelVoice = { recorder.stop(keep = false) },
        )
    }

    if (landscape) {
        Row(Modifier.fillMaxSize().background(Color.Black)) {
            PartyStage(
                faces = faces,
                landscape = true,
                modifier = Modifier.weight(1f).fillMaxHeight(),
                face = { person, mod -> CallFace(call, person, isHost, mod) },
                movie = { mod -> Movie(mod) },
            )
            if (chatOpen) {
                Column(Modifier.width(320.dp).fillMaxHeight().background(PartyPanel)) {
                    Row(
                        Modifier.fillMaxWidth().padding(start = 14.dp, end = 4.dp, top = 6.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text("Room chat", color = Color.White, fontWeight = FontWeight.Bold, modifier = Modifier.weight(1f))
                        IconButton(
                            onClick = { chatOpen = false },
                        ) { Icon(Icons.Filled.Close, contentDescription = "Close chat", tint = Color.White) }
                    }
                    chatPanel(Modifier.weight(1f).fillMaxWidth())
                }
            }
        }
        if (call.note.isNotBlank() || note.isNotBlank()) {
            Box(Modifier.fillMaxSize(), contentAlignment = Alignment.BottomCenter) {
                Text(
                    call.note.ifBlank { note },
                    color = Color.White,
                    fontSize = 12.sp,
                    modifier =
                        Modifier
                            .padding(
                                12.dp,
                            ).background(Color(0xCC111827), RoundedCornerShape(10.dp))
                            .padding(horizontal = 12.dp, vertical = 6.dp),
                )
            }
        }
    } else {
        Column(Modifier.fillMaxSize().background(PartyNight).windowInsetsPadding(WindowInsets.safeDrawing)) {
            PartyHeader(
                room = room,
                onBack = onExit,
                onShare = { shareRoom(room) },
            )
            BoxWithConstraints(Modifier.fillMaxWidth()) {
                val bands = listOf(2, 3).count { it < faces.size }
                val stageHeight =
                    if (faces.isEmpty()) maxWidth * (9f / 16f) else maxWidth * 0.38f + (82.dp * bands) + 8.dp
                PartyStage(
                    faces = faces,
                    landscape = false,
                    modifier = Modifier.fillMaxWidth().height(stageHeight),
                    face = { person, mod -> CallFace(call, person, isHost, mod) },
                    movie = { mod -> Movie(mod) },
                )
            }
            // The call, right under the movie.
            Row(
                Modifier.fillMaxWidth().background(PartyPanel).padding(horizontal = 12.dp, vertical = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                CallButtons(call, room, Modifier.weight(1f))
                Text(
                    "Free · up to $CALL_MAX_PEOPLE",
                    color = Color(0xFF94A3B8),
                    fontSize = 11.sp,
                )
            }
            val notice = listOf(call.note, note, streamNote).firstOrNull { it.isNotBlank() }
            if (notice != null || needsTopUp) {
                Row(
                    Modifier.fillMaxWidth().background(Color(0xFF13213F)).padding(horizontal = 12.dp, vertical = 6.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        notice.orEmpty(),
                        color = if (notice == note && note.isNotBlank()) Color(0xFFFCA5A5) else Color(0xFFCBD5E1),
                        fontSize = 12.sp,
                        modifier = Modifier.weight(1f),
                    )
                    if (needsTopUp) {
                        PillButton(Icons.Filled.AccountBalanceWallet, "Top up", PartyGold, Color(0xFF1A1300), onClick = onTopUp)
                    }
                }
            }
            PartyTabs(
                selected = tab,
                labels = listOf("Chat", "People · ${room.participants.size}", "Up next · ${room.queue.size}"),
                icons = listOf(Icons.AutoMirrored.Filled.Chat, Icons.Filled.Groups, Icons.AutoMirrored.Filled.QueueMusic),
                badges = listOf(if (tab == 0) 0 else unread, 0, 0),
                onSelect = { tab = it },
            )
            Box(Modifier.weight(1f).fillMaxWidth()) {
                when (tab) {
                    0 -> chatPanel(Modifier.fillMaxSize())
                    1 ->
                        PartyPeople(
                            room = room,
                            uid = uid,
                            isHost = isHost,
                            onInvite = { shareRoom(room) },
                            onPayFor = { targets -> confirmPayFor = targets },
                            onStopPaying = { target -> act { partyRepo.sponsor(partyId, listOf(target), false) } },
                            onPayMyself = { act { partyRepo.sponsor(partyId, listOf(uid), false) } },
                            onAllowControl = { target, allow -> act { partyRepo.setControl(partyId, target, allow) } },
                            onRemove = { target -> act { partyRepo.kick(partyId, target) } },
                            onEnd = { act { partyRepo.end(partyId) } },
                        )
                    else ->
                        PartyUpNext(
                            room = room,
                            uid = uid,
                            canControl = canControl,
                            isHost = isHost,
                            saved = savedLater,
                            search = { q -> partyRepo.searchTitles(q) },
                            onAdd = { id -> act { partyRepo.queueAdd(partyId, id) } },
                            onPlay = { itemId -> act { partyRepo.queuePlay(partyId, itemId) } },
                            onRemove = { itemId -> act { partyRepo.queueRemove(partyId, itemId) } },
                            onWatchLater = { id, title -> watchLater(id, title) },
                        )
                }
            }
        }
    }

    confirmPayFor?.let { targets ->
        AlertDialog(
            onDismissRequest = { confirmPayFor = null },
            title = { Text("Pay for ${if (targets.size == 1) "this person" else "${targets.size} people"}?") },
            text = {
                Text(
                    "Their viewing is charged to your wallet at the normal rate until you stop, they choose to pay themselves, " +
                        "or the party ends. If your balance runs out, they switch to their own wallets automatically.",
                )
            },
            confirmButton = {
                Button(onClick = {
                    confirmPayFor = null
                    act { partyRepo.sponsor(partyId, targets, true) }
                }) { Text("Pay") }
            },
            dismissButton = { TextButton(onClick = { confirmPayFor = null }) { Text("Cancel") } },
        )
    }
}

private val Muted = Color(0xFF94A3B8)
private val Soft = Color(0xFFCBD5E1)
private val Card = Color(0xFF111E3A)

@Composable
private fun PartyHeader(
    room: PartyState,
    onBack: () -> Unit,
    onShare: () -> Unit,
) {
    Row(
        Modifier
            .fillMaxWidth()
            .background(Brush.horizontalGradient(listOf(Color(0xFF0B1730), Color(0xFF1B1540))))
            .padding(horizontal = 4.dp, vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back", tint = Color.White) }
        Column(Modifier.weight(1f)) {
            Text(
                room.title,
                color = Color.White,
                fontWeight = FontWeight.Bold,
                fontSize = 17.sp,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                if (room.status == "active") {
                    Box(Modifier.size(7.dp).clip(CircleShape).background(Color(0xFF22C55E)))
                }
                Text(
                    "Room ${room.roomCode} · Host ${room.hostName}",
                    color = Muted,
                    fontSize = 12.sp,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
        Row(
            Modifier.clip(RoundedCornerShape(50)).background(Color.White.copy(alpha = 0.1f)).padding(horizontal = 10.dp, vertical = 5.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            Icon(Icons.Filled.Groups, contentDescription = null, tint = PartyGold, modifier = Modifier.size(16.dp))
            Text("${room.participants.size}/${room.maxParticipants}", color = Color.White, fontSize = 12.sp, fontWeight = FontWeight.Bold)
        }
        IconButton(onClick = onShare) { Icon(Icons.Filled.PersonAdd, contentDescription = "Invite friends", tint = PartyGold) }
    }
}

@Composable
private fun StartCard(
    room: PartyState,
    signedIn: Boolean,
    busy: Boolean,
    onStart: () -> Unit,
    onSignIn: () -> Unit,
) {
    Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
        if (!room.posterUrl.isNullOrBlank()) {
            AsyncImage(
                model = room.posterUrl,
                contentDescription = null,
                contentScale = ContentScale.Crop,
                modifier = Modifier.fillMaxSize(),
            )
        }
        Box(Modifier.fillMaxSize().background(Brush.verticalGradient(listOf(Color(0x99000000), Color(0xE6050B1A)))))
        Column(
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(10.dp),
            modifier = Modifier.padding(16.dp),
        ) {
            when {
                room.status == "ended" -> Text("This watch party has ended.", color = Color.White, fontWeight = FontWeight.Bold)
                !signedIn -> PillButton(Icons.Filled.PlayArrow, "Sign in to watch", PartyGold, Color(0xFF1A1300), onClick = onSignIn)
                else -> {
                    Box(
                        Modifier
                            .size(68.dp)
                            .clip(CircleShape)
                            .background(PartyGold)
                            .clickable(enabled = !busy, onClick = onStart),
                        contentAlignment = Alignment.Center,
                    ) {
                        if (busy) {
                            CircularProgressIndicator(color = Color(0xFF1A1300), strokeWidth = 3.dp, modifier = Modifier.size(30.dp))
                        } else {
                            Icon(
                                Icons.Filled.PlayArrow,
                                contentDescription = "Start watching",
                                tint = Color(0xFF1A1300),
                                modifier = Modifier.size(40.dp),
                            )
                        }
                    }
                    Text(if (busy) "Starting…" else "Start watching with the room", color = Color.White, fontWeight = FontWeight.Bold)
                    Text(
                        if (room.playbackState ==
                            "playing"
                        ) {
                            "The room is already watching — you'll join at the same moment."
                        } else {
                            "Turn your phone sideways for the full cinema view."
                        },
                        color = Soft,
                        fontSize = 12.sp,
                        textAlign = TextAlign.Center,
                    )
                }
            }
        }
    }
}

@Composable
private fun MovieControls(
    visible: Boolean,
    playing: Boolean,
    canControl: Boolean,
    posMs: Long,
    durMs: Long,
    landscape: Boolean,
    title: String,
    onBack: () -> Unit,
    onTogglePlay: () -> Unit,
    onSeekBy: (Long) -> Unit,
    onSeekTo: (Long) -> Unit,
    onFullscreen: () -> Unit,
    extra: @Composable RowScope.() -> Unit,
) {
    var dragging by remember { mutableStateOf<Float?>(null) }
    AnimatedVisibility(visible = visible, enter = fadeIn(), exit = fadeOut(), modifier = Modifier.fillMaxSize()) {
        Box(Modifier.fillMaxSize().background(Brush.verticalGradient(listOf(Color(0x99000000), Color.Transparent, Color(0xB3000000))))) {
            Row(
                Modifier.align(Alignment.TopStart).fillMaxWidth().padding(6.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                if (landscape) {
                    IconButton(
                        onClick = onBack,
                    ) { Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back", tint = Color.White) }
                    Text(
                        title,
                        color = Color.White,
                        fontWeight = FontWeight.Bold,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f),
                    )
                } else {
                    Spacer(Modifier.weight(1f))
                }
                extra()
                RoundButton(
                    icon = if (landscape) Icons.Filled.FullscreenExit else Icons.Filled.Fullscreen,
                    label = if (landscape) "Exit full screen" else "Full screen",
                    background = Color.White.copy(alpha = 0.16f),
                    tint = Color.White,
                    size = if (landscape) 46.dp else 38.dp,
                    onClick = onFullscreen,
                )
            }
            Row(
                Modifier.align(Alignment.Center),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(if (landscape) 36.dp else 22.dp),
            ) {
                RoundButton(
                    Icons.Filled.Replay10,
                    "Back 10 seconds",
                    Color.White.copy(alpha = 0.14f),
                    Color.White,
                    size = 44.dp,
                    enabled = canControl,
                ) {
                    onSeekBy(-10_000L)
                }
                RoundButton(
                    icon = if (playing) Icons.Filled.Pause else Icons.Filled.PlayArrow,
                    label = if (playing) "Pause" else "Play",
                    background = PartyGold,
                    tint = Color(0xFF1A1300),
                    size = if (landscape) 68.dp else 56.dp,
                    enabled = canControl,
                    onClick = onTogglePlay,
                )
                RoundButton(
                    Icons.Filled.Forward10,
                    "Forward 10 seconds",
                    Color.White.copy(alpha = 0.14f),
                    Color.White,
                    size = 44.dp,
                    enabled = canControl,
                ) {
                    onSeekBy(10_000L)
                }
            }
            Column(Modifier.align(Alignment.BottomCenter).fillMaxWidth().padding(horizontal = 12.dp, vertical = 2.dp)) {
                if (!canControl) {
                    Row(
                        Modifier.clip(RoundedCornerShape(50)).background(Color(0x99000000)).padding(horizontal = 10.dp, vertical = 3.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        Icon(Icons.Filled.Lock, contentDescription = null, tint = Soft, modifier = Modifier.size(12.dp))
                        Text("The host controls playback", color = Soft, fontSize = 11.sp)
                    }
                }
                Row(verticalAlignment = Alignment.CenterVertically) {
                    val shown = dragging?.let { (it * durMs).toLong() } ?: posMs
                    Text(formatClock(shown), color = Color.White, fontSize = 11.sp)
                    Slider(
                        value = dragging ?: if (durMs > 0) (posMs.toFloat() / durMs).coerceIn(0f, 1f) else 0f,
                        onValueChange = { if (canControl && durMs > 0) dragging = it },
                        onValueChangeFinished = {
                            dragging?.let { onSeekTo((it * durMs).toLong()) }
                            dragging = null
                        },
                        enabled = canControl && durMs > 0,
                        colors =
                            SliderDefaults.colors(
                                thumbColor = PartyGold,
                                activeTrackColor = PartyGold,
                                inactiveTrackColor = Color.White.copy(alpha = 0.3f),
                                disabledThumbColor = Color.White.copy(alpha = 0.7f),
                                disabledActiveTrackColor = Color.White.copy(alpha = 0.7f),
                                disabledInactiveTrackColor = Color.White.copy(alpha = 0.25f),
                            ),
                        modifier = Modifier.weight(1f).padding(horizontal = 8.dp).height(28.dp),
                    )
                    Text(if (durMs > 0) formatClock(durMs) else "--:--", color = Color.White, fontSize = 11.sp)
                }
            }
        }
    }
}

@Composable
private fun CountBadge(
    count: Int,
    modifier: Modifier = Modifier,
) {
    Box(
        modifier.size(18.dp).clip(CircleShape).background(Color(0xFFE11D48)),
        contentAlignment = Alignment.Center,
    ) {
        Text(if (count > 9) "9+" else "$count", color = Color.White, fontSize = 9.sp, fontWeight = FontWeight.Bold)
    }
}

@Composable
private fun PartyTabs(
    selected: Int,
    labels: List<String>,
    icons: List<ImageVector>,
    badges: List<Int>,
    onSelect: (Int) -> Unit,
) {
    Row(
        Modifier.fillMaxWidth().background(PartyNight).padding(horizontal = 10.dp, vertical = 8.dp),
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        labels.forEachIndexed { index, label ->
            val on = index == selected
            Box(Modifier.weight(1f)) {
                Row(
                    Modifier
                        .fillMaxWidth()
                        .height(40.dp)
                        .clip(RoundedCornerShape(12.dp))
                        .background(if (on) PartyGold else Card)
                        .clickable { onSelect(index) }
                        .padding(horizontal = 6.dp),
                    horizontalArrangement = Arrangement.Center,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Icon(
                        icons[index],
                        contentDescription = null,
                        tint = if (on) Color(0xFF1A1300) else Soft,
                        modifier = Modifier.size(16.dp),
                    )
                    Spacer(Modifier.width(5.dp))
                    Text(
                        label,
                        color = if (on) Color(0xFF1A1300) else Soft,
                        fontWeight = FontWeight.Bold,
                        fontSize = 12.sp,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                if (badges[index] > 0) CountBadge(badges[index], Modifier.align(Alignment.TopEnd))
            }
        }
    }
}

private val QUICK_REACTIONS = listOf("😂", "🔥", "❤️", "😮", "👏", "😭", "🍿")

@Composable
private fun PartyChat(
    room: PartyState,
    uid: String,
    voicePlayer: VoiceNotePlayer,
    recorder: VoiceNoteRecorder,
    modifier: Modifier,
    onSend: (String) -> Unit,
    onBlock: (PartyChatMessage) -> Unit,
    hiddenSenders: HiddenSenders,
    onStartVoice: () -> Unit,
    onSendVoice: () -> Unit,
    onCancelVoice: () -> Unit,
) {
    val scope = rememberCoroutineScope()
    var draft by remember { mutableStateOf("") }
    var blockTarget by remember { mutableStateOf<PartyChatMessage?>(null) }
    val messages = room.chat.distinctBy { it.id }.filterNot { hiddenSenders.contains(it.senderUid) }
    blockTarget?.let { target ->
        AlertDialog(
            onDismissRequest = { blockTarget = null },
            title = { Text("Block ${target.senderName}?") },
            text = {
                Text(
                    "You won't see their chat messages, comments or voice notes on the app or the website. " +
                        "You can unblock them in Settings on the website.",
                )
            },
            confirmButton = {
                TextButton(onClick = {
                    blockTarget = null
                    onBlock(target)
                }) { Text("Block") }
            },
            dismissButton = { TextButton(onClick = { blockTarget = null }) { Text("Cancel") } },
        )
    }
    LaunchedEffect(voicePlayer.playingId) {
        while (voicePlayer.playingId != null) {
            voicePlayer.tick()
            delay(200L)
        }
    }
    Column(modifier.background(PartyNight)) {
        if (messages.isEmpty()) {
            Column(
                Modifier.weight(1f).fillMaxWidth().padding(24.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.Center,
            ) {
                Icon(Icons.AutoMirrored.Filled.Chat, contentDescription = null, tint = PartyGold, modifier = Modifier.size(36.dp))
                Spacer(Modifier.height(8.dp))
                Text("Say hi to the room 👋", color = Color.White, fontWeight = FontWeight.Bold)
                Text("Send a message, a reaction or a voice note.", color = Muted, fontSize = 12.sp, textAlign = TextAlign.Center)
            }
        } else {
            LazyColumn(
                Modifier.weight(1f).fillMaxWidth().padding(horizontal = 10.dp),
                reverseLayout = true,
                verticalArrangement = Arrangement.spacedBy(6.dp),
                contentPadding = PaddingValues(vertical = 8.dp),
            ) {
                items(messages.reversed(), key = { it.id }) { m ->
                    ChatBubble(
                        m = m,
                        mine = m.senderUid == uid,
                        voicePlayer = voicePlayer,
                        onPlay = { id -> scope.launch { voicePlayer.toggle(id) } },
                        onAskBlock = { blockTarget = m },
                    )
                }
            }
        }
        if (room.status == "active") {
            Row(
                Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(horizontal = 10.dp, vertical = 2.dp),
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                QUICK_REACTIONS.forEach { emoji ->
                    Box(
                        Modifier
                            .clip(
                                RoundedCornerShape(50),
                            ).background(Card)
                            .clickable { onSend(emoji) }
                            .padding(horizontal = 12.dp, vertical = 5.dp),
                    ) { Text(emoji, fontSize = 18.sp) }
                }
            }
            Row(
                Modifier.fillMaxWidth().padding(horizontal = 10.dp, vertical = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                if (recorder.recording) {
                    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
                    LaunchedEffect(Unit) {
                        while (isActive) {
                            now = System.currentTimeMillis()
                            delay(200L)
                        }
                    }
                    val elapsed = (now - recorder.startedAt).coerceIn(0L, VOICE_NOTE_MAX_MS)
                    Row(
                        Modifier
                            .weight(1f)
                            .height(48.dp)
                            .clip(RoundedCornerShape(24.dp))
                            .background(Color(0x33E11D48))
                            .border(1.dp, Color(0x99E11D48), RoundedCornerShape(24.dp))
                            .padding(horizontal = 14.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Box(Modifier.size(10.dp).clip(CircleShape).background(Color(0xFFE11D48)))
                        Text(
                            "Recording ${formatClock(elapsed)} / 1:00",
                            color = Color.White,
                            fontSize = 13.sp,
                            modifier = Modifier.weight(1f),
                        )
                        IconButton(
                            onClick = onCancelVoice,
                        ) { Icon(Icons.Filled.Delete, contentDescription = "Cancel voice note", tint = Soft) }
                    }
                    RoundButton(
                        Icons.AutoMirrored.Filled.Send,
                        "Send voice note",
                        PartyGold,
                        Color(0xFF1A1300),
                        size = 48.dp,
                        onClick = onSendVoice,
                    )
                } else {
                    OutlinedTextField(
                        value = draft,
                        onValueChange = { draft = it.take(500) },
                        placeholder = { Text("Message the room…", color = Muted) },
                        modifier = Modifier.weight(1f),
                        shape = RoundedCornerShape(24.dp),
                        maxLines = 4,
                        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Send),
                        keyboardActions =
                            KeyboardActions(onSend = {
                                if (draft.isNotBlank()) {
                                    onSend(draft.trim())
                                    draft = ""
                                }
                            }),
                        colors = darkFieldColors(),
                    )
                    if (draft.isBlank()) {
                        RoundButton(
                            Icons.Filled.Mic,
                            "Record a voice note",
                            PartyGold,
                            Color(0xFF1A1300),
                            size = 48.dp,
                            onClick = onStartVoice,
                        )
                    } else {
                        RoundButton(Icons.AutoMirrored.Filled.Send, "Send", PartyGold, Color(0xFF1A1300), size = 48.dp) {
                            onSend(draft.trim())
                            draft = ""
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun darkFieldColors() =
    OutlinedTextFieldDefaults.colors(
        focusedTextColor = Color.White,
        unfocusedTextColor = Color.White,
        focusedContainerColor = Card,
        unfocusedContainerColor = Card,
        focusedBorderColor = PartyGold,
        unfocusedBorderColor = Color.White.copy(alpha = 0.12f),
        cursorColor = PartyGold,
        focusedLeadingIconColor = PartyGold,
        unfocusedLeadingIconColor = Muted,
        focusedTrailingIconColor = Soft,
        unfocusedTrailingIconColor = Muted,
    )

@Composable
private fun ChatBubble(
    m: PartyChatMessage,
    mine: Boolean,
    voicePlayer: VoiceNotePlayer,
    onPlay: (String) -> Unit,
    onAskBlock: () -> Unit,
) {
    val emojiOnly = !m.isVoice && m.message.length <= 8 && m.message.none { it.isLetterOrDigit() }
    Row(
        Modifier.fillMaxWidth(),
        horizontalArrangement = if (mine) Arrangement.End else Arrangement.Start,
        verticalAlignment = Alignment.Bottom,
    ) {
        if (!mine) {
            Box(
                Modifier
                    .size(28.dp)
                    .clip(CircleShape)
                    .background(avatarColor(m.senderName))
                    .clickable(onClickLabel = "Block ${m.senderName}") { onAskBlock() },
                contentAlignment = Alignment.Center,
            ) {
                Text(m.senderName.take(1).uppercase(), color = Color.White, fontSize = 12.sp, fontWeight = FontWeight.Bold)
            }
            Spacer(Modifier.width(6.dp))
        }
        Column(
            Modifier
                .widthIn(max = 260.dp)
                .clip(
                    RoundedCornerShape(
                        topStart = 16.dp,
                        topEnd = 16.dp,
                        bottomStart = if (mine) 16.dp else 4.dp,
                        bottomEnd = if (mine) 4.dp else 16.dp,
                    ),
                ).background(
                    if (emojiOnly) {
                        Color.Transparent
                    } else if (mine) {
                        PartyGold
                    } else {
                        Card
                    },
                ).padding(horizontal = if (emojiOnly) 2.dp else 12.dp, vertical = if (emojiOnly) 0.dp else 8.dp),
        ) {
            if (!mine) {
                Text(
                    m.senderName + if (m.isHost) " ★ Host" else "",
                    color = if (m.isHost) PartyGold else Color(0xFF93C5FD),
                    fontSize = 11.sp,
                    fontWeight = FontWeight.Bold,
                    modifier = Modifier.clickable(onClickLabel = "Block ${m.senderName}") { onAskBlock() },
                )
            }
            val ink = if (mine && !emojiOnly) Color(0xFF1A1300) else Color.White
            if (m.isVoice) {
                val id = m.voiceId!!
                val playingThis = voicePlayer.playingId == id
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    modifier = Modifier.width(200.dp),
                ) {
                    Box(
                        Modifier
                            .size(
                                34.dp,
                            ).clip(CircleShape)
                            .background(if (mine) Color(0xFF1A1300) else PartyGold)
                            .clickable { onPlay(id) },
                        contentAlignment = Alignment.Center,
                    ) {
                        if (voicePlayer.loadingId == id) {
                            CircularProgressIndicator(
                                strokeWidth = 2.dp,
                                color = if (mine) PartyGold else Color(0xFF1A1300),
                                modifier = Modifier.size(16.dp),
                            )
                        } else {
                            Icon(
                                if (playingThis) Icons.Filled.Pause else Icons.Filled.PlayArrow,
                                contentDescription = if (playingThis) "Pause voice note" else "Play voice note",
                                tint = if (mine) PartyGold else Color(0xFF1A1300),
                                modifier = Modifier.size(20.dp),
                            )
                        }
                    }
                    Column(Modifier.weight(1f)) {
                        LinearProgressIndicator(
                            progress = { if (playingThis) voicePlayer.progress else 0f },
                            color = if (mine) Color(0xFF1A1300) else PartyGold,
                            trackColor = ink.copy(alpha = 0.25f),
                            modifier = Modifier.fillMaxWidth().height(4.dp).clip(RoundedCornerShape(2.dp)),
                        )
                        Text(
                            if (voicePlayer.failedId == id) "Couldn't play. Tap to retry." else "Voice note · ${formatClock(m.durationMs)}",
                            color = ink.copy(alpha = 0.8f),
                            fontSize = 11.sp,
                            modifier = Modifier.padding(top = 4.dp),
                        )
                    }
                }
            } else {
                Text(m.message, color = ink, fontSize = if (emojiOnly) 30.sp else 14.sp)
            }
        }
    }
}

@Composable
private fun SmallAction(
    label: String,
    color: Color = PartyGold,
    onClick: () -> Unit,
) {
    Box(
        Modifier
            .clip(RoundedCornerShape(50))
            .border(1.dp, color.copy(alpha = 0.6f), RoundedCornerShape(50))
            .clickable(onClick = onClick)
            .padding(horizontal = 12.dp, vertical = 6.dp),
    ) { Text(label, color = color, fontSize = 12.sp, fontWeight = FontWeight.Bold) }
}

@Composable
private fun Chip(
    label: String,
    color: Color,
) {
    Text(
        label,
        color = color,
        fontSize = 10.sp,
        fontWeight = FontWeight.Bold,
        modifier = Modifier.clip(RoundedCornerShape(50)).background(color.copy(alpha = 0.16f)).padding(horizontal = 8.dp, vertical = 2.dp),
    )
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun PartyPeople(
    room: PartyState,
    uid: String,
    isHost: Boolean,
    onInvite: () -> Unit,
    onPayFor: (List<String>) -> Unit,
    onStopPaying: (String) -> Unit,
    onPayMyself: () -> Unit,
    onAllowControl: (String, Boolean) -> Unit,
    onRemove: (String) -> Unit,
    onEnd: () -> Unit,
) {
    LazyColumn(
        Modifier.fillMaxSize().background(PartyNight),
        contentPadding = PaddingValues(12.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        item {
            Column(
                Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(16.dp))
                    .background(Brush.horizontalGradient(listOf(Color(0xFF1B2A55), Color(0xFF2A1B4D))))
                    .padding(14.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text(
                            "${room.participants.size} of ${room.maxParticipants} watching",
                            color = Color.White,
                            fontWeight = FontWeight.Bold,
                            fontSize = 16.sp,
                        )
                        Text("Room code ${room.roomCode}", color = Soft, fontSize = 12.sp)
                    }
                    PillButton(Icons.Filled.PersonAdd, "Invite", PartyGold, Color(0xFF1A1300), onClick = onInvite)
                }
                val others = room.participants.map { it.uid }.filter { it != uid && room.sponsors[it]?.payerUid != uid }
                if (others.isNotEmpty() && room.status == "active") {
                    SmallAction("Pay for everyone else") { onPayFor(others) }
                }
                if (isHost) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text("Everyone can play, pause and skip", color = Color.White, fontSize = 13.sp, modifier = Modifier.weight(1f))
                        Switch(
                            checked = room.everyoneControls,
                            onCheckedChange = { onAllowControl("*", it) },
                            colors = SwitchDefaults.colors(checkedTrackColor = PartyGold, checkedThumbColor = Color(0xFF1A1300)),
                        )
                    }
                }
            }
        }
        items(room.participants.distinctBy { it.uid }, key = { it.uid }) { p ->
            val sponsor = room.sponsors[p.uid]
            Row(
                Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(14.dp))
                    .background(Card)
                    .padding(12.dp),
                verticalAlignment = Alignment.Top,
            ) {
                Box(Modifier.size(42.dp).clip(CircleShape).background(avatarColor(p.name)), contentAlignment = Alignment.Center) {
                    Text(p.name.take(1).uppercase(), color = Color.White, fontWeight = FontWeight.Black)
                }
                Spacer(Modifier.width(10.dp))
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text(
                        p.name +
                            if (p.uid ==
                                uid
                            ) {
                                " (you)"
                            } else {
                                ""
                            },
                        color = Color.White,
                        fontWeight = FontWeight.SemiBold,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(4.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        if (p.isHost) Chip("★ Host", PartyGold)
                        if (p.inCall) Chip(if (p.micOn && !p.hostMuted) "In call · mic on" else "In call · muted", Color(0xFF34D399))
                        if (!p.isHost && room.controllerUids.contains(p.uid)) Chip("Can control", Color(0xFF93C5FD))
                        if (sponsor !=
                            null
                        ) {
                            Chip(
                                if (sponsor.payerUid ==
                                    uid
                                ) {
                                    "You pay for them"
                                } else {
                                    "Paid by ${sponsor.payerName}"
                                },
                                Color(0xFFF9A8D4),
                            )
                        }
                    }
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        when {
                            p.uid == uid && sponsor != null -> SmallAction("Pay myself", onClick = onPayMyself)
                            p.uid != uid && sponsor?.payerUid == uid -> SmallAction("Stop paying") { onStopPaying(p.uid) }
                            p.uid != uid && room.status == "active" -> SmallAction("Pay for them") { onPayFor(listOf(p.uid)) }
                        }
                        if (isHost && p.uid != uid) {
                            val allowed = room.controllerUids.contains(p.uid)
                            SmallAction(
                                if (allowed) "Take control back" else "Let them control",
                                Color(0xFF93C5FD),
                            ) { onAllowControl(p.uid, !allowed) }
                            SmallAction("Remove", Color(0xFFFCA5A5)) { onRemove(p.uid) }
                        }
                    }
                }
            }
        }
        if (isHost && room.status == "active") {
            item {
                Box(Modifier.fillMaxWidth().padding(top = 6.dp), contentAlignment = Alignment.Center) {
                    SmallAction("End the party for everyone", Color(0xFFFCA5A5), onClick = onEnd)
                }
            }
        }
    }
}

@Composable
private fun Poster(
    url: String?,
    title: String,
    modifier: Modifier,
) {
    Box(modifier.clip(RoundedCornerShape(10.dp)).background(avatarColor(title)), contentAlignment = Alignment.Center) {
        Text(title.take(1).uppercase(), color = Color.White, fontWeight = FontWeight.Black)
        if (!url.isNullOrBlank()) {
            AsyncImage(model = url, contentDescription = null, contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize())
        }
    }
}

@Composable
private fun PartyUpNext(
    room: PartyState,
    uid: String,
    canControl: Boolean,
    isHost: Boolean,
    saved: Map<String, Boolean>,
    search: suspend (String) -> List<SearchTitle>,
    onAdd: (String) -> Unit,
    onPlay: (String) -> Unit,
    onRemove: (String) -> Unit,
    onWatchLater: (String, String) -> Unit,
) {
    var query by remember { mutableStateOf("") }
    var results by remember { mutableStateOf<List<SearchTitle>>(emptyList()) }
    var searching by remember { mutableStateOf(false) }
    var searched by remember { mutableStateOf(false) }
    var runNow by remember { mutableIntStateOf(0) }
    val focus = LocalFocusManager.current
    val queued = room.queue.map { it.contentAssetId }.toSet()

    // Results appear as you type.
    LaunchedEffect(query, runNow) {
        val q = query.trim()
        if (q.length < 2) {
            results = emptyList()
            searched = false
            return@LaunchedEffect
        }
        delay(if (runNow > 0) 0L else 400L)
        searching = true
        results = runCatching { search(q) }.getOrDefault(emptyList())
        searching = false
        searched = true
    }

    @Composable
    fun SaveIcon(
        id: String,
        title: String,
    ) {
        IconButton(onClick = { onWatchLater(id, title) }) {
            Icon(
                if (saved[id] == true) Icons.Filled.Bookmark else Icons.Outlined.BookmarkBorder,
                contentDescription = if (saved[id] == true) "Saved to Watch later" else "Watch later",
                tint = if (saved[id] == true) PartyGold else Soft,
            )
        }
    }

    LazyColumn(
        Modifier.fillMaxSize().background(PartyNight),
        contentPadding = PaddingValues(12.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        item {
            OutlinedTextField(
                value = query,
                onValueChange = { query = it.take(100) },
                placeholder = { Text("Search movies and series to add", color = Muted) },
                leadingIcon = { Icon(Icons.Filled.Search, contentDescription = null) },
                trailingIcon = {
                    when {
                        searching -> CircularProgressIndicator(strokeWidth = 2.dp, color = PartyGold, modifier = Modifier.size(18.dp))
                        query.isNotEmpty() ->
                            IconButton(
                                onClick = { query = "" },
                            ) { Icon(Icons.Filled.Close, contentDescription = "Clear search") }
                    }
                },
                singleLine = true,
                shape = RoundedCornerShape(16.dp),
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                keyboardActions =
                    KeyboardActions(onSearch = {
                        runNow += 1
                        focus.clearFocus()
                    }),
                colors = darkFieldColors(),
                modifier = Modifier.fillMaxWidth().height(54.dp),
            )
        }
        if (query.trim().length >= 2) {
            if (searched && results.isEmpty() && !searching) {
                item { Text("No titles found for “${query.trim()}”.", color = Muted, fontSize = 13.sp) }
            }
            items(results.distinctBy { it.id }, key = { "r_" + it.id }) { t ->
                Row(
                    Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(12.dp))
                        .background(Card)
                        .padding(8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Poster(t.posterUrl, t.title, Modifier.width(44.dp).height(62.dp))
                    Spacer(Modifier.width(10.dp))
                    Text(
                        t.title,
                        color = Color.White,
                        fontWeight = FontWeight.SemiBold,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f),
                    )
                    SaveIcon(t.id, t.title)
                    if (queued.contains(t.id)) {
                        Chip("Added", Color(0xFF34D399))
                    } else {
                        PillButton(Icons.Filled.Add, "Add", PartyGold, Color(0xFF1A1300)) { onAdd(t.id) }
                    }
                }
            }
        }
        item {
            Text("NOW PLAYING", color = Muted, fontSize = 11.sp, fontWeight = FontWeight.Bold, modifier = Modifier.padding(top = 6.dp))
        }
        item {
            Row(
                Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(14.dp))
                    .background(Brush.horizontalGradient(listOf(Color(0xFF2B2205), Card)))
                    .border(1.dp, PartyGold.copy(alpha = 0.4f), RoundedCornerShape(14.dp))
                    .padding(10.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Poster(room.posterUrl, room.title, Modifier.width(52.dp).height(74.dp))
                Spacer(Modifier.width(12.dp))
                Column(Modifier.weight(1f)) {
                    Text(room.title, color = Color.White, fontWeight = FontWeight.Bold, maxLines = 2, overflow = TextOverflow.Ellipsis)
                    Text(if (room.playbackState == "playing") "Playing for the room" else "Paused", color = PartyGold, fontSize = 12.sp)
                }
                room.contentAssetId?.let { SaveIcon(it, room.title) }
            }
        }
        item {
            Text(
                "UP NEXT · ${room.queue.size}",
                color = Muted,
                fontSize = 11.sp,
                fontWeight = FontWeight.Bold,
                modifier = Modifier.padding(top = 6.dp),
            )
        }
        if (room.queue.isEmpty()) {
            item {
                Column(
                    Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(14.dp))
                        .background(Card)
                        .padding(18.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    Icon(Icons.AutoMirrored.Filled.QueueMusic, contentDescription = null, tint = PartyGold)
                    Spacer(Modifier.height(6.dp))
                    Text("Nothing up next yet", color = Color.White, fontWeight = FontWeight.Bold)
                    Text(
                        "Search above to line up the next movie for the room.",
                        color = Muted,
                        fontSize = 12.sp,
                        textAlign = TextAlign.Center,
                    )
                }
            }
        }
        itemsIndexed(room.queue.distinctBy { it.id }, key = { _, item -> item.id }) { index, item ->
            Row(
                Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(12.dp))
                    .background(Card)
                    .padding(8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    "${index + 1}",
                    color = PartyGold,
                    fontWeight = FontWeight.Black,
                    modifier = Modifier.width(22.dp),
                    textAlign = TextAlign.Center,
                )
                Poster(item.posterUrl, item.title, Modifier.width(44.dp).height(62.dp))
                Spacer(Modifier.width(10.dp))
                Column(Modifier.weight(1f)) {
                    Text(item.title, color = Color.White, fontWeight = FontWeight.SemiBold, maxLines = 2, overflow = TextOverflow.Ellipsis)
                    Text("Added by ${item.addedByName}", color = Muted, fontSize = 11.sp)
                }
                SaveIcon(item.contentAssetId, item.title)
                if (isHost || item.addedByUid == uid) {
                    IconButton(
                        onClick = { onRemove(item.id) },
                    ) { Icon(Icons.Filled.Delete, contentDescription = "Remove", tint = Color(0xFFFCA5A5)) }
                }
                if (canControl) {
                    RoundButton(Icons.Filled.PlayArrow, "Play now", PartyGold, Color(0xFF1A1300), size = 38.dp) { onPlay(item.id) }
                }
            }
        }
    }
}

/** Senders hidden in this room after the viewer blocks them. */
class HiddenSenders(
    private val map: androidx.compose.runtime.snapshots.SnapshotStateMap<String, Boolean>,
) {
    fun add(uid: String) {
        if (uid.isNotBlank()) map[uid] = true
    }

    fun contains(uid: String): Boolean = map[uid] == true
}
