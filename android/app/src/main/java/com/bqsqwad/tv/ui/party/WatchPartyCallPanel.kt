package com.bqsqwad.tv.ui.party

import android.Manifest
import android.content.pm.PackageManager
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.content.ContextCompat
import com.bqsqwad.tv.data.party.PartyException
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

/** Video and voice calls with the room. Free: phones connect straight to each other. */
@Composable
fun WatchPartyCallPanel(
    partyId: String,
    room: PartyState,
    uid: String,
    isHost: Boolean,
    repo: WatchPartyRepository,
    visible: Boolean = true,
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val engine = remember(partyId, uid) { PartyCallEngine(context, partyId, uid, repo) }
    val currentRoom by rememberUpdatedState(room)
    var inCall by remember { mutableStateOf(false) }
    var joining by remember { mutableStateOf(false) }
    var micOn by remember { mutableStateOf(true) }
    var camOn by remember { mutableStateOf(false) }
    var note by remember { mutableStateOf("") }
    var wantVideo by remember { mutableStateOf(false) }
    val mutedForMe = remember { mutableStateMapOf<String, Boolean>() }
    val me = room.participants.firstOrNull { it.uid == uid }
    val hostMutedMe = me?.hostMuted == true

    suspend fun join(withVideo: Boolean) {
        joining = true
        note = ""
        try {
            val ice = repo.iceServers(partyId)
            engine.start(withVideo, ice)
            val result = repo.callState(partyId, inCall = true, micOn = !hostMutedMe, camOn = withVideo)
            val muted = hostMutedMe || result.optBoolean("hostMuted", false)
            engine.setMic(!muted)
            micOn = !muted
            camOn = withVideo && engine.hasCamera
            inCall = true
        } catch (error: Exception) {
            if (error is kotlin.coroutines.cancellation.CancellationException) throw error
            engine.release()
            note = (error as? PartyException)?.message ?: "Could not join the call. Try again."
        } finally {
            joining = false
        }
    }

    val permissions =
        rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { granted ->
            val mic = granted[Manifest.permission.RECORD_AUDIO] ?: hasPermission(context, Manifest.permission.RECORD_AUDIO)
            if (!mic) {
                note = "Allow microphone access to join the call."
                return@rememberLauncherForActivityResult
            }
            val cam = granted[Manifest.permission.CAMERA] ?: hasPermission(context, Manifest.permission.CAMERA)
            scope.launch { join(wantVideo && cam) }
        }

    fun askToJoin(withVideo: Boolean) {
        wantVideo = withVideo
        val needed =
            buildList {
                add(Manifest.permission.RECORD_AUDIO)
                if (withVideo) add(Manifest.permission.CAMERA)
            }.filterNot { hasPermission(context, it) }
        if (needed.isEmpty()) scope.launch { join(withVideo) } else permissions.launch(needed.toTypedArray())
    }

    // A host mute turns this viewer's microphone off.
    LaunchedEffect(hostMutedMe, inCall) {
        if (inCall && hostMutedMe) {
            engine.setMic(false)
            micOn = false
            note = "The host muted your microphone."
        }
    }

    // While in the call: pick up connection messages and connect to everyone else in it.
    LaunchedEffect(inCall) {
        if (!inCall) return@LaunchedEffect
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

    DisposableEffect(engine) {
        onDispose {
            if (inCall) {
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

    // The call keeps going on other tabs; only a small bar shows there.
    if (!visible) {
        if (inCall) {
            Row(
                Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.secondaryContainer).padding(horizontal = 12.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text("In the call", modifier = Modifier.weight(1f), style = MaterialTheme.typography.bodySmall)
                TextButton(enabled = !hostMutedMe, onClick = {
                    micOn = !micOn
                    engine.setMic(micOn)
                    scope.launch { runCatching { repo.callState(partyId, micOn = micOn) } }
                }) { Text(if (micOn) "Mute" else "Unmute") }
            }
        }
        return
    }
    Column(Modifier.fillMaxSize().padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        val inCallCount = room.participants.count { it.inCall }
        Text(
            if (inCallCount > 0) "$inCallCount in the call · free, up to 6 people" else "Talk with the room · free, up to 6 people",
            style = MaterialTheme.typography.bodySmall,
        )
        if (!inCall) {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Button(enabled = !joining, onClick = { askToJoin(true) }) { Text(if (joining) "Joining…" else "Join with video") }
                OutlinedButton(enabled = !joining, onClick = { askToJoin(false) }) { Text("Voice only") }
            }
        } else {
            Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                TextButton(enabled = !hostMutedMe, onClick = {
                    micOn = !micOn
                    engine.setMic(micOn)
                    scope.launch { runCatching { repo.callState(partyId, micOn = micOn) } }
                }) { Text(if (micOn) "Mute" else "Unmute") }
                if (engine.hasCamera) {
                    TextButton(onClick = {
                        camOn = !camOn
                        engine.setCamera(camOn)
                        scope.launch { runCatching { repo.callState(partyId, camOn = camOn) } }
                    }) { Text(if (camOn) "Camera off" else "Camera on") }
                }
                TextButton(onClick = {
                    inCall = false
                    scope.launch {
                        runCatching { engine.leave() }
                        runCatching { repo.callState(partyId, inCall = false) }
                    }
                }) { Text("Leave call", color = MaterialTheme.colorScheme.error) }
            }
        }
        if (note.isNotBlank()) Text(note, style = MaterialTheme.typography.bodySmall)
        if (inCall) {
            val others = room.participants.filter { it.uid != uid && it.inCall }
            LazyVerticalGrid(columns = GridCells.Fixed(2), horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                item { VideoTile(engine.eglBase, engine.localVideo.value.takeIf { camOn }, "You", mirror = true) }
                items(others.distinctBy { it.uid }, key = { it.uid }) { p ->
                    Column {
                        VideoTile(engine.eglBase, engine.remoteVideo[p.uid].takeIf { p.camOn }, p.name, mirror = false)
                        if (engine.failed[p.uid] == true) {
                            Text("Can't connect to ${p.name} on this network.", style = MaterialTheme.typography.labelSmall)
                        }
                        Row {
                            TextButton(onClick = {
                                val muted = !(mutedForMe[p.uid] ?: false)
                                mutedForMe[p.uid] = muted
                                engine.muteForMe(p.uid, muted)
                            }) { Text(if (mutedForMe[p.uid] == true) "Unmute for me" else "Mute for me") }
                            if (isHost) {
                                TextButton(onClick = {
                                    scope.launch { runCatching { repo.callMute(partyId, p.uid, !p.hostMuted) } }
                                }) { Text(if (p.hostMuted) "Allow mic" else "Mute for all") }
                            }
                        }
                    }
                }
            }
        }
    }
}

/** Works on every Android version the app supports (java.time needs Android 8). */
private fun isoMillis(text: String?): Long? {
    if (text == null || text.length < 19) return null
    val format = java.text.SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss", java.util.Locale.US)
    format.timeZone = java.util.TimeZone.getTimeZone("UTC")
    return runCatching { format.parse(text.substring(0, 19))?.time }.getOrNull()
}

private fun hasPermission(
    context: android.content.Context,
    permission: String,
) = ContextCompat.checkSelfPermission(context, permission) == PackageManager.PERMISSION_GRANTED

@Composable
private fun VideoTile(
    egl: EglBase,
    track: VideoTrack?,
    name: String,
    mirror: Boolean,
) {
    Box(
        Modifier
            .fillMaxWidth()
            .aspectRatio(16f / 9f)
            .clip(RoundedCornerShape(10.dp))
            .background(Color(0xFF1E293B)),
        contentAlignment = Alignment.Center,
    ) {
        if (track != null) {
            AndroidView(
                factory = { ctx ->
                    SurfaceViewRenderer(ctx).apply {
                        init(egl.eglBaseContext, null)
                        setScalingType(RendererCommon.ScalingType.SCALE_ASPECT_FILL)
                        setMirror(mirror)
                    }
                },
                modifier = Modifier.fillMaxSize(),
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
        } else {
            Text(name.take(1).uppercase(), color = Color(0xFFCBD5E1), fontWeight = FontWeight.Bold)
        }
        Text(
            name,
            color = Color.White,
            style = MaterialTheme.typography.labelSmall,
            modifier =
                Modifier
                    .align(Alignment.BottomStart)
                    .padding(4.dp)
                    .background(Color(0x99000000), RoundedCornerShape(4.dp))
                    .padding(horizontal = 4.dp),
        )
    }
}
