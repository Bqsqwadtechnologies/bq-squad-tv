package com.bqsqwad.tv.data.catalog
import retrofit2.http.*

data class ChannelSummary(
    val id: String,
    val title: String,
    val category: String = "Channel",
    val posterUrl: String? = null,
    val isLive: Boolean = false,
    val currentProgramme: String? = null,
    val language: String? = null,
    /** Set by the channel endpoint: the channel has a live source (provider link or OBS ingest). */
    val playable: Boolean = false,
    val paid: Boolean = false,
    /** Trending rows mix channels and titles; titles carry "movie" and their carrier channel. */
    val targetType: String? = null,
    val channelId: String? = null,
    /** Search marks uploaded movies, episodes and videos as "title". */
    val kind: String? = null,
    /** Tagged cast who matched the search (actor real name or character name). */
    val castMatches: List<CastMember> = emptyList(),
)

/** A real person a producer tagged in a title, with the character they play. */
data class CastMember(
    val actorName: String = "",
    val characterName: String = "",
    val photoUrl: String? = null,
)

/** An actor or actress matching a search, with the titles they appear in. */
data class SearchPerson(
    val actorName: String = "",
    val photoUrl: String? = null,
    val characters: List<String> = emptyList(),
    val titleIds: List<String> = emptyList(),
)

/** True for rows that point at an uploaded title rather than a channel. */
fun ChannelSummary.isTitle(): Boolean =
    (targetType.equals("movie", ignoreCase = true) || kind.equals("title", ignoreCase = true)) && !channelId.isNullOrBlank()

/** A published movie, episode or video uploaded from the website or app consoles. */
data class FeaturedTitle(
    val id: String,
    val channelId: String,
    val channelTitle: String = "BQ SQWAD TV",
    val title: String = "Untitled",
    val category: String = "Movie",
    val genre: String = "",
    val posterUrl: String? = null,
    val averageStars: Double = 0.0,
    val ratingCount: Int = 0,
) {
    fun toSummary() =
        ChannelSummary(
            id = id,
            title = title,
            category = category,
            posterUrl = posterUrl,
            currentProgramme = genre.ifBlank { null },
            targetType = "movie",
            channelId = channelId,
        )
}

/** Returned when a viewer presses play on a live channel. */
data class LivePlaybackResponse(
    val playbackUrl: String,
    val protocol: String = "hls",
    val failoverUrl: String? = null,
    val expiresAt: String? = null,
    val isLive: Boolean = true,
)

data class Programme(
    val id: String,
    val title: String,
    val startsAt: String,
    val endsAt: String,
    val description: String? = null,
)

data class CatalogHomeResponse(
    val liveNow: List<ChannelSummary> = emptyList(),
    val startingSoon: List<ChannelSummary> = emptyList(),
    val channels: List<ChannelSummary> = emptyList(),
    val replays: List<ChannelSummary> = emptyList(),
    val continueWatching: List<ChannelSummary> = emptyList(),
    val trending: List<ChannelSummary> = emptyList(),
    val featuredContent: List<FeaturedTitle> = emptyList(),
    /** Newest live titles first; uploads appear here as soon as they're approved and ready. */
    val newArrivals: List<FeaturedTitle> = emptyList(),
    val categoryRails: List<TitleCategoryRail> = emptyList(),
)

data class TitleCategoryRail(
    val category: String = "Movies",
    val items: List<FeaturedTitle> = emptyList(),
)

data class ChannelDetailResponse(
    val channel: ChannelSummary,
    val schedule: List<Programme> = emptyList(),
    val replays: List<ChannelSummary> = emptyList(),
)

data class SearchResponse(
    val results: List<ChannelSummary> = emptyList(),
    val people: List<SearchPerson> = emptyList(),
)

data class CommentItem(
    val id: String,
    val body: String,
    val viewerNumber: String = "Viewer",
    val createdAt: String? = null,
)

data class SubmitCommentRequest(
    val body: String,
)

