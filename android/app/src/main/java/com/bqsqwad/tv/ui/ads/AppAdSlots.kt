package com.bqsqwad.tv.ui.ads

import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.blur
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.media3.common.MediaItem
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.ui.PlayerView
import coil.compose.AsyncImage
import com.bqsqwad.tv.data.ads.AdPayload
import com.bqsqwad.tv.data.ads.AdRepository
import com.bqsqwad.tv.data.ads.ServedAd
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

private object AppAdCache {
    val payloads = mutableMapOf<String, Pair<Long, AdPayload>>()
}

private suspend fun loadSlot(
    repository: AdRepository,
    slot: String,
): AdPayload? {
    val cached = AppAdCache.payloads[slot]
    if (cached != null && System.currentTimeMillis() - cached.first < 60_000) return cached.second
    return runCatching { repository.serve(slot) }.getOrNull()?.also {
        AppAdCache.payloads[slot] = System.currentTimeMillis() to it
    }
}

private fun openAd(
    context: Context,
    ad: ServedAd,
) {
    val url = ad.clickUrl ?: return
    if (!url.startsWith("https://")) return
    runCatching {
        context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    }
}

private fun ServedAd.playsVideo(): Boolean =
    videoUrl?.startsWith("https://") == true && (format == "video" || (format == "promo" && promoStyle == "video"))

/**
 * In-page BQ SQWAD Ads slider for the app. Renders only where the Zillionaire placed it
 * (top, middle or bottom), for signed-in viewers and visitors alike, and counts each view live.
 *
 * Banners, video ads and promoted titles slide between each other by themselves and can be
 * swiped. Videos (including a promoted title's free trailer) start muted with a sound button and
 * move on when they end; a lone video keeps playing. Pictures are fitted whole over a soft copy
 * of themselves so nothing important is cut off. Nothing pops up when the app opens.
 */
