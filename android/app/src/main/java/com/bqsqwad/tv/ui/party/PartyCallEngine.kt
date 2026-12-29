package com.bqsqwad.tv.ui.party

import android.content.Context
import android.media.AudioManager
import android.os.Handler
import android.os.Looper
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import com.bqsqwad.tv.data.party.WatchPartyRepository
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONArray
import org.webrtc.AudioTrack
import org.webrtc.Camera2Enumerator
import org.webrtc.CameraVideoCapturer
import org.webrtc.DataChannel
import org.webrtc.DefaultVideoDecoderFactory
import org.webrtc.DefaultVideoEncoderFactory
import org.webrtc.EglBase
import org.webrtc.IceCandidate
import org.webrtc.MediaConstraints
import org.webrtc.MediaStream
import org.webrtc.MediaStreamTrack
import org.webrtc.PeerConnection
import org.webrtc.PeerConnectionFactory
import org.webrtc.RtpReceiver
import org.webrtc.RtpTransceiver
import org.webrtc.SdpObserver
import org.webrtc.SessionDescription
import org.webrtc.SurfaceTextureHelper
import org.webrtc.VideoSource
import org.webrtc.VideoTrack
import org.webrtc.audio.JavaAudioDeviceModule
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

/**
 * Free device-to-device calls, the same way the website does them: the server only passes the
 * short connection messages, and the person with the smaller id starts each connection.
 */
