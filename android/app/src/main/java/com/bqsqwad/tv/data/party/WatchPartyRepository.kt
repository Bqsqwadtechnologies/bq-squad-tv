package com.bqsqwad.tv.data.party

import com.bqsqwad.tv.BuildConfig
import com.bqsqwad.tv.data.auth.freshIdToken
import com.bqsqwad.tv.data.security.FirebaseAppCheckInterceptor
import com.google.firebase.auth.FirebaseAuth
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.TimeUnit

data class PartyParticipant(
    val uid: String,
    val name: String,
    val isHost: Boolean,
    val inCall: Boolean,
    val micOn: Boolean,
    val camOn: Boolean,
    val hostMuted: Boolean,
    val lastHeartbeat: String? = null,
)

data class PartySponsor(
    val payerUid: String,
    val payerName: String,
)

data class PartyQueueItem(
    val id: String,
    val contentAssetId: String,
    val title: String,
    val posterUrl: String?,
    val addedByUid: String,
    val addedByName: String,
)

data class PartyChatMessage(
    val id: String,
    val senderUid: String,
    val senderName: String,
    val isHost: Boolean,
    val message: String,
    /** "voice" for a voice note; otherwise a text message. */
    val kind: String = "text",
    val voiceId: String? = null,
    val durationMs: Long = 0L,
    val createdAt: String = "",
) {
    val isVoice: Boolean get() = kind == "voice" && !voiceId.isNullOrBlank()
}

data class PartyState(
    val id: String,
    val roomCode: String,
    val title: String,
    val posterUrl: String?,
    val channelId: String,
    val contentAssetId: String?,
    val hostUid: String,
    val hostName: String,
    val status: String,
    val playbackState: String,
    val currentTime: Double,
    val syncedAt: String,
    val controlledBy: String,
    val everyoneControls: Boolean,
    val controllerUids: List<String>,
    val maxParticipants: Int,
    val participants: List<PartyParticipant>,
    val sponsors: Map<String, PartySponsor>,
    val queue: List<PartyQueueItem>,
    val chat: List<PartyChatMessage>,
    /** When the chat last changed; null from servers that do not send it. */
    val lastChatAt: String? = null,
    val chatUnchanged: Boolean = false,
) {
    fun canControl(uid: String) = hostUid == uid || everyoneControls || controllerUids.contains(uid)

    /** Whose wallet should pay for this viewer's stream right now. */
    fun payerFor(uid: String) = sponsors[uid]?.payerUid ?: uid

    /** The title viewers stream: the movie, or the channel for live TV. */
    val titleKey: String get() = contentAssetId ?: channelId
}

data class SearchTitle(
    val id: String,
    val title: String,
    val posterUrl: String?,
)

/** A party request the server refused, with copy that is safe to show. */
class PartyException(
    message: String,
    val code: String?,
) : Exception(message)

/** The same watch-party API the website uses. */
class WatchPartyRepository {
    private val client =
        OkHttpClient
            .Builder()
            .addInterceptor(FirebaseAppCheckInterceptor())
            .connectTimeout(15, TimeUnit.SECONDS)
            .readTimeout(20, TimeUnit.SECONDS)
            .build()
    private val base = BuildConfig.API_BASE_URL.trimEnd('/') + "/"
    private val json = "application/json".toMediaType()

    val currentUid: String get() =
        FirebaseAuth
            .getInstance()
            .currentUser
            ?.uid
            .orEmpty()

    private suspend fun bearer(): String? {
        val user = FirebaseAuth.getInstance().currentUser ?: return null
        val token = runCatching { user.freshIdToken() }.getOrNull() ?: return null
        return "Bearer $token"
    }

    private suspend fun send(request: Request.Builder): JSONObject =
        withContext(Dispatchers.IO) {
            bearer()?.let { request.header("Authorization", it) }
            client.newCall(request.build()).execute().use { response ->
                val text = response.body.string()
                val body = runCatching { JSONObject(text) }.getOrElse { JSONObject() }
                if (!response.isSuccessful) {
                    throw PartyException(
                        body.optString("message").ifBlank { "That did not work. Try again." },
                        body.optString("code").ifBlank { body.optString("error").ifBlank { null } },
                    )
                }
                body
            }
        }

