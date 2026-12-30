package com.bqsqwad.tv.ui.party

import android.Manifest
import android.content.pm.PackageManager
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.CallEnd
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Group
import androidx.compose.material.icons.filled.KeyboardArrowUp
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material.icons.filled.SwapHoriz
import androidx.compose.material.icons.filled.VisibilityOff
import androidx.compose.material.icons.filled.Mic
import androidx.compose.material.icons.filled.MicOff
import androidx.compose.material.icons.filled.Videocam
import androidx.compose.material.icons.filled.VideocamOff
import androidx.compose.material.icons.filled.VolumeOff
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.content.ContextCompat
import com.bqsqwad.tv.data.party.PartyException
import com.bqsqwad.tv.data.party.PartyParticipant
import com.bqsqwad.tv.data.party.PartyState
import com.bqsqwad.tv.data.party.WatchPartyRepository
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import org.webrtc.EglBase
import org.webrtc.RendererCommon
import org.webrtc.SurfaceViewRenderer
import org.webrtc.VideoTrack

private const val CALL_TICK_MS = 2_500L
private const val CALL_SETTLED_TICK_MS = 10_000L
private const val CALL_PRESENCE_MS = 30_000L
private const val STALE_MS = 90_000L
const val CALL_MAX_PEOPLE = 6

/** Faces shown around the movie in fullscreen, five on each side at most. */
const val STAGE_MAX_PEOPLE = 10

/** Gold and deep blue used across the watch party room. */
val PartyGold = Color(0xFFF5B301)
val PartyNight = Color(0xFF050B1A)
val PartyPanel = Color(0xFF0E1A33)

/**
 * The room's video and voice call, held by the screen so the faces can sit around the movie.
 * Free: phones connect straight to each other.
 */
@Stable
class PartyCall internal constructor(
    val engine: PartyCallEngine,
) {
    var inCall by mutableStateOf(false)
        internal set
    var joining by mutableStateOf(false)
        internal set
    var micOn by mutableStateOf(true)
        internal set
    var camOn by mutableStateOf(false)
        internal set
    var hostMutedMe by mutableStateOf(false)
        internal set
    var note by mutableStateOf("")
    val mutedForMe = mutableStateMapOf<String, Boolean>()

    internal var joinAction: (Boolean) -> Unit = {}
    internal var micAction: () -> Unit = {}
    internal var camAction: () -> Unit = {}
    internal var leaveAction: () -> Unit = {}
    internal var hostMuteAction: (String, Boolean) -> Unit = { _, _ -> }

    fun join(withVideo: Boolean) = joinAction(withVideo)

    fun toggleMic() = micAction()

    fun toggleCamera() = camAction()

    fun leave() = leaveAction()

    fun hostMute(uid: String, mute: Boolean) = hostMuteAction(uid, mute)

    fun toggleMuteForMe(uid: String) {
        val muted = !(mutedForMe[uid] ?: false)
        mutedForMe[uid] = muted
        engine.muteForMe(uid, muted)
    }
}