data class SubmitCommentResponse(
    val commentId: String,
    val status: String,
    val message: String,
)

data class SubmitRatingRequest(
    val stars: Int,
)

data class SubmitRatingResponse(
    val ratingCount: Int,
    val averageStars: Double,
    val updated: Boolean,
)

/** Like/dislike totals for a title, shared with the website's reaction buttons. */
data class ReactionSummary(
    val likeCount: Int = 0,
    val dislikeCount: Int = 0,
    val userReaction: String? = null,
)

data class ReactionRequest(
    val targetType: String,
    val targetId: String,
    val reaction: String,
    val title: String? = null,
    val posterUrl: String? = null,
)

data class WatchlistAddRequest(
    val titleId: String,
    val titleName: String? = null,
)

data class WatchlistEntry(
    val titleId: String = "",
    val titleName: String? = null,
    val posterUrl: String? = null,
    val addedAt: String? = null,
)

/** A title the viewer started on the website or the app, with where they stopped. */
data class ContinueWatchingEntry(
    val titleId: String = "",
    val title: String = "",
    val posterUrl: String? = null,
    val positionSeconds: Long = 0,
    val durationSeconds: Long = 0,
    val progressPercent: Int = 0,
    val updatedAt: String? = null,
)

data class ContinueWatchingResponse(
    val items: List<ContinueWatchingEntry> = emptyList(),
)

data class ResumePositionRequest(
    val titleId: String,
    val title: String,
    val positionSeconds: Long,
    val durationSeconds: Long,
    val posterUrl: String? = null,
)

data class WatchlistResponse(
    val items: List<WatchlistEntry> = emptyList(),
)

data class TitleReminderRequest(
    val titleId: String,
    val remindAt: String,
    val titleName: String? = null,
)

data class TitleReminder(
    val id: String = "",
    val titleId: String = "",
    val remindAt: String = "",
    val status: String = "",
)

data class TitleReminderResponse(
    val reminder: TitleReminder? = null,
)

data class WatchPartyRequest(
    val targetType: String,
    val targetId: String,
    val title: String,
    val maxParticipants: Int = 10,
)

data class WatchPartyCreated(
    val id: String = "",
    val roomCode: String = "",
)

data class WatchPartyResponse(
    val party: WatchPartyCreated? = null,
    val shareUrl: String? = null,
)

data class TitleDetail(
    val id: String = "",
    val title: String = "",
    /** The channel that carries this title; the player needs it to open the title. */
    val channelId: String? = null,
    /** The title has captions, which can also be translated automatically. */
    val hasSubtitles: Boolean = false,
    val posterUrl: String? = null,
    val castMembers: List<CastMember> = emptyList(),
)

data class TitleDetailResponse(
    val content: TitleDetail? = null,
    /** The next approved, live episode in the same series; null when there isn't one. */
    val nextEpisode: NextEpisode? = null,
)

data class NextEpisode(
    val id: String = "",
    val channelId: String = "",
    val title: String = "",
    val seasonNumber: Int? = null,
    val episodeNumber: Int? = null,
)

interface CatalogApi {
    @GET("v1/content-assets/{assetId}")
    suspend fun title(
        @Header("Authorization") bearer: String,
        @Path("assetId") assetId: String,
    ): TitleDetailResponse

    @GET("v1/reactions")
    suspend fun reactions(
        @Header("Authorization") bearer: String,
        @Query("targetType") targetType: String,
        @Query("targetId") targetId: String,
    ): ReactionSummary

    @POST("v1/reactions")
    suspend fun react(
        @Header("Authorization") bearer: String,
        @Body request: ReactionRequest,
    ): ReactionSummary

    @GET("v1/watchlist")
    suspend fun watchlist(
        @Header("Authorization") bearer: String,
    ): WatchlistResponse

    @POST("v1/watchlist")
    suspend fun addToWatchlist(
        @Header("Authorization") bearer: String,
        @Body request: WatchlistAddRequest,
    ): Map<String, Any?>