    // The chat this app already has, so the server can skip sending (and reading) it again.
    private var chatPartyId: String? = null
    private var chatSince: String? = null
    private var chatKept: List<PartyChatMessage> = emptyList()

    suspend fun load(partyId: String): PartyState {
        val since = if (chatPartyId == partyId) chatSince else null
        val url =
            base + "v1/watch-parties/" + partyId +
                (since?.let { "?chatSince=" + java.net.URLEncoder.encode(it, "UTF-8") } ?: "")
        val state = parse(send(Request.Builder().url(url).get()))
        if (state.chatUnchanged && chatPartyId == partyId) return state.copy(chat = chatKept)
        chatPartyId = partyId
        chatSince = state.lastChatAt
        chatKept = state.chat
        return state
    }

    suspend fun action(
        partyId: String,
        body: JSONObject,
    ): JSONObject =
        send(
            Request
                .Builder()
                .url(base + "v1/watch-parties/" + partyId)
                .post(body.toString().toRequestBody(json)),
        )

    /** Finds the room for a code a friend shared, the same lookup the website's Join page uses. */
    suspend fun findPartyIdByCode(code: String): String {
        val clean = code.uppercase().filter { it.isLetterOrDigit() }
        if (clean.length < 4) throw PartyException("Enter the room code your friend shared with you.", "BAD_CODE")
        val url =
            (base + "v1/watch-parties")
                .toHttpUrl()
                .newBuilder()
                .addQueryParameter("code", clean)
                .build()
        val body = send(Request.Builder().url(url).get())
        return body.optString("id").ifBlank { body.optString("partyId") }.ifBlank {
            throw PartyException("No active watch party found with this room code.", "ROOM_NOT_FOUND")
        }
    }

    /**
     * Blocks the person who wrote [messageId] in this room. The block is stored on the server
     * under this account, so it also applies on the website (and the other way round).
     */
    suspend fun blockChatSender(
        partyId: String,
        messageId: String,
    ): String {
        val body =
            JSONObject()
                .put("kind", "party_chat")
                .put("id", messageId)
                .put("contextId", partyId)
        val result =
            send(
                Request
                    .Builder()
                    .url(base + "v1/user/blocks")
                    .post(body.toString().toRequestBody(json)),
            )
        // Reload the whole chat next time so the server's block filter applies to old messages too.
        chatPartyId = null
        chatSince = null
        chatKept = emptyList()
        return result.optString("message").ifBlank { "Blocked. You won't see their messages." }
    }

    suspend fun join(partyId: String) = action(partyId, JSONObject().put("action", "join"))

    suspend fun presence(partyId: String) = action(partyId, JSONObject().put("action", "heartbeat"))

    suspend fun chat(
        partyId: String,
        message: String,
    ) = action(partyId, JSONObject().put("action", "chat").put("message", message))

    /** Sends a recorded voice note (AAC in MP4, up to 60 seconds) to the room's chat. */
    suspend fun voiceNote(
        partyId: String,
        audio: ByteArray,
        durationMs: Long,
    ) = action(
        partyId,
        JSONObject()
            .put("action", "voice_note")
            .put("audio", android.util.Base64.encodeToString(audio, android.util.Base64.NO_WRAP))
            .put("audioMimeType", "audio/mp4")
            .put("durationMs", durationMs.coerceIn(500L, 60_000L)),
    )

    /** Downloads a voice note; only people in the room can hear it. */
    suspend fun voiceNoteAudio(
        partyId: String,
        voiceId: String,
    ): ByteArray =
        withContext(Dispatchers.IO) {
            val request = Request.Builder().url(base + "v1/watch-parties/" + partyId + "/voice/" + voiceId).get()
            bearer()?.let { request.header("Authorization", it) }
            client.newCall(request.build()).execute().use { response ->
                if (!response.isSuccessful) throw PartyException("This voice note could not be played.", "VOICE_NOTE")
                response.body.bytes()
            }
        }

