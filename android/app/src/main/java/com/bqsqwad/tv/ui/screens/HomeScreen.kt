package com.bqsqwad.tv.ui.screens

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.NotificationsNone
import androidx.compose.material.icons.filled.Person
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.LiveTv
import androidx.compose.material.icons.filled.Movie
import androidx.compose.material.icons.filled.VideoLibrary
import androidx.compose.material.icons.filled.ChildCare
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.draw.clip
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import coil.compose.AsyncImage
import com.bqsqwad.tv.data.catalog.CatalogHomeResponse
import com.bqsqwad.tv.data.catalog.CatalogRepository
import com.bqsqwad.tv.data.catalog.ChannelSummary
import com.bqsqwad.tv.data.catalog.isTitle
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.filled.Groups
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.filled.AccountBalanceWallet
import androidx.compose.material.icons.filled.AutoAwesome
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextAlign
import com.bqsqwad.tv.data.party.WatchPartyRepository
import com.bqsqwad.tv.data.wallet.WalletRepository
import com.google.firebase.auth.FirebaseAuth
import com.bqsqwad.tv.ui.components.WatchNowChip

// Kept while the app is open so going back to Home shows the rails at once instead of
// reloading; fresh data still loads quietly in the background.
private object HomeCatalogCache {
    @Volatile var last: CatalogHomeResponse? = null
    @Volatile var balance: String? = null
}

