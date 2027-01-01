package com.bqsqwad.tv.ui.ads

import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.compose.animation.Crossfade
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.blur
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.boundsInWindow
import androidx.compose.ui.layout.layout
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.media3.common.MediaItem
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.ui.AspectRatioFrameLayout
import androidx.media3.ui.PlayerView
import coil.compose.AsyncImage
import com.bqsqwad.tv.data.ads.AdPayload
import com.bqsqwad.tv.data.ads.AdRepository
import com.bqsqwad.tv.data.ads.AdSpot
import com.bqsqwad.tv.data.ads.ServedAd
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlin.math.abs

/** Opens BQ SQWAD TV titles and channels inside the app when an ad points at them. */
class AdNavigator(
    val openTitle: (channelId: String, assetId: String) -> Unit = { _, _ -> },
    val openChannel: (channelId: String) -> Unit = {},
)

val LocalAdNavigator = staticCompositionLocalOf { AdNavigator() }

/** Ads and the Zillionaire's ad places for one screen of the app. */
data class AppAds(
    val payload: AdPayload,
    val spots: List<AdSpot>,
)

private const val APP_SLOT = "app_banner"

/** New approvals and layout changes reach the app within this long, with no new build. */
private const val REFRESH_MS = 45_000L

private object AppAdCache {
    var payload: Pair<Long, AdPayload>? = null
}

private suspend fun loadAds(repository: AdRepository): AdPayload? {
    val cached = AppAdCache.payload
    if (cached != null && System.currentTimeMillis() - cached.first < REFRESH_MS) return cached.second
    return runCatching { repository.serve(APP_SLOT) }.getOrNull()?.also {
        AppAdCache.payload = System.currentTimeMillis() to it
    }
}

/**
 * Loads the app's ads and the places set for [page] ("home", "library" or "live_tv"), and keeps
 * them fresh while the screen is open. Returns null while loading or when ads are off.
 */
@Composable
fun rememberAppAds(page: String): AppAds? {
    val repository = remember { AdRepository() }
    var payload by remember { mutableStateOf(AppAdCache.payload?.second) }
    LaunchedEffect(Unit) {
        while (true) {
            loadAds(repository)?.let { payload = it }
            delay(REFRESH_MS)
        }
    }
    val current = payload ?: return null
    if (!current.setting.enabled) return null
    return remember(current, page) {
        AppAds(current, current.spots.filter { it.page == page && it.enabled && it.platform == "android" })
    }
}

/**
 * Places to draw at one gap or row. A place set where the screen has nothing right now (fewer
 * rows than the layout) moves to the next place the screen does have, or the last one, so no
 * paid place disappears.
 */
fun spotsAt(
    spots: List<AdSpot>,
    here: Int,
    present: List<Int>,
): List<AdSpot> {
    if (here !in present) return emptyList()
    val sorted = present.sorted()
    val last = sorted.last()
    return spots.filter { spot ->
        when {
            spot.position == here -> true
            spot.position in present -> false
            else -> (sorted.firstOrNull { it > spot.position } ?: last) == here
        }
    }
}

/** Banner places at [gap] of the screen. */
fun AppAds?.bannersAt(
    gap: Int,
    present: List<Int>,
): List<AdSpot> = if (this == null) emptyList() else spotsAt(spots.filter { it.kind == "banner" }, gap, present)

/** Video card places in [row] of titles, at its "start", "middle" or "end". */
fun AppAds?.videosAt(
    row: Int,
    present: List<Int>,
    at: String,
): List<AdSpot> = if (this == null) emptyList() else spotsAt(spots.filter { it.kind == "video" }, row, present).filter { it.at == at }

private fun <T> adsForPlace(
    list: List<T>,
    place: Int,
    places: Int,
): List<T> {
    if (list.isEmpty()) return emptyList()
    val count = places.coerceAtLeast(1)
    val at = ((place % count) + count) % count
    if (list.size >= count) return list.filterIndexed { i, _ -> i % count == at }
    val start = at % list.size
    return list.drop(start) + list.take(start)
}

private fun ServedAd.playsVideo(): Boolean =
    videoUrl?.startsWith("https://") == true && (format == "video" || (format == "promo" && promoStyle == "video"))

