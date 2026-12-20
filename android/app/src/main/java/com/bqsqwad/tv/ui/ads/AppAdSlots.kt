package com.bqsqwad.tv.ui.ads

import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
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

/**
 * Rotating BQ SQWAD Ads banner for the app. Renders only where the Zillionaire placed it
 * (top, middle or bottom), for signed-in viewers and visitors alike, and counts each view live.
 */
@Composable
fun AppAdBanner(
    anchor: String,
    modifier: Modifier = Modifier,
) {
    val context = LocalContext.current
    val repository = remember { AdRepository() }
    val scope = rememberCoroutineScope()
    var payload by remember { mutableStateOf<AdPayload?>(null) }
    var index by remember { mutableIntStateOf(0) }
    val reported = remember { mutableSetOf<String>() }
    LaunchedEffect(Unit) { payload = loadSlot(repository, "app_banner") }
    val current = payload
    if (current == null || !current.setting.enabled || current.setting.anchor != anchor || current.ads.isEmpty()) return
    val ads = current.ads.take(current.setting.maxAdsInRotation.coerceAtLeast(1))
    val ad = ads[index % ads.size]
    LaunchedEffect(ad.id) {
        // Counted once the banner has been on screen for a moment.
        delay(1_000)
        if (reported.add(ad.id)) repository.report(ad, "impression")
    }
    LaunchedEffect(ads.size, current.setting.rotateSeconds) {
        if (ads.size < 2) return@LaunchedEffect
        while (true) {
            delay(current.setting.rotateSeconds.coerceIn(3, 60) * 1_000L)
            index = (index + 1) % ads.size
        }
    }
    val height =
        when (current.setting.size) {
            "compact" -> 64.dp
            "large" -> 150.dp
            else -> 100.dp
        }
    Box(
        modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 8.dp)
            .height(height)
            .clip(RoundedCornerShape(16.dp))
            .background(Color(0xFF0F172A))
            .clickable {
                scope.launch { repository.report(ad, "click") }
                openAd(context, ad)
            },
    ) {
        AsyncImage(ad.creativeUrl, ad.title, Modifier.fillMaxSize(), contentScale = ContentScale.Crop)
        if (current.setting.showSponsoredLabel) {
            Text(
                "Sponsored · " + ad.advertiserName,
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
        if (ads.size > 1) {
            Row(Modifier.align(Alignment.BottomCenter).padding(6.dp), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                ads.indices.forEach { i ->
                    Box(
                        Modifier
                            .size(6.dp)
                            .clip(RoundedCornerShape(3.dp))
                            .background(if (i == index % ads.size) Color.White else Color.White.copy(alpha = 0.4f)),
                    )
                }
            }
        }
    }
}

/**
 * BQ SQWAD Ads pop-up in the middle of the screen (banner image or video). Shown at most once
 * per the Zillionaire's frequency setting, closable after the configured delay.
 */
@Composable
fun AppAdInterstitial() {
    val context = LocalContext.current
    val repository = remember { AdRepository() }
    val scope = rememberCoroutineScope()
    var ad by remember { mutableStateOf<ServedAd?>(null) }
    var closeAfter by remember { mutableIntStateOf(5) }
    var label by remember { mutableStateOf(true) }
    LaunchedEffect(Unit) {
        delay(2_500)
        val payload = loadSlot(repository, "interstitial") ?: return@LaunchedEffect
        if (!payload.setting.enabled || payload.ads.isEmpty()) return@LaunchedEffect
        val prefs = context.getSharedPreferences("bq_ads", Context.MODE_PRIVATE)
        val last = prefs.getLong("interstitial_last", 0L)
        if (System.currentTimeMillis() - last < payload.setting.frequencyMinutes.coerceAtLeast(1) * 60_000L) return@LaunchedEffect
        prefs.edit().putLong("interstitial_last", System.currentTimeMillis()).apply()
        closeAfter = payload.setting.closeAfterSeconds.coerceIn(0, 30)
        label = payload.setting.showSponsoredLabel
        ad = payload.ads.random()
    }
    val shown = ad ?: return
    var remaining by remember(shown.id) { mutableIntStateOf(closeAfter) }
    LaunchedEffect(shown.id) {
        repository.report(shown, "impression")
        while (remaining > 0) {
            delay(1_000)
            remaining--
        }
    }
    Dialog(
        onDismissRequest = { if (remaining <= 0) ad = null },
        properties = DialogProperties(usePlatformDefaultWidth = false, dismissOnClickOutside = false),
    ) {
        Card(
            Modifier.fillMaxWidth(0.9f),
            shape = RoundedCornerShape(20.dp),
        ) {
            Box {
                Column {
                    val video = shown.videoUrl
                    if (shown.format == "video" && video != null && video.startsWith("https://")) {
                        AdVideo(video) { scope.launch { repository.report(shown, "complete") } }
                    } else {
                        AsyncImage(
                            shown.creativeUrl,
                            shown.title,
                            Modifier
                                .fillMaxWidth()
                                .aspectRatio(16f / 9f)
                                .clickable {
                                    scope.launch { repository.report(shown, "click") }
                                    openAd(context, shown)
                                },
                            contentScale = ContentScale.Crop,
                        )
                    }
                    Column(Modifier.padding(14.dp)) {
                        if (label) Text("SPONSORED", style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.secondary)
                        Text(shown.title, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
                        Text(shown.advertiserName, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        if (shown.clickUrl != null) {
                            Spacer(Modifier.height(10.dp))
                            Button(onClick = {
                                scope.launch { repository.report(shown, "click") }
                                openAd(context, shown)
                            }, modifier = Modifier.fillMaxWidth()) { Text(if (shown.format == "promo") "Watch now" else "Learn more") }
                        }
                    }
                }
                Box(
                    Modifier
                        .align(Alignment.TopEnd)
                        .padding(8.dp)
                        .size(36.dp)
                        .clip(RoundedCornerShape(18.dp))
                        .background(Color.Black.copy(alpha = 0.6f))
                        .clickable(enabled = remaining <= 0) {
                            if (remaining > 0) return@clickable
                            scope.launch { repository.report(shown, "skip") }
                            ad = null
                        },
                    contentAlignment = Alignment.Center,
                ) {
                    if (remaining > 0) {
                        Text(remaining.toString(), color = Color.White, fontWeight = FontWeight.Bold)
                    } else {
                        Icon(Icons.Default.Close, contentDescription = "Close ad", tint = Color.White)
                    }
                }
            }
        }
    }
}

@Composable
private fun AdVideo(
    url: String,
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
        factory = { PlayerView(it).apply { this.player = player; useController = false } },
        modifier = Modifier.fillMaxWidth().aspectRatio(16f / 9f),
    )
}
