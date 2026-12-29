package com.bqsqwad.tv.ui.screens
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import coil.compose.AsyncImage
import com.bqsqwad.tv.data.catalog.*
import com.bqsqwad.tv.ui.ErrorMessages
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

@Composable fun SearchScreen(
    onBack: () -> Unit,
    initialQuery: String = "",
    onChannel: (String) -> Unit,
    onTitle: (channelId: String, assetId: String) -> Unit = { channelId, _ -> onChannel(channelId) },
) {
    val context = LocalContext.current
    val repo = remember(context) { CatalogRepository(context) }
    val scope = rememberCoroutineScope()
    var query by remember { mutableStateOf(initialQuery) }
    var results by remember { mutableStateOf<List<ChannelSummary>>(emptyList()) }
    var people by remember { mutableStateOf<List<SearchPerson>>(emptyList()) }
    var filter by remember { mutableStateOf("all") }
    var error by remember { mutableStateOf<String?>(null) }
    var job by remember { mutableStateOf<Job?>(null) }

    fun search(value: String) {
        job?.cancel()
        if (value.isBlank()) {
            results = emptyList()
            people = emptyList()
            return
        }
        job =
            scope.launch {
                delay(250)
                runCatching { repo.search(value, type = filter.takeIf { it != "all" }) }
                    .onSuccess {
                        results = it.results
                        people = it.people
                        error = null
                    }.onFailure {
                        error =
                            ErrorMessages.TRY_AGAIN
                    }
            }
    }
    // Opened from an actor on a title page: search their name straight away.
    LaunchedEffect(initialQuery) {
        if (initialQuery.isNotBlank()) search(initialQuery)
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
            if (people.isNotEmpty()) {
                item(key = "people") {
                    Column {
                        Text("Cast", style = MaterialTheme.typography.titleMedium)
                        Row(
                            Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(vertical = 8.dp),
                            horizontalArrangement = Arrangement.spacedBy(12.dp),
                        ) {
                            people.forEach { person ->
                                Column(Modifier.width(80.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                                    Box(
                                        Modifier.size(64.dp).clip(CircleShape).background(MaterialTheme.colorScheme.surfaceVariant),
                                        contentAlignment = Alignment.Center,
                                    ) {
                                        if (!person.photoUrl.isNullOrBlank()) {
                                            AsyncImage(
                                                model = person.photoUrl,
                                                contentDescription = person.actorName,
                                                contentScale = ContentScale.Crop,
                                                modifier = Modifier.fillMaxSize(),
                                            )
                                        } else {
                                            Text(person.actorName.take(1).uppercase(), color = MaterialTheme.colorScheme.primary)
                                        }
                                    }
                                    Text(
                                        person.actorName,
                                        style = MaterialTheme.typography.labelMedium,
                                        maxLines = 2,
                                        textAlign = TextAlign.Center,
                                    )
                                    if (person.characters.isNotEmpty()) {
                                        Text(
                                            "as " + person.characters.joinToString(", "),
                                            style = MaterialTheme.typography.labelSmall,
                                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                                            maxLines = 2,
                                            textAlign = TextAlign.Center,
                                        )
                                    }
                                }
                            }
                        }
                    }
                }
            }
            itemsIndexed(results, key = { index, item -> index.toString() + ":" + item.id }) { _, item ->
                ListItem(
                    headlineContent = { Text(item.title) },
                    supportingContent = {
                        Column {
                            Text(
                                item.category + (item.language?.let { " • " + it } ?: ""),
                            )
                            if (item.castMatches.isNotEmpty()) {
                                Text(
                                    "Starring " +
                                        item.castMatches.take(2).joinToString(", ") {
                                            if (it.characterName.isNotBlank()) it.actorName + " as " + it.characterName else it.actorName
                                        },
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.primary,
                                )
                            }
                        }
                    },
                    trailingContent = {
                        com.bqsqwad.tv.ui.components
                            .WatchNowChip(live = item.isLive)
                    },
                    modifier =
                        Modifier.clickable {
                            // Movies, episodes and videos open their own page; channels open the channel.
                            val carrier = item.channelId
                            if (item.isTitle() && carrier != null) onTitle(carrier, item.id) else onChannel(item.id)
                        },
                )
            }
        }
    }
}