private fun ServedAd.button(): String = ctaLabel?.takeIf { it.isNotBlank() } ?: if (playsVideo()) "Watch now" else "View now"

private val SITE_LINK = Regex("^https://(?:www\\.)?tv\\.bqsqwad\\.com/(content|channels)/([\\w-]{1,128})", RegexOption.IGNORE_CASE)

/** Titles and channels of BQ SQWAD TV open inside the app; other links open in the browser. */
private fun openAd(
    context: Context,
    navigator: AdNavigator,
    ad: ServedAd,
) {
    val assetId = ad.appAssetId
    val channelId = ad.appChannelId
    if (!assetId.isNullOrBlank() && !channelId.isNullOrBlank()) return navigator.openTitle(channelId, assetId)
    if (!channelId.isNullOrBlank()) return navigator.openChannel(channelId)
    val url = ad.clickUrl ?: return
    val match = SITE_LINK.find(url)
    if (match != null && match.groupValues[1].equals("channels", ignoreCase = true)) {
        return navigator.openChannel(match.groupValues[2])
    }
    if (!url.startsWith("https://")) return
    runCatching {
        context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    }
}

/** Lets a banner reach past its parent's side padding so it spans the whole screen. */
private fun Modifier.bleed(side: Dp): Modifier =
    if (side.value <= 0f) {
        this
    } else {
        layout { measurable, constraints ->
            val extra = side.roundToPx() * 2
            val width = if (constraints.hasBoundedWidth) constraints.maxWidth + extra else constraints.maxWidth
            val placeable = measurable.measure(constraints.copy(minWidth = width, maxWidth = width))
            layout(constraints.maxWidth, placeable.height) { placeable.place(-extra / 2, 0) }
        }
    }

/** Reports whether at least half of the element is on screen, and where its top is. */
private fun Modifier.onScreen(onChange: (visible: Boolean, top: Float) -> Unit): Modifier =
    onGloballyPositioned { coordinates ->
        val height = coordinates.size.height
        val bounds = coordinates.boundsInWindow()
        val shown = if (height > 0) bounds.height / height else 0f
        onChange(shown >= 0.5f, bounds.top)
    }

@Composable
private fun rememberResumed(): Boolean {
    val owner = LocalLifecycleOwner.current
    var resumed by remember { mutableStateOf(owner.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)) }
    DisposableEffect(owner) {
        val observer = LifecycleEventObserver { _, _ -> resumed = owner.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED) }
        owner.lifecycle.addObserver(observer)
        onDispose { owner.lifecycle.removeObserver(observer) }
    }
    return resumed
}

/** Draws every banner place at [gap]. Call it between the sections of a screen. */
@Composable
fun AppAdGap(
    ads: AppAds?,
    gap: Int,
    present: List<Int>,
    modifier: Modifier = Modifier,
    bleed: Dp = 0.dp,
) {
    if (ads == null) return
    ads.bannersAt(gap, present).forEach { spot ->
        androidx.compose.runtime.key(spot.id) { AppBannerPlace(ads.payload, spot, modifier, bleed) }
    }
}

/**
 * A wide banner the full width of the screen, kept to a modest height with the picture stretched
 * to fill it. Every other banner place plays video ads (and any place with no banner ads).
 * The banners of this place change by themselves every few seconds
 * and can be swiped. Each view counts live; a campaign leaves once its paid views are used.
 */
