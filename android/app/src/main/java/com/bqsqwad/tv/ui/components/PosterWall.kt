package com.bqsqwad.tv.ui.components

import android.provider.Settings
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.Crossfade
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.requiredSize
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.wrapContentHeight
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.graphics.ColorMatrix
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.zIndex
import coil.compose.AsyncImage
import coil.request.ImageRequest
import com.bqsqwad.tv.data.catalog.AuthBackdropPoster
import com.bqsqwad.tv.data.catalog.AuthBackdropRepository
import kotlinx.coroutines.delay
import java.util.Locale
import kotlin.random.Random

private val WallInk = Color(0xFF020617)
private const val PER_COLUMN = 6
private const val COLUMNS = 3

/** Brand-coloured stand-ins so the wall is never empty (new catalogue or offline). */
private val FallbackBrushes =
    listOf(
        listOf(Color(0xFF0EA5E9), Color(0xFF1E3A8A), Color(0xFF030B2A)),
        listOf(Color(0xFFF97316), Color(0xFF7C2D12), Color(0xFF030B2A)),
        listOf(Color(0xFFA855F7), Color(0xFF3B0764), Color(0xFF030B2A)),
        listOf(Color(0xFF22D3EE), Color(0xFF0E7490), Color(0xFF020617)),
        listOf(Color(0xFFEF4444), Color(0xFF450A0A), Color(0xFF030B2A)),
        listOf(Color(0xFFFACC15), Color(0xFF854D0E), Color(0xFF030B2A)),
    )

private data class WallSlot(
    val poster: AuthBackdropPoster?,
    val fallback: Int,
)

/**
 * Cinematic poster wall behind sign-in and sign-up: tilted columns of top-rated, trending
 * and hand-picked posters drift slowly in opposite directions. Now and then one poster
 * fades into another title, and once in a while one lifts forward with its title and rating.
 * Stays still when the phone's animations are turned off.
 */
