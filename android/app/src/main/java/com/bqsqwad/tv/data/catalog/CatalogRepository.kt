package com.bqsqwad.tv.data.catalog

import android.content.Context
import androidx.room.Room
import com.bqsqwad.tv.BuildConfig
import com.bqsqwad.tv.data.auth.freshIdToken
import com.bqsqwad.tv.data.cache.BqTvDatabase
import com.bqsqwad.tv.data.cache.CachedChannel
import com.bqsqwad.tv.data.security.FirebaseAppCheckInterceptor
import com.google.firebase.auth.FirebaseAuth
import com.squareup.moshi.Moshi
import com.squareup.moshi.kotlin.reflect.KotlinJsonAdapterFactory
import okhttp3.OkHttpClient
import org.json.JSONObject
import retrofit2.HttpException
import retrofit2.Retrofit
import retrofit2.converter.moshi.MoshiConverterFactory
import java.io.IOException
import java.util.concurrent.TimeUnit

class CatalogRepository(
    context: Context,
) {
    private val database by lazy {
        Room
            .databaseBuilder(
                context.applicationContext,
                BqTvDatabase::class.java,
                "bq-sqwad-tv.db",
            ).fallbackToDestructiveMigration()
            .build()
    }
    private val api: CatalogApi by lazy {
        require(!BuildConfig.API_BASE_URL.contains(".invalid")) {
            "Catalog service is not configured. Set API_BASE_URL in android/local.properties."
        }
        Retrofit
            .Builder()
            .baseUrl(BuildConfig.API_BASE_URL.trimEnd('/') + "/")
            .client(
                OkHttpClient
                    .Builder()
                    .addInterceptor(FirebaseAppCheckInterceptor())
                    .connectTimeout(12, TimeUnit.SECONDS)
                    .readTimeout(18, TimeUnit.SECONDS)
                    .build(),
            ).addConverterFactory(
                MoshiConverterFactory.create(Moshi.Builder().add(KotlinJsonAdapterFactory()).build()),
            ).build()
            .create(CatalogApi::class.java)
    }

    private suspend fun bearer(): String {
        val user = FirebaseAuth.getInstance().currentUser ?: return ""
        val token = user.freshIdToken() ?: return ""
        return "Bearer " + token
    }

    suspend fun home(): CatalogHomeResponse =
        try {
            val response = api.home(bearer())
            val sections =
                listOf(
                    "liveNow" to response.liveNow,
                    "startingSoon" to response.startingSoon,
                    "channels" to response.channels,
                    "replays" to response.replays,
                    "continueWatching" to response.continueWatching,
                    "trending" to response.trending,
                )
            val now = System.currentTimeMillis()
            database.channelCache().putAll(
                sections.flatMap { (section, items) ->
                    items.map {
                        CachedChannel(
                            it.id,
                            section,
                            it.title,
                            it.category,
                            it.posterUrl,
                            it.isLive,
                            it.currentProgramme,
                            it.language,
                            now,
                        )
                    }
                },
            )
            response
        } catch (error: Exception) {
            val dao = database.channelCache()
            val live = dao.inSection("liveNow").map { it.toSummary() }
            val soon = dao.inSection("startingSoon").map { it.toSummary() }
            val channels = dao.inSection("channels").map { it.toSummary() }
            val replays = dao.inSection("replays").map { it.toSummary() }
            val watching = dao.inSection("continueWatching").map { it.toSummary() }
            val trending = dao.inSection("trending").map { it.toSummary() }
            if (listOf(live, soon, channels, replays, watching, trending).all { it.isEmpty() }) throw error
            CatalogHomeResponse(live, soon, channels, replays, watching, trending)
        }

    private fun CachedChannel.toSummary() = ChannelSummary(id, title, category, posterUrl, isLive, currentProgramme, language)

    suspend fun search(
        query: String,
        type: String? = null,
        category: String? = null,
        language: String? = null,
    ) = api.search(bearer(), query, type, category, language)

    suspend fun channel(id: String) = api.channel(bearer(), id)

    /** Asks the server for a viewer-only live link. Failures carry friendly copy for the screen. */
    suspend fun startLive(id: String): LivePlaybackResponse {
        val auth = bearer()
        if (auth.isBlank()) throw LivePlaybackException("UNAUTHENTICATED", 401)
        return try {
            api.startLive(auth, id)
        } catch (error: HttpException) {
            val code =
                runCatching {
                    val raw = error.response()?.errorBody()?.string().orEmpty()
                    JSONObject(raw).optString("code").ifBlank { null }
                }.getOrNull()
            throw LivePlaybackException(code, error.code())
        } catch (error: IOException) {
            throw LivePlaybackException("NETWORK", null)
        }
    }

    suspend fun liveChat(id: String) = api.liveChat(bearer(), id)

    suspend fun sendLiveChat(id: String, body: String) = api.liveChatAction(bearer(), id, LiveChatRequest("SEND", body = body))

    suspend fun reportLiveChat(id: String, messageId: String) = api.liveChatAction(bearer(), id, LiveChatRequest("REPORT", messageId = messageId, reason = "other"))

    suspend fun comments(assetId: String) = api.comments(bearer(), assetId)

    suspend fun submitComment(assetId: String, body: String) =
        api.submitComment(bearer(), assetId, SubmitCommentRequest(body))

    suspend fun submitRating(assetId: String, stars: Int) =
        api.submitRating(bearer(), assetId, SubmitRatingRequest(stars))

    suspend fun title(assetId: String): TitleDetail? = api.title(bearer(), assetId).content

    /** The whole title page response: details (including tagged cast) and the next episode. */
    suspend fun titleResponse(assetId: String): TitleDetailResponse = api.title(bearer(), assetId)

    /** The next approved, live episode after [assetId], so it can play automatically. */
    suspend fun nextEpisode(assetId: String): NextEpisode? =
        api.title(bearer(), assetId).nextEpisode?.takeIf { it.id.isNotBlank() && it.channelId.isNotBlank() }

    suspend fun reactions(assetId: String): ReactionSummary = api.reactions(bearer(), "video", assetId)

    /** [reaction] is "like", "dislike" or "none" (to clear the vote), matching the website. */
    suspend fun react(
        assetId: String,
        reaction: String,
        title: String?,
        posterUrl: String?,
    ): ReactionSummary = api.react(bearer(), ReactionRequest("video", assetId, reaction, title, posterUrl))

    private val appContext: Context = context.applicationContext
    private val prefsStore by lazy { appContext.getSharedPreferences("bq_playback_prefs", Context.MODE_PRIVATE) }

    private fun localPlaybackPreferences(): PlaybackPreferences =
        PlaybackPreferences(
            subtitlesEnabled = prefsStore.getBoolean("subtitlesEnabled", false),
            subtitleLanguage = prefsStore.getString("subtitleLanguage", "original") ?: "original",
            audioLanguage = prefsStore.getString("audioLanguage", "original") ?: "original",
            captionSize = prefsStore.getString("captionSize", "medium") ?: "medium",
        )

    private fun storeLocal(prefs: PlaybackPreferences) {
        prefsStore
            .edit()
            .putBoolean("subtitlesEnabled", prefs.subtitlesEnabled)
            .putString("subtitleLanguage", prefs.subtitleLanguage)
            .putString("audioLanguage", prefs.audioLanguage)
            .putString("captionSize", prefs.captionSize)
            .apply()
    }

    /** Subtitle and audio choices from the account (shared with the website), else this phone's. */
    suspend fun playbackPreferences(): PlaybackPreferences {
        val token = bearer()
        if (token.isBlank()) return localPlaybackPreferences()
        return runCatching { api.playbackPreferences(token) }
            .onSuccess { storeLocal(it) }
            .getOrElse { localPlaybackPreferences() }
    }

    suspend fun savePlaybackPreferences(prefs: PlaybackPreferences) {
        storeLocal(prefs)
        val token = bearer()
        if (token.isNotBlank()) runCatching { api.savePlaybackPreferences(token, prefs) }
    }

    /**
     * Downloads a title's captions as WebVTT (as uploaded, or translated into [language]) to a
     * cache file the player can load. Translation can take a while the first time, so this uses
     * a longer timeout than other requests.
     */
    suspend fun captionsFile(
        assetId: String,
        language: String,
    ): java.io.File {
        val token = bearer()
        return kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) {
            val url =
                BuildConfig.API_BASE_URL.trimEnd('/') + "/v1/content-assets/" +
                    java.net.URLEncoder.encode(assetId, "UTF-8") + "/captions?lang=" +
                    java.net.URLEncoder.encode(language, "UTF-8")
            val request =
                okhttp3.Request
                    .Builder()
                    .url(url)
                    .apply { if (token.isNotBlank()) header("Authorization", token) }
                    .build()
            val client =
                OkHttpClient
                    .Builder()
                    .addInterceptor(FirebaseAppCheckInterceptor())
                    .connectTimeout(12, TimeUnit.SECONDS)
                    .readTimeout(150, TimeUnit.SECONDS)
                    .build()
            val response =
                try {
                    client.newCall(request).execute()
                } catch (e: IOException) {
                    throw CaptionLoadException("Captions could not be loaded. Check your connection.")
                }
            response.use { res ->
                val body = res.body?.string().orEmpty()
                if (!res.isSuccessful) {
                    val message = runCatching { JSONObject(body).optString("message") }.getOrNull()
                    throw CaptionLoadException(message?.takeIf { it.isNotBlank() } ?: "Captions could not be loaded right now.")
                }
                val dir = java.io.File(appContext.cacheDir, "captions").apply { mkdirs() }
                val safeName = (assetId + "_" + language).replace(Regex("[^A-Za-z0-9_-]"), "_")
                java.io.File(dir, "$safeName.vtt").apply { writeText(body) }
            }
        }
    }

    /** The account's My List, shared with the website. */
    suspend fun myList(): List<WatchlistEntry> =
        api.watchlist(bearer()).items.filter { it.titleId.isNotBlank() }

    /** Titles started on the website or this app, newest first. */
    suspend fun continueWatching(): List<ContinueWatchingEntry> =
        api.continueWatching(bearer()).items.filter { it.titleId.isNotBlank() }

    /** Seconds into [assetId] where the viewer stopped on any device, or 0. */
    suspend fun resumeSeconds(assetId: String): Long =
        continueWatching().firstOrNull { it.titleId == assetId }?.positionSeconds ?: 0L

    /** Saves where the viewer stopped so the website and other phones resume there too. */
    suspend fun saveResumePosition(
        assetId: String,
        title: String,
        positionMs: Long,
        durationMs: Long,
        posterUrl: String?,
    ) {
        val durationSeconds = durationMs / 1000L
        val positionSeconds = (positionMs / 1000L).coerceIn(0L, durationSeconds)
        if (assetId.isBlank() || title.isBlank() || durationSeconds < 1L || positionSeconds < 5L) return
        val token = bearer()
        if (token.isBlank()) return
        api.saveResumePosition(
            token,
            ResumePositionRequest(
                titleId = assetId,
                title = title.take(200),
                positionSeconds = positionSeconds,
                durationSeconds = durationSeconds,
                posterUrl = posterUrl?.takeIf { it.startsWith("http") },
            ),
        )
    }

    /** The channel carrying [assetId], needed to open its player; null when unknown. */
    suspend fun channelOf(assetId: String): String? =
        api.title(bearer(), assetId).content?.channelId?.takeIf { it.isNotBlank() }

    suspend fun isInWatchlist(assetId: String): Boolean =
        api.watchlist(bearer()).items.any { it.titleId == assetId }

    suspend fun setInWatchlist(
        assetId: String,
        title: String?,
        add: Boolean,
    ) {
        if (add) {
            api.addToWatchlist(bearer(), WatchlistAddRequest(assetId, title))
        } else {
            api.removeFromWatchlist(bearer(), assetId)
        }
    }

    /** The viewer's scheduled reminder for this title, or null when none is set. */
    suspend fun titleReminder(assetId: String): TitleReminder? =
        api.titleReminder(bearer(), assetId).reminder?.takeIf { it.status == "scheduled" }

    /** Schedules a "Remind Me" alert; [remindAtIso] is an ISO-8601 instant. Also saves the title. */
    suspend fun scheduleTitleReminder(
        assetId: String,
        remindAtIso: String,
        title: String?,
    ): TitleReminder? = api.scheduleTitleReminder(bearer(), TitleReminderRequest(assetId, remindAtIso, title)).reminder

    suspend fun cancelTitleReminder(assetId: String) {
        api.cancelTitleReminder(bearer(), assetId)
    }

    /** Creates a watch party for this title and returns the link friends open to join. */
    suspend fun createWatchParty(
        assetId: String,
        title: String,
    ): String {
        val response = api.createWatchParty(bearer(), WatchPartyRequest("movie", assetId, title.ifBlank { "BQ SQWAD TV" }))
        val party = response.party ?: error("The watch party was not created.")
        return "https://tv.bqsqwad.com/watch-party/" + party.id + "?code=" + party.roomCode
    }
}

class LivePlaybackException(
    val code: String?,
    val httpStatus: Int?,
) : Exception("Live playback unavailable: " + (code ?: httpStatus ?: "unknown"))