@Composable
fun AppBannerPlace(
    payload: AdPayload,
    spot: AdSpot,
    modifier: Modifier = Modifier,
    bleed: Dp = 0.dp,
) {
    val banners =
        remember(payload, spot) {
            adsForPlace(
                payload.ads.filter { !it.playsVideo() && it.creativeUrl.startsWith("https://") },
                spot.place,
                spot.places,
            ).take(payload.setting.maxAdsInRotation.coerceIn(1, 20))
        }
    val hasVideos =
        remember(payload, spot) {
            adsForPlace(payload.ads.filter { it.playsVideo() }, spot.place, spot.places).isNotEmpty()
        }
    // Video ads take turns with picture banners: every other banner place plays a video ad,
    // and a place with no picture banners always does, so video ads are never hidden.
    if (banners.isEmpty() || (hasVideos && spot.place % 2 == 0)) {
        AppBannerVideo(payload, spot, modifier, bleed)
        return
    }
    val context = LocalContext.current
    val navigator = LocalAdNavigator.current
    val repository = remember { AdRepository() }
    val scope = rememberCoroutineScope()
    val reported = remember { mutableSetOf<String>() }
    var index by remember(banners) { mutableStateOf(0) }
    var visible by remember { mutableStateOf(false) }
    val ad = banners[index % banners.size]
    val rotateMs = payload.setting.rotateSeconds.coerceIn(3, 60) * 1000L

    LaunchedEffect(ad.id, visible) {
        if (!visible) return@LaunchedEffect
        delay(1_000)
        if (reported.add(ad.id)) repository.report(ad, "impression")
    }
    LaunchedEffect(index, banners.size, visible) {
        if (banners.size < 2 || !visible) return@LaunchedEffect
        delay(rotateMs)
        index = (index + 1) % banners.size
    }

    Box(
        modifier
            .fillMaxWidth()
            .bleed(bleed)
            .padding(vertical = 10.dp)
            .onScreen { shown, _ -> visible = shown }
            .pointerInput(banners.size) {
                var dragged = 0f
                detectHorizontalDragGestures(
                    onDragStart = { dragged = 0f },
                    onDragEnd = {
                        if (abs(dragged) > 60f && banners.size > 1) {
                            index = (index + (if (dragged < 0) 1 else banners.size - 1)) % banners.size
                        }
                    },
                ) { _, amount -> dragged += amount }
            }.clickable {
                scope.launch { repository.report(ad, "click") }
                openAd(context, navigator, ad)
            },
    ) {
        Crossfade(targetState = ad, label = "banner") { shown ->
            // Kept small: a fixed, modest height, with the picture stretched to fill the banner.
            Box(Modifier.fillMaxWidth().height(150.dp).background(Color.Black)) {
                AsyncImage(
                    model = shown.creativeUrl,
                    contentDescription = shown.title,
                    contentScale = ContentScale.Crop,
                    modifier = Modifier.fillMaxSize(),
                )
                Row(
                    Modifier
                        .align(Alignment.BottomStart)
                        .fillMaxWidth()
                        .background(Brush.verticalGradient(listOf(Color.Transparent, Color.Black.copy(alpha = 0.75f))))
                        .padding(horizontal = 14.dp, vertical = 10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    Text(
                        shown.title,
                        color = Color.White,
                        fontWeight = FontWeight.Bold,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f),
                    )
                    ActionChip(shown.button())
                }
            }
        }
        if (payload.setting.showSponsoredLabel) AdTag(Modifier.align(Alignment.TopStart).padding(10.dp))
        if (banners.size > 1) {
            Row(
                Modifier.align(Alignment.TopEnd).padding(12.dp),
                horizontalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                banners.indices.forEach { i ->
                    Box(
                        Modifier
                            .size(if (i == index % banners.size) 14.dp else 6.dp, 6.dp)
                            .clip(RoundedCornerShape(3.dp))
                            .background(if (i == index % banners.size) Color.White else Color.White.copy(alpha = 0.45f)),
                    )
                }
            }
        }
    }
}

/**
 * A video ad in a banner place: the full width of the screen and shaped 16:9 like the video, so
 * the whole video is visible. Plays with sound when it is the highest ad on screen, has mute and
 * pause buttons, stops when scrolled away and moves to the next video when one ends.
 */
