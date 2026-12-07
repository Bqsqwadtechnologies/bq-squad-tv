package com.bqsqwad.tv.ui

import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.size
import androidx.compose.ui.Alignment
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.unit.dp
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Home
import androidx.compose.material.icons.filled.LiveTv
import androidx.compose.material.icons.filled.Person
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.VideoLibrary
import androidx.compose.material.icons.filled.FileDownload
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalUriHandler
import androidx.navigation.NavGraph.Companion.findStartDestination
import androidx.navigation.NavType
import androidx.navigation.compose.*
import androidx.navigation.navArgument
import androidx.navigation.navDeepLink
import com.bqsqwad.tv.data.auth.AuthRepository
import com.bqsqwad.tv.BuildConfig
import com.bqsqwad.tv.ui.player.PlayerScreen
import com.bqsqwad.tv.ui.player.LivePlayerScreen
import com.bqsqwad.tv.data.catalog.isTitle
import android.net.Uri
import com.bqsqwad.tv.ui.screens.*
import com.google.firebase.auth.FirebaseAuth
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

private data class MainTab(
    val route: String,
    val label: String,
    val icon: ImageVector,
)

private val mainTabs =
    listOf(
        MainTab("home", "Home", Icons.Default.Home),
        MainTab("live", "Live TV", Icons.Default.LiveTv),
        MainTab("library", "Library", Icons.Default.VideoLibrary),
        MainTab("downloads", "Downloads", Icons.Default.FileDownload),
        MainTab("settings", "Settings", Icons.Default.Settings),
    )