@Composable
fun PosterWall(modifier: Modifier = Modifier) {
    val context = LocalContext.current
    val reducedMotion =
        remember {
            runCatching {
                Settings.Global.getFloat(context.contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f) == 0f
            }.getOrDefault(false)
        }
    var posters by remember { mutableStateOf<List<AuthBackdropPoster>>(emptyList()) }
    val slots = remember { mutableStateListOf<WallSlot>() }
    var spotlight by remember { mutableStateOf(-1 to -1) } // (copy, slot index)

    LaunchedEffect(Unit) { posters = AuthBackdropRepository.load().shuffled() }

    LaunchedEffect(posters) {
        val total = COLUMNS * PER_COLUMN
        slots.clear()
        for (i in 0 until total) {
            val useFallback = posters.isEmpty() || (posters.size < total / 2 && i % 3 == 2)
            slots.add(WallSlot(if (useFallback) null else posters[i % posters.size], i))
        }
    }

    // Now and then (every 8–12 s) one poster changes to a title not on screen yet.
    LaunchedEffect(posters, reducedMotion) {
        if (reducedMotion || posters.size < 2) return@LaunchedEffect
        while (true) {
            delay(Random.nextLong(8_000, 12_000))
            val index = if (slots.isEmpty()) -1 else Random.nextInt(slots.size)
            // Never swap the poster that is lifted forward right now.
            if (index >= 0 && index != spotlight.second) {
                val shown = slots.mapNotNull { it.poster?.id }.toSet()
                val unseen = posters.filter { it.id !in shown }.ifEmpty { posters }
                slots[index] = WallSlot(unseen.random(), slots[index].fallback)
            }
        }
    }

    BoxWithConstraints(modifier = modifier.background(WallInk)) {
        val wallWidth = maxWidth * 1.45f
        val gap = 12.dp
        val tileWidth: Dp = (wallWidth - gap * (COLUMNS + 1)) / COLUMNS
        val tileHeight = tileWidth * 1.5f
        val columnHeight = (tileHeight + gap) * PER_COLUMN
        val columnPx = with(LocalDensity.current) { columnHeight.toPx() }
        val transition = rememberInfiniteTransition(label = "poster-wall")
        // Each column drifts at its own pace; even columns go up, odd columns go down.
        val drifts =
            (0 until COLUMNS).map { column ->
                transition.animateFloat(
                    initialValue = 0f,
                    targetValue = 1f,
                    animationSpec =
                        infiniteRepeatable(
                            tween(80_000 - column * 12_000, easing = LinearEasing),
                            RepeatMode.Restart,
                        ),
                    label = "drift$column",
                )
            }
        val screenPx = with(LocalDensity.current) { maxHeight.toPx() }
        val tilePx = with(LocalDensity.current) { (tileHeight + gap).toPx() }
        val tileOnlyPx = with(LocalDensity.current) { tileHeight.toPx() }

        fun columnOffset(column: Int): Float {
            if (reducedMotion) return if (column % 2 == 1) -columnPx * 0.25f else 0f
            val progress = drifts[column].value
            return if (column % 2 == 0) -progress * columnPx else (progress - 1f) * columnPx
        }

        // Once in a while (every 20–30 s) a poster in clear view, above the form, lifts forward.
        LaunchedEffect(posters, reducedMotion, screenPx, columnPx) {
            if (reducedMotion || posters.isEmpty()) return@LaunchedEffect
            delay(6_000)
            while (true) {
                val candidates =
                    spotlightCandidates(
                        offsets = (0 until COLUMNS).map(::columnOffset),
                        hasPoster = { index -> slots.getOrNull(index)?.poster != null },
                        screenPx = screenPx,
                        tilePx = tilePx,
                        tileOnlyPx = tileOnlyPx,
                    )
                if (candidates.isNotEmpty()) {
                    spotlight = candidates.random()
                    delay(4_200)
                    spotlight = -1 to -1
                }
                delay(Random.nextLong(20_000, 30_000))
            }
        }

        Box(
            modifier =
                Modifier
                    .align(Alignment.Center)
                    .requiredSize(wallWidth, maxHeight * 1.5f)
                    .graphicsLayer { rotationZ = -8f },
        ) {
            Row(
                horizontalArrangement = Arrangement.spacedBy(gap),
                modifier = Modifier.padding(horizontal = gap),
            ) {
                for (column in 0 until COLUMNS) {
                    Column(
                        verticalArrangement = Arrangement.spacedBy(gap),
                        modifier =
                            Modifier
                                .width(tileWidth)
                                .wrapContentHeight(align = Alignment.Top, unbounded = true)
                                .graphicsLayer { translationY = columnOffset(column) },
                    ) {
                        // Each column is drawn twice so the drift loops without a seam.
                        repeat(2) { copy ->
                            for (row in 0 until PER_COLUMN) {
                                val index = row * COLUMNS + column
                                val lifted = spotlight == (copy to index)
                                PosterTile(
                                    slot = slots.getOrNull(index),
                                    width = tileWidth,
                                    spotlight = lifted,
                                    modifier = Modifier.zIndex(if (lifted) 1f else 0f),
                                )
                            }
                        }
                    }
                }
            }
        }

        // Readability: brand glow, top shade and a deep fade under the form.
        Box(
            Modifier.fillMaxSize().background(
                Brush.radialGradient(
                    listOf(Color(0x3322D3EE), Color.Transparent),
                    radius = with(LocalDensity.current) { maxWidth.toPx() },
                ),
            ),
        )
        Box(
            Modifier.fillMaxSize().background(
                Brush.verticalGradient(
                    0f to WallInk.copy(alpha = 0.65f),
                    0.18f to Color.Transparent,
                    0.38f to WallInk.copy(alpha = 0.25f),
                    0.6f to WallInk.copy(alpha = 0.88f),
                    1f to WallInk,
                ),
            ),
        )
    }
}

/**
 * Posters (copy, slot index) that are fully on screen in the upper half, above the form.
 * The wall is 1.5× the screen height and centred, so it starts a quarter-screen above the top.
 */
private fun spotlightCandidates(
    offsets: List<Float>,
    hasPoster: (Int) -> Boolean,
    screenPx: Float,
    tilePx: Float,
    tileOnlyPx: Float,
): List<Pair<Int, Int>> {
    val wallTop = -screenPx * 0.25f
    val candidates = ArrayList<Pair<Int, Int>>()
    for (position in 0 until COLUMNS * PER_COLUMN * 2) {
        val column = position % COLUMNS
        val stacked = position / COLUMNS // 0 until PER_COLUMN * 2
        val index = (stacked % PER_COLUMN) * COLUMNS + column
        val top = wallTop + offsets[column] + stacked * tilePx
        if (hasPoster(index) && top > screenPx * 0.06f && top + tileOnlyPx < screenPx * 0.5f) {
            candidates.add(stacked / PER_COLUMN to index)
        }
    }
    return candidates
}