@Composable
fun rememberPartyCall(
    partyId: String,
    room: PartyState,
    uid: String,
    repo: WatchPartyRepository,
): PartyCall {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val call = remember(partyId, uid) { PartyCall(PartyCallEngine(context, partyId, uid, repo)) }
    val engine = call.engine
    val currentRoom by rememberUpdatedState(room)
    var wantVideo by remember { mutableStateOf(false) }
    call.hostMutedMe = room.participants.firstOrNull { it.uid == uid }?.hostMuted == true

    suspend fun join(withVideo: Boolean) {
        call.joining = true
        call.note = ""
        try {
            val ice = repo.iceServers(partyId)
            engine.start(withVideo, ice)
            val result = repo.callState(partyId, inCall = true, micOn = !call.hostMutedMe, camOn = withVideo)
            val muted = call.hostMutedMe || result.optBoolean("hostMuted", false)
            engine.setMic(!muted)
            call.micOn = !muted
            call.camOn = withVideo && engine.hasCamera
            call.inCall = true
        } catch (error: Exception) {
            if (error is kotlin.coroutines.cancellation.CancellationException) throw error
            engine.release()
            call.note = (error as? PartyException)?.message ?: "Could not join the call. Try again."
        } finally {
            call.joining = false
        }
    }

    val permissions =
        rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { granted ->
            val mic = granted[Manifest.permission.RECORD_AUDIO] ?: hasPermission(context, Manifest.permission.RECORD_AUDIO)
            if (!mic) {
                call.note = "Allow microphone access to join the call."
                return@rememberLauncherForActivityResult
            }
            val cam = granted[Manifest.permission.CAMERA] ?: hasPermission(context, Manifest.permission.CAMERA)
            scope.launch { join(wantVideo && cam) }
        }

    call.joinAction = { withVideo ->
        val inCallNow = currentRoom.participants.count { it.inCall && it.uid != uid }
        if (inCallNow >= CALL_MAX_PEOPLE) {
            call.note = "The call is full: up to $CALL_MAX_PEOPLE people."
        } else {
            wantVideo = withVideo
            val needed =
                buildList {
                    add(Manifest.permission.RECORD_AUDIO)
                    if (withVideo) add(Manifest.permission.CAMERA)
                }.filterNot { hasPermission(context, it) }
            if (needed.isEmpty()) scope.launch { join(withVideo) } else permissions.launch(needed.toTypedArray())
        }
    }
    call.micAction = {
        if (!call.hostMutedMe) {
            call.micOn = !call.micOn
            engine.setMic(call.micOn)
            scope.launch { runCatching { repo.callState(partyId, micOn = call.micOn) } }
        } else {
            call.note = "The host muted your microphone."
        }
    }
    call.camAction = {
        if (engine.hasCamera) {
            call.camOn = !call.camOn
            engine.setCamera(call.camOn)
            scope.launch { runCatching { repo.callState(partyId, camOn = call.camOn) } }
        } else {
            call.note = "You joined with voice only. Leave and join with video to use your camera."
        }
    }
    call.leaveAction = {
        call.inCall = false
        scope.launch {
            runCatching { engine.leave() }
            runCatching { repo.callState(partyId, inCall = false) }
        }
    }
    call.hostMuteAction = { target, mute ->
        scope.launch { runCatching { repo.callMute(partyId, target, mute) } }
    }

    // A host mute turns this viewer's microphone off.
    LaunchedEffect(call.hostMutedMe, call.inCall) {
        if (call.inCall && call.hostMutedMe) {
            engine.setMic(false)
            call.micOn = false
            call.note = "The host muted your microphone."
        }
    }

    // While in the call: pick up connection messages and connect to everyone else in it.
    LaunchedEffect(call.inCall) {
        if (!call.inCall) return@LaunchedEffect
        var lastPresence = System.currentTimeMillis()
        while (isActive) {
            val fresh = System.currentTimeMillis() - STALE_MS
            val peers =
                currentRoom.participants
                    .filter { p ->
                        p.uid != uid &&
                            p.inCall &&
                            (p.lastHeartbeat == null || (isoMillis(p.lastHeartbeat) ?: Long.MAX_VALUE) > fresh)
                    }.map { it.uid }
                    .toSet()
            val settled = runCatching { engine.tick(peers) }.getOrDefault(false)
            if (System.currentTimeMillis() - lastPresence > CALL_PRESENCE_MS) {
                lastPresence = System.currentTimeMillis()
                runCatching { repo.callState(partyId, inCall = true) }
            }
            // Once everyone is connected, look for new connection messages less often.
            delay(if (settled) CALL_SETTLED_TICK_MS else CALL_TICK_MS)
        }
    }

    DisposableEffect(call) {
        onDispose {
            if (call.inCall) {
                kotlinx.coroutines.CoroutineScope(kotlinx.coroutines.Dispatchers.IO).launch {
                    runCatching { engine.leave() }
                    runCatching { repo.callState(partyId, inCall = false) }
                }
            } else {
                engine.release()
            }
            engine.eglBase.release()
        }
    }
    return call
}

/** Everyone in the call, you first: up to six faces placed around the movie. */
fun callFaces(
    room: PartyState,
    uid: String,
    call: PartyCall,
    everyone: Boolean = false,
): List<PartyParticipant?> {
    if (everyone) {
        // Fullscreen shows the whole room: people in the call first, then everyone else watching.
        val others = room.participants.filter { it.uid != uid }.distinctBy { it.uid }
        val me: List<PartyParticipant?> = if (call.inCall) listOf(null) else emptyList()
        return (me + others.filter { it.inCall } + others.filterNot { it.inCall }).take(STAGE_MAX_PEOPLE)
    }
    if (!call.inCall) return emptyList()
    val others = room.participants.filter { it.uid != uid && it.inCall }.distinctBy { it.uid }
    return (listOf<PartyParticipant?>(null) + others).take(CALL_MAX_PEOPLE)
}

