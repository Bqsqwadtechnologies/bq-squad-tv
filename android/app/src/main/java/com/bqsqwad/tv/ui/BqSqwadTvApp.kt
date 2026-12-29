package com.bqsqwad.tv.ui

import android.net.Uri
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.FileDownload
import androidx.compose.material.icons.filled.Home
import androidx.compose.material.icons.filled.LiveTv
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material.icons.filled.VideoLibrary
import androidx.compose.material3.Icon
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.unit.dp
import androidx.navigation.NavType
import androidx.navigation.compose.*
import androidx.navigation.navArgument
import androidx.navigation.navDeepLink
import com.bqsqwad.tv.BuildConfig
import com.bqsqwad.tv.data.auth.AuthRepository
import com.bqsqwad.tv.data.catalog.isTitle
import com.bqsqwad.tv.ui.player.LivePlayerScreen
import com.bqsqwad.tv.ui.player.PlayerScreen
import com.bqsqwad.tv.ui.screens.*
import com.google.firebase.auth.FirebaseAuth
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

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

    fun refreshPublicConfig() {
        scope.launch {
            runCatching { auth.publicClientConfig() }.onSuccess { config ->
                maintenanceActive = config.maintenance.active
                maintenanceMessage = config.maintenance.message
                val version = config.appVersion
                updateRequired = version.forceUpdateAndroid && BuildConfig.VERSION_CODE < version.minAndroidVersionCode
                forceUpdateUrl = version.androidUpdateUrl.ifBlank { null }
            }
        }
    }
    // Loads in the background: the home screen never waits for it.
    LaunchedEffect(Unit) {
        refreshPublicConfig()
        // Have Google sign-in ready before the viewer opens the sign-in page.
        if (FirebaseAuth.getInstance().currentUser == null) runCatching { auth.googleWebClientId() }
    }
    if (updateRequired) {
        Surface(Modifier.fillMaxSize()) {
            Column(
                Modifier.fillMaxSize().padding(28.dp),
                verticalArrangement = androidx.compose.foundation.layout.Arrangement.Center,
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Text("Update required", style = androidx.compose.material3.MaterialTheme.typography.headlineSmall)
                Spacer(Modifier.height(8.dp))
                Text("Install the latest version of BQ SQWAD TV to continue.")
                Spacer(Modifier.height(16.dp))
                androidx.compose.material3.Button(onClick = {
                    forceUpdateUrl?.let { runCatching { uriHandler.openUri(it) } }
                }, enabled = !forceUpdateUrl.isNullOrBlank()) { Text("Get the update") }
            }
        }
        return
    }
    if (maintenanceActive) {
        MaintenanceScreen(onRetry = { refreshPublicConfig() })
        return
    }
    // Firebase restores the saved account on start-up, so the current user is known at once.
    // The listener keeps it up to date; nothing here waits for the network.
    var signedInUid by remember { mutableStateOf(FirebaseAuth.getInstance().currentUser?.uid) }
    DisposableEffect(Unit) {
        val firebaseAuth = FirebaseAuth.getInstance()
        val listener =
            FirebaseAuth.AuthStateListener { state ->
                signedInUid = state.currentUser?.uid
            }
        firebaseAuth.addAuthStateListener(listener)
        onDispose { firebaseAuth.removeAuthStateListener(listener) }
    }
    // The saved theme is applied in the background; the app opens straight away.
    LaunchedEffect(signedInUid) {
        if (signedInUid != null) {
            auth.loadThemePreference()?.let(onThemeModeChange)
        }
    }
    // Everyone lands on the home page. Sign-in is asked for only when a feature needs an account.
    val initialDestination = "home"

    suspend fun routeAfterSignIn(stayHere: () -> Unit) {
        if (FirebaseAuth.getInstance().currentUser == null) return
        val complete =
            withTimeoutOrNull(8_000) { runCatching { auth.isProfileComplete() }.getOrNull() } ?: true
        // A completed profile is never trapped by a slow or failed legal check.
        val needsLegal =
            if (complete) withTimeoutOrNull(8_000) { runCatching { auth.needsLegalAcceptance() }.getOrNull() } ?: false else true
        if (complete && !needsLegal) stayHere() else nav.navigate("profile-setup") { launchSingleTop = true }
    }

    // One place decides how pages are left, so Back and Home always land somewhere real.
    fun goHome() {
        if (!nav.popBackStack("home", inclusive = false)) {
            nav.navigate("home") {
                popUpTo(nav.graph.id) { inclusive = true }
                launchSingleTop = true
            }
        }
    }

    fun goTab(route: String) {
        if (route == "home") {
            goHome()
            return
        }
        nav.navigate(route) {
            popUpTo("home") { saveState = true }
            launchSingleTop = true
            restoreState = true
        }
    }

    fun goBack() {
        // Ignore a second tap while the page is already closing.
        val current = nav.currentBackStackEntry ?: return goHome()
        if (!current.lifecycle.currentState.isAtLeast(androidx.lifecycle.Lifecycle.State.RESUMED)) return
        if (nav.previousBackStackEntry == null || !nav.popBackStack()) goHome()
    }

    fun openTitle(
        channelId: String,
        assetId: String,
    ) {
        if (channelId.isBlank() || assetId.isBlank()) return
        nav.navigate("title/" + Uri.encode(channelId) + "/" + Uri.encode(assetId))
    }

    fun openChannel(id: String) {
        if (id.isBlank()) return
        nav.navigate("channel/" + Uri.encode(id))
    }

    val backStackEntry by nav.currentBackStackEntryAsState()
    val currentRoute = backStackEntry?.destination?.route
    val showBottomBar = mainTabs.any { it.route == currentRoute }

    // Ads for BQ SQWAD TV titles and channels open them here in the app, not on the website.
    val adNavigator =
        remember(nav) {
            com.bqsqwad.tv.ui.ads
                .AdNavigator(::openTitle, ::openChannel)
        }

    androidx.compose.runtime.CompositionLocalProvider(com.bqsqwad.tv.ui.ads.LocalAdNavigator provides adNavigator) {
        Surface(Modifier.fillMaxSize()) {
            Scaffold(
                bottomBar = {
                    if (showBottomBar) {
                        NavigationBar {
                            mainTabs.forEach { tab ->
                                NavigationBarItem(
                                    selected = currentRoute == tab.route,
                                    onClick = { goTab(tab.route) },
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
                                routeAfterSignIn {
                                    if (!nav.popBackStack()) {
                                        nav.navigate("home") { popUpTo("signin") { inclusive = true } }
                                    }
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
                            onChannel = { openChannel(it) },
                            onWallet = { nav.navigate("wallet") },
                            onProfile = { nav.navigate("account") },
                            onLive = { goTab("live") },
                            onLibrary = { goTab("library") },
                            onTitle = { channelId, assetId -> openTitle(channelId, assetId) },
                            onNotifications = { nav.navigate("notifications") },
                            onHistory = { nav.navigate("history") },
                            onOpenParty = { partyId -> nav.navigate("watch-party/" + Uri.encode(partyId)) },
                        )
                    }
                    composable("live") {
                        LiveTvScreen(onChannel = { openChannel(it) })
                    }
                    composable("library") {
                        SignInGate(signedInUid, { scope.launch { routeAfterSignIn {} } }) {
                            LibraryScreen(onItem = { item ->
                                val carrier = item.channelId
                                if (item.isTitle() && carrier != null) {
                                    openTitle(carrier, item.id)
                                } else {
                                    openChannel(item.id)
                                }
                            })
                        }
                    }
                    composable("downloads") {
                        SignInGate(signedInUid, { scope.launch { routeAfterSignIn {} } }) {
                            DownloadsScreen(
                                onLive = { goTab("live") },
                                onHome = { goHome() },
                            )
                        }
                    }
                    composable("settings") {
                        SignInGate(signedInUid, { scope.launch { routeAfterSignIn {} } }) {
                            SettingsScreen(
                                onWallet = { nav.navigate("wallet") },
                                onProfile = { nav.navigate("account") },
                                themeMode = themeMode,
                                onThemeModeChange = { next ->
                                    onThemeModeChange(next)
                                    scope.launch { runCatching { auth.saveThemePreference(next) } }
                                },
                                onNotifications = { nav.navigate("notifications") },
                                onSignOut = {
                                    FirebaseAuth.getInstance().signOut()
                                    goHome()
                                },
                            )
                        }
                    }
                    composable("account") {
                        SignInGate(signedInUid, { scope.launch { routeAfterSignIn {} } }) {
                            AccountScreen(
                                onWallet = { nav.navigate("wallet") },
                                onSettings = { goTab("settings") },
                                onHistory = { nav.navigate("history") },
                                onNotifications = { nav.navigate("notifications") },
                                onSignOut = {
                                    FirebaseAuth.getInstance().signOut()
                                    goHome()
                                },
                            )
                        }
                    }
                    composable(
                        "search?q={q}",
                        arguments =
                            listOf(
                                navArgument("q") {
                                    type = NavType.StringType
                                    nullable = true
                                    defaultValue = null
                                },
                            ),
                    ) { entry ->
                        SearchScreen(
                            initialQuery = entry.arguments?.getString("q").orEmpty(),
                            onBack = { goBack() },
                            onChannel = { openChannel(it) },
                            onTitle = { channelId, assetId -> openTitle(channelId, assetId) },
                        )
                    }
                    composable("channel/{id}", arguments = listOf(navArgument("id") { type = NavType.StringType })) { entry ->
                        ChannelScreen(
                            entry.arguments?.getString("id").orEmpty(),
                            onBack = { goBack() },
                            onPlay = { if (it.isNotBlank()) nav.navigate("player/" + Uri.encode(it)) },
                            onWatchLive = { id, title ->
                                if (id.isNotBlank()) {
                                    nav.navigate(
                                        "live-player/" + Uri.encode(id) + "?title=" + Uri.encode(title),
                                    )
                                }
                            },
                        )
                    }
                    composable(
                        "live-player/{id}?title={title}",
                        arguments =
                            listOf(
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
                            onExit = { goBack() },
                        )
                    }
                    composable(
                        "title/{channelId}/{assetId}",
                        arguments =
                            listOf(
                                navArgument("channelId") { type = NavType.StringType },
                                navArgument("assetId") { type = NavType.StringType },
                            ),
                    ) { entry ->
                        PlayerScreen(
                            entry.arguments?.getString("channelId").orEmpty(),
                            onExit = { goBack() },
                            onTopUp = { nav.navigate("wallet") },
                            onSignIn = { nav.navigate("signin") },
                            contentAssetId = entry.arguments?.getString("assetId"),
                            onOpenParty = { partyId -> nav.navigate("watch-party/" + Uri.encode(partyId)) },
                            onSearchPerson = { name -> nav.navigate("search?q=" + Uri.encode(name)) },
                            onPlayNext = { nextChannel, nextAsset ->
                                nav.navigate("title/${android.net.Uri.encode(nextChannel)}/${android.net.Uri.encode(nextAsset)}") {
                                    popUpTo("title/{channelId}/{assetId}") { inclusive = true }
                                }
                            },
                        )
                    }
                    composable(
                        "player/{id}",
                        arguments = listOf(navArgument("id") { type = NavType.StringType }),
                        deepLinks =
                            listOf(
                                navDeepLink { uriPattern = "bqsqwad://watch/{id}" },
                                navDeepLink { uriPattern = "https://tv.bqsqwad.com/watch/{id}" },
                            ),
                    ) { entry ->
                        PlayerScreen(
                            entry.arguments?.getString("id").orEmpty(),
                            onExit = { goBack() },
                            onTopUp = { nav.navigate("wallet") },
                            onSignIn = { nav.navigate("signin") },
                        )
                    }
                    composable(
                        "watch-party/{id}",
                        arguments = listOf(navArgument("id") { type = NavType.StringType }),
                        deepLinks =
                            listOf(
                                navDeepLink { uriPattern = "bqsqwad://party/{id}" },
                                navDeepLink { uriPattern = "https://tv.bqsqwad.com/watch-party/{id}" },
                            ),
                    ) { entry ->
                        com.bqsqwad.tv.ui.party.WatchPartyScreen(
                            entry.arguments?.getString("id").orEmpty(),
                            onExit = { goBack() },
                            onTopUp = { nav.navigate("wallet") },
                            onSignIn = { nav.navigate("signin") },
                        )
                    }
                    composable(
                        "history",
                    ) { SignInGate(signedInUid, { scope.launch { routeAfterSignIn {} } }) { HistoryScreen(onBack = { goBack() }) } }
                    composable("notifications") {
                        SignInGate(signedInUid, { scope.launch { routeAfterSignIn {} } }) { NotificationsScreen(onBack = { goBack() }) }
                    }
                    composable(
                        "wallet",
                    ) { SignInGate(signedInUid, { scope.launch { routeAfterSignIn {} } }) { WalletScreen(onBack = { goBack() }) } }
                }
            }
        }
    }
}

/** Shows the sign-in form in place of a page that needs an account; the page appears once signed in. */
@Composable
private fun SignInGate(
    signedInUid: String?,
    onSignedIn: () -> Unit,
    content: @Composable () -> Unit,
) {
    if (signedInUid == null) SignInScreen(onAuthenticated = onSignedIn) else content()
}