@OptIn(androidx.compose.foundation.ExperimentalFoundationApi::class)
@Composable
fun AppAdBanner(
    anchor: String,
    modifier: Modifier = Modifier,
) {
    val context = LocalContext.current
    val repository = remember { AdRepository() }
    val scope = rememberCoroutineScope()
    var payload by remember { mutableStateOf<AdPayload?>(null) }
    var muted by remember { mutableStateOf(true) }
    val reported = remember { mutableSetOf<String>() }
    LaunchedEffect(Unit) { payload = loadSlot(repository, "app_banner") }
    val current = payload
    if (current == null || !current.setting.enabled || current.setting.anchor != anchor || current.ads.isEmpty()) return
    val ads = current.ads.take(current.setting.maxAdsInRotation.coerceAtLeast(1))
    val pagerState = androidx.compose.foundation.pager.rememberPagerState(pageCount = { ads.size })
    val page = pagerState.currentPage.coerceIn(0, ads.size - 1)
    val ad = ads[page]
    val anyVideo = ads.any { it.playsVideo() }
    LaunchedEffect(ad.id) {
        // Counted once the slide has been on screen for a moment.
        delay(1_000)
        if (reported.add(ad.id)) repository.report(ad, "impression")
    }
    // Pictures change after the set seconds; videos change when they end (with a safety limit).
    LaunchedEffect(page, ads.size, pagerState.isScrollInProgress) {
        if (ads.size < 2 || pagerState.isScrollInProgress) return@LaunchedEffect
        val seconds = if (ad.playsVideo()) 330 else current.setting.rotateSeconds.coerceIn(3, 60)
        delay(seconds * 1_000L)
        pagerState.animateScrollToPage((page + 1) % ads.size)
    }
    val height =
        if (anyVideo) {
            when (current.setting.size) {
                "compact" -> 170.dp
                "large" -> 240.dp
                else -> 200.dp
            }
        } else {
            when (current.setting.size) {
                "compact" -> 90.dp
                "large" -> 180.dp
                else -> 130.dp
            }
        }
    Box(
        modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 8.dp)
            .height(height)
            .clip(RoundedCornerShape(16.dp))
            .background(Color.Black),
    ) {
        androidx.compose.foundation.pager.HorizontalPager(
            state = pagerState,
            modifier = Modifier.fillMaxSize(),
            key = { ads[it].id },
        ) { i ->
            val slide = ads[i]
            Box(
                Modifier
                    .fillMaxSize()
                    .clickable {
                        scope.launch { repository.report(slide, "click") }
                        openAd(context, slide)
                    },
            ) {
                AsyncImage(
                    slide.creativeUrl,
                    null,
                    Modifier.fillMaxSize().blur(24.dp),
                    contentScale = ContentScale.Crop,
                    alpha = 0.55f,
                )
                if (slide.playsVideo() && i == page) {
                    AdVideo(
                        url = slide.videoUrl!!,
                        muted = muted,
                        loop = ads.size < 2,
                        modifier = Modifier.fillMaxSize(),
                    ) {
                        scope.launch {
                            repository.report(slide, "complete")
                            if (ads.size > 1) pagerState.animateScrollToPage((page + 1) % ads.size)
                        }
                    }
                } else {
                    AsyncImage(slide.creativeUrl, slide.title, Modifier.fillMaxSize(), contentScale = ContentScale.Fit)
                }
                if (slide.format == "promo") {
                    Row(
                        Modifier
                            .align(Alignment.BottomStart)
                            .fillMaxWidth()
                            .background(Color.Black.copy(alpha = 0.55f))
                            .padding(start = 10.dp, end = 10.dp, top = 6.dp, bottom = 16.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.SpaceBetween,
                    ) {
                        Text(
                            slide.title,
                            color = Color.White,
                            fontWeight = FontWeight.Bold,
                            maxLines = 1,
                            modifier = Modifier.weight(1f),
                        )
                        Text(
                            if (slide.playsVideo()) "Watch now" else "Watch trailer",
                            color = Color(0xFF031039),
                            fontWeight = FontWeight.Bold,
                            style = MaterialTheme.typography.labelMedium,
                            modifier =
                                Modifier
                                    .background(Color(0xFF67E8F9), RoundedCornerShape(8.dp))
                                    .padding(horizontal = 10.dp, vertical = 4.dp),
                        )
                    }
                }
            }
        }
        if (current.setting.showSponsoredLabel) {
            Text(
                (if (ad.format == "promo") "Promoted" else "Sponsored") + " · " + ad.advertiserName,
                color = Color.White,
                style = MaterialTheme.typography.labelSmall,
                modifier =
                    Modifier
                        .align(Alignment.TopStart)
                        .padding(6.dp)
                        .background(Color.Black.copy(alpha = 0.6f), RoundedCornerShape(6.dp))
                        .padding(horizontal = 6.dp, vertical = 2.dp),
            )
        }
        if (ad.playsVideo()) {
            Text(
                if (muted) "🔇 Sound off" else "🔊 Sound on",
                color = Color.White,
                style = MaterialTheme.typography.labelSmall,
                modifier =
                    Modifier
                        .align(Alignment.TopEnd)
                        .padding(6.dp)
                        .clip(RoundedCornerShape(6.dp))
                        .background(Color.Black.copy(alpha = 0.6f))
                        .clickable { muted = !muted }
                        .padding(horizontal = 8.dp, vertical = 4.dp),
            )
        }
        if (ads.size > 1) {
            Row(Modifier.align(Alignment.BottomCenter).padding(4.dp), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                ads.indices.forEach { i ->
                    Box(
                        Modifier
                            .size(6.dp)
                            .clip(RoundedCornerShape(3.dp))
                            .background(if (i == page) Color.White else Color.White.copy(alpha = 0.4f)),
                    )
                }
            }
        }
    }
}

/**
 * Kept so older screens still compile. Ads no longer pop up over the screen when the app opens:
 * video ads and promotions play inside [AppAdBanner] instead.
 */
@Deprecated("Ads show inside the page now; nothing pops up.", ReplaceWith("AppAdBanner(anchor)"))
@Composable
fun AppAdInterstitial() {
    // Intentionally empty.
}

@Composable
private fun AdVideo(
    url: String,
    muted: Boolean,
    loop: Boolean,
    modifier: Modifier = Modifier,
    onComplete: () -> Unit,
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
    LaunchedEffect(player, muted) { player.volume = if (muted) 0f else 1f }
    LaunchedEffect(player, loop) {
        player.repeatMode =
            if (loop) androidx.media3.common.Player.REPEAT_MODE_ONE else androidx.media3.common.Player.REPEAT_MODE_OFF
    }
    DisposableEffect(player) {
        val listener =
            object : androidx.media3.common.Player.Listener {
                override fun onPlaybackStateChanged(state: Int) {
                    if (state == androidx.media3.common.Player.STATE_ENDED) onComplete()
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
                this.player = player
                useController = false
                resizeMode = androidx.media3.ui.AspectRatioFrameLayout.RESIZE_MODE_FIT
                setShutterBackgroundColor(android.graphics.Color.TRANSPARENT)
            }
        },
        modifier = modifier,
    )
}
