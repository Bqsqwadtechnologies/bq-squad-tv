package com.bqsqwad.tv.ui.screens
import com.bqsqwad.tv.ui.ErrorMessages
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import coil.compose.AsyncImage
import com.bqsqwad.tv.data.catalog.*

@Composable fun ChannelScreen(
    channelId: String,
    onBack: () -> Unit,
    onPlay: (String) -> Unit,
    onWatchLive: (String, String) -> Unit = { id, _ -> onPlay(id) },
) {
    val context = LocalContext.current
    val repo = remember(context) { CatalogRepository(context) }
    var detail by remember { mutableStateOf<ChannelDetailResponse?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var reload by remember(channelId) { mutableIntStateOf(0) }
    LaunchedEffect(channelId, reload) {
        error = null
        runCatching { repo.channel(channelId) }.onSuccess { detail = it }.onFailure {
            error =
                ErrorMessages.TRY_AGAIN
        }
    }
    Column(Modifier.fillMaxSize().padding(18.dp)) {
        TextButton(onClick = onBack) { Text("← Back") }
        if (detail == null) {
            Text(error ?: "Loading channel…", color = MaterialTheme.colorScheme.onSurfaceVariant)
            if (error != null) TextButton(onClick = { reload++ }) { Text("Retry") }
        } else {
            AsyncImage(
                detail!!.channel.posterUrl,
                detail!!.channel.title,
                Modifier.fillMaxWidth().height(190.dp),
                contentScale = ContentScale.Crop,
            )
            Text(detail!!.channel.title, style = MaterialTheme.typography.headlineMedium)
            Text(detail!!.channel.category, color = MaterialTheme.colorScheme.onSurfaceVariant)
            val channel = detail!!.channel
            when {
                // Live channels (provider link or OBS broadcast) use the live player.
                channel.playable && channel.isLive ->
                    Button(onClick = { onWatchLive(channelId, channel.title) }, Modifier.fillMaxWidth()) { Text("● Watch live") }
                channel.playable -> {
                    Text(
                        "Not broadcasting right now. Check the schedule and come back.",
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    OutlinedButton(onClick = { reload++ }, Modifier.fillMaxWidth()) { Text("Check again") }
                }
                else -> Button(onClick = { onPlay(channelId) }, Modifier.fillMaxWidth()) { Text("Watch") }
            }
            Spacer(Modifier.height(18.dp))
            Text("Schedule", style = MaterialTheme.typography.titleLarge)
            LazyColumn {
                items(detail!!.schedule.distinctBy { it.id }, key = { it.id }) { program ->
                    ListItem(headlineContent = { Text(program.title) }, supportingContent = {
                        Text(
                            program.startsAt + " – " + program.endsAt,
                        )
                    })
                }
            }
        }
    }
}
