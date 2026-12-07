package com.bqsqwad.tv.ui.screens
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import com.bqsqwad.tv.data.currency.CurrencyFormatter
import com.bqsqwad.tv.data.producer.*
import retrofit2.HttpException
import java.io.IOException

@Composable fun ProducerScreen(onBack: () -> Unit) {
    val context = LocalContext.current
    val repo = remember { ProducerRepository() }
    var data by remember { mutableStateOf<ProducerSummary?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var notProducer by remember { mutableStateOf(false) }
    var reload by remember { mutableIntStateOf(0) }
    LaunchedEffect(reload) {
        error = null
        runCatching { repo.summary() }.onSuccess { data = it }.onFailure { failure ->
            when {
                failure is HttpException && failure.code() == 403 -> notProducer = true
                failure is IOException -> error = "You seem to be offline. Turn on mobile data or Wi-Fi and try again."
                else -> error = "We could not load your producer studio. Try again."
            }
        }
    }
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(20.dp)) {
        TextButton(onClick = onBack) { Text("← Back") }
        Text("Producer studio", style = MaterialTheme.typography.headlineMedium)
        val summary = data
        when {
            notProducer ->
                Text(
                    "Your account doesn't have producer access yet. Apply on the Producer Console to start publishing.",
                    color = MaterialTheme.colorScheme.secondary,
                )
            error != null -> {
                Text(error.orEmpty(), color = MaterialTheme.colorScheme.error)
                TextButton(onClick = { reload++ }) { Text("Try again") }
            }
            summary == null -> Text("Loading your producer studio…", color = MaterialTheme.colorScheme.onSurfaceVariant)
            else -> {
                Text(summary.producerStatus.replace('_', ' ').uppercase(), color = MaterialTheme.colorScheme.primary)
                Text("${summary.publishedChannelCount} of ${summary.channelCount} channels published")
                Text(
                    "Available earnings: " + money(summary.earningsBalanceMinor, summary.currency),
                    style = MaterialTheme.typography.headlineSmall,
                )
                Text(
                    "Lifetime earnings: " + money(summary.earningsLifetimeMinor, summary.currency),
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                Spacer(Modifier.height(12.dp))
                summary.channels.forEach { channel ->
                    ListItem(
                        headlineContent = { Text(channel.title) },
                        supportingContent = { Text(channel.status.replace('_', ' ').lowercase().replaceFirstChar { it.uppercase() }) },
                    )
                }
            }
        }
        Spacer(Modifier.height(20.dp))
        Button(onClick = { openConsole(context, "/producer/upload") }, modifier = Modifier.fillMaxWidth()) { Text("Upload a title") }
        Spacer(Modifier.height(8.dp))
        OutlinedButton(onClick = { openConsole(context, "/producer") }, modifier = Modifier.fillMaxWidth()) { Text("Open full Producer Console") }
    }
}

private fun money(amountMinor: Long, currency: String): String =
    runCatching { CurrencyFormatter.formatMinorUnits(amountMinor, currency) }
        .getOrDefault(currency + " " + String.format(java.util.Locale.US, "%.2f", amountMinor / 100.0))