@Composable
private fun AppBannerVideo(
    payload: AdPayload,
    spot: AdSpot,
    modifier: Modifier = Modifier,
    bleed: Dp = 0.dp,
) {
    val videos = remember(payload, spot) { adsForPlace(payload.ads.filter { it.playsVideo() }, spot.place, spot.places) }
    var broken by remember { mutableStateOf(setOf<String>()) }
    val list = videos.filter { it.id !in broken }
    if (list.isEmpty()) return
    val context = LocalContext.current
    val navigator = LocalAdNavigator.current
    val repository = remember { AdRepository() }
    val scope = rememberCoroutineScope()
    val reported = remember { mutableSetOf<String>() }
    val resumed = rememberResumed()
    var index by remember(videos) { mutableStateOf(0) }
    var visible by remember { mutableStateOf(false) }
    var userMuted by remember { mutableStateOf(false) }
    var paused by remember { mutableStateOf(false) }
    val ad = list[index % list.size]
    val next = { index = (index + 1) % list.size.coerceAtLeast(1) }
    val soundKey = "banner-${spot.id}"

    DisposableEffect(soundKey) { onDispose { AdSound.onScreen.remove(soundKey) } }
    val playing = visible && resumed
    val sound = playing && !paused && !userMuted && AdSound.owner() == soundKey

    LaunchedEffect(ad.id, playing) {
        if (!playing) return@LaunchedEffect
        delay(1_000)
        if (reported.add(ad.id)) repository.report(ad, "impression")
    }

    Box(
        modifier
            .fillMaxWidth()
            .bleed(bleed)
            .padding(vertical = 10.dp)
            .onScreen { shown, top ->
                visible = shown
                if (shown) AdSound.onScreen[soundKey] = (top / 40f).toInt() * 40f else AdSound.onScreen.remove(soundKey)
            }.clickable {
                scope.launch { repository.report(ad, "click") }
                openAd(context, navigator, ad)
            },
    ) {
        // The frame is the full screen width and shaped 16:9 like the video, so the whole video
        // fits with nobody cut off at the top or bottom. A video of another shape is shown whole,
        // with a soft blurred copy of its poster filling the sides.
        Box(Modifier.fillMaxWidth().aspectRatio(16f / 9f).background(Color.Black)) {
            AsyncImage(
                model = ad.creativeUrl,
                contentDescription = null,
                contentScale = ContentScale.Crop,
                modifier = Modifier.fillMaxSize().blur(18.dp),
            )
            AsyncImage(
                model = ad.creativeUrl,
                contentDescription = ad.title,
                contentScale = ContentScale.Fit,
                modifier = Modifier.fillMaxSize(),
            )
            if (playing) {
                androidx.compose.runtime.key(ad.id) {
                    AdVideo(
                        url = ad.videoUrl!!,
                        sound = sound,
                        loop = list.size < 2,
                        modifier = Modifier.fillMaxSize(),
                        paused = paused,
                        fill = false,
                        onComplete = {
                            scope.launch { repository.report(ad, "complete") }
                            next()
                        },
                        onError = { broken = broken + ad.id },
                    )
                }
            }
            Row(
                Modifier
                    .align(Alignment.BottomStart)
                    .fillMaxWidth()
                    .background(Brush.verticalGradient(listOf(Color.Transparent, Color.Black.copy(alpha = 0.75f))))
                    .padding(horizontal = 14.dp, vertical = 10.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Text(
                    ad.title,
                    color = Color.White,
                    fontWeight = FontWeight.Bold,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
                ActionChip(ad.button())
            }
            if (payload.setting.showSponsoredLabel) AdTag(Modifier.align(Alignment.TopStart).padding(10.dp))
            Row(
                Modifier.align(Alignment.TopEnd).padding(8.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                RoundButton(if (paused) "▶" else "⏸", if (paused) "Play" else "Pause") { paused = !paused }
                RoundButton(if (sound) "🔊" else "🔇", if (sound) "Mute" else "Turn sound on") { userMuted = !userMuted }
            }
        }
    }
}

@Composable
private fun RoundButton(
    symbol: String,
    label: String,
    onClick: () -> Unit,
) {
    Box(
        Modifier
            .size(32.dp)
            .clip(CircleShape)
            .background(Color.Black.copy(alpha = 0.6f))
            .semantics { contentDescription = label }
            .clickable(onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        Text(symbol, color = Color.White, fontSize = 13.sp)
    }
}

/** Which video card on screen may play sound: the highest one. The others play silently. */
private object AdSound {
    val onScreen = mutableStateMapOf<String, Float>()

    fun owner(): String? = onScreen.minByOrNull { it.value }?.key
}

/**
 * A video ad sitting in a row of titles, as wide as two title cards side by side (plus the gap
 * between them) and as tall as one, so viewers can see the ad well. It starts playing by itself
 * with sound when it comes on screen and stops when it leaves. Video ads and picture (banner)
 * ads take turns: when a video finishes the card swaps to a picture ad or the next video ad of
 * this place; a picture stays up for the rotation time, then the next ad follows. The video or
 * picture fills the whole card edge to edge. Tapping it opens the advertised title inside the app.
 *
 * [cardWidth] is the width of one title card in the row. With [cardWidth] = [Dp.Unspecified]
 * the card fills its place (a grid item spanning two columns) at the same two-cards shape.
 */
@Composable
fun AppVideoAdCard(
    payload: AdPayload,
    spot: AdSpot,
    modifier: Modifier = Modifier,
    cardWidth: Dp = 168.dp,
    gap: Dp = 12.dp,
) {
    val items =
        remember(payload, spot) {
            val videos = adsForPlace(payload.ads.filter { it.playsVideo() }, spot.place, spot.places)
            val pictures =
                adsForPlace(
                    payload.ads.filter { !it.playsVideo() && it.creativeUrl.startsWith("https://") },
                    spot.place,
                    spot.places,
                )
            // Video, picture, video, picture… so a finished video hands over to a banner or another video.
            buildList {
                for (i in 0 until maxOf(videos.size, pictures.size)) {
                    videos.getOrNull(i)?.let(::add)
                    pictures.getOrNull(i)?.let(::add)
                }
            }
        }
    var broken by remember { mutableStateOf(setOf<String>()) }
    val list = items.filter { it.id !in broken }
    if (list.isEmpty()) return
    val context = LocalContext.current
    val navigator = LocalAdNavigator.current
    val repository = remember { AdRepository() }
    val scope = rememberCoroutineScope()
    val reported = remember { mutableSetOf<String>() }
    val resumed = rememberResumed()
    var index by remember(items) { mutableStateOf(0) }
    var visible by remember { mutableStateOf(false) }
    var userMuted by remember { mutableStateOf(false) }
    val ad = list[index % list.size]
    val isVideo = ad.playsVideo()
    val next = { index = (index + 1) % list.size.coerceAtLeast(1) }
    val rotateMs = payload.setting.rotateSeconds.coerceIn(3, 60) * 1000L

    DisposableEffect(spot.id) { onDispose { AdSound.onScreen.remove(spot.id) } }
    val playing = visible && resumed
    val sound = playing && isVideo && !userMuted && AdSound.owner() == spot.id

    LaunchedEffect(ad.id, playing) {
        if (!playing) return@LaunchedEffect
        delay(1_000)
        if (reported.add(ad.id)) repository.report(ad, "impression")
    }
    // Pictures stay up for the rotation time; a video that never ends (or stalls) still makes
    // way for the next ad.
    LaunchedEffect(ad.id, playing, list.size) {
        if (!playing || list.size < 2) return@LaunchedEffect
        delay(if (isVideo) (ad.durationSeconds + 5).coerceIn(8, 75) * 1000L else rotateMs)
        next()
    }

    val sized =
        if (cardWidth == Dp.Unspecified) {
            Modifier.fillMaxWidth()
        } else {
            Modifier.width(cardWidth * 2 + gap)
        }
    val picture =
        if (cardWidth == Dp.Unspecified) {
            Modifier.fillMaxWidth().aspectRatio(4f / 3f)
        } else {
            Modifier.fillMaxWidth().height(cardWidth * 1.5f)
        }

    Surface(
        modifier =
            modifier
                .then(sized)
                .onScreen { shown, top ->
                    visible = shown
                    if (shown) AdSound.onScreen[spot.id] = (top / 40f).toInt() * 40f else AdSound.onScreen.remove(spot.id)
                }.clickable {
                    scope.launch { repository.report(ad, "click") }
                    openAd(context, navigator, ad)
                },
        shape = RoundedCornerShape(14.dp),
        color = MaterialTheme.colorScheme.surface,
        border = BorderStroke(2.dp, MaterialTheme.colorScheme.primary),
        shadowElevation = 6.dp,
    ) {
        Column {
            Box(picture.background(Color.Black)) {
                Crossfade(targetState = ad, label = "video-card") { shown ->
                    AsyncImage(
                        model = shown.creativeUrl,
                        contentDescription = shown.title,
                        contentScale = ContentScale.Crop,
                        modifier = Modifier.fillMaxSize(),
                    )
                }
                if (playing && isVideo) {
                    androidx.compose.runtime.key(ad.id) {
                        AdVideo(
                            url = ad.videoUrl!!,
                            sound = sound,
                            loop = list.size < 2,
                            modifier = Modifier.fillMaxSize(),
                            fill = true,
                            onComplete = {
                                scope.launch { repository.report(ad, "complete") }
                                next()
                            },
                            onError = { broken = broken + ad.id },
                        )
                    }
                }
                if (payload.setting.showSponsoredLabel) AdTag(Modifier.align(Alignment.TopStart).padding(8.dp))
                if (isVideo) {
                    Box(
                        Modifier
                            .align(Alignment.TopEnd)
                            .padding(8.dp)
                            .size(30.dp)
                            .clip(CircleShape)
                            .background(Color.Black.copy(alpha = 0.6f))
                            .clickable { userMuted = !userMuted },
                        contentAlignment = Alignment.Center,
                    ) {
                        Text(if (sound) "🔊" else "🔇", fontSize = 13.sp)
                    }
                }
            }
            Column(Modifier.padding(10.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Text(
                    ad.title,
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.Bold,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                ActionChip(ad.button())
            }
        }
    }
}

@Composable
private fun AdTag(modifier: Modifier = Modifier) {
    Text(
        "Ad",
        color = Color.Black,
        fontSize = 10.sp,
        fontWeight = FontWeight.Black,
        modifier =
            modifier
                .clip(RoundedCornerShape(4.dp))
                .background(Color(0xFFFFD54F))
                .padding(horizontal = 6.dp, vertical = 2.dp),
    )
}

@Composable
private fun ActionChip(label: String) {
    Text(
        label,
        color = Color.White,
        fontSize = 12.sp,
        fontWeight = FontWeight.Bold,
        maxLines = 1,
        modifier =
            Modifier
                .clip(RoundedCornerShape(50))
                .background(MaterialTheme.colorScheme.primary)
                .padding(horizontal = 12.dp, vertical = 6.dp),
    )
}

/**
 * Kept so older screens still compile. Ads no longer pop up over the screen when the app opens:
 * they sit in the places the Zillionaire set up instead.
 */
@Deprecated("Ads show inside the page now; nothing pops up.")
@Composable
fun AppAdInterstitial() {
    // Intentionally empty.
}

@Composable
private fun AdVideo(
    url: String,
    sound: Boolean,
    loop: Boolean,
    modifier: Modifier = Modifier,
    paused: Boolean = false,
    fill: Boolean = false,
    onComplete: () -> Unit,
    onError: () -> Unit,
) {
    val context = LocalContext.current
    val player =
        remember(url) {
            ExoPlayer.Builder(context).build().apply {
                setMediaItem(MediaItem.fromUri(url))
                volume = 0f
                playWhenReady = true
                prepare()
            }
        }
    LaunchedEffect(player, sound) { player.volume = if (sound) 1f else 0f }
    LaunchedEffect(player, paused) { player.playWhenReady = !paused }
    LaunchedEffect(player, loop) { player.repeatMode = if (loop) Player.REPEAT_MODE_ONE else Player.REPEAT_MODE_OFF }
    DisposableEffect(player) {
        val listener =
            object : Player.Listener {
                override fun onPlaybackStateChanged(state: Int) {
                    if (state == Player.STATE_ENDED) onComplete()
                }

                override fun onPlayerError(error: PlaybackException) {
                    onError()
                }
            }
        player.addListener(listener)
        onDispose {
            player.removeListener(listener)
            player.release()
        }
    }
    AndroidView(
        factory = {
            PlayerView(it).apply {
                useController = false
                resizeMode = if (fill) AspectRatioFrameLayout.RESIZE_MODE_ZOOM else AspectRatioFrameLayout.RESIZE_MODE_FIT
                setShutterBackgroundColor(android.graphics.Color.TRANSPARENT)
                this.player = player
            }
        },
        modifier = modifier,
    )
}