    suspend fun sync(
        partyId: String,
        playing: Boolean,
        seconds: Double,
    ) = action(
        partyId,
        JSONObject()
            .put("action", "sync")
            .put("playbackState", if (playing) "playing" else "paused")
            .put("currentTime", seconds.coerceAtLeast(0.0)),
    )

    suspend fun sponsor(
        partyId: String,
        targetUids: List<String>,
        pay: Boolean,
    ) = action(
        partyId,
        JSONObject().put("action", if (pay) "sponsor" else "unsponsor").put("targetUids", JSONArray(targetUids)),
    )

    suspend fun setControl(
        partyId: String,
        targetUid: String,
        allow: Boolean,
    ) = action(partyId, JSONObject().put("action", "set_control").put("targetUid", targetUid).put("canControl", allow))

    suspend fun kick(
        partyId: String,
        targetUid: String,
    ) = action(partyId, JSONObject().put("action", "kick").put("targetUid", targetUid))

    suspend fun end(partyId: String) = action(partyId, JSONObject().put("action", "end"))

    suspend fun queueAdd(
        partyId: String,
        contentAssetId: String,
    ) = action(partyId, JSONObject().put("action", "queue_add").put("contentAssetId", contentAssetId))

    suspend fun queueRemove(
        partyId: String,
        itemId: String,
    ) = action(partyId, JSONObject().put("action", "queue_remove").put("itemId", itemId))

    suspend fun queuePlay(
        partyId: String,
        itemId: String,
    ) = action(partyId, JSONObject().put("action", "queue_play").put("itemId", itemId))

    /** Movies, series and videos matching [query], for Up next. */
    suspend fun searchTitles(query: String): List<SearchTitle> {
        val url =
            (base + "v1/catalog/search")
                .toHttpUrl()
                .newBuilder()
                .addQueryParameter("q", query.take(100))
                .build()
        val body = send(Request.Builder().url(url).get())
        val titles = body.optJSONArray("titles") ?: JSONArray()
        return (0 until minOf(titles.length(), 10)).mapNotNull { i ->
            val t = titles.optJSONObject(i) ?: return@mapNotNull null
            SearchTitle(t.optString("id"), t.optString("title", "Untitled"), t.optString("posterUrl").ifBlank { null })
        }
    }

    // --- Calls: the server only passes short connection messages between phones. ---

    suspend fun callState(
        partyId: String,
        inCall: Boolean? = null,
        micOn: Boolean? = null,
        camOn: Boolean? = null,
    ): JSONObject {
        val body = JSONObject().put("action", "call_state")
        inCall?.let { body.put("inCall", it) }
        micOn?.let { body.put("micOn", it) }
        camOn?.let { body.put("camOn", it) }
        return action(partyId, body)
    }

    suspend fun callMute(
        partyId: String,
        targetUid: String,
        muted: Boolean,
    ) = action(partyId, JSONObject().put("action", "call_mute").put("targetUid", targetUid).put("muted", muted))

    suspend fun signal(
        partyId: String,
        targetUid: String,
        kind: String,
        sdp: String,
    ) = action(
        partyId,
        JSONObject()
            .put("action", "signal")
            .put("targetUid", targetUid)
            .put("kind", kind)
            .put("sdp", sdp),
    )

    suspend fun signals(partyId: String): List<Triple<String, String, String>> {
        val list = action(partyId, JSONObject().put("action", "signals")).optJSONArray("messages") ?: JSONArray()
        return (0 until list.length()).mapNotNull { i ->
            val m = list.optJSONObject(i) ?: return@mapNotNull null
            Triple(m.optString("from"), m.optString("kind"), m.optString("sdp"))
        }
    }