@Composable
fun HomeScreen(
    onSearch: () -> Unit = {},
    onChannel: (String) -> Unit = {},
    onWallet: () -> Unit = {},
    onProfile: () -> Unit = {},
    onLive: () -> Unit = {},
    onLibrary: () -> Unit = {},
    onTitle: (channelId: String, assetId: String) -> Unit = { channelId, _ -> onChannel(channelId) },
    onNotifications: () -> Unit = {},
    onHistory: () -> Unit = {},
    onOpenParty: (String) -> Unit = {},
) {
    // Trending mixes channels and uploaded titles; titles open the title player.
    val openItem: (ChannelSummary) -> Unit = { item ->
        val carrier = item.channelId
        if (item.isTitle() && carrier != null) onTitle(carrier, item.id) else onChannel(item.id)
    }
    val context = LocalContext.current
    val repo = remember(context) { CatalogRepository(context) }
    val scope = rememberCoroutineScope()
    var catalog by remember { mutableStateOf(HomeCatalogCache.last) }
    var loading by remember { mutableStateOf(HomeCatalogCache.last == null) }
    var error by remember { mutableStateOf<String?>(null) }
    var balanceText by remember { mutableStateOf(HomeCatalogCache.balance) }
    var showJoin by remember { mutableStateOf(false) }
    val signedIn = FirebaseAuth.getInstance().currentUser != null
    val profileInitial = remember { (FirebaseAuth.getInstance().currentUser?.displayName?.trim()?.firstOrNull()
        ?: FirebaseAuth.getInstance().currentUser?.email?.trim()?.firstOrNull())?.uppercaseChar() ?: 'P' }

    suspend fun load() {
        // Only show the loading bar the first time; afterwards keep the rails on screen.
        loading = catalog == null
        error = null
        runCatching { repo.home() }
            .onSuccess {
                catalog = it
                HomeCatalogCache.last = it
            }
            .onFailure { if (catalog == null) error = com.bqsqwad.tv.ui.ErrorMessages.TRY_AGAIN }
        loading = false
        if (FirebaseAuth.getInstance().currentUser != null) {
            runCatching { WalletRepository().wallet() }.getOrNull()?.let { w ->
                val symbol = runCatching { java.util.Currency.getInstance(w.currency).symbol }.getOrDefault(w.currency + " ")
                val text = symbol + String.format(java.util.Locale.US, "%,.2f", w.balanceMinor / 100.0)
                balanceText = text
                HomeCatalogCache.balance = text
            }
        }
    }

    fun refresh() { scope.launch { load() } }

    // Opens at once with what is already known, then keeps itself fresh in the background.
    LaunchedEffect(Unit) {
        while (true) {
            load()
            delay(60_000)
        }
    }

    if (showJoin) {
        JoinPartyDialog(onDismiss = { showJoin = false }, onFound = { id ->
            showJoin = false
            onOpenParty(id)
        })
    }

    val brandBlue = Color(0xFF1D4ED8)

    // BQ SQWAD Ads pop-up, shown to signed-in viewers and visitors alike.
    com.bqsqwad.tv.ui.ads.AppAdInterstitial()

    Column(
        Modifier
            .fillMaxSize()
            .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Top)),
    ) {
        Row(
            Modifier
                .fillMaxWidth()
                .heightIn(min = 56.dp)
                .padding(horizontal = 16.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            com.bqsqwad.tv.seasonal.SeasonalCap(hatSize = 28.dp) {
                Image(
                    painter = painterResource(com.bqsqwad.tv.R.drawable.bq_sqwad_tv_mark),
                    contentDescription = "BQ SQWAD TV logo",
                    modifier = Modifier.size(50.dp),
                )
            }
            Row(verticalAlignment = Alignment.CenterVertically) {
                IconButton(onClick = onSearch, modifier = Modifier.size(44.dp)) {
                    Icon(Icons.Default.Search, contentDescription = "Search", tint = MaterialTheme.colorScheme.onSurface)
                }
                IconButton(onClick = onNotifications, modifier = Modifier.size(44.dp)) {
                    Icon(Icons.Default.NotificationsNone, contentDescription = "Notifications", tint = MaterialTheme.colorScheme.onSurface)
                }
                IconButton(
                    onClick = onProfile,
                    modifier = Modifier
                        .size(40.dp)
                        .border(2.dp, MaterialTheme.colorScheme.primary, CircleShape)
                        .clip(CircleShape),
                ) {
                    Box(
                        modifier = Modifier.fillMaxSize().background(MaterialTheme.colorScheme.primary.copy(alpha = 0.12f), CircleShape),
                        contentAlignment = Alignment.Center,
                    ) {
                        Text(profileInitial.toString(), color = MaterialTheme.colorScheme.primary, fontWeight = FontWeight.Bold)
                    }
                }
            }
        }

        Column(
            Modifier
                .weight(1f)
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .padding(top = 8.dp, bottom = 24.dp),
        ) {
            com.bqsqwad.tv.ui.ads.AppAdBanner(anchor = "top")

            // Welcome banner, as on the website.
            Box(
                Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 16.dp)
                    .clip(RoundedCornerShape(24.dp))
                    .background(Brush.linearGradient(listOf(brandBlue, Color(0xFF4338CA), Color(0xFF0F172A))))
                    .padding(22.dp),
            ) {
                Column {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Icon(Icons.Default.AutoAwesome, contentDescription = null, tint = Color(0xFFFDE047), modifier = Modifier.size(16.dp))
                        Spacer(Modifier.width(6.dp))
                        Text("WELCOME TO BQ SQWAD TV", color = Color(0xFFFDE047), style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.Bold)
                    }
                    Spacer(Modifier.height(10.dp))
                    Text(
                        "PREMIUM ENTERTAINMENT ON BQ SQWAD TV",
                        color = Color.White,
                        style = MaterialTheme.typography.headlineSmall,
                        fontWeight = FontWeight.Black,
                    )
                    Spacer(Modifier.height(6.dp))
                    Text(
                        "Enjoy blockbuster movies, hit series and curated entertainment on your terms.",
                        color = Color(0xFFDBEAFE),
                        style = MaterialTheme.typography.bodyMedium,
                    )
                    Spacer(Modifier.height(16.dp))
                    Button(
                        onClick = onLibrary,
                        shape = RoundedCornerShape(12.dp),
                        colors = ButtonDefaults.buttonColors(containerColor = Color.White, contentColor = brandBlue),
                    ) {
                        Icon(Icons.Default.PlayArrow, contentDescription = null, modifier = Modifier.size(18.dp))
                        Spacer(Modifier.width(6.dp))
                        Text("Start Watching", fontWeight = FontWeight.Bold)
                    }
                }
            }

            // Watch time and balance, as on the website.
            Row(
                Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 16.dp),
                horizontalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                KpiCard("WATCH TIME", if (signedIn) "History" else "Sign in", "Streaming time", Icons.Default.PlayArrow, Modifier.weight(1f), onHistory)
                KpiCard("BALANCE", balanceText ?: "—", "Wallet balance", Icons.Default.AccountBalanceWallet, Modifier.weight(1f), onWallet)
            }

            SectionHeader("QUICK ACCESS", small = true, onSeeAll = onLibrary)
            Row(
                Modifier.fillMaxWidth().padding(horizontal = 16.dp),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                QuickAccessCard("Live TV", Icons.Default.LiveTv, onLive, Modifier.weight(1f))
                QuickAccessCard("Movies", Icons.Default.Movie, onLibrary, Modifier.weight(1f))
                QuickAccessCard("Series", Icons.Default.VideoLibrary, onLibrary, Modifier.weight(1f))
                QuickAccessCard("Kids", Icons.Default.ChildCare, onLibrary, Modifier.weight(1f))
            }

            com.bqsqwad.tv.ui.ads.AppAdBanner(anchor = "middle")

            // Join a friend's room with the code they shared.
            Card(
                Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, top = 16.dp).clickable { showJoin = true },
                shape = RoundedCornerShape(18.dp),
                colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceVariant),
            ) {
                Row(Modifier.padding(16.dp), verticalAlignment = Alignment.CenterVertically) {
                    Icon(Icons.Default.Groups, contentDescription = null, tint = MaterialTheme.colorScheme.primary, modifier = Modifier.size(28.dp))
                    Spacer(Modifier.width(12.dp))
                    Column(Modifier.weight(1f)) {
                        Text("Join a Watch Party", fontWeight = FontWeight.Bold)
                        Text("Enter the room code a friend shared", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                    Text("Join ›", color = MaterialTheme.colorScheme.primary, fontWeight = FontWeight.Bold)
                }
            }

            when {
                loading -> LinearProgressIndicator(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 24.dp))
                error != null ->
                    Column(Modifier.padding(20.dp)) {
                        Text("Catalogue unavailable", style = MaterialTheme.typography.titleLarge)
                        Text(com.bqsqwad.tv.ui.ErrorMessages.TRY_AGAIN, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        TextButton(onClick = { refresh() }) { Text("Retry") }
                    }
                catalog != null -> {
                    val c = catalog!!
                    CatalogRail("Continue Watching", c.continueWatching, openItem)
                    CatalogRail("Live Now", c.liveNow, openItem, onSeeAll = onLive)
                    CatalogRail("New on BQ SQWAD TV", c.newArrivals.map { it.toSummary() }, openItem, onSeeAll = onLibrary)
                    TrendingGrid(c.trending, openItem, onSeeAll = onLibrary)
                    CatalogRail("For You", c.featuredContent.map { it.toSummary() }, openItem)
                    c.categoryRails.forEach { rail ->
                        CatalogRail(rail.category, rail.items.map { it.toSummary() }, openItem)
                    }
                    CatalogRail("Starting Soon", c.startingSoon, openItem)
                    CatalogRail("Channels", c.channels, openItem, onSeeAll = onLive)
                    CatalogRail("Replays", c.replays, openItem)
                    if (
                        c.featuredContent.isEmpty() && c.newArrivals.isEmpty() && c.liveNow.isEmpty() &&
                        c.startingSoon.isEmpty() && c.channels.isEmpty() && c.replays.isEmpty() &&
                        c.continueWatching.isEmpty() && c.trending.isEmpty()
                    ) {
                        Card(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 24.dp)) {
                            Column(Modifier.padding(20.dp)) {
                                Text("Your channels are getting ready", style = MaterialTheme.typography.titleLarge)
                                Spacer(Modifier.height(6.dp))
                                Text(
                                    "Approved channels and licensed content will appear here when they are published.",
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    style = MaterialTheme.typography.bodyMedium,
                                )
                            }
                        }
                    }
                }
            }

            com.bqsqwad.tv.ui.ads.AppAdBanner(anchor = "bottom")
        }
    }
}

