package com.bqsqwad.tv.ui.components

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.bqsqwad.tv.data.auth.AuthRepository
import com.bqsqwad.tv.data.auth.LegalPageStatus
import kotlinx.coroutines.launch

/**
 * Updated-terms window. Shows "Tap here to read the …" for every updated legal document; the
 * reader has "I accept" and "I reject" at the bottom. Accepting every document saves the
 * acceptance and calls [onAccepted] (e.g. the player then starts the video). Rejecting calls
 * [onRejected] and the action stays blocked.
 */
@Composable
fun LegalAcceptanceDialog(
    audience: String = "public",
    onAccepted: () -> Unit,
    onRejected: () -> Unit,
) {
    val repository = remember { AuthRepository() }
    val scope = rememberCoroutineScope()
    var docs by remember { mutableStateOf<List<LegalPageStatus>>(emptyList()) }
    var loading by remember { mutableStateOf(true) }
    var saving by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var reading by remember { mutableStateOf<String?>(null) }
    val acceptedNow = remember { mutableStateMapOf<String, Boolean>() }

    LaunchedEffect(audience) {
        loading = true
        runCatching { repository.legalDocuments(audience) }
            .onSuccess { docs = it }
            .onFailure { error = it.message ?: "The terms could not be loaded." }
        loading = false
    }

    val toRead = docs.filter { !it.accepted }.ifEmpty { docs }
    val current = docs.firstOrNull { it.slug == reading }

    fun save() {
        scope.launch {
            saving = true
            error = null
            runCatching { repository.acceptLegalPages(audience, docs.map { it.slug }) }
                .onSuccess { onAccepted() }
                .onFailure { error = it.message ?: "Your acceptance could not be saved." }
            saving = false
        }
    }

    Dialog(
        onDismissRequest = onRejected,
        properties = DialogProperties(usePlatformDefaultWidth = false),
    ) {
        Surface(modifier = Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.surface) {
            Column(Modifier.fillMaxSize().padding(20.dp)) {
                Text(
                    current?.title ?: "Updated terms and conditions",
                    style = MaterialTheme.typography.titleLarge,
                    fontWeight = FontWeight.Bold,
                )
                Spacer(Modifier.height(12.dp))
                if (current != null) {
                    Text("Version ${current.version}", style = MaterialTheme.typography.labelSmall)
                    Spacer(Modifier.height(8.dp))
                    Column(Modifier.weight(1f).fillMaxWidth().verticalScroll(rememberScrollState())) {
                        current.body.replace("**", "").lines().forEach { line ->
                            val heading = line.trimStart('#').trim()
                            if (line.startsWith("#")) {
                                Text(
                                    heading,
                                    style = MaterialTheme.typography.titleMedium,
                                    fontWeight = FontWeight.Bold,
                                    modifier = Modifier.padding(top = 12.dp, bottom = 4.dp),
                                )
                            } else {
                                Text(line, style = MaterialTheme.typography.bodyMedium)
                            }
                        }
                    }
                    error?.let { Text(it, color = MaterialTheme.colorScheme.error, modifier = Modifier.padding(top = 8.dp)) }
                    HorizontalDivider(Modifier.padding(vertical = 12.dp))
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                        OutlinedButton(onClick = onRejected, enabled = !saving, modifier = Modifier.weight(1f)) {
                            Text("I reject")
                        }
                        Button(
                            onClick = {
                                acceptedNow[current.slug] = true
                                val next = toRead.firstOrNull { acceptedNow[it.slug] != true }
                                if (next != null) reading = next.slug else save()
                            },
                            enabled = !saving,
                            modifier = Modifier.weight(1f),
                        ) { Text(if (saving) "Saving…" else "I accept") }
                    }
                } else {
                    Text(
                        "Our legal documents have been updated. Read and accept them to continue. If you reject them, this feature will not work for you.",
                        style = MaterialTheme.typography.bodyMedium,
                    )
                    Spacer(Modifier.height(16.dp))
                    if (loading) {
                        Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) { CircularProgressIndicator() }
                    } else {
                        toRead.forEach { doc ->
                            TextButton(onClick = { reading = doc.slug }) {
                                Text(
                                    "Tap here to read the ${doc.title}" + if (acceptedNow[doc.slug] == true) "  ✓" else "",
                                    textDecoration = TextDecoration.Underline,
                                    fontWeight = FontWeight.Bold,
                                )
                            }
                        }
                    }
                    error?.let { Text(it, color = MaterialTheme.colorScheme.error, modifier = Modifier.padding(top = 8.dp)) }
                    Spacer(Modifier.weight(1f))
                    OutlinedButton(onClick = onRejected, modifier = Modifier.fillMaxWidth()) { Text("Not now") }
                }
            }
        }
    }
}
