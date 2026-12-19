package com.bqsqwad.tv.ui.screens
import com.bqsqwad.tv.ui.ErrorMessages
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import com.bqsqwad.tv.data.catalog.*
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

@Composable fun SearchScreen(
    onBack: () -> Unit,
    onChannel: (String) -> Unit,
    onTitle: (channelId: String, assetId: String) -> Unit = { channelId, _ -> onChannel(channelId) },
) {
    val context = LocalContext.current
    val repo = remember(context) { CatalogRepository(context) }
    val scope = rememberCoroutineScope()
    var query by remember { mutableStateOf("") }
    var results by remember { mutableStateOf<List<ChannelSummary>>(emptyList()) }
    var filter by remember { mutableStateOf("all") }
    var error by remember { mutableStateOf<String?>(null) }
    var job by remember { mutableStateOf<Job?>(null) }

    fun search(value: String) {
        job?.cancel()
        if (value.isBlank()) {
            results = emptyList()
            return
        }
        job =
            scope.launch {
                delay(250)
                runCatching { repo.search(value, type = filter.takeIf { it != "all" }) }
                    .onSuccess {
                        results = it.results
                        error = null
                    }.onFailure {
                        error =
                            ErrorMessages.TRY_AGAIN
                    }
            }
    }
    Column(Modifier.fillMaxSize().padding(18.dp)) {
        TextButton(onClick = onBack) { Text("← Back") }
        OutlinedTextField(query, {
            query = it
            search(it)
        }, Modifier.fillMaxWidth(), label = { Text("Search channels, matches, movies and shows") }, singleLine = true)
        Spacer(Modifier.height(12.dp))
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            listOf("all", "live", "replay").forEach { v ->
                FilterChip(selected = filter == v, onClick = {
                    filter =
                        v
                    ;search(query)
                }, label = { Text(v.replaceFirstChar { it.uppercase() }) })
            }
        }
        error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
        LazyColumn(contentPadding = PaddingValues(vertical = 12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            itemsIndexed(results, key = { index, item -> index.toString() + ":" + item.id }) { _, item ->
                ListItem(headlineContent = { Text(item.title) }, supportingContent = {
                    Text(
                        item.category + (item.language?.let { " • " + it } ?: ""),
                    )
                }, trailingContent = {
                    com.bqsqwad.tv.ui.components.WatchNowChip(live = item.isLive)
                }, modifier = Modifier.clickable {
                    // Movies, episodes and videos open their own page; channels open the channel.
                    val carrier = item.channelId
                    if (item.isTitle() && carrier != null) onTitle(carrier, item.id) else onChannel(item.id)
                })
            }
        }
    }
}