@Composable
private fun PosterTile(
    slot: WallSlot?,
    width: Dp,
    spotlight: Boolean,
    modifier: Modifier = Modifier,
) {
    val scale by animateFloatAsState(if (spotlight) 1.14f else 1f, tween(700), label = "lift")
    val dim by animateFloatAsState(if (spotlight) 1f else 0.62f, tween(700), label = "dim")
    val shape = RoundedCornerShape(16.dp)
    Box(
        modifier =
            modifier
                .width(width)
                .aspectRatio(2f / 3f)
                .graphicsLayer {
                    scaleX = scale
                    scaleY = scale
                }.shadow(if (spotlight) 28.dp else 10.dp, shape, ambientColor = Color(0xFF22D3EE), spotColor = Color(0xFF22D3EE))
                .clip(shape)
                .background(Color(0xFF0A1438))
                .border(if (spotlight) 2.dp else 1.dp, if (spotlight) Color(0xB367E8F9) else Color(0x1AFFFFFF), shape),
    ) {
        Crossfade(targetState = slot, animationSpec = tween(1_300), label = "swap") { current ->
            val poster = current?.poster
            if (poster != null) {
                AsyncImage(
                    model =
                        ImageRequest
                            .Builder(LocalContext.current)
                            .data(poster.posterUrl)
                            .crossfade(true)
                            .build(),
                    contentDescription = null,
                    contentScale = ContentScale.Crop,
                    colorFilter = ColorFilter.colorMatrix(ColorMatrix().apply { setToScale(dim, dim, dim, 1f) }),
                    modifier = Modifier.fillMaxSize(),
                )
            } else {
                val colors = FallbackBrushes[(current?.fallback ?: 0) % FallbackBrushes.size]
                Box(
                    modifier = Modifier.fillMaxSize().background(Brush.linearGradient(colors)),
                    contentAlignment = Alignment.BottomCenter,
                ) {
                    Image(
                        painter = painterResource(com.bqsqwad.tv.R.drawable.bq_sqwad_tv_mark),
                        contentDescription = null,
                        modifier = Modifier.padding(bottom = 18.dp).size(36.dp).graphicsLayer { alpha = 0.4f },
                    )
                }
            }
        }
        AnimatedVisibility(
            visible = spotlight && slot?.poster != null,
            enter = fadeIn(tween(500)) + slideInVertically(tween(500)) { it / 3 },
            exit = fadeOut(tween(400)),
            modifier = Modifier.align(Alignment.BottomStart),
        ) {
            val poster = slot?.poster
            Column(
                modifier =
                    Modifier
                        .fillMaxWidth()
                        .background(Brush.verticalGradient(listOf(Color.Transparent, Color(0xE6000000))))
                        .padding(start = 10.dp, end = 10.dp, top = 28.dp, bottom = 10.dp),
            ) {
                Text(
                    text = poster?.title.orEmpty(),
                    color = Color.White,
                    fontWeight = FontWeight.ExtraBold,
                    fontSize = 13.sp,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
                Spacer(Modifier.height(4.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text(
                        text =
                            "★ " + if ((poster?.averageStars ?: 0.0) > 0) String.format(Locale.US, "%.1f", poster?.averageStars) else "New",
                        color = Color(0xFFFCD34D),
                        fontWeight = FontWeight.Bold,
                        fontSize = 11.sp,
                        modifier =
                            Modifier
                                .background(Color(0x99000000), RoundedCornerShape(50))
                                .padding(horizontal = 7.dp, vertical = 2.dp),
                    )
                    val badge =
                        when (poster?.source) {
                            "trending" -> "TRENDING" to Color(0xCCF43F5E)
                            "top_rated" -> "TOP RATED" to Color(0xCC22D3EE)
                            else -> null
                        }
                    if (badge != null) {
                        Text(
                            text = badge.first,
                            color = if (poster?.source == "top_rated") Color(0xFF031039) else Color.White,
                            fontWeight = FontWeight.Black,
                            fontSize = 9.sp,
                            modifier =
                                Modifier
                                    .background(badge.second, RoundedCornerShape(50))
                                    .padding(horizontal = 7.dp, vertical = 3.dp),
                        )
                    }
                }
            }
        }
    }
}
