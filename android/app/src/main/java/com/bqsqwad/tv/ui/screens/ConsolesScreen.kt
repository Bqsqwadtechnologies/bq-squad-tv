package com.bqsqwad.tv.ui.screens

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.browser.customtabs.CustomTabsIntent
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.bqsqwad.tv.data.producer.AccountAccess
import com.bqsqwad.tv.data.producer.ProducerRepository
import com.bqsqwad.tv.domain.live.ConsoleAccess
import com.google.firebase.auth.FirebaseAuth
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import java.io.IOException

private const val SITE = "https://tv.bqsqwad.com"

/**
 * Opens a website console (Producer, Provider or Zillionaire) in a Chrome Custom Tab. The
 * consoles live on the website; the app asks the server for a one-time link so the person
 * arrives already signed in with the same account. If that link can't be made (offline, signed
 * out), the plain address opens and the website asks them to sign in. Back returns to the app.
 */
fun openConsole(context: Context, path: String) {
    val appContext = context.applicationContext
    CoroutineScope(Dispatchers.Main).launch {
        val handoff =
            if (FirebaseAuth.getInstance().currentUser == null) {
                null
            } else {
                withTimeoutOrNull(8_000) {
                    runCatching { ProducerRepository().webHandoffUrl(path) }.getOrNull()
                }?.takeIf { it.startsWith("https://") }
            }
        launchSite(context, appContext, Uri.parse(handoff ?: (SITE + path)))
    }
}

private fun launchSite(context: Context, appContext: Context, uri: Uri) {
    try {
        CustomTabsIntent.Builder().setShowTitle(true).build().launchUrl(context, uri)
    } catch (notFound: ActivityNotFoundException) {
        runCatching { appContext.startActivity(Intent(Intent.ACTION_VIEW, uri).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
    }
}

@Composable
fun ConsolesScreen(onBack: () -> Unit) {
    val context = LocalContext.current
    val repo = remember { ProducerRepository() }
    var access by remember { mutableStateOf<AccountAccess?>(null) }
    var note by remember { mutableStateOf<String?>(null) }
    var loading by remember { mutableStateOf(true) }
    var reload by remember { mutableIntStateOf(0) }
    LaunchedEffect(reload) {
        loading = true
        note = null
        runCatching { repo.access() }
            .onSuccess { access = it }
            .onFailure { failure ->
                note =
                    if (failure is IOException) {
                        "You seem to be offline. Turn on mobile data or Wi-Fi and try again."
                    } else {
                        "We could not check your dashboards right now. Try again."
                    }
            }
        loading = false
    }
    val consoles = access?.let { ConsoleAccess.from(it.roles, it.isOwner, it.emailVerified) }

    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(start = 18.dp, end = 18.dp, top = 18.dp, bottom = 40.dp),
    ) {
        TextButton(onClick = onBack) { Text("← Back") }
        Text("Studio & dashboards", style = MaterialTheme.typography.headlineMedium, fontWeight = FontWeight.Black)
        Text(
            "Manage uploads, channels and the platform. Everything you publish here shows on the website and in the app.",
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Spacer(Modifier.height(16.dp))
        when {
            loading -> LinearProgressIndicator(Modifier.fillMaxWidth())
            note != null -> {
                Text(note.orEmpty(), color = MaterialTheme.colorScheme.error)
                TextButton(onClick = { reload++ }) { Text("Try again") }
            }
            consoles != null -> {
                if (consoles.zillionaire) {
                    ConsoleCard("Zillionaire Dashboard", "Platform control: users, uploads, live channels, storage, payouts and legal pages.") {
                        openConsole(context, "/zillionaire")
                    }
                    ConsoleCard("Upload Studio", "Upload movies, series episodes and trailers to the platform library.") {
                        openConsole(context, "/zillionaire/upload-studio")
                    }
                    ConsoleCard("Live channels", "Paste a provider stream link, change it, or set up your own OBS broadcast.") {
                        openConsole(context, "/zillionaire/live-tv")
                    }
                }
                if (consoles.producer) {
                    ConsoleCard("Producer Console", "Opens on the website: upload titles, manage channels, see earnings and payouts.") {
                        openConsole(context, "/producer")
                    }
                }
                if (consoles.provider) {
                    ConsoleCard("Provider Console", "Manage approved provider channels and schedules.") {
                        openConsole(context, "/provider")
                    }
                }
                if (!consoles.producer && !consoles.provider && !consoles.zillionaire) {
                    Text(
                        "Your account doesn't have producer or provider access yet.",
                        style = MaterialTheme.typography.titleMedium,
                    )
                    Spacer(Modifier.height(8.dp))
                    ConsoleCard("Become a producer", "Apply to publish your movies and shows on BQ SQWAD TV.") {
                        openConsole(context, "/producer")
                    }
                    ConsoleCard("Provider access", "For licensed channel providers.") {
                        openConsole(context, "/provider")
                    }
                }
            }
        }
    }
}

@Composable
private fun ConsoleCard(
    title: String,
    detail: String,
    onClick: () -> Unit,
) {
    Card(
        Modifier.fillMaxWidth().padding(vertical = 6.dp).clickable(onClick = onClick),
        shape = RoundedCornerShape(16.dp),
    ) {
        Column(Modifier.padding(16.dp)) {
            Text(title, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
            Text(detail, color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall)
        }
    }
}
