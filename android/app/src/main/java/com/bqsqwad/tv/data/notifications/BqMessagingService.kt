package com.bqsqwad.tv.data.notifications
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import com.bqsqwad.tv.MainActivity
import com.bqsqwad.tv.R
import com.google.android.gms.tasks.Tasks
import com.google.firebase.appcheck.FirebaseAppCheck
import com.google.firebase.auth.FirebaseAuth
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

class BqMessagingService : FirebaseMessagingService() {
    override fun onNewToken(token: String) {
        super.onNewToken(token)
        Executors.newSingleThreadExecutor().execute {
            runCatching {
                val user = FirebaseAuth.getInstance().currentUser ?: return@runCatching
                val idToken =
                    Tasks.await(user.getIdToken(false), 10, TimeUnit.SECONDS).token
                        ?: return@runCatching
                val appCheckToken =
                    Tasks
                        .await(
                            FirebaseAppCheck.getInstance().getAppCheckToken(false),
                            10,
                            TimeUnit.SECONDS,
                        ).token
                val connection =
                    URL(
                        com.bqsqwad.tv.BuildConfig.API_BASE_URL
                            .trimEnd('/') + "/v1/devices/push-token",
                    ).openConnection() as HttpURLConnection
                connection.connectTimeout = 10_000
                connection.readTimeout = 10_000
                connection.requestMethod = "POST"
                connection.doOutput = true
                connection.setRequestProperty("Content-Type", "application/json")
                connection.setRequestProperty("Authorization", "Bearer $idToken")
                if (appCheckToken.isNotBlank()) {
                    connection.setRequestProperty("X-Firebase-AppCheck", appCheckToken)
                }
                val payload =
                    JSONObject()
                        .put("token", token)
                        .put("platform", "android")
                connection.outputStream.use { it.write(payload.toString().toByteArray(Charsets.UTF_8)) }
                connection.responseCode
                connection.disconnect()
            }
        }
    }

    override fun onMessageReceived(message: RemoteMessage) {
        super.onMessageReceived(message)
        val title = message.data["title"] ?: message.notification?.title ?: "BQ SQWAD TV"
        val body = message.data["body"] ?: message.notification?.body ?: "You have a new update."
        val imageUrl = message.data["image"] ?: message.notification?.imageUrl?.toString()
        val manager = getSystemService(NotificationManager::class.java)
        if (Build.VERSION.SDK_INT >= 26) {
            manager.createNotificationChannel(
                NotificationChannel("sqwad_updates", "SQWAD updates", NotificationManager.IMPORTANCE_DEFAULT),
            )
        }
        val intent =
            Intent(this, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
                appLinkFor(message.data["deepLink"])?.let { data = it }
            }
        val pending =
            PendingIntent.getActivity(
                this,
                (System.currentTimeMillis() % Int.MAX_VALUE).toInt(),
                intent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
        // The movie poster (e.g. a watch-list title that just went live, or the top trending movie).
        val poster = imageUrl?.takeIf { it.startsWith("https://") }?.let { downloadBitmap(it) }
        val builder =
            NotificationCompat
                .Builder(this, "sqwad_updates")
                .setSmallIcon(R.drawable.ic_stat_bq_sqwad_tv)
                .setColor(0xFF1E6BFF.toInt())
                .setLargeIcon(poster ?: BitmapFactory.decodeResource(resources, R.drawable.bq_sqwad_tv_mark))
                .setContentTitle(title)
                .setContentText(body.lineSequence().firstOrNull() ?: body)
                .setContentIntent(pending)
                .setAutoCancel(true)
        if (body.contains('\n')) {
            // A list such as the 10 trending movies: show every line when expanded.
            val inbox = NotificationCompat.InboxStyle().setBigContentTitle(title)
            body
                .lineSequence()
                .filter { it.isNotBlank() }
                .take(10)
                .forEach { inbox.addLine(it) }
            builder.setStyle(inbox)
        } else if (poster != null) {
            builder.setStyle(
                NotificationCompat.BigPictureStyle().bigPicture(poster).setSummaryText(body),
            )
        } else {
            builder.setStyle(NotificationCompat.BigTextStyle().bigText(body))
        }
        runCatching {
            NotificationManagerCompat.from(this).notify(
                (System.currentTimeMillis() % Int.MAX_VALUE).toInt(),
                builder.build(),
            )
        }
    }

    private fun appLinkFor(deepLink: String?): Uri? {
        val path = deepLink?.trim().orEmpty()
        if (path.isEmpty() || !path.startsWith("/")) return null
        val content = Regex("^/content/([^/?#]+)").find(path)
        if (content != null) return Uri.parse("bqsqwad://watch/" + content.groupValues[1])
        if (path.startsWith("/watch/") || path.startsWith("/watch-party/")) {
            return Uri.parse("https://tv.bqsqwad.com$path")
        }
        return null
    }

    private fun downloadBitmap(url: String): Bitmap? =
        runCatching {
            val connection = URL(url).openConnection() as HttpURLConnection
            connection.connectTimeout = 5_000
            connection.readTimeout = 5_000
            try {
                connection.inputStream.use { BitmapFactory.decodeStream(it) }
            } finally {
                connection.disconnect()
            }
        }.getOrNull()
}
