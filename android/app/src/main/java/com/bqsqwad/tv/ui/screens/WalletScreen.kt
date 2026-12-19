package com.bqsqwad.tv.ui.screens
import com.bqsqwad.tv.ui.ErrorMessages

import android.app.Activity
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.ui.Alignment
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import com.bqsqwad.tv.data.wallet.*
import com.bqsqwad.tv.data.currency.CurrencyFormatter
import kotlinx.coroutines.launch

@Composable
fun WalletScreen(onBack: () -> Unit) {
    val context = LocalContext.current
    val clipboard = LocalClipboardManager.current
    val activity = context as? Activity
    val scope = rememberCoroutineScope()
    val repo = remember { WalletRepository() }
    var wallet by remember { mutableStateOf<WalletSummary?>(null) }
    var ledger by remember { mutableStateOf<List<LedgerEntry>>(emptyList()) }
    var products by remember { mutableStateOf<List<Pair<PlayProductOffer, com.android.billingclient.api.ProductDetails>>>(emptyList()) }
    var message by remember { mutableStateOf<String?>(null) }
    var loading by remember { mutableStateOf(true) }
    val manager =
        remember {
            PlayBillingManager(
                context,
                repo,
                scope,
                { message = it },
                { scope.launch { runCatching { repo.wallet() }.onSuccess { wallet = it } } },
            )
        }
    DisposableEffect(manager) {
        manager.connect {
            manager.loadProducts { products = it }
            manager.restore()
        }
        onDispose { manager.close() }
    }

    fun refresh() {
        scope.launch {
            loading = true
            runCatching { repo.wallet() }.onSuccess { wallet = it }.onFailure { message = ErrorMessages.WALLET_UNAVAILABLE }
            runCatching { repo.ledger() }.onSuccess { ledger = it.items }
            loading = false
        }
    }
    LaunchedEffect(Unit) { refresh() }
    LazyColumn(
        Modifier.fillMaxSize(),
        contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 12.dp, bottom = 32.dp),
    ) {
        item {
            TextButton(onClick = onBack) { Text("← Back") }
            Text("Your wallet", style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Black)
            Spacer(Modifier.height(12.dp))
            BalanceCard(
                wallet = wallet,
                loading = loading,
                onCopyId = { id -> clipboard.setText(AnnotatedString(id)) },
                onRefresh = { refresh() },
            )
            Spacer(Modifier.height(22.dp))
            Text("Top up with Google Play", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
            Text(
                "Purchases sync across Android and web. Minimum top-up amount applies.",
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                style = MaterialTheme.typography.bodySmall,
            )
            Spacer(Modifier.height(10.dp))
            if (products.isEmpty()) {
                Text(
                    "Google Play top-ups are loading or are not configured.",
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    style = MaterialTheme.typography.bodyMedium,
                )
            }
        }
        itemsIndexed(products, key = { index, pair -> "p" + index + pair.first.productId }) { _, pair ->
            val (offer, details) = pair
            Surface(
                shape = RoundedCornerShape(16.dp),
                color = MaterialTheme.colorScheme.surface,
                border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                modifier = Modifier.fillMaxWidth().padding(vertical = 5.dp),
            ) {
                Row(Modifier.padding(14.dp), verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text(offer.title, fontWeight = FontWeight.Bold)
                        Text(
                            offer.credits.toString() + " credits" + (offer.description?.let { " • " + it } ?: ""),
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            style = MaterialTheme.typography.bodySmall,
                        )
                    }
                    Button(onClick = { if (activity != null) manager.purchase(activity, offer.productId) }) {
                        Text(details.oneTimePurchaseOfferDetails?.formattedPrice ?: "Buy")
                    }
                }
            }
        }
        item {
            TextButton(onClick = { manager.restore() }) { Text("Restore / check previous purchases") }
            message?.let { Text(it, color = MaterialTheme.colorScheme.primary, style = MaterialTheme.typography.bodyMedium) }
            Spacer(Modifier.height(16.dp))
            Text("Recent activity", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
            if (ledger.isEmpty() && !loading) {
                Text("No wallet activity yet.", color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodyMedium)
            }
        }
        itemsIndexed(ledger, key = { index, entry -> index.toString() + ":" + entry.id }) { _, entry ->
            val credit = entry.amountMinor >= 0
            ListItem(
                headlineContent = { Text(entry.description) },
                supportingContent = { Text(entry.createdAt + " • " + entry.kind) },
                trailingContent = {
                    Text(
                        money(entry.amountMinor, entry.currency ?: wallet?.currency ?: "USD"),
                        color = if (credit) BqBlue else MaterialTheme.colorScheme.onSurface,
                        fontWeight = FontWeight.Bold,
                    )
                },
            )
            HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
        }
    }
}

private val BqBlue = Color(0xFF0052D4)
private val BqBlueLight = Color(0xFF2F80ED)

/** The balance card in the app's blue, like the website's wallet. */
@Composable
private fun BalanceCard(
    wallet: WalletSummary?,
    loading: Boolean,
    onCopyId: (String) -> Unit,
    onRefresh: () -> Unit,
) {
    val shape = RoundedCornerShape(22.dp)
    Column(
        Modifier
            .fillMaxWidth()
            .shadow(8.dp, shape)
            .background(Brush.linearGradient(listOf(BqBlue, BqBlueLight)), shape)
            .padding(20.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(
                "AVAILABLE BALANCE",
                color = Color.White.copy(alpha = 0.85f),
                style = MaterialTheme.typography.labelMedium,
                fontWeight = FontWeight.Bold,
                modifier = Modifier.weight(1f),
            )
            TextButton(onClick = onRefresh) { Text("Refresh", color = Color.White) }
        }
        Text(
            wallet?.let { money(it.balanceMinor, it.currency) } ?: if (loading) "Loading…" else "—",
            color = Color.White,
            style = MaterialTheme.typography.displaySmall,
            fontWeight = FontWeight.Black,
        )
        wallet?.let { w ->
            if (w.dailySpendLimitMinor != null) {
                Spacer(Modifier.height(4.dp))
                Text(
                    "Daily limit " + money(w.dailySpendLimitMinor, w.currency) + " • spent today " + money(w.spentTodayMinor ?: 0, w.currency),
                    color = Color.White.copy(alpha = 0.85f),
                    style = MaterialTheme.typography.bodySmall,
                )
            }
        }
        wallet?.accountId?.let { accountId ->
            Spacer(Modifier.height(16.dp))
            Row(
                Modifier
                    .fillMaxWidth()
                    .background(Color.White.copy(alpha = 0.16f), RoundedCornerShape(14.dp))
                    .padding(horizontal = 14.dp, vertical = 10.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(Modifier.weight(1f)) {
                    Text("ACCOUNT ID", color = Color.White.copy(alpha = 0.8f), style = MaterialTheme.typography.labelSmall, fontWeight = FontWeight.Bold)
                    Text(accountId, color = Color.White, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
                    wallet?.countryCode?.let { Text("Account country: $it", color = Color.White.copy(alpha = 0.8f), style = MaterialTheme.typography.bodySmall) }
                }
                Surface(
                    onClick = { onCopyId(accountId) },
                    shape = RoundedCornerShape(50),
                    color = Color.White,
                ) {
                    Text("Copy ID", color = BqBlue, fontWeight = FontWeight.Bold, modifier = Modifier.padding(horizontal = 14.dp, vertical = 7.dp))
                }
            }
        }
    }
}

private fun money(
    minor: Long,
    currency: String,
): String = CurrencyFormatter.formatMinorUnits(minor, currency)