    @GET("v1/profile/playback-preferences")
    suspend fun playbackPreferences(
        @Header("Authorization") bearer: String,
    ): PlaybackPreferences

    @PUT("v1/profile/playback-preferences")
    suspend fun savePlaybackPreferences(
        @Header("Authorization") bearer: String,
        @Body request: PlaybackPreferences,
    ): PlaybackPreferences

    @GET("v1/continue-watching")
    suspend fun continueWatching(
        @Header("Authorization") bearer: String,
    ): ContinueWatchingResponse

    @POST("v1/continue-watching/position")
    suspend fun saveResumePosition(
        @Header("Authorization") bearer: String,
        @Body request: ResumePositionRequest,
    ): Map<String, Any?>

    @DELETE("v1/watchlist/{titleId}")
    suspend fun removeFromWatchlist(
        @Header("Authorization") bearer: String,
        @Path("titleId") titleId: String,
    ): Map<String, Any?>

    @GET("v1/reminders/titles/{titleId}")
    suspend fun titleReminder(
        @Header("Authorization") bearer: String,
        @Path("titleId") titleId: String,
    ): TitleReminderResponse

    @POST("v1/reminders/titles")
    suspend fun scheduleTitleReminder(
        @Header("Authorization") bearer: String,
        @Body request: TitleReminderRequest,
    ): TitleReminderResponse

    @DELETE("v1/reminders/titles/{titleId}")
    suspend fun cancelTitleReminder(
        @Header("Authorization") bearer: String,
        @Path("titleId") titleId: String,
    ): Map<String, Any?>

    @POST("v1/watch-parties")
    suspend fun createWatchParty(
        @Header("Authorization") bearer: String,
        @Body request: WatchPartyRequest,
    ): WatchPartyResponse

    @GET("v1/catalog/home")
    suspend fun home(
        @Header("Authorization") bearer: String,
    ): CatalogHomeResponse

    @GET("v1/catalog/search")
    suspend fun search(
        @Header("Authorization") bearer: String,
        @Query("q") query: String,
        @Query("type") type: String?,
        @Query("category") category: String?,
        @Query("language") language: String?,
    ): SearchResponse

    @GET("v1/channels/{channelId}")
    suspend fun channel(
        @Header("Authorization") bearer: String,
        @Path("channelId") channelId: String,
    ): ChannelDetailResponse

    @POST("v1/channels/{channelId}")
    suspend fun startLive(
        @Header("Authorization") bearer: String,
        @Path("channelId") channelId: String,
    ): LivePlaybackResponse

    @GET("v1/content-assets/{assetId}/comments")
    suspend fun comments(
        @Header("Authorization") bearer: String,
        @Path("assetId") assetId: String,
    ): List<CommentItem>

    @POST("v1/content-assets/{assetId}/comments")
    suspend fun submitComment(
        @Header("Authorization") bearer: String,
        @Path("assetId") assetId: String,
        @Body request: SubmitCommentRequest,
    ): SubmitCommentResponse

    @GET("v1/channels/{channelId}/chat")
    suspend fun liveChat(@Header("Authorization") bearer: String, @Path("channelId") channelId: String): LiveChatResponse

    @POST("v1/channels/{channelId}/chat")
    suspend fun liveChatAction(@Header("Authorization") bearer: String, @Path("channelId") channelId: String, @Body request: LiveChatRequest): Map<String, Any?>

    @POST("v1/content-assets/{assetId}/rating")
    suspend fun submitRating(
        @Header("Authorization") bearer: String,
        @Path("assetId") assetId: String,
        @Body request: SubmitRatingRequest,
    ): SubmitRatingResponse
}


data class LiveChatMessage(val id: String, val body: String, val author: String = "Viewer", val createdAt: String? = null)
data class LiveChatResponse(val enabled: Boolean = false, val slowModeSeconds: Int = 0, val subscriberOnly: Boolean = false, val messages: List<LiveChatMessage> = emptyList())
data class LiveChatRequest(val action: String, val body: String? = null, val messageId: String? = null, val reason: String? = null)