@Composable
private fun KpiCard(
    label: String,
    value: String,
    caption: String,
    icon: ImageVector,
    modifier: Modifier,
    onClick: () -> Unit,
) {
    Card(
        modifier.clickable(onClick = onClick),
        shape = RoundedCornerShape(18.dp),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        border = androidx.compose.foundation.BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
    ) {
        Column(Modifier.padding(14.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(label, Modifier.weight(1f), style = MaterialTheme.typography.labelSmall, fontWeight = FontWeight.Bold, color = MaterialTheme.colorScheme.onSurfaceVariant)
                Box(
                    Modifier.size(32.dp).clip(RoundedCornerShape(10.dp)).background(MaterialTheme.colorScheme.primary.copy(alpha = 0.1f)),
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(icon, contentDescription = null, tint = MaterialTheme.colorScheme.primary, modifier = Modifier.size(18.dp))
                }
            }
            Spacer(Modifier.height(8.dp))
            Text(value, style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Black, maxLines = 1)
            Text(caption, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}

@Composable
private fun SectionHeader(title: String, small: Boolean = false, onSeeAll: (() -> Unit)? = null) {
    Row(
        Modifier.fillMaxWidth().padding(start = 16.dp, end = 4.dp, top = if (small) 4.dp else 22.dp, bottom = 6.dp),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (small) {
            Text(title, style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.Bold, color = MaterialTheme.colorScheme.onSurfaceVariant)
        } else {
            Text(title, style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)
        }
        if (onSeeAll != null) TextButton(onClick = onSeeAll) { Text("See All ›", fontWeight = FontWeight.Bold) }
    }
}

@Composable
private fun TrendingGrid(
    items: List<ChannelSummary>,
    onItem: (ChannelSummary) -> Unit,
    onSeeAll: () -> Unit,
) {
    val shown = items.distinctBy { it.id }.take(8)
    if (shown.isEmpty()) return
    SectionHeader("Trending Now", onSeeAll = onSeeAll)
    Column(Modifier.padding(horizontal = 16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        shown.chunked(2).forEachIndexed { rowIndex, pair ->
            Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                pair.forEachIndexed { i, item ->
                    Card(
                        Modifier.weight(1f).clickable { onItem(item) },
                        shape = RoundedCornerShape(18.dp),
                        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                        border = androidx.compose.foundation.BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                    ) {
                        Box(Modifier.fillMaxWidth().aspectRatio(2f / 3f).background(MaterialTheme.colorScheme.surfaceVariant)) {
                            if (!item.posterUrl.isNullOrBlank()) {
                                AsyncImage(model = item.posterUrl, contentDescription = item.title, modifier = Modifier.fillMaxSize(), contentScale = ContentScale.Crop)
                            }
                            Box(
                                Modifier.align(Alignment.TopStart).padding(8.dp).size(28.dp).clip(RoundedCornerShape(8.dp)).background(Color.White),
                                contentAlignment = Alignment.Center,
                            ) {
                                Text("#${rowIndex * 2 + i + 1}", color = Color(0xFF1D4ED8), style = MaterialTheme.typography.labelSmall, fontWeight = FontWeight.Black)
                            }
                            Column(
                                Modifier
                                    .align(Alignment.BottomStart)
                                    .fillMaxWidth()
                                    .background(Brush.verticalGradient(listOf(Color.Transparent, Color.Black.copy(alpha = 0.8f))))
                                    .padding(10.dp),
                            ) {
                                Text(item.title, color = Color.White, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Bold, maxLines = 1)
                                Text(item.category, color = Color(0xFFCBD5E1), style = MaterialTheme.typography.labelSmall, maxLines = 1)
                                if (item.isLive) Text("● LIVE", color = Color(0xFFFF5368), style = MaterialTheme.typography.labelSmall)
                            }
                        }
                    }
                }
                if (pair.size == 1) Spacer(Modifier.weight(1f))
            }
        }
    }
}

@Composable
private fun JoinPartyDialog(onDismiss: () -> Unit, onFound: (String) -> Unit) {
    val scope = rememberCoroutineScope()
    val repo = remember { WatchPartyRepository() }
    var code by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var message by remember { mutableStateOf<String?>(null) }
    AlertDialog(
        onDismissRequest = { if (!busy) onDismiss() },
        title = { Text("Join a Watch Party") },
        text = {
            Column {
                OutlinedTextField(
                    value = code,
                    onValueChange = { code = it.uppercase().filter { ch -> ch.isLetterOrDigit() }.take(12) },
                    singleLine = true,
                    label = { Text("Room code") },
                    keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Characters),
                    modifier = Modifier.fillMaxWidth(),
                )
                message?.let {
                    Spacer(Modifier.height(8.dp))
                    Text(it, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall, textAlign = TextAlign.Start)
                }
            }
        },
        confirmButton = {
            Button(
                enabled = !busy && code.length >= 4,
                onClick = {
                    busy = true
                    message = null
                    scope.launch {
                        runCatching { repo.findPartyIdByCode(code) }
                            .onSuccess { onFound(it) }
                            .onFailure {
                                message = when (it) {
                                    is com.bqsqwad.tv.data.party.PartyException -> it.message
                                    else -> "Could not reach BQ SQWAD TV. Check your connection and try again."
                                }
                            }
                        busy = false
                    }
                },
            ) { Text(if (busy) "Finding…" else "Join") }
        },
        dismissButton = { TextButton(onClick = onDismiss, enabled = !busy) { Text("Cancel") } },
    )
}

@Composable
private fun QuickAccessCard(
    title: String,
    icon: ImageVector,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Card(
        modifier.height(92.dp).clickable(onClick = onClick),
        shape = RoundedCornerShape(18.dp),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        border = androidx.compose.foundation.BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
    ) {
        Column(
            Modifier.fillMaxSize().padding(8.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.Center,
        ) {
            Box(
                Modifier.size(40.dp).clip(RoundedCornerShape(12.dp)).background(MaterialTheme.colorScheme.primary.copy(alpha = 0.1f)),
                contentAlignment = Alignment.Center,
            ) {
                Icon(icon, contentDescription = null, tint = MaterialTheme.colorScheme.primary, modifier = Modifier.size(22.dp))
            }
            Spacer(Modifier.height(6.dp))
            Text(title, style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.Bold, maxLines = 1)
        }
    }
}

@Composable
private fun CatalogRail(
    title: String,
    items: List<ChannelSummary>,
    onItem: (ChannelSummary) -> Unit,
    onSeeAll: (() -> Unit)? = null,
) {
    if (items.isEmpty()) return
    Column {
        SectionHeader(title, onSeeAll = onSeeAll)
        LazyRow(
            contentPadding = PaddingValues(horizontal = 14.dp),
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            items(items.distinctBy { it.id }, key = { it.id }) { item ->
                Column(Modifier.width(148.dp).clickable { onItem(item) }) {
                    if (!item.posterUrl.isNullOrBlank()) {
                        AsyncImage(
                            model = item.posterUrl,
                            contentDescription = item.title,
                            modifier = Modifier.fillMaxWidth().height(112.dp),
                            contentScale = ContentScale.Crop,
                        )
                    } else {
                        Box(
                            Modifier.fillMaxWidth().height(112.dp).background(
                                Brush.linearGradient(listOf(MaterialTheme.colorScheme.primary, MaterialTheme.colorScheme.surfaceVariant)),
                            ),
                            contentAlignment = Alignment.Center,
                        ) {
                            Text(
                                "BQ",
                                color = Color(0xFF9BEFFF),
                                style = MaterialTheme.typography.headlineLarge,
                                fontWeight = FontWeight.Black,
                            )
                        }
                    }
                    Spacer(Modifier.height(6.dp))
                    Text(item.title, style = MaterialTheme.typography.titleSmall, maxLines = 1, fontWeight = FontWeight.Bold)
                    Text(
                        item.currentProgramme ?: item.category,
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 1,
                    )
                    if (item.isLive) Text("● LIVE", color = Color(0xFFFF5368), style = MaterialTheme.typography.labelSmall)
                    Spacer(Modifier.height(6.dp))
                    WatchNowChip(live = item.isLive)
                }
            }
        }
    }
}
