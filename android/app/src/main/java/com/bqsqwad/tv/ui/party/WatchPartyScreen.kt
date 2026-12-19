package com.bqsqwad.tv.ui.party

import android.app.Activity
import android.content.Intent
import android.view.TextureView
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.material.icons.filled.Bookmark
import androidx.compose.material.icons.filled.Forward10
import androidx.compose.material.icons.filled.Pause
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.filled.Replay10
import androidx.compose.material.icons.filled.Share
import androidx.compose.material.icons.outlined.BookmarkBorder
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Switch
import androidx.compose.material3.Tab
import androidx.compose.material3.TabRow
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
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
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import com.bqsqwad.tv.ui.components.LegalAcceptanceDialog
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.Player
import androidx.media3.exoplayer.ExoPlayer
import com.bqsqwad.tv.data.catalog.CatalogRepository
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
private const val HEARTBEAT_MS = 60_000L
private const val PRESENCE_MS = 40_000L

/**
 * The watch party room in the app, matching the website: everyone streams on their own wallet
 * (or a payer's), the host or allowed people play, pause and skip for the room, chat, Up next,
 * Watch later and paying for others. Who pays switches by itself, with no restart.
 */
@OptIn(ExperimentalMaterial3Api::class)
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
    var needsLegal by remember { mutableStateOf(false) }
    var showLegal by remember { mutableStateOf(false) }
    var legalPayOwn by remember { mutableStateOf(false) }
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

    fun play(url: String, atMs: Long, autoPlay: Boolean) {
        val mime =
            when (StreamFormat.kindFor(url)) {
                StreamKind.DASH -> MimeTypes.APPLICATION_MPD
                StreamKind.PROGRESSIVE -> MimeTypes.VIDEO_MP4
                StreamKind.HLS -> MimeTypes.APPLICATION_M3U8
            }
        player.setMediaItem(MediaItem.Builder().setUri(url).setMimeType(mime).build(), atMs.coerceAtLeast(0L))
        player.prepare()
        player.playWhenReady = autoPlay
    }

    fun payerName(payerUid: String?): String =
        party?.sponsors?.values?.firstOrNull { it.payerUid == payerUid }?.payerName ?: "Someone"

    /** Starts this viewer's own stream. With [resume], it carries on from the same moment. */
    suspend fun startStream(payOwn: Boolean = false, resume: Boolean = false) {
        val room = party ?: return
        if (room.channelId.isBlank()) return
        val atMs = if (resume) player.currentPosition else (room.currentTime * 1000).toLong()
        val autoPlay = if (resume) player.playWhenReady else room.playbackState == "playing"
        busy = true
        needsTopUp = false
        needsLegal = false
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
            if (error.code == "LEGAL_ACCEPTANCE_REQUIRED") {
                needsLegal = true
                legalPayOwn = payOwn
                showLegal = true
            }
        } catch (error: Exception) {
            if (error is kotlin.coroutines.cancellation.CancellationException) throw error
            streamNote = "The stream could not be started. Try again."
        } finally {
            busy = false
        }
    }

    /** Ends the current stream and starts one billed to the right wallet, at the same moment. */
    suspend fun switchPayer(payOwn: Boolean, message: String) {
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
        while (isActive) {
            delay(HEARTBEAT_MS)
            if (session?.sessionId != active.sessionId) return@LaunchedEffect
            heartbeatSeq++
            try {
                val updated =
                    sessionRepo.heartbeat(
                        active.sessionId,
                        heartbeatSeq,
                        if (player.isPlaying) "playing" else "paused",
                        player.currentPosition.coerceAtLeast(0L),
                    )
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

    fun sendSync(playNow: Boolean, seconds: Double) {
        lastOwnSyncAt = System.currentTimeMillis()
        scope.launch {
            runCatching { partyRepo.sync(partyId, playNow, seconds) }
                .onFailure { note = it.message ?: "Only people the host allows can play, pause or skip." }
        }
    }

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

    fun watchLater(id: String, title: String) {
        scope.launch {
            runCatching { catalogRepo.setInWatchlist(id, title, true) }
                .onSuccess { savedLater[id] = true }
                .onFailure { note = "Could not save to Watch later. Try again." }
        }
    }

    Scaffold(
        topBar = {
            TopAppBar(
                title = {
                    Column {
                        Text(party?.title ?: "Watch party", maxLines = 1, overflow = TextOverflow.Ellipsis)
                        party?.let { Text("Room ${it.roomCode} · Host ${it.hostName}", style = MaterialTheme.typography.bodySmall) }
                    }
                },
                navigationIcon = {
                    IconButton(onClick = onExit) { Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back") }
                },
                actions = {
                    party?.let { room ->
                        IconButton(onClick = {
                            val link = "https://tv.bqsqwad.com/watch-party/${room.id}?code=${room.roomCode}"
                            context.startActivity(
                                Intent.createChooser(
                                    Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, "Join my watch party: $link"),
                                    "Share watch party",
                                ),
                            )
                        }) { Icon(Icons.Filled.Share, contentDescription = "Share") }
                    }
                },
            )
        },
    ) { padding ->
        val room = party
        if (room == null) {
            Box(Modifier.fillMaxSize().padding(padding), contentAlignment = Alignment.Center) {
                Text(loadError ?: "Opening the watch party…")
            }
            return@Scaffold
        }
        val canControl = room.canControl(uid)
        val isHost = room.hostUid == uid
        Column(Modifier.fillMaxSize().padding(padding)) {
            // The player: each viewer's own stream.
            Box(
                Modifier.fillMaxWidth().aspectRatio(16f / 9f).background(Color.Black),
                contentAlignment = Alignment.Center,
            ) {
                if (session != null) {
                    AndroidView(
                        factory = { TextureView(it) },
                        modifier = Modifier.fillMaxSize(),
                        update = { player.setVideoTextureView(it) },
                    )
                } else if (room.status == "ended") {
                    Text("This watch party has ended.", color = Color.White)
                } else if (uid.isBlank()) {
                    Button(onClick = onSignIn) { Text("Sign in to watch") }
                } else {
                    Button(onClick = { scope.launch { startStream() } }, enabled = !busy) {
                        Text(if (busy) "Starting…" else "Start watching")
                    }
                }
            }
            if (session != null) {
                Row(
                    Modifier.fillMaxWidth().padding(horizontal = 8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    IconButton(enabled = canControl, onClick = {
                        val target = (player.currentPosition - 10_000).coerceAtLeast(0L)
                        player.seekTo(target)
                        sendSync(player.playWhenReady, target / 1000.0)
                    }) { Icon(Icons.Filled.Replay10, contentDescription = "Back 10 seconds") }
                    IconButton(enabled = canControl, onClick = {
                        val playNow = !player.playWhenReady
                        if (playNow) player.play() else player.pause()
                        sendSync(playNow, player.currentPosition / 1000.0)
                    }) {
                        Icon(
                            if (playing) Icons.Filled.Pause else Icons.Filled.PlayArrow,
                            contentDescription = if (playing) "Pause" else "Play",
                        )
                    }
                    IconButton(enabled = canControl, onClick = {
                        val target = player.currentPosition + 10_000
                        player.seekTo(target)
                        sendSync(player.playWhenReady, target / 1000.0)
                    }) { Icon(Icons.Filled.Forward10, contentDescription = "Forward 10 seconds") }
                    Spacer(Modifier.width(8.dp))
                    Text(
                        if (canControl) "You can play, pause and skip" else "The host controls playback",
                        style = MaterialTheme.typography.bodySmall,
                    )
                }
            }
            if (showLegal) {
                LegalAcceptanceDialog(
                    audience = "public",
                    onAccepted = {
                        showLegal = false
                        needsLegal = false
                        streamNote = ""
                        scope.launch { startStream(payOwn = legalPayOwn) }
                    },
                    onRejected = {
                        showLegal = false
                        streamNote = "You need to accept the updated terms to watch."
                    },
                )
            }
            if (streamNote.isNotBlank() || needsTopUp || needsLegal) {
                Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text(streamNote, style = MaterialTheme.typography.bodySmall, modifier = Modifier.weight(1f))
                    if (needsTopUp) TextButton(onClick = onTopUp) { Text("Top up") }
                    if (needsLegal) TextButton(onClick = { showLegal = true }) { Text("Tap here to read the terms and conditions") }
                }
            }
            if (note.isNotBlank()) {
                Text(note, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error, modifier = Modifier.padding(horizontal = 12.dp))
            }
            TabRow(selectedTabIndex = tab) {
                listOf("Chat", "People", "Up next", "Call").forEachIndexed { index, label ->
                    Tab(selected = tab == index, onClick = { tab = index }, text = { Text(label) })
                }
            }
            Box(if (tab == 3) Modifier.fillMaxWidth() else Modifier.weight(1f).fillMaxWidth()) {
                when (tab) {
                    0 -> PartyChat(room) { text -> act { partyRepo.chat(partyId, text) } }
                    1 ->
                        PartyPeople(
                            room = room,
                            uid = uid,
                            isHost = isHost,
                            onPayFor = { targets -> confirmPayFor = targets },
                            onStopPaying = { target -> act { partyRepo.sponsor(partyId, listOf(target), false) } },
                            onPayMyself = { act { partyRepo.sponsor(partyId, listOf(uid), false) } },
                            onAllowControl = { target, allow -> act { partyRepo.setControl(partyId, target, allow) } },
                            onRemove = { target -> act { partyRepo.kick(partyId, target) } },
                            onEnd = { act { partyRepo.end(partyId) } },
                        )
                    2 ->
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
                    else -> Unit
                }
            }
            // Kept alive on every tab so switching tabs does not drop the call.
            Box(if (tab == 3) Modifier.weight(1f).fillMaxWidth() else Modifier.fillMaxWidth()) {
                WatchPartyCallPanel(
                    partyId = partyId,
                    room = room,
                    uid = uid,
                    isHost = isHost,
                    repo = partyRepo,
                    visible = tab == 3,
                )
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

@Composable
private fun PartyChat(
    room: PartyState,
    onSend: (String) -> Unit,
) {
    var draft by remember { mutableStateOf("") }
    Column(Modifier.fillMaxSize()) {
        LazyColumn(Modifier.weight(1f).fillMaxWidth().padding(horizontal = 12.dp), reverseLayout = true) {
            items(room.chat.reversed().distinctBy { it.id }, key = { it.id }) { m ->
                Column(Modifier.padding(vertical = 4.dp)) {
                    Text(
                        m.senderName + if (m.isHost) " · Host" else "",
                        style = MaterialTheme.typography.labelSmall,
                        fontWeight = FontWeight.Bold,
                    )
                    Text(m.message, style = MaterialTheme.typography.bodyMedium)
                }
            }
        }
        if (room.status == "active") {
            Row(Modifier.fillMaxWidth().padding(8.dp), verticalAlignment = Alignment.CenterVertically) {
                OutlinedTextField(
                    value = draft,
                    onValueChange = { draft = it.take(500) },
                    placeholder = { Text("Chat with the room…") },
                    modifier = Modifier.weight(1f),
                    singleLine = true,
                )
                IconButton(enabled = draft.isNotBlank(), onClick = {
                    onSend(draft.trim())
                    draft = ""
                }) { Icon(Icons.AutoMirrored.Filled.Send, contentDescription = "Send") }
            }
        }
    }
}

@Composable
private fun PartyPeople(
    room: PartyState,
    uid: String,
    isHost: Boolean,
    onPayFor: (List<String>) -> Unit,
    onStopPaying: (String) -> Unit,
    onPayMyself: () -> Unit,
    onAllowControl: (String, Boolean) -> Unit,
    onRemove: (String) -> Unit,
    onEnd: () -> Unit,
) {
    LazyColumn(Modifier.fillMaxSize().padding(horizontal = 12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        item {
            Text("${room.participants.size}/${room.maxParticipants} watching", style = MaterialTheme.typography.labelMedium)
            val others = room.participants.map { it.uid }.filter { it != uid && room.sponsors[it]?.payerUid != uid }
            if (others.isNotEmpty() && room.status == "active") {
                OutlinedButton(onClick = { onPayFor(others) }) { Text("Pay for everyone else") }
            }
            if (isHost) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text("Everyone can play, pause and skip", modifier = Modifier.weight(1f))
                    Switch(checked = room.everyoneControls, onCheckedChange = { onAllowControl("*", it) })
                }
            }
        }
        items(room.participants.distinctBy { it.uid }, key = { it.uid }) { p ->
            val sponsor = room.sponsors[p.uid]
            Column(
                Modifier
                    .fillMaxWidth()
                    .background(MaterialTheme.colorScheme.surfaceVariant, RoundedCornerShape(12.dp))
                    .padding(10.dp),
            ) {
                Text(
                    p.name + (if (p.isHost) " · Host" else "") + (if (p.uid == uid) " (you)" else ""),
                    fontWeight = FontWeight.SemiBold,
                )
                if (sponsor != null) {
                    Text(
                        if (sponsor.payerUid == uid) "You pay for them" else "Paid by ${sponsor.payerName}",
                        style = MaterialTheme.typography.bodySmall,
                    )
                }
                Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    when {
                        p.uid == uid && sponsor != null -> TextButton(onClick = onPayMyself) { Text("Pay myself") }
                        p.uid != uid && sponsor?.payerUid == uid -> TextButton(onClick = { onStopPaying(p.uid) }) { Text("Stop paying") }
                        p.uid != uid && room.status == "active" -> TextButton(onClick = { onPayFor(listOf(p.uid)) }) { Text("Pay for") }
                    }
                    if (isHost && p.uid != uid) {
                        val allowed = room.controllerUids.contains(p.uid)
                        TextButton(onClick = { onAllowControl(p.uid, !allowed) }) {
                            Text(if (allowed) "Take control back" else "Let them control")
                        }
                        TextButton(onClick = { onRemove(p.uid) }) { Text("Remove") }
                    }
                }
            }
        }
        if (isHost && room.status == "active") {
            item { OutlinedButton(onClick = onEnd) { Text("End party for everyone") } }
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
    val scope = rememberCoroutineScope()
    var query by remember { mutableStateOf("") }
    var results by remember { mutableStateOf<List<SearchTitle>>(emptyList()) }
    var searching by remember { mutableStateOf(false) }

    @Composable
    fun SaveButton(id: String, title: String) {
        TextButton(onClick = { onWatchLater(id, title) }) {
            Icon(if (saved[id] == true) Icons.Filled.Bookmark else Icons.Outlined.BookmarkBorder, contentDescription = null, modifier = Modifier.size(16.dp))
            Spacer(Modifier.width(4.dp))
            Text(if (saved[id] == true) "Saved" else "Watch later")
        }
    }

    LazyColumn(Modifier.fillMaxSize().padding(horizontal = 12.dp)) {
        item {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("Now: ${room.title}", modifier = Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis)
                room.contentAssetId?.let { SaveButton(it, room.title) }
            }
            Text("Up next", style = MaterialTheme.typography.titleSmall, modifier = Modifier.padding(top = 8.dp))
            if (room.queue.isEmpty()) Text("Nothing up next. Add a movie below.", style = MaterialTheme.typography.bodySmall)
        }
        items(room.queue.distinctBy { it.id }, key = { it.id }) { item ->
            Column(Modifier.padding(vertical = 4.dp)) {
                Text(item.title, fontWeight = FontWeight.SemiBold)
                Text("Added by ${item.addedByName}", style = MaterialTheme.typography.bodySmall)
                Row {
                    if (canControl) TextButton(onClick = { onPlay(item.id) }) { Text("Play now") }
                    SaveButton(item.contentAssetId, item.title)
                    if (isHost || item.addedByUid == uid) TextButton(onClick = { onRemove(item.id) }) { Text("Remove") }
                }
            }
        }
        item {
            Row(Modifier.padding(top = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                OutlinedTextField(
                    value = query,
                    onValueChange = { query = it.take(100) },
                    placeholder = { Text("Find a movie to add") },
                    singleLine = true,
                    modifier = Modifier.weight(1f),
                )
                TextButton(enabled = query.isNotBlank() && !searching, onClick = {
                    searching = true
                    scope.launch {
                        results = runCatching { search(query.trim()) }.getOrDefault(emptyList())
                        searching = false
                    }
                }) { Text(if (searching) "…" else "Search") }
            }
        }
        items(results.distinctBy { it.id }, key = { "r_" + it.id }) { t ->
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(t.title, modifier = Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis)
                TextButton(onClick = { onAdd(t.id) }) { Text("Add") }
                SaveButton(t.id, t.title)
            }
        }
    }
}
