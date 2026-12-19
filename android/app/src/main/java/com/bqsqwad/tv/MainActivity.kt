package com.bqsqwad.tv

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import com.bqsqwad.tv.data.auth.InactivitySignOut
import com.bqsqwad.tv.data.preferences.ThemePreferences
import com.bqsqwad.tv.seasonal.AppUpdateNotifier
import com.bqsqwad.tv.seasonal.SeasonalLayer
import com.bqsqwad.tv.seasonal.SeasonalNotifications
import com.bqsqwad.tv.ui.BqSqwadTvApp
import com.bqsqwad.tv.ui.theme.BqSqwadTheme
import dagger.hilt.android.AndroidEntryPoint

@AndroidEntryPoint
class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        // Stay signed in; sign out only after 15 days without opening the app.
        InactivitySignOut.check(this)

        // Read the local preference synchronously before the first Compose frame,
        // avoiding a flash of the wrong palette during app startup.
        val firstPaintTheme = ThemePreferences.read(this)

        // Christmas / New Year greetings and "new update is out" reminders.
        runCatching { SeasonalNotifications.scheduleAll(this) }
        AppUpdateNotifier.promptIfAvailable(this)

        setContent {
            var themeMode by remember { mutableStateOf(firstPaintTheme) }
            BqSqwadTheme(themeMode = themeMode) {
                Box(Modifier.fillMaxSize()) {
                    BqSqwadTvApp(
                        themeMode = themeMode,
                        onThemeModeChange = { next ->
                            themeMode = next
                            ThemePreferences.save(this@MainActivity, next)
                        },
                    )
                    // Seasonal snow, flowers, countdown and letters; never blocks taps on the app.
                    SeasonalLayer()
                }
            }
        }
    }

    override fun onResume() {
        super.onResume()
        InactivitySignOut.check(this)
    }
}