@Composable
fun BqSqwadTvApp(
    themeMode: String = "system",
    onThemeModeChange: (String) -> Unit = {},
) {
    val nav = rememberNavController()
    val auth = remember { AuthRepository() }
    val scope = rememberCoroutineScope()
    val uriHandler = LocalUriHandler.current
    var maintenanceMessage by remember { mutableStateOf<String?>(null) }
    var maintenanceActive by remember { mutableStateOf(false) }
    var forceUpdateUrl by remember { mutableStateOf<String?>(null) }
    var updateRequired by remember { mutableStateOf(false) }
    var publicConfigLoaded by remember { mutableStateOf(false) }
    fun refreshPublicConfig() {
        scope.launch {
            runCatching { auth.publicClientConfig() }.onSuccess { config ->
                maintenanceActive = config.maintenance.active
                maintenanceMessage = config.maintenance.message
                val version = config.appVersion
                updateRequired = version.forceUpdateAndroid && BuildConfig.VERSION_CODE < version.minAndroidVersionCode
                forceUpdateUrl = version.androidUpdateUrl.ifBlank { null }
            }
            publicConfigLoaded = true
        }
    }
    LaunchedEffect(Unit) { refreshPublicConfig() }
    if (!publicConfigLoaded) {
        Surface(Modifier.fillMaxSize()) {
            Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { CircularProgressIndicator() }
        }
        return
    }
    if (updateRequired) {
        Surface(Modifier.fillMaxSize()) {
            Column(Modifier.fillMaxSize().padding(28.dp), verticalArrangement = androidx.compose.foundation.layout.Arrangement.Center, horizontalAlignment = Alignment.CenterHorizontally) {
                Text("Update required", style = androidx.compose.material3.MaterialTheme.typography.headlineSmall)
                Spacer(Modifier.height(8.dp))
                Text("Install the latest version of BQ SQWAD TV to continue.")
                Spacer(Modifier.height(16.dp))
                androidx.compose.material3.Button(onClick = { forceUpdateUrl?.let { runCatching { uriHandler.openUri(it) } } }, enabled = !forceUpdateUrl.isNullOrBlank()) { Text("Get the update") }
            }
        }
        return
    }
    if (maintenanceActive) {
        MaintenanceScreen(onRetry = { refreshPublicConfig() })
        return
    }
    // Firebase restores its persisted user asynchronously. Do not decide that
    // the user is signed out from the initial, possibly-not-yet-restored null.
    var authReady by remember { mutableStateOf(false) }
    var signedInUid by remember { mutableStateOf<String?>(null) }
    DisposableEffect(Unit) {
        val firebaseAuth = FirebaseAuth.getInstance()
        val listener = FirebaseAuth.AuthStateListener { state ->
            signedInUid = state.currentUser?.uid
            authReady = true
        }
        firebaseAuth.addAuthStateListener(listener)
        onDispose { firebaseAuth.removeAuthStateListener(listener) }
    }
    if (!authReady) {
        Surface(Modifier.fillMaxSize()) {
            Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                CircularProgressIndicator()
            }
        }
        return
    }
    var launchComplete by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) {
        delay(700)
        launchComplete = true
    }
    var themeSyncComplete by remember(signedInUid) { mutableStateOf(signedInUid == null) }
    LaunchedEffect(signedInUid) {
        if (signedInUid != null) {
            themeSyncComplete = false
            auth.loadThemePreference()?.let(onThemeModeChange)
        }
        themeSyncComplete = true
    }
    val initialDestination =
        remember {
            if (signedInUid != null) "home" else "signin"
        }
    val backStackEntry by nav.currentBackStackEntryAsState()
    val currentRoute = backStackEntry?.destination?.route
    val showBottomBar = mainTabs.any { it.route == currentRoute }

    if (!launchComplete || !themeSyncComplete) {
        Surface(Modifier.fillMaxSize()) {
            Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                Column(horizontalAlignment = Alignment.CenterHorizontally) {
                    androidx.compose.foundation.Image(
                        painter = painterResource(com.bqsqwad.tv.R.drawable.bq_sqwad_tv_mark),
                        contentDescription = "BQ SQWAD TV logo",
                        modifier = Modifier.size(148.dp),
                    )
                    Spacer(Modifier.height(16.dp))
                    Text(
                        "WATCH • STREAM • ENJOY",
                        color = androidx.compose.material3.MaterialTheme.colorScheme.primary,
                        style = androidx.compose.material3.MaterialTheme.typography.labelLarge,
                    )
                    Spacer(Modifier.height(14.dp))
                    CircularProgressIndicator()
                    Spacer(Modifier.height(12.dp))
                    Text(
                        "Entertainment Without Limits",
                        color = androidx.compose.material3.MaterialTheme.colorScheme.onSurfaceVariant,
                        style = androidx.compose.material3.MaterialTheme.typography.bodySmall,
                    )
                }
            }
        }
        return
    }

    Surface(Modifier.fillMaxSize()) {
        Scaffold(
            bottomBar = {
                if (showBottomBar) {
                    NavigationBar {
                        mainTabs.forEach { tab ->
                            NavigationBarItem(
                                selected = currentRoute == tab.route,
                                onClick = {
                                    nav.navigate(tab.route) {
                                        popUpTo(nav.graph.findStartDestination().id) { saveState = true }
                                        launchSingleTop = true
                                        restoreState = true
                                    }
                                },
                                icon = { Icon(tab.icon, contentDescription = tab.label) },
                                label = { Text(tab.label) },
                            )
                        }
                    }
                }
            },
        ) { padding ->
            NavHost(
                navController = nav,
                startDestination = initialDestination,
                modifier = Modifier.fillMaxSize().padding(padding),
            ) {
                composable("signin") {
                    SignInScreen {
                        scope.launch {
                            // Stay on sign-in if Firebase has no signed-in user.
                            if (FirebaseAuth.getInstance().currentUser == null) return@launch
                            val complete = runCatching { auth.isProfileComplete() }.getOrDefault(false)
                            // A completed profile is never trapped by a transient legal-check failure.
                            val needsLegal = if (complete) runCatching { auth.needsLegalAcceptance() }.getOrDefault(false) else true
                            val destination = if (complete && !needsLegal) "home" else "profile-setup"
                            nav.navigate(destination) {
                                popUpTo("signin") { inclusive = true }
                                launchSingleTop = true
                            }
                        }
                    }
                }
                composable("profile-setup") {
                    ProfileSetupScreen(auth) {
                        nav.navigate("home") { popUpTo("profile-setup") { inclusive = true } }
                    }
                }
                composable("home") {
                    HomeScreen(
                        onSearch = { nav.navigate("search") },
                        onChannel = { nav.navigate("channel/$it") },
                        onWallet = { nav.navigate("wallet") },
                        onProfile = { nav.navigate("account") },
                        onProducer = { nav.navigate("consoles") },
                        onLive = { nav.navigate("live") },
                        onLibrary = { nav.navigate("library") },
                        onTitle = { channelId, assetId -> nav.navigate("title/$channelId/$assetId") },
                    )
                }
                composable("live") {
                    LiveTvScreen(onChannel = { nav.navigate("channel/$it") })
                }
                composable("library") {
                    LibraryScreen(onItem = { item ->
                        val carrier = item.channelId
                        if (item.isTitle() && carrier != null) {
                            nav.navigate("title/$carrier/${item.id}")
                        } else {
                            nav.navigate("channel/${item.id}")
                        }
                    })
                }
                composable("downloads") {
                    DownloadsScreen(
                        onLive = { nav.navigate("live") },
                        onHome = { nav.navigate("home") },
                    )
                }
                composable("settings") {
                    SettingsScreen(
                        onWallet = { nav.navigate("wallet") },
                        onProfile = { nav.navigate("account") },
                        themeMode = themeMode,
                        onThemeModeChange = { next ->
                            onThemeModeChange(next)
                            scope.launch { runCatching { auth.saveThemePreference(next) } }
                        },
                        onNotifications = { nav.navigate("notifications") },
                        onConsoles = { nav.navigate("consoles") },
                    )
                }
                composable("account") {
                    AccountScreen(
                        onWallet = { nav.navigate("wallet") },
                        onProducer = { nav.navigate("producer") },
                        onSettings = { nav.navigate("settings") },
                        onHistory = { nav.navigate("history") },
                        onNotifications = { nav.navigate("notifications") },
                        onConsoles = { nav.navigate("consoles") },
                        onSignOut = {
                            FirebaseAuth.getInstance().signOut()
                            nav.navigate("signin") { popUpTo(0) }
                        },
                    )
                }
                composable("search") {
                    SearchScreen(onBack = { nav.popBackStack() }, onChannel = { nav.navigate("channel/$it") })
                }
                composable("channel/{id}", arguments = listOf(navArgument("id") { type = NavType.StringType })) { entry ->
                    ChannelScreen(
                        entry.arguments?.getString("id").orEmpty(),
                        onBack = { nav.popBackStack() },
                        onPlay = { nav.navigate("player/$it") },
                        onWatchLive = { id, title -> nav.navigate("live-player/$id?title=" + Uri.encode(title)) },
                    )
                }
                composable(
                    "live-player/{id}?title={title}",
                    arguments = listOf(
                        navArgument("id") { type = NavType.StringType },
                        navArgument("title") {
                            type = NavType.StringType
                            nullable = true
                            defaultValue = null
                        },
                    ),
                ) { entry ->
                    LivePlayerScreen(
                        channelId = entry.arguments?.getString("id").orEmpty(),
                        title = entry.arguments?.getString("title"),
                        onExit = { nav.popBackStack() },
                    )
                }
                composable(
                    "title/{channelId}/{assetId}",
                    arguments = listOf(
                        navArgument("channelId") { type = NavType.StringType },
                        navArgument("assetId") { type = NavType.StringType },
                    ),
                ) { entry ->
                    PlayerScreen(
                        entry.arguments?.getString("channelId").orEmpty(),
                        onExit = { nav.popBackStack() },
                        onTopUp = { nav.navigate("wallet") },
                        contentAssetId = entry.arguments?.getString("assetId"),
                    )
                }
                composable(
                    "player/{id}",
                    arguments = listOf(navArgument("id") { type = NavType.StringType }),
                    deepLinks = listOf(
                        navDeepLink { uriPattern = "bqsqwad://watch/{id}" },
                        navDeepLink { uriPattern = "https://tv.bqsqwad.com/watch/{id}" },
                    ),
                ) { entry ->
                    PlayerScreen(
                        entry.arguments?.getString("id").orEmpty(),
                        onExit = { nav.popBackStack() },
                        onTopUp = { nav.navigate("wallet") },
                    )
                }
                composable(
                    "watch-party/{id}",
                    arguments = listOf(navArgument("id") { type = NavType.StringType }),
                    deepLinks = listOf(
                        navDeepLink { uriPattern = "bqsqwad://party/{id}" },
                        navDeepLink { uriPattern = "https://tv.bqsqwad.com/watch-party/{id}" },
                    ),
                ) { entry ->
                    PlayerScreen(
                        entry.arguments?.getString("id").orEmpty(),
                        onExit = { nav.popBackStack() },
                        onTopUp = { nav.navigate("wallet") },
                    )
                }
                composable("history") { HistoryScreen(onBack = { nav.popBackStack() }) }
                composable("notifications") { NotificationsScreen(onBack = { nav.popBackStack() }) }
                composable("wallet") { WalletScreen(onBack = { nav.popBackStack() }) }
                composable("producer") { ProducerScreen(onBack = { nav.popBackStack() }) }
                composable("consoles") {
                    ConsolesScreen(
                        onBack = { nav.popBackStack() },
                        onProducerSummary = { nav.navigate("producer") },
                    )
                }
            }
        }
    }
}
