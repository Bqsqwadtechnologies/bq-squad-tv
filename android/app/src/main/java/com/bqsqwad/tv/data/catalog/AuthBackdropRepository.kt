package com.bqsqwad.tv.data.catalog

import com.bqsqwad.tv.BuildConfig
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONObject
import java.util.concurrent.TimeUnit

/** One poster on the sign-in / sign-up wall. */
data class AuthBackdropPoster(
    val id: String,
    val title: String,
    val posterUrl: String,
    val averageStars: Double,
    val ratingCount: Int,
    val source: String,
)

/**
 * Loads the public, family-safe poster wall shown behind sign-in and sign-up.
 * Needs no account. Results are kept in memory for 10 minutes.
 */
object AuthBackdropRepository {
    private const val CACHE_MS = 10 * 60_000L
    private val client by lazy {
        OkHttpClient
            .Builder()
            .connectTimeout(6, TimeUnit.SECONDS)
            .readTimeout(8, TimeUnit.SECONDS)
            .build()
    }

    @Volatile private var cached: List<AuthBackdropPoster> = emptyList()

    @Volatile private var cachedAt = 0L

    suspend fun load(): List<AuthBackdropPoster> {
        if (cached.isNotEmpty() && System.currentTimeMillis() - cachedAt < CACHE_MS) return cached
        if (BuildConfig.API_BASE_URL.contains(".invalid")) return cached
        return withContext(Dispatchers.IO) {
            runCatching {
                val url = BuildConfig.API_BASE_URL.trimEnd('/') + "/v1/catalog/auth-backdrop"
                client
                    .newCall(
                        Request
                            .Builder()
                            .url(url)
                            .get()
                            .build(),
                    ).execute()
                    .use { response ->
                        if (!response.isSuccessful) return@use cached
                        val parsed = parse(response.body.string())
                        if (parsed.isNotEmpty()) {
                            cached = parsed
                            cachedAt = System.currentTimeMillis()
                        }
                        parsed.ifEmpty { cached }
                    }
            }.getOrDefault(cached)
        }
    }

    internal fun parse(body: String): List<AuthBackdropPoster> {
        val items = JSONObject(body).optJSONArray("items") ?: return emptyList()
        val out = ArrayList<AuthBackdropPoster>(items.length())
        for (i in 0 until items.length()) {
            toPoster(items.optJSONObject(i))?.let(out::add)
        }
        return out
    }

    private fun toPoster(row: JSONObject?): AuthBackdropPoster? {
        val poster = row?.optString("posterUrl").orEmpty()
        val id = row?.optString("id").orEmpty()
        if (row == null || id.isBlank() || !poster.startsWith("https://", ignoreCase = true)) return null
        val stars = row.optDouble("averageStars", 0.0)
        return AuthBackdropPoster(
            id = id,
            title = row.optString("title", "Untitled"),
            posterUrl = poster,
            averageStars = if (stars.isNaN()) 0.0 else stars,
            ratingCount = row.optInt("ratingCount", 0),
            source = row.optString("source", ""),
        )
    }
}
