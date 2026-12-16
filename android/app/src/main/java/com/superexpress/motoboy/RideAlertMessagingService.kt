package com.superexpress.motoboy

import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.PowerManager
import androidx.core.app.NotificationCompat
import com.capacitorjs.plugins.pushnotifications.PushNotificationsPlugin
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage

class RideAlertMessagingService : FirebaseMessagingService() {

    companion object {
        private val LOUD_EVENT_TYPES = setOf(
            "order_created",
            "order_assigned",
            "scheduled_opened",
            "order_scheduled",
            "scheduled_reminder",
            "emergency_alert",
            "push_test",
            "order_alert_repeat"
        )
    }

    override fun onNewToken(token: String) {
        super.onNewToken(token)
        val prefs = getSharedPreferences("se_native_prefs", MODE_PRIVATE)
        prefs.edit().putString("fcm_token", token).apply()
        SuperExpressAudioPlugin.emitFcmTokenRefresh(token)
        try {
            PushNotificationsPlugin.onNewToken(token)
        } catch (_: Exception) {
            // ignore when Capacitor bridge is not initialized (app killed/background)
        }
    }

    override fun onMessageReceived(remoteMessage: RemoteMessage) {
        super.onMessageReceived(remoteMessage)
        val pm = getSystemService(Context.POWER_SERVICE) as? PowerManager
        val handoffWakeLock = try {
            pm?.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "SuperExpress:FcmHandoffWakeLock")?.apply {
                setReferenceCounted(false)
                acquire(25_000L)
            }
        } catch (_: Exception) {
            null
        }

        try {
            try {
                PushNotificationsPlugin.sendRemoteMessage(remoteMessage)
            } catch (_: Exception) {
                // ignore when Capacitor bridge is not initialized (app killed/background)
            }
            NotificationChannels.ensureAllChannels(this)

            val data = remoteMessage.data
            val notif = remoteMessage.notification

            val eventType = (data["eventType"] ?: "order_alert").trim()
            val stopOrderId = (data["orderId"] ?: "").trim()
            if (eventType == "order_alert_stop") {
                if (stopOrderId.isNotEmpty()) {
                    RideAlertForegroundService.markOrderStopped(stopOrderId)
                }
                val activeId = RideAlertForegroundService.activeOrderId
                if (stopOrderId.isEmpty() || activeId == null || activeId == stopOrderId) {
                    RideAlertForegroundService.stopAlert(this, stopOrderId)
                }
                return
            }

            val prefs = getSharedPreferences("se_native_prefs", MODE_PRIVATE)
            val localUserRole = (prefs.getString("user_role", "") ?: "").trim()
            val targetRole = (data["targetRole"] ?: "courier").trim()
            if (localUserRole == "client" && targetRole == "courier" && eventType != "push_test") {
                return
            }

            val title = data["title"] ?: notif?.title ?: "Nova Corrida — Super Express"
            val body = data["body"] ?: notif?.body ?: "Nova atualização no Super Express Motoboy."
            val orderId = (data["orderId"] ?: "").trim()
            val reactivated = data["reactivated"] == "1"
            val soundMode = data["soundMode"] ?: if (LOUD_EVENT_TYPES.contains(eventType)) "loud" else "soft"
            val isSiren = data["isSiren"] == "1" || data["isFull"] == "1" || data["isScheduled"] == "1" ||
                eventType == "scheduled_opened" || eventType == "order_scheduled" ||
                eventType == "scheduled_reminder" || eventType == "emergency_alert"
            val isUrgent = data["urgent"] == "1" || data["wakeScreen"] == "1" ||
                soundMode == "loud" || soundMode == "repeat" || isSiren ||
                LOUD_EVENT_TYPES.contains(eventType)

            if (isUrgent) {
                if (!reactivated && orderId.isNotEmpty() && RideAlertForegroundService.wasOrderRecentlyStopped(orderId)) {
                    return
                }
                if (
                    eventType == "order_alert_repeat" &&
                    !reactivated &&
                    orderId.isNotEmpty() &&
                    RideAlertForegroundService.isAlertRunning &&
                    RideAlertForegroundService.activeOrderId == orderId
                ) {
                    return
                }

                if (orderId.isNotBlank()) {
                    CourierStandbyService.markOrderAlerted(orderId)
                }
                val soundEnabled = prefs.getBoolean("sound_enabled", true)
                RideAlertForegroundService.wakeScreenBriefly(this, 20_000L)
                RideAlertForegroundService.launchRideScreenIfAllowed(this, orderId)
                RideAlertForegroundService.startAlert(
                    context = this,
                    title = title,
                    body = body,
                    isSiren = isSiren,
                    orderId = orderId,
                    volumeOverride = if (!soundEnabled && eventType != "push_test") 0.0f else null,
                    maxRepeatsOverride = if (!soundEnabled && eventType != "push_test") 1 else null,
                    bypassStoppedGuard = reactivated
                )
                return
            }

            // Soft general notification (chat messages / notices)
            val launchIntent = (packageManager.getLaunchIntentForPackage(packageName)
                ?: Intent(this, MainActivity::class.java)).apply {
                flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
                if (orderId.isNotEmpty()) {
                    action = "com.superexpress.motoboy.OPEN_RIDE_$orderId"
                    putExtra("orderId", orderId)
                    putExtra("fromNotification", true)
                }
            }
            val reqCode = if (orderId.isNotEmpty()) 601 + orderId.hashCode() else 601
            val openPending = PendingIntent.getActivity(
                this,
                reqCode,
                launchIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )

            val manager = getSystemService(NotificationManager::class.java) ?: return
            val built = NotificationCompat.Builder(this, NotificationChannels.CHANNEL_GENERAL)
                .setSmallIcon(android.R.drawable.ic_dialog_info)
                .setContentTitle(title)
                .setContentText(body)
                .setStyle(NotificationCompat.BigTextStyle().bigText(body))
                .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                .setAutoCancel(true)
                .setContentIntent(openPending)
                .build()

            manager.notify((System.currentTimeMillis() % 100000).toInt(), built)
        } finally {
            try {
                if (handoffWakeLock?.isHeld == true) {
                    handoffWakeLock.release()
                }
            } catch (_: Exception) {
            }
        }
    }
}
