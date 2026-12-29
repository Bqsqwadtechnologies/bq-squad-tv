package com.bqsqwad.tv.ui.party

import android.content.Context
import android.media.MediaPlayer
import android.media.MediaRecorder
import android.os.Build
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.bqsqwad.tv.data.party.WatchPartyRepository
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.File

const val VOICE_NOTE_MAX_MS = 60_000L

/** Records one voice note at a time: small AAC files, up to 60 seconds. */
@Stable
class VoiceNoteRecorder(
    private val context: Context,
) {
    var recording by mutableStateOf(false)
        private set
    var startedAt by mutableLongStateOf(0L)
        private set
    private var recorder: MediaRecorder? = null
    private var file: File? = null

    /** Called when the 60 seconds run out, so the note is sent by itself. */
    var onLimitReached: () -> Unit = {}

    fun start(): Boolean {
        if (recording) return true
        val out = File(context.cacheDir, "party_voice_${System.currentTimeMillis()}.m4a")
        val rec =
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                MediaRecorder(context)
            } else {
                @Suppress("DEPRECATION")
                MediaRecorder()
            }
        return try {
            rec.setAudioSource(MediaRecorder.AudioSource.MIC)
            rec.setOutputFormat(MediaRecorder.OutputFormat.MPEG_4)
            rec.setAudioEncoder(MediaRecorder.AudioEncoder.AAC)
            rec.setAudioChannels(1)
            rec.setAudioSamplingRate(22_050)
            rec.setAudioEncodingBitRate(32_000)
            rec.setMaxDuration(VOICE_NOTE_MAX_MS.toInt())
            rec.setOutputFile(out.absolutePath)
            rec.setOnInfoListener { _, what, _ ->
                if (what == MediaRecorder.MEDIA_RECORDER_INFO_MAX_DURATION_REACHED) onLimitReached()
            }
            rec.prepare()
            rec.start()
            recorder = rec
            file = out
            startedAt = System.currentTimeMillis()
            recording = true
            true
        } catch (error: Exception) {
            runCatching { rec.release() }
            out.delete()
            false
        }
    }

    /** Stops recording. Returns the audio and its length, or null when cancelled or too short. */
    fun stop(keep: Boolean): Pair<ByteArray, Long>? {
        val rec = recorder ?: return null
        val out = file
        val duration = (System.currentTimeMillis() - startedAt).coerceAtMost(VOICE_NOTE_MAX_MS)
        recorder = null
        file = null
        recording = false
        val stopped = runCatching { rec.stop() }.isSuccess
        runCatching { rec.release() }
        val result =
            if (keep && stopped && out != null && duration >= 700L && out.length() > 200L) {
                runCatching { out.readBytes() }.getOrNull()?.let { it to duration }
            } else {
                null
            }
        out?.delete()
        return result
    }

    fun release() {
        stop(keep = false)
    }
}

/** Plays voice notes from the chat, one at a time, downloading each only once. */
@Stable
class VoiceNotePlayer(
    private val context: Context,
    private val repo: WatchPartyRepository,
    private val partyId: String,
) {
    var playingId by mutableStateOf<String?>(null)
        private set
    var loadingId by mutableStateOf<String?>(null)
        private set
    var progress by mutableFloatStateOf(0f)
        private set
    var failedId by mutableStateOf<String?>(null)
        private set
    private var player: MediaPlayer? = null

    suspend fun toggle(voiceId: String) {
        if (playingId == voiceId) {
            stop()
            return
        }
        stop()
        failedId = null
        loadingId = voiceId
        try {
            val file = File(context.cacheDir, "party_voice_in_$voiceId.m4a")
            if (!file.exists() || file.length() == 0L) {
                val bytes = repo.voiceNoteAudio(partyId, voiceId)
                withContext(Dispatchers.IO) { file.writeBytes(bytes) }
            }
            val mp = MediaPlayer()
            mp.setDataSource(file.absolutePath)
            withContext(Dispatchers.IO) { mp.prepare() }
            mp.setOnCompletionListener {
                playingId = null
                progress = 0f
                it.release()
                if (player === it) player = null
            }
            mp.start()
            player = mp
            playingId = voiceId
        } catch (error: Exception) {
            if (error is kotlin.coroutines.cancellation.CancellationException) throw error
            failedId = voiceId
        } finally {
            loadingId = null
        }
    }

    /** Called about every 200 ms by the chat to move the progress bar. */
    fun tick() {
        val mp = player ?: return
        runCatching {
            val total = mp.duration
            if (total > 0) progress = mp.currentPosition.toFloat() / total
        }
    }

    fun stop() {
        player?.let {
            runCatching { it.stop() }
            runCatching { it.release() }
        }
        player = null
        playingId = null
        progress = 0f
    }
}

fun formatClock(ms: Long): String {
    val total = (ms / 1000).coerceAtLeast(0)
    val h = total / 3600
    val m = (total % 3600) / 60
    val s = total % 60
    return if (h > 0) "%d:%02d:%02d".format(h, m, s) else "%d:%02d".format(m, s)
}
