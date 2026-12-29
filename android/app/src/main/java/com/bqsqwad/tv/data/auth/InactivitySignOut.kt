package com.bqsqwad.tv.data.auth

import android.content.Context
import com.google.firebase.auth.FirebaseAuth

/**
 * Keeps viewers signed in until they have not opened the app for 15 days.
 *
 * Firebase already remembers the account across restarts; this only adds the
 * 15-day inactivity rule. It is stored on the phone, so it costs no Firestore reads.
 */
object InactivitySignOut {
    const val INACTIVITY_LIMIT_MILLIS = 15L * 24 * 60 * 60 * 1000
    private const val PREFS = "bq_session_activity"
    private const val KEY_LAST_ACTIVE = "last_active_at"

    /** Call when the app comes to the front. Signs out only after 15 idle days. */
    fun check(
        context: Context,
        now: Long = System.currentTimeMillis(),
    ) {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val auth = FirebaseAuth.getInstance()
        val lastActive = prefs.getLong(KEY_LAST_ACTIVE, 0L)
        if (auth.currentUser != null && lastActive > 0L && now - lastActive > INACTIVITY_LIMIT_MILLIS) {
            auth.signOut()
        }
        prefs.edit().putLong(KEY_LAST_ACTIVE, now).apply()
    }
}