/**
 * The movie in the middle with the call around it, like a TV with friends on the sofa:
 * left, right, then two above and two below. With nobody in the call the movie fills the space.
 */
@Composable
fun PartyStage(
    faces: List<PartyParticipant?>,
    modifier: Modifier = Modifier,
    landscape: Boolean,
    controlsVisible: Boolean = true,
    face: @Composable (PartyParticipant?, Modifier, (() -> Unit)?) -> Unit,
    movie: @Composable (Modifier) -> Unit,
) {
    if (landscape) {
        LandscapeStage(faces, modifier, controlsVisible, face, movie)
        return
    }
    // Seat order: left, right, top, bottom, top, bottom.
    val left = faces.getOrNull(0)
    val right = faces.getOrNull(1)
    val top = listOf(2, 4).filter { it < faces.size }
    val bottom = listOf(3, 5).filter { it < faces.size }
    BoxWithConstraints(modifier.background(PartyNight)) {
        val side: Dp = if (landscape) maxWidth * 0.17f else maxWidth * 0.24f
        val band: Dp = if (landscape) maxHeight * 0.2f else 78.dp
        val gap = 4.dp
        Column(Modifier.fillMaxSize().padding(gap), verticalArrangement = Arrangement.spacedBy(gap)) {
            if (top.isNotEmpty()) {
                Row(Modifier.fillMaxWidth().height(band), horizontalArrangement = Arrangement.spacedBy(gap, Alignment.CenterHorizontally)) {
                    top.forEach { i -> face(faces[i], Modifier.width(side * 1.25f).fillMaxHeight(), null) }
                }
            }
            Row(Modifier.fillMaxWidth().weight(1f), horizontalArrangement = Arrangement.spacedBy(gap)) {
                if (faces.isNotEmpty()) face(left, Modifier.width(side).fillMaxHeight(), null)
                Box(Modifier.weight(1f).fillMaxHeight().clip(RoundedCornerShape(if (faces.isEmpty()) 0.dp else 10.dp))) {
                    movie(Modifier.fillMaxSize())
                }
                if (faces.size > 1) face(right, Modifier.width(side).fillMaxHeight(), null)
            }
            if (bottom.isNotEmpty()) {
                Row(Modifier.fillMaxWidth().height(band), horizontalArrangement = Arrangement.spacedBy(gap, Alignment.CenterHorizontally)) {
                    bottom.forEach { i -> face(faces[i], Modifier.width(side * 1.25f).fillMaxHeight(), null) }
                }
            }
        }
    }
}

/** Which side a seat goes: two on the right, the 3rd and 4th on the left, then alternating. */
fun stageSideIsLeft(index: Int): Boolean =
    when {
        index < 2 -> false
        index < 4 -> true
        else -> index % 2 == 1
    }

/**
 * Party fullscreen with the phone sideways: the movie in the middle on its own, the room's
 * faces in columns at the sides. Tap a face to see it large next to the movie; move people
 * to the other side or up; hide everyone to give the movie the whole screen.
 * Nobody already on screen moves when someone new joins.
 */