class PartyCallEngine(
    private val context: Context,
    private val partyId: String,
    private val myUid: String,
    private val repo: WatchPartyRepository,
) {
    val eglBase: EglBase = EglBase.create()
    val remoteVideo = mutableStateMapOf<String, VideoTrack>()
    val remoteAudio = mutableStateMapOf<String, AudioTrack>()
    val failed = mutableStateMapOf<String, Boolean>()
    val localVideo = mutableStateOf<VideoTrack?>(null)

    private val main = Handler(Looper.getMainLooper())
    private val peers = mutableMapOf<String, PeerConnection>()
    private val gathered = mutableMapOf<String, CompletableDeferred<Unit>>()
    private var factory: PeerConnectionFactory? = null
    private var audioTrack: AudioTrack? = null
    private var videoTrack: VideoTrack? = null
    private var videoSource: VideoSource? = null
    private var capturer: CameraVideoCapturer? = null
    private var textureHelper: SurfaceTextureHelper? = null
    private var iceServers: List<PeerConnection.IceServer> = defaultIce()

    private fun defaultIce() =
        listOf(
            PeerConnection.IceServer
                .builder(listOf("stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302"))
                .createIceServer(),
        )

    fun start(
        withVideo: Boolean,
        ice: JSONArray,
    ) {
        PeerConnectionFactory.initialize(
            PeerConnectionFactory.InitializationOptions.builder(context.applicationContext).createInitializationOptions(),
        )
        val f =
            PeerConnectionFactory
                .builder()
                .setVideoEncoderFactory(DefaultVideoEncoderFactory(eglBase.eglBaseContext, true, true))
                .setVideoDecoderFactory(DefaultVideoDecoderFactory(eglBase.eglBaseContext))
                .setAudioDeviceModule(
                    JavaAudioDeviceModule
                        .builder(context.applicationContext)
                        .setUseHardwareAcousticEchoCanceler(true)
                        .setUseHardwareNoiseSuppressor(true)
                        .createAudioDeviceModule(),
                ).createPeerConnectionFactory()
        factory = f
        parseIce(ice)?.let { iceServers = it }
        audioTrack = f.createAudioTrack("bq_audio", f.createAudioSource(MediaConstraints()))
        if (withVideo) startCamera(f)
        (context.getSystemService(Context.AUDIO_SERVICE) as? AudioManager)?.let {
            it.mode = AudioManager.MODE_IN_COMMUNICATION
            @Suppress("DEPRECATION")
            it.isSpeakerphoneOn = true
        }
    }

    private fun parseIce(list: JSONArray): List<PeerConnection.IceServer>? {
        val out =
            (0 until list.length()).mapNotNull { i ->
                val o = list.optJSONObject(i) ?: return@mapNotNull null
                val raw = o.opt("urls")
                val urls =
                    when (raw) {
                        is JSONArray -> (0 until raw.length()).map { raw.optString(it) }
                        is String -> listOf(raw)
                        else -> emptyList()
                    }.filter { it.isNotBlank() }
                if (urls.isEmpty()) return@mapNotNull null
                val b = PeerConnection.IceServer.builder(urls)
                o.optString("username").takeIf { it.isNotBlank() }?.let { b.setUsername(it) }
                o.optString("credential").takeIf { it.isNotBlank() }?.let { b.setPassword(it) }
                b.createIceServer()
            }
        return out.ifEmpty { null }
    }

    private fun startCamera(f: PeerConnectionFactory) {
        val enumerator = Camera2Enumerator(context)
        val name =
            enumerator.deviceNames.firstOrNull { enumerator.isFrontFacing(it) }
                ?: enumerator.deviceNames.firstOrNull()
                ?: return
        val cam = enumerator.createCapturer(name, null) ?: return
        val helper = SurfaceTextureHelper.create("bq_camera", eglBase.eglBaseContext)
        val source = f.createVideoSource(false)
        cam.initialize(helper, context, source.capturerObserver)
        cam.startCapture(640, 360, 24)
        capturer = cam
        textureHelper = helper
        videoSource = source
        val track = f.createVideoTrack("bq_video", source)
        videoTrack = track
        localVideo.value = track
    }

    fun setMic(on: Boolean) {
        audioTrack?.setEnabled(on)
    }

    fun setCamera(on: Boolean) {
        videoTrack?.setEnabled(on)
        if (on) capturer?.startCapture(640, 360, 24) else runCatching { capturer?.stopCapture() }
    }

    val hasCamera: Boolean get() = videoTrack != null

    fun muteForMe(
        uid: String,
        muted: Boolean,
    ) {
        remoteAudio[uid]?.setVolume(if (muted) 0.0 else 1.0)
    }

    private fun observer(uid: String) =
        object : PeerConnection.Observer {
            override fun onSignalingChange(state: PeerConnection.SignalingState?) = Unit

            override fun onIceConnectionChange(state: PeerConnection.IceConnectionState?) {
                main.post {
                    if (state == PeerConnection.IceConnectionState.FAILED) failed[uid] = true
                    if (state == PeerConnection.IceConnectionState.CONNECTED) failed[uid] = false
                }
            }

            override fun onIceConnectionReceivingChange(receiving: Boolean) = Unit

            override fun onIceGatheringChange(state: PeerConnection.IceGatheringState?) {
                if (state == PeerConnection.IceGatheringState.COMPLETE) gathered[uid]?.complete(Unit)
            }

            override fun onIceCandidate(candidate: IceCandidate?) = Unit

            override fun onIceCandidatesRemoved(candidates: Array<out IceCandidate>?) = Unit

            override fun onAddStream(stream: MediaStream?) = Unit

            override fun onRemoveStream(stream: MediaStream?) = Unit

            override fun onDataChannel(channel: DataChannel?) = Unit

            override fun onRenegotiationNeeded() = Unit

            override fun onAddTrack(
                receiver: RtpReceiver?,
                streams: Array<out MediaStream>?,
            ) {
                when (val track = receiver?.track()) {
                    is VideoTrack -> main.post { remoteVideo[uid] = track }
                    is AudioTrack -> main.post { remoteAudio[uid] = track }
                    else -> Unit
                }
            }
        }

    private fun makePeer(uid: String): PeerConnection? {
        closePeer(uid)
        val f = factory ?: return null
        val config =
            PeerConnection.RTCConfiguration(iceServers).apply {
                sdpSemantics = PeerConnection.SdpSemantics.UNIFIED_PLAN
            }
        val pc = f.createPeerConnection(config, observer(uid)) ?: return null
        gathered[uid] = CompletableDeferred()
        audioTrack?.let { pc.addTrack(it, listOf("bq_local")) }
        val video = videoTrack
        if (video != null) {
            pc.addTrack(video, listOf("bq_local"))
        } else {
            pc.addTransceiver(
                MediaStreamTrack.MediaType.MEDIA_TYPE_VIDEO,
                RtpTransceiver.RtpTransceiverInit(RtpTransceiver.RtpTransceiverDirection.RECV_ONLY),
            )
        }
        peers[uid] = pc
        return pc
    }

    fun closePeer(uid: String) {
        peers.remove(uid)?.let { runCatching { it.close() } }
        gathered.remove(uid)
        main.post {
            remoteVideo.remove(uid)
            remoteAudio.remove(uid)
        }
    }

    private suspend fun waitForIce(uid: String) {
        withTimeoutOrNull(3_000) { gathered[uid]?.await() }
    }

    private suspend fun create(
        pc: PeerConnection,
        offer: Boolean,
    ): SessionDescription =
        suspendCancellableCoroutine { cont ->
            val observer =
                object : SdpObserver {
                    override fun onCreateSuccess(desc: SessionDescription?) {
                        if (desc != null) cont.resume(desc) else cont.resumeWithException(IllegalStateException("No description"))
                    }

                    override fun onSetSuccess() = Unit

                    override fun onCreateFailure(error: String?) = cont.resumeWithException(IllegalStateException(error ?: "Create failed"))

                    override fun onSetFailure(error: String?) = Unit
                }
            val constraints =
                MediaConstraints().apply {
                    mandatory.add(MediaConstraints.KeyValuePair("OfferToReceiveAudio", "true"))
                    mandatory.add(MediaConstraints.KeyValuePair("OfferToReceiveVideo", "true"))
                }
            if (offer) pc.createOffer(observer, constraints) else pc.createAnswer(observer, constraints)
        }

    private suspend fun setDescription(
        pc: PeerConnection,
        desc: SessionDescription,
        local: Boolean,
    ) = suspendCancellableCoroutine { cont ->
        val observer =
            object : SdpObserver {
                override fun onCreateSuccess(desc: SessionDescription?) = Unit

                override fun onSetSuccess() = cont.resume(Unit)

                override fun onCreateFailure(error: String?) = Unit

                override fun onSetFailure(error: String?) = cont.resumeWithException(IllegalStateException(error ?: "Set failed"))
            }
        if (local) pc.setLocalDescription(observer, desc) else pc.setRemoteDescription(observer, desc)
    }

    private suspend fun callPeer(uid: String) {
        val pc = makePeer(uid) ?: return
        setDescription(pc, create(pc, offer = true), local = true)
        waitForIce(uid)
        repo.signal(partyId, uid, "offer", pc.localDescription?.description.orEmpty())
    }

    private suspend fun handle(
        from: String,
        kind: String,
        sdp: String,
    ) {
        when (kind) {
            "bye" -> closePeer(from)
            "offer" -> {
                val pc = makePeer(from) ?: return
                setDescription(pc, SessionDescription(SessionDescription.Type.OFFER, sdp), local = false)
                setDescription(pc, create(pc, offer = false), local = true)
                waitForIce(from)
                repo.signal(partyId, from, "answer", pc.localDescription?.description.orEmpty())
            }
            "answer" -> {
                val pc = peers[from] ?: return
                if (pc.signalingState() == PeerConnection.SignalingState.HAVE_LOCAL_OFFER) {
                    setDescription(pc, SessionDescription(SessionDescription.Type.ANSWER, sdp), local = false)
                }
            }
        }
    }

    private var lastMessageAt = System.currentTimeMillis()

    /**
     * One round: pick up connection messages and connect to everyone else in the call.
     * Returns true once everyone is connected and nothing new has arrived for a while, so the
     * caller can check less often.
     */
    suspend fun tick(peerUids: Set<String>): Boolean {
        val messages = repo.signals(partyId)
        if (messages.isNotEmpty()) lastMessageAt = System.currentTimeMillis()
        for ((from, kind, sdp) in messages) {
            runCatching { handle(from, kind, sdp) }
        }
        for (uid in peers.keys.toList()) if (uid !in peerUids) closePeer(uid)
        for (uid in peerUids) {
            if (!peers.containsKey(uid) && myUid < uid) runCatching { callPeer(uid) }
        }
        return System.currentTimeMillis() - lastMessageAt > 20_000 &&
            peerUids.all { peers[it]?.connectionState() == PeerConnection.PeerConnectionState.CONNECTED }
    }

    suspend fun leave() {
        for (uid in peers.keys.toList()) {
            runCatching { repo.signal(partyId, uid, "bye", "") }
            closePeer(uid)
        }
        release()
    }

    fun release() {
        peers.values.forEach { runCatching { it.close() } }
        peers.clear()
        runCatching { capturer?.stopCapture() }
        capturer?.dispose()
        capturer = null
        textureHelper?.dispose()
        textureHelper = null
        videoSource?.dispose()
        videoSource = null
        videoTrack = null
        audioTrack = null
        localVideo.value = null
        factory?.dispose()
        factory = null
        (context.getSystemService(Context.AUDIO_SERVICE) as? AudioManager)?.mode = AudioManager.MODE_NORMAL
        main.post {
            remoteVideo.clear()
            remoteAudio.clear()
            failed.clear()
        }
    }
}