    /** Free STUN, plus a relay only when the server has one switched on. */
    suspend fun iceServers(partyId: String): JSONArray =
        runCatching { action(partyId, JSONObject().put("action", "ice_servers")).optJSONArray("iceServers") }
            .getOrNull() ?: JSONArray()

    companion object {
        fun parse(o: JSONObject): PartyState {
            val participants = o.optJSONArray("participants") ?: JSONArray()
            val sponsors = o.optJSONObject("sponsors") ?: JSONObject()
            val queue = o.optJSONArray("queue") ?: JSONArray()
            val chat = o.optJSONArray("chatMessages") ?: JSONArray()
            val controllers = o.optJSONArray("controllerUids") ?: JSONArray()
            return PartyState(
                id = o.optString("id"),
                roomCode = o.optString("roomCode"),
                title = o.optString("title", "Watch party"),
                posterUrl = o.optString("posterUrl").ifBlank { null }.takeIf { it != "null" },
                channelId = o.optString("channelId"),
                contentAssetId = o.optString("contentAssetId").ifBlank { null }.takeIf { it != "null" },
                hostUid = o.optString("hostUid"),
                hostName = o.optString("hostName", "Host"),
                status = o.optString("status", "active"),
                playbackState = o.optString("playbackState", "paused"),
                currentTime = o.optDouble("currentTime", 0.0).takeIf { !it.isNaN() } ?: 0.0,
                syncedAt = o.optString("syncedAt"),
                controlledBy = o.optString("controlledBy"),
                everyoneControls = o.optBoolean("everyoneControls", false),
                controllerUids = (0 until controllers.length()).map { controllers.optString(it) },
                maxParticipants = o.optInt("maxParticipants", 20),
                participants =
                    (0 until participants.length()).mapNotNull { i ->
                        val p = participants.optJSONObject(i) ?: return@mapNotNull null
                        PartyParticipant(
                            uid = p.optString("uid"),
                            name = p.optString("name", "Viewer"),
                            isHost = p.optBoolean("isHost", false),
                            inCall = p.optBoolean("inCall", false),
                            micOn = p.optBoolean("micOn", false),
                            camOn = p.optBoolean("camOn", false),
                            hostMuted = p.optBoolean("hostMuted", false),
                            lastHeartbeat = p.optString("lastHeartbeat").ifBlank { null },
                        )
                    },
                sponsors =
                    sponsors
                        .keys()
                        .asSequence()
                        .mapNotNull { uid ->
                            val s = sponsors.optJSONObject(uid) ?: return@mapNotNull null
                            uid to PartySponsor(s.optString("payerUid"), s.optString("payerName", "Viewer"))
                        }.toMap(),
                queue =
                    (0 until queue.length()).mapNotNull { i ->
                        val q = queue.optJSONObject(i) ?: return@mapNotNull null
                        PartyQueueItem(
                            id = q.optString("id"),
                            contentAssetId = q.optString("contentAssetId"),
                            title = q.optString("title", "Untitled"),
                            posterUrl = q.optString("posterUrl").ifBlank { null }.takeIf { it != "null" },
                            addedByUid = q.optString("addedByUid"),
                            addedByName = q.optString("addedByName", "Viewer"),
                        )
                    },
                chat =
                    (0 until chat.length()).mapNotNull { i ->
                        val m = chat.optJSONObject(i) ?: return@mapNotNull null
                        PartyChatMessage(
                            id = m.optString("id"),
                            senderUid = m.optString("senderUid"),
                            senderName = m.optString("senderName", "Viewer"),
                            isHost = m.optBoolean("isHost", false),
                            message = m.optString("message"),
                            kind = m.optString("kind", "text").ifBlank { "text" },
                            voiceId = m.optString("voiceId").ifBlank { null }?.takeIf { it != "null" },
                            durationMs = m.optLong("durationMs", 0L),
                            createdAt = m.optString("createdAt"),
                        )
                    },
                lastChatAt = if (o.has("lastChatAt")) o.optString("lastChatAt") else null,
                chatUnchanged = o.optBoolean("chatUnchanged", false),
            )
        }
    }
}