@Composable
private fun LandscapeStage(
    faces: List<PartyParticipant?>,
    modifier: Modifier,
    controlsVisible: Boolean,
    face: @Composable (PartyParticipant?, Modifier, (() -> Unit)?) -> Unit,
    movie: @Composable (Modifier) -> Unit,
) {
    val keyOf: (PartyParticipant?) -> String = { it?.uid ?: "me" }
    var hidden by remember { mutableStateOf(false) }
    var spotlight by remember { mutableStateOf<String?>(null) }
    val leftOverride = remember { mutableStateMapOf<String, Boolean>() }
    val order = remember { mutableStateListOf<String>() }
    fun rank(k: String): Int = order.indexOf(k).let { if (it < 0) Int.MAX_VALUE else it }
    val seated = faces.mapIndexed { i, p -> Triple(p, i, leftOverride[keyOf(p)] ?: stageSideIsLeft(i)) }
    val byOrder = compareBy<Triple<PartyParticipant?, Int, Boolean>>({ rank(keyOf(it.first)) }, { it.second })
    val left = seated.filter { it.third }.sortedWith(byOrder).map { it.first }
    val right = seated.filterNot { it.third }.sortedWith(byOrder).map { it.first }
    val spotIndex = faces.indexOfFirst { keyOf(it) == spotlight }
    val spotLeft = spotIndex >= 0 && left.any { keyOf(it) == spotlight }
    LaunchedEffect(spotIndex, spotlight) {
        if (spotlight != null && spotIndex < 0) spotlight = null
    }

    fun moveUp(side: List<PartyParticipant?>, k: String) {
        val keys = side.map(keyOf).toMutableList()
        val at = keys.indexOf(k)
        if (at <= 0) return
        keys[at] = keys[at - 1]
        keys[at - 1] = k
        val rest = order.filterNot { it in keys }
        order.clear()
        order.addAll(keys + rest)
    }

    BoxWithConstraints(modifier.background(PartyNight)) {
        val gap = 4.dp
        val railWidth: Dp = maxWidth * 0.16f
        val spotWidth: Dp = maxWidth * 0.38f
        val railHeight: Dp = maxHeight - gap * 2

        @Composable
        fun Rail(people: List<PartyParticipant?>) {
            if (people.isEmpty()) return
            val fit = (railHeight - gap * (people.size - 1)) / people.size
            val tall = railWidth * 1.3f
            val tileHeight = if (fit < tall) fit else tall
            Column(
                Modifier.width(railWidth).fillMaxHeight(),
                verticalArrangement = Arrangement.spacedBy(gap, Alignment.CenterVertically),
            ) {
                people.forEachIndexed { i, p ->
                    val k = keyOf(p)
                    Box(
                        Modifier
                            .width(railWidth)
                            .height(tileHeight)
                            .border(2.dp, if (spotlight == k) PartyGold else Color.Transparent, RoundedCornerShape(12.dp)),
                    ) {
                        face(p, Modifier.fillMaxSize(), { spotlight = if (spotlight == k) null else k })
                        Row(Modifier.align(Alignment.TopEnd).padding(3.dp), horizontalArrangement = Arrangement.spacedBy(3.dp)) {
                            if (i > 0) StageMiniButton(Icons.Filled.KeyboardArrowUp, "Move up") { moveUp(people, k) }
                            StageMiniButton(Icons.Filled.SwapHoriz, "Move to the other side") {
                                leftOverride[k] = !left.any { keyOf(it) == k }
                            }
                        }
                    }
                }
            }
        }

        @Composable
        fun Spotlight() {
            val person = faces.getOrNull(spotIndex)
            Box(Modifier.width(spotWidth).fillMaxHeight().clip(RoundedCornerShape(12.dp))) {
                face(person, Modifier.fillMaxSize(), { spotlight = null })
                Box(Modifier.align(Alignment.TopEnd).padding(6.dp)) {
                    StageMiniButton(Icons.Filled.Close, "Make smaller again", big = true) { spotlight = null }
                }
            }
        }

        Row(Modifier.fillMaxSize().padding(gap), horizontalArrangement = Arrangement.spacedBy(gap)) {
            if (!hidden) Rail(left)
            if (!hidden && spotIndex >= 0 && spotLeft) Spotlight()
            Box(
                Modifier.weight(1f).fillMaxHeight().clip(RoundedCornerShape(if (faces.isEmpty() || hidden) 0.dp else 10.dp)),
            ) {
                movie(Modifier.fillMaxSize())
                if (controlsVisible && faces.isNotEmpty()) {
                    Row(
                        Modifier
                            .align(Alignment.TopCenter)
                            .padding(top = 8.dp)
                            .clip(RoundedCornerShape(50))
                            .background(Color(0xB3000000))
                            .clickable { hidden = !hidden }
                            .padding(horizontal = 12.dp, vertical = 6.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Icon(
                            if (hidden) Icons.Filled.Group else Icons.Filled.VisibilityOff,
                            contentDescription = null,
                            tint = Color.White,
                            modifier = Modifier.size(16.dp),
                        )
                        Text(
                            if (hidden) "Show people (${faces.size})" else "Hide people",
                            color = Color.White,
                            fontSize = 12.sp,
                            fontWeight = FontWeight.SemiBold,
                        )
                    }
                }
            }
            if (!hidden && spotIndex >= 0 && !spotLeft) Spotlight()
            if (!hidden) Rail(right)
        }
    }
}

@Composable
private fun StageMiniButton(
    icon: ImageVector,
    label: String,
    big: Boolean = false,
    onClick: () -> Unit,
) {
    Box(
        Modifier
            .size(if (big) 36.dp else 24.dp)
            .clip(CircleShape)
            .background(Color(0xB3000000))
            .clickable(onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        Icon(icon, contentDescription = label, tint = Color.White, modifier = Modifier.size(if (big) 20.dp else 15.dp))
    }
}

/** One face in the call. Tap it to mute that person for yourself (or for everyone, as host). */
@Composable
fun CallFace(
    call: PartyCall,
    person: PartyParticipant?,
    isHost: Boolean,
    modifier: Modifier = Modifier,
    onTap: (() -> Unit)? = null,
) {
    val engine = call.engine
    val isMe = person == null
    val name = if (isMe) "You" else person!!.name
    val track = if (isMe) engine.localVideo.value.takeIf { call.camOn } else engine.remoteVideo[person!!.uid].takeIf { person.camOn }
    val micOff =
        if (isMe) {
            !call.micOn
        } else {
            person!!.inCall && (!person.micOn || person.hostMuted || call.mutedForMe[person.uid] == true)
        }
    var menu by remember { mutableStateOf(false) }
    Box(
        modifier
            .clip(RoundedCornerShape(12.dp))
            .background(Brush.verticalGradient(listOf(Color(0xFF1C2B4D), Color(0xFF0B1328))))
            .border(1.5.dp, if (isMe) PartyGold.copy(alpha = 0.8f) else Color.White.copy(alpha = 0.15f), RoundedCornerShape(12.dp))
            .clickable(enabled = onTap != null || !isMe) { onTap?.invoke() ?: run { menu = true } },
        contentAlignment = Alignment.Center,
    ) {
        if (track != null) {
            VideoTrackView(engine.eglBase, track, mirror = isMe, modifier = Modifier.fillMaxSize())
        } else {
            Box(
                Modifier.size(40.dp).clip(CircleShape).background(avatarColor(name)),
                contentAlignment = Alignment.Center,
            ) {
                Text(name.take(1).uppercase(), color = Color.White, fontWeight = FontWeight.Black, fontSize = 18.sp)
            }
        }
        Row(
            Modifier
                .align(Alignment.BottomStart)
                .fillMaxWidth()
                .background(Brush.verticalGradient(listOf(Color.Transparent, Color(0xCC000000))))
                .padding(horizontal = 6.dp, vertical = 3.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                name,
                color = Color.White,
                fontSize = 11.sp,
                fontWeight = FontWeight.SemiBold,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )
            if (micOff) Icon(Icons.Filled.MicOff, contentDescription = "Muted", tint = Color(0xFFFF6B6B), modifier = Modifier.size(13.dp))
        }
        if (!isMe && engine.failed[person!!.uid] == true) {
            Text(
                "Can't connect",
                color = Color.White,
                fontSize = 10.sp,
                modifier = Modifier.align(Alignment.TopCenter).padding(4.dp).background(Color(0xAA7F1D1D), RoundedCornerShape(6.dp)).padding(horizontal = 4.dp),
            )
        }
        if (!isMe && onTap != null && person!!.inCall) {
            Box(
                Modifier
                    .align(Alignment.TopStart)
                    .padding(3.dp)
                    .size(24.dp)
                    .clip(CircleShape)
                    .background(Color(0xB3000000))
                    .clickable { menu = true },
                contentAlignment = Alignment.Center,
            ) {
                Icon(Icons.Filled.MoreVert, contentDescription = "Sound options", tint = Color.White, modifier = Modifier.size(15.dp))
            }
        }
        if (!isMe) {
            DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                DropdownMenuItem(
                    text = { Text(if (call.mutedForMe[person!!.uid] == true) "Unmute for me" else "Mute for me") },
                    leadingIcon = { Icon(Icons.Filled.VolumeOff, null) },
                    onClick = {
                        call.toggleMuteForMe(person!!.uid)
                        menu = false
                    },
                )
                if (isHost) {
                    DropdownMenuItem(
                        text = { Text(if (person!!.hostMuted) "Allow their microphone" else "Mute for everyone") },
                        leadingIcon = { Icon(Icons.Filled.MicOff, null) },
                        onClick = {
                            call.hostMute(person!!.uid, !person.hostMuted)
                            menu = false
                        },
                    )
                }
            }
        }
    }
}

/** Round call buttons: join with video or voice, then microphone, camera and hang up. */
@Composable
fun CallButtons(
    call: PartyCall,
    room: PartyState,
    modifier: Modifier = Modifier,
    onDark: Boolean = true,
) {
    val inCallCount = room.participants.count { it.inCall }
    Row(modifier, horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically) {
        if (!call.inCall) {
            PillButton(
                icon = Icons.Filled.Videocam,
                label = if (call.joining) "Joining…" else if (inCallCount > 0) "Join call ($inCallCount)" else "Video call",
                background = PartyGold,
                content = Color(0xFF1A1300),
                enabled = !call.joining,
                onClick = { call.join(true) },
            )
            PillButton(
                icon = Icons.Filled.Mic,
                label = "Voice",
                background = if (onDark) Color.White.copy(alpha = 0.14f) else MaterialTheme.colorScheme.secondaryContainer,
                content = if (onDark) Color.White else MaterialTheme.colorScheme.onSecondaryContainer,
                enabled = !call.joining,
                onClick = { call.join(false) },
            )
        } else {
            RoundButton(
                icon = if (call.micOn) Icons.Filled.Mic else Icons.Filled.MicOff,
                label = if (call.micOn) "Mute" else "Unmute",
                background = if (call.micOn) Color.White.copy(alpha = 0.16f) else Color.White,
                tint = if (call.micOn) Color.White else Color(0xFF111827),
                onClick = { call.toggleMic() },
            )
            RoundButton(
                icon = if (call.camOn) Icons.Filled.Videocam else Icons.Filled.VideocamOff,
                label = if (call.camOn) "Camera off" else "Camera on",
                background = if (call.camOn) Color.White.copy(alpha = 0.16f) else Color.White,
                tint = if (call.camOn) Color.White else Color(0xFF111827),
                onClick = { call.toggleCamera() },
            )
            RoundButton(
                icon = Icons.Filled.CallEnd,
                label = "Leave call",
                background = Color(0xFFE11D48),
                tint = Color.White,
                onClick = { call.leave() },
            )
        }
    }
}

@Composable
fun RoundButton(
    icon: ImageVector,
    label: String,
    background: Color,
    tint: Color,
    size: Dp = 46.dp,
    enabled: Boolean = true,
    onClick: () -> Unit,
) {
    Box(
        Modifier
            .size(size)
            .clip(CircleShape)
            .background(if (enabled) background else background.copy(alpha = 0.4f))
            .clickable(enabled = enabled, onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        Icon(icon, contentDescription = label, tint = tint, modifier = Modifier.size(size * 0.48f))
    }
}

@Composable
fun PillButton(
    icon: ImageVector,
    label: String,
    background: Color,
    content: Color,
    enabled: Boolean = true,
    onClick: () -> Unit,
) {
    Row(
        Modifier
            .height(42.dp)
            .clip(RoundedCornerShape(50))
            .background(if (enabled) background else background.copy(alpha = 0.5f))
            .clickable(enabled = enabled, onClick = onClick)
            .padding(horizontal = 16.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Icon(icon, contentDescription = null, tint = content, modifier = Modifier.size(18.dp))
        Text(label, color = content, fontWeight = FontWeight.Bold, fontSize = 14.sp)
    }
}

private val AVATAR_COLORS =
    listOf(0xFF2563EB, 0xFF7C3AED, 0xFFDB2777, 0xFF059669, 0xFFEA580C, 0xFF0891B2, 0xFFCA8A04, 0xFF4F46E5)

fun avatarColor(name: String): Color = Color(AVATAR_COLORS[(name.hashCode() and 0x7fffffff) % AVATAR_COLORS.size])

/** Works on every Android version the app supports (java.time needs Android 8). */
private fun isoMillis(text: String?): Long? {
    if (text == null || text.length < 19) return null
    val format = java.text.SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss", java.util.Locale.US)
    format.timeZone = java.util.TimeZone.getTimeZone("UTC")
    return runCatching { format.parse(text.substring(0, 19))?.time }.getOrNull()
}

fun hasPermission(
    context: android.content.Context,
    permission: String,
) = ContextCompat.checkSelfPermission(context, permission) == PackageManager.PERMISSION_GRANTED

@Composable
private fun VideoTrackView(
    egl: EglBase,
    track: VideoTrack,
    mirror: Boolean,
    modifier: Modifier,
) {
    AndroidView(
        factory = { ctx ->
            SurfaceViewRenderer(ctx).apply {
                init(egl.eglBaseContext, null)
                setScalingType(RendererCommon.ScalingType.SCALE_ASPECT_FILL)
                setMirror(mirror)
                // Faces sit on top of the movie's surface so they stay visible around it.
                setZOrderMediaOverlay(true)
            }
        },
        modifier = modifier,
        update = { view ->
            val previous = view.tag as? VideoTrack
            if (previous !== track) {
                previous?.let { runCatching { it.removeSink(view) } }
                track.addSink(view)
                view.tag = track
            }
        },
        onRelease = { view ->
            (view.tag as? VideoTrack)?.let { runCatching { it.removeSink(view) } }
            view.release()
        },
    )
}
