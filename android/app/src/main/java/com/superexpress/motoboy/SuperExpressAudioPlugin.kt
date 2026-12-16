package com.superexpress.motoboy

import android.Manifest
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.location.LocationManager
import android.media.AudioManager
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import android.provider.Settings
import android.util.Base64
import androidx.core.app.ActivityCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import com.getcapacitor.JSObject
import com.getcapacitor.PermissionState
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import com.getcapacitor.annotation.Permission
import com.getcapacitor.annotation.PermissionCallback
import com.google.firebase.FirebaseApp
import com.google.firebase.messaging.FirebaseMessaging
import java.io.File

@CapacitorPlugin(
    name = "SuperExpressAudio",
    permissions = [
        Permission(
            strings = [Manifest.permission.POST_NOTIFICATIONS],
            alias = "notifications"
        )
    ]
)
class SuperExpressAudioPlugin : Plugin() {

    private val mainHandler = Handler(Looper.getMainLooper())
    private var delayedTestRunnable: Runnable? = null
    private var delayedWakeLock: PowerManager.WakeLock? = null
    private var batteryReceiver: BroadcastReceiver? = null
    @Volatile
    private var lastObservedBatteryPct: Int = -1

    companion object {
        @Volatile
        private var instance: SuperExpressAudioPlugin? = null

        @Volatile
        var isActivityResumed: Boolean = false

        @Volatile
        var pendingOpenOrderId: String? = null

        fun handleLaunchIntent(context: Context, intent: Intent?) {
            if (intent == null) return
            val rawExtra = intent.getStringExtra("orderId")
                ?: intent.extras?.get("orderId")?.toString()
                ?: intent.data?.getQueryParameter("orderId")
                ?: ""
            val cleanOrderId = rawExtra.trim()
            if (cleanOrderId.isEmpty()) return

            RideAlertForegroundService.stopAlert(context)
            pendingOpenOrderId = cleanOrderId

            val plugin = instance ?: return
            val data = JSObject().apply {
                put("orderId", cleanOrderId)
            }
            plugin.notifyListeners("notificationRideOpened", data)
        }

        fun emitContinuousState() {
            val plugin = instance ?: return
            val data = JSObject().apply {
                put("status", ContinuousAudioService.currentStatus)
                put("sourceType", ContinuousAudioService.currentSource)
                put("volume", ContinuousAudioService.currentVolume.toDouble())
                put("ducked", ContinuousAudioService.isDuckedByRideAlert)
                val elapsedSec = if (ContinuousAudioService.startedAtMs > 0L) {
                    ((System.currentTimeMillis() - ContinuousAudioService.startedAtMs) / 1000L).toInt()
                } else {
                    0
                }
                put("totalElapsedSec", elapsedSec)
            }
            plugin.notifyListeners("continuousStateChanged", data)
        }

        fun emitFcmTokenRefresh(token: String) {
            val plugin = instance ?: return
            val data = JSObject().apply {
                put("token", token)
            }
            plugin.notifyListeners("fcmTokenRefresh", data)
        }

        fun emitNativeLocation(
            lat: Double,
            lng: Double,
            heading: Double?,
            speed: Double?,
            fixAtMs: Long? = null,
            fixAgeMs: Long? = null
        ) {
            val plugin = instance ?: return
            val data = JSObject().apply {
                put("lat", lat)
                put("lng", lng)
                if (heading != null && heading.isFinite()) put("heading", heading)
                if (speed != null && speed.isFinite()) put("speed", speed)
                if (fixAtMs != null && fixAtMs > 0L) put("fix_at_ms", fixAtMs)
                if (fixAgeMs != null && fixAgeMs >= 0L) put("fix_age_ms", fixAgeMs)
            }
            plugin.notifyListeners("nativeLocationUpdate", data)
        }
    }

    override fun load() {
        super.load()
        instance = this
        isActivityResumed = true
        NotificationChannels.ensureAllChannels(context)
        handleLaunchIntent(context, activity?.intent)

        if (batteryReceiver == null) {
            val receiver = object : BroadcastReceiver() {
                override fun onReceive(ctx: Context?, intent: Intent?) {
                    val info = BatteryTelemetryHelper.readBatteryInfo(context) ?: return
                    if (info.level != lastObservedBatteryPct) {
                        lastObservedBatteryPct = info.level
                        val payload = JSObject().apply {
                            put("level", info.level)
                            put("isCharging", info.isCharging)
                        }
                        notifyListeners("batteryChanged", payload)
                    }
                    BatteryTelemetryHelper.reportIfNeeded(context, force = false)
                }
            }
            batteryReceiver = receiver
            try {
                ContextCompat.registerReceiver(
                    context,
                    receiver,
                    IntentFilter(Intent.ACTION_BATTERY_CHANGED),
                    ContextCompat.RECEIVER_NOT_EXPORTED
                )
            } catch (_: Exception) {
            }
        }
    }

    override fun handleOnResume() {
        super.handleOnResume()
        isActivityResumed = true
        val fg = isForegroundLocationGranted()
        val bg = isBackgroundLocationGranted()
        if (fg && (CourierStandbyService.isRunning || CourierStandbyService.isRideTrackingRunning)) {
            CourierStandbyService.startStandby(context)
        }
        val payload = JSObject().apply {
            put("foregroundGranted", fg)
            put("backgroundGranted", bg)
            put("notificationsEnabled", NotificationManagerCompat.from(context).areNotificationsEnabled())
            put("sdkInt", Build.VERSION.SDK_INT)
            put("ignoringBatteryOptimizations", OemBatteryHelper.isIgnoringBatteryOptimizations(context))
            put("fullScreenIntentAllowed", OemBatteryHelper.canUseFullScreenIntent(context))
            put("overlayAllowed", OemBatteryHelper.canDrawOverlays(context))
        }
        notifyListeners("locationPermissionChanged", payload)
    }

    override fun handleOnPause() {
        isActivityResumed = false
        super.handleOnPause()
    }

    override fun handleOnDestroy() {
        isActivityResumed = false
        batteryReceiver?.let { r ->
            try {
                context.unregisterReceiver(r)
            } catch (_: Exception) {
            }
        }
        batteryReceiver = null
        if (instance === this) {
            instance = null
        }
        delayedTestRunnable?.let { mainHandler.removeCallbacks(it) }
        releaseDelayedWakeLock()
        super.handleOnDestroy()
    }

    @PluginMethod
    fun getDeviceInfo(call: PluginCall) {
        NotificationChannels.ensureAllChannels(context)
        val prefs = context.getSharedPreferences("se_native_prefs", Context.MODE_PRIVATE)
        val am = context.getSystemService(Context.AUDIO_SERVICE) as? AudioManager
        val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? android.app.NotificationManager
        val alarmVol = am?.getStreamVolume(AudioManager.STREAM_ALARM) ?: 0
        val alarmMax = (am?.getStreamMaxVolume(AudioManager.STREAM_ALARM) ?: 1).coerceAtLeast(1)
        val musicVol = am?.getStreamVolume(AudioManager.STREAM_MUSIC) ?: 0
        val musicMax = (am?.getStreamMaxVolume(AudioManager.STREAM_MUSIC) ?: 1).coerceAtLeast(1)
        val ringVol = am?.getStreamVolume(AudioManager.STREAM_RING) ?: 0
        val ringMax = (am?.getStreamMaxVolume(AudioManager.STREAM_RING) ?: 1).coerceAtLeast(1)
        val ringerModeStr = when (am?.ringerMode) {
            AudioManager.RINGER_MODE_SILENT -> "silent"
            AudioManager.RINGER_MODE_VIBRATE -> "vibrate"
            else -> "normal"
        }
        val customAlertExists = File(context.filesDir, RideAlertForegroundService.CUSTOM_ALERT_FILENAME).let {
            it.exists() && it.length() > 128L
        }
        val notificationsEnabled = NotificationManagerCompat.from(context).areNotificationsEnabled()
        val postNotificationsGranted = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            ContextCompat.checkSelfPermission(
                context,
                Manifest.permission.POST_NOTIFICATIONS
            ) == PackageManager.PERMISSION_GRANTED
        } else {
            notificationsEnabled
        }
        val vibratePermissionGranted = ContextCompat.checkSelfPermission(
            context,
            Manifest.permission.VIBRATE
        ) == PackageManager.PERMISSION_GRANTED

        var urgentImportance = 4
        var urgentSoundOk = true
        var urgentVibrationOk = true
        var sirenSoundOk = true
        var fgsImportance = 4
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && nm != null) {
            val urgentCh = nm.getNotificationChannel(NotificationChannels.CHANNEL_RIDES_URGENT)
            urgentImportance = urgentCh?.importance ?: 0
            urgentSoundOk = urgentCh != null && urgentCh.importance >= android.app.NotificationManager.IMPORTANCE_HIGH && urgentCh.sound != null
            urgentVibrationOk = urgentCh != null && urgentCh.shouldVibrate()

            val sirenCh = nm.getNotificationChannel(NotificationChannels.CHANNEL_RIDES_SIREN)
            sirenSoundOk = sirenCh != null && sirenCh.importance >= android.app.NotificationManager.IMPORTANCE_HIGH && sirenCh.sound != null

            val fgsCh = nm.getNotificationChannel(NotificationChannels.CHANNEL_RIDES_FGS_HIGH)
            fgsImportance = fgsCh?.importance ?: 0
        }

        val firebaseAppsInitialized = try {
            FirebaseApp.getApps(context).isNotEmpty()
        } catch (_: Exception) {
            false
        }

        val ret = JSObject().apply {
            put("platform", "android")
            put("manufacturer", OemBatteryHelper.getManufacturerSlug())
            put("rawManufacturer", Build.MANUFACTURER ?: "")
            put("model", Build.MODEL ?: "")
            put("sdkInt", Build.VERSION.SDK_INT)
            put("ignoringBatteryOptimizations", OemBatteryHelper.isIgnoringBatteryOptimizations(context))
            put("backgroundRestricted", OemBatteryHelper.isBackgroundRestricted(context))
            put("exactAlarmsAllowed", OemBatteryHelper.canScheduleExactAlarms(context))
            put("fullScreenIntentAllowed", OemBatteryHelper.canUseFullScreenIntent(context))
            put("overlayAllowed", OemBatteryHelper.canDrawOverlays(context))
            put("notificationsEnabled", notificationsEnabled)
            put("postNotificationsGranted", postNotificationsGranted)
            put("vibratePermissionGranted", vibratePermissionGranted)
            put("urgentChannelImportance", urgentImportance)
            put("urgentChannelSoundOk", urgentSoundOk)
            put("urgentChannelVibrationOk", urgentVibrationOk)
            put("sirenChannelSoundOk", sirenSoundOk)
            put("fgsChannelImportance", fgsImportance)
            put("ringerMode", ringerModeStr)
            put("fcmConfigured", firebaseAppsInitialized)
            put("fcmToken", prefs.getString("fcm_token", null))
            put("customTrackName", prefs.getString("custom_track_name", null))
            put("customAlertRingtoneName", prefs.getString("custom_alert_ringtone_name", null))
            put("customAlertSaved", customAlertExists)
            put("continuousStatus", ContinuousAudioService.currentStatus)
            put("standbyActive", CourierStandbyService.isRunning)
            put("alarmVolumePct", ((alarmVol * 100f) / alarmMax).toInt().coerceIn(0, 100))
            put("musicVolumePct", ((musicVol * 100f) / musicMax).toInt().coerceIn(0, 100))
            put("ringVolumePct", ((ringVol * 100f) / ringMax).toInt().coerceIn(0, 100))
            put("lastAlertSource", RideAlertForegroundService.lastAlertSource)
            put("lastTtsStatus", RideAlertForegroundService.lastTtsStatus)
            put("lastAlertError", RideAlertForegroundService.lastAlertError)
            put("locationForegroundGranted", isForegroundLocationGranted())
            put("locationBackgroundGranted", isBackgroundLocationGranted())
            BatteryTelemetryHelper.readBatteryInfo(context)?.let { bat ->
                put("batteryLevel", bat.level)
                put("batteryCharging", bat.isCharging)
            }
        }
        call.resolve(ret)
    }

    private fun isForegroundLocationGranted(): Boolean {
        val fine = ContextCompat.checkSelfPermission(
            context,
            Manifest.permission.ACCESS_FINE_LOCATION
        ) == PackageManager.PERMISSION_GRANTED
        val coarse = ContextCompat.checkSelfPermission(
            context,
            Manifest.permission.ACCESS_COARSE_LOCATION
        ) == PackageManager.PERMISSION_GRANTED
        return fine || coarse
    }

    private fun isBackgroundLocationGranted(): Boolean {
        if (!isForegroundLocationGranted()) return false
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            ContextCompat.checkSelfPermission(
                context,
                Manifest.permission.ACCESS_BACKGROUND_LOCATION
            ) == PackageManager.PERMISSION_GRANTED
        } else {
            true
        }
    }

    @PluginMethod
    fun getLocationPermissionStatus(call: PluginCall) {
        val fg = isForegroundLocationGranted()
        val bg = isBackgroundLocationGranted()
        if (fg && CourierStandbyService.isRunning) {
            CourierStandbyService.startStandby(context)
        }
        call.resolve(JSObject().apply {
            put("foregroundGranted", fg)
            put("backgroundGranted", bg)
            put("sdkInt", Build.VERSION.SDK_INT)
            put("ignoringBatteryOptimizations", OemBatteryHelper.isIgnoringBatteryOptimizations(context))
            put("fullScreenIntentAllowed", OemBatteryHelper.canUseFullScreenIntent(context))
            put("overlayAllowed", OemBatteryHelper.canDrawOverlays(context))
        })
    }

    @PluginMethod
    fun requestForegroundLocationPermission(call: PluginCall) {
        if (isForegroundLocationGranted()) {
            if (CourierStandbyService.isRunning) {
                CourierStandbyService.startStandby(context)
            }
            call.resolve(JSObject().apply {
                put("requested", false)
                put("foregroundGranted", true)
                put("backgroundGranted", isBackgroundLocationGranted())
            })
            return
        }
        val act = activity
        if (act != null) {
            act.runOnUiThread {
                try {
                    ActivityCompat.requestPermissions(
                        act,
                        arrayOf(
                            Manifest.permission.ACCESS_FINE_LOCATION,
                            Manifest.permission.ACCESS_COARSE_LOCATION
                        ),
                        4101
                    )
                } catch (_: Exception) {
                }
            }
        }
        call.resolve(JSObject().apply {
            put("requested", act != null)
            put("foregroundGranted", isForegroundLocationGranted())
            put("backgroundGranted", isBackgroundLocationGranted())
        })
    }

    @PluginMethod
    fun requestBackgroundLocationPermission(call: PluginCall) {
        if (!isForegroundLocationGranted()) {
            val act = activity
            if (act != null) {
                act.runOnUiThread {
                    try {
                        ActivityCompat.requestPermissions(
                            act,
                            arrayOf(
                                Manifest.permission.ACCESS_FINE_LOCATION,
                                Manifest.permission.ACCESS_COARSE_LOCATION
                            ),
                            4101
                        )
                    } catch (_: Exception) {
                    }
                }
            }
            call.resolve(JSObject().apply {
                put("openedSettings", false)
                put("requestedForegroundFirst", true)
                put("foregroundGranted", false)
                put("backgroundGranted", false)
            })
            return
        }

        if (isBackgroundLocationGranted()) {
            if (CourierStandbyService.isRunning) {
                CourierStandbyService.startStandby(context)
            }
            call.resolve(JSObject().apply {
                put("openedSettings", false)
                put("foregroundGranted", true)
                put("backgroundGranted", true)
            })
            return
        }

        var openedSettings = false
        val act = activity
        if (Build.VERSION.SDK_INT == Build.VERSION_CODES.Q && act != null) {
            act.runOnUiThread {
                try {
                    ActivityCompat.requestPermissions(
                        act,
                        arrayOf(Manifest.permission.ACCESS_BACKGROUND_LOCATION),
                        4102
                    )
                } catch (_: Exception) {
                }
            }
        } else {
            // Android 11+ requires background location ("Allow all the time") to be granted via system App Settings
            try {
                val intent = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
                    data = Uri.fromParts("package", context.packageName, null)
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                context.startActivity(intent)
                openedSettings = true
            } catch (_: Exception) {
                openedSettings = false
            }
        }
        call.resolve(JSObject().apply {
            put("openedSettings", openedSettings)
            put("foregroundGranted", true)
            put("backgroundGranted", isBackgroundLocationGranted())
        })
    }

    @PluginMethod
    fun getBatteryStatus(call: PluginCall) {
        val info = BatteryTelemetryHelper.readBatteryInfo(context)
        call.resolve(JSObject().apply {
            if (info != null) {
                put("level", info.level)
                put("isCharging", info.isCharging)
            } else {
                put("level", null)
                put("isCharging", false)
            }
        })
    }

    @PluginMethod
    fun syncTelemetrySession(call: PluginCall) {
        val apiBase = call.getString("apiBase")
        val authToken = call.getString("authToken")
        val enabled = call.getBoolean("enabled") ?: false
        val userId = call.getInt("userId")
        val isOnline = call.getBoolean("isOnline")
        val prefs = context.getSharedPreferences("se_native_prefs", Context.MODE_PRIVATE)
        prefs.edit().apply {
            if (userId != null && userId > 0) putLong("self_user_id", userId.toLong())
            if (isOnline != null) putBoolean("courier_online", isOnline)
            if (enabled) putString("user_role", "courier")
        }.apply()
        BatteryTelemetryHelper.saveTelemetryCredentials(context, apiBase, authToken, enabled)
        if (enabled) {
            BatteryTelemetryHelper.reportIfNeeded(context, force = true)
        }
        call.resolve(JSObject().apply { put("ok", true) })
    }

    @PluginMethod
    fun startStandbyService(call: PluginCall) {
        val apiBase = call.getString("apiBase")
        val authToken = call.getString("authToken")
        val userId = call.getInt("userId")?.toLong()
        val isOnline = call.getBoolean("isOnline")
        CourierStandbyService.startStandby(
            context = context,
            apiBase = apiBase,
            authToken = authToken,
            userId = userId,
            isOnline = isOnline
        )
        call.resolve(JSObject().apply { put("ok", true) })
    }

    @PluginMethod
    fun stopStandbyService(call: PluginCall) {
        CourierStandbyService.stopStandby(context)
        call.resolve(JSObject().apply { put("ok", true) })
    }

    @PluginMethod
    fun startRideTracking(call: PluginCall) {
        val apiBase = call.getString("apiBase") ?: ""
        val authToken = call.getString("authToken") ?: ""
        if (apiBase.isNotBlank() && authToken.isNotBlank()) {
            CourierStandbyService.startRideTracking(context, apiBase, authToken)
        }
        call.resolve(JSObject().apply { put("ok", true) })
    }

    @PluginMethod
    fun stopRideTracking(call: PluginCall) {
        CourierStandbyService.stopRideTracking(context)
        call.resolve(JSObject().apply { put("ok", true) })
    }

    @PluginMethod
    fun getCurrentNativeLocation(call: PluginCall) {
        val fine = ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
        val coarse = ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED
        if (!fine && !coarse) {
            call.resolve(JSObject().apply {
                put("lat", null)
                put("lng", null)
            })
            return
        }
        try {
            val lm = context.getSystemService(Context.LOCATION_SERVICE) as? LocationManager
            val nowMs = System.currentTimeMillis()
            val calcAgeMs = { loc: android.location.Location ->
                val elapsed = (SystemClock.elapsedRealtimeNanos() - loc.elapsedRealtimeNanos) / 1_000_000L
                if (elapsed >= 0L) elapsed else if (loc.time > 0L) (nowMs - loc.time).coerceAtLeast(0L) else 0L
            }
            val fusedLoc = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                runCatching { lm?.getLastKnownLocation(LocationManager.FUSED_PROVIDER) }.getOrNull()
            } else {
                null
            }
            val candidates = listOfNotNull(
                fusedLoc,
                runCatching { lm?.getLastKnownLocation(LocationManager.GPS_PROVIDER) }.getOrNull(),
                runCatching { lm?.getLastKnownLocation(LocationManager.NETWORK_PROVIDER) }.getOrNull(),
                runCatching { lm?.getLastKnownLocation(LocationManager.PASSIVE_PROVIDER) }.getOrNull()
            ).filter { calcAgeMs(it) <= 90_000L }

            val best = candidates.minByOrNull {
                calcAgeMs(it) + (if (it.hasAccuracy() && it.accuracy > 80f) 20_000L else 0L)
            }
            if (best != null && best.latitude.isFinite() && best.longitude.isFinite() && !(best.latitude == 0.0 && best.longitude == 0.0)) {
                val ageMs = calcAgeMs(best)
                call.resolve(JSObject().apply {
                    put("lat", best.latitude)
                    put("lng", best.longitude)
                    put("fix_at_ms", if (best.time > 0L) best.time else nowMs)
                    put("fix_age_ms", ageMs)
                    if (best.hasBearing()) put("heading", best.bearing.toDouble())
                    if (best.hasSpeed()) put("speed", best.speed.toDouble())
                })
                return
            }

            // No recent fix (< 90s) — actively trigger a fresh hardware GPS fix on Android 11+
            if (lm != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                val activeProvider = when {
                    Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
                        lm.isProviderEnabled(LocationManager.FUSED_PROVIDER) -> LocationManager.FUSED_PROVIDER
                    lm.isProviderEnabled(LocationManager.GPS_PROVIDER) -> LocationManager.GPS_PROVIDER
                    lm.isProviderEnabled(LocationManager.NETWORK_PROVIDER) -> LocationManager.NETWORK_PROVIDER
                    else -> null
                }
                if (activeProvider != null) {
                    var settled = false
                    val timeoutTask = Runnable {
                        if (!settled) {
                            settled = true
                            call.resolve(JSObject().apply {
                                put("lat", null)
                                put("lng", null)
                            })
                        }
                    }
                    mainHandler.postDelayed(timeoutTask, 4500L)
                    lm.getCurrentLocation(
                        activeProvider,
                        null,
                        ContextCompat.getMainExecutor(context)
                    ) { fresh ->
                        if (settled) return@getCurrentLocation
                        settled = true
                        mainHandler.removeCallbacks(timeoutTask)
                        if (fresh != null && fresh.latitude.isFinite() && fresh.longitude.isFinite() && !(fresh.latitude == 0.0 && fresh.longitude == 0.0)) {
                            call.resolve(JSObject().apply {
                                put("lat", fresh.latitude)
                                put("lng", fresh.longitude)
                                put("fix_at_ms", if (fresh.time > 0L) fresh.time else System.currentTimeMillis())
                                put("fix_age_ms", calcAgeMs(fresh))
                                if (fresh.hasBearing()) put("heading", fresh.bearing.toDouble())
                                if (fresh.hasSpeed()) put("speed", fresh.speed.toDouble())
                            })
                        } else {
                            call.resolve(JSObject().apply {
                                put("lat", null)
                                put("lng", null)
                            })
                        }
                    }
                    return
                }
            }
        } catch (_: Exception) {
        }
        call.resolve(JSObject().apply {
            put("lat", null)
            put("lng", null)
        })
    }

    @PluginMethod
    fun consumePendingRideOpen(call: PluginCall) {
        val oid = pendingOpenOrderId
        pendingOpenOrderId = null
        call.resolve(JSObject().apply {
            if (!oid.isNullOrBlank()) {
                put("orderId", oid)
            } else {
                put("orderId", null)
            }
        })
    }

    @PluginMethod
    fun requestBatteryOptimizationExemption(call: PluginCall) {
        val opened = OemBatteryHelper.requestIgnoreBatteryOptimizations(context)
        call.resolve(JSObject().apply {
            put("opened", opened)
            put("ignoringBatteryOptimizations", OemBatteryHelper.isIgnoringBatteryOptimizations(context))
        })
    }

    @PluginMethod
    fun openManufacturerBatterySettings(call: PluginCall) {
        val opened = OemBatteryHelper.openManufacturerBatterySettings(context)
        call.resolve(JSObject().apply { put("opened", opened) })
    }

    @PluginMethod
    fun openNotificationSettings(call: PluginCall) {
        val opened = OemBatteryHelper.openNotificationSettings(context)
        call.resolve(JSObject().apply { put("opened", opened) })
    }

    @PluginMethod
    fun openUrgentChannelSettings(call: PluginCall) {
        val requestedChannel = call.getString("channelId")
        val targetChannel = if (!requestedChannel.isNullOrBlank()) {
            requestedChannel
        } else {
            NotificationChannels.CHANNEL_RIDES_URGENT
        }
        val opened = OemBatteryHelper.openUrgentChannelSettings(context, targetChannel)
        call.resolve(JSObject().apply { put("opened", opened) })
    }

    @PluginMethod
    fun openExactAlarmSettings(call: PluginCall) {
        val opened = OemBatteryHelper.openExactAlarmSettings(context)
        call.resolve(JSObject().apply {
            put("opened", opened)
            put("exactAlarmsAllowed", OemBatteryHelper.canScheduleExactAlarms(context))
        })
    }

    @PluginMethod
    fun openFullScreenIntentSettings(call: PluginCall) {
        val opened = OemBatteryHelper.openFullScreenIntentSettings(context)
        call.resolve(JSObject().apply {
            put("opened", opened)
            put("fullScreenIntentAllowed", OemBatteryHelper.canUseFullScreenIntent(context))
        })
    }

    @PluginMethod
    fun openOverlaySettings(call: PluginCall) {
        val opened = OemBatteryHelper.openOverlayPermissionSettings(context)
        call.resolve(JSObject().apply {
            put("opened", opened)
            put("overlayAllowed", OemBatteryHelper.canDrawOverlays(context))
        })
    }

    @PluginMethod
    fun requestNotificationPermission(call: PluginCall) {
        val notificationsEnabled = NotificationManagerCompat.from(context).areNotificationsEnabled()
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
            call.resolve(JSObject().apply {
                put("granted", notificationsEnabled)
                put("notificationsEnabled", notificationsEnabled)
            })
            return
        }

        val postGranted = ContextCompat.checkSelfPermission(
            context,
            Manifest.permission.POST_NOTIFICATIONS
        ) == PackageManager.PERMISSION_GRANTED

        if (postGranted || getPermissionState("notifications") == PermissionState.GRANTED) {
            call.resolve(JSObject().apply {
                put("granted", notificationsEnabled)
                put("notificationsEnabled", notificationsEnabled)
            })
            return
        }

        requestPermissionForAlias("notifications", call, "notificationPermissionCallback")
    }

    @PermissionCallback
    private fun notificationPermissionCallback(call: PluginCall) {
        val notificationsEnabled = NotificationManagerCompat.from(context).areNotificationsEnabled()
        val postGranted = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            ContextCompat.checkSelfPermission(
                context,
                Manifest.permission.POST_NOTIFICATIONS
            ) == PackageManager.PERMISSION_GRANTED
        } else {
            true
        }
        if (postGranted && notificationsEnabled) {
            NotificationChannels.ensureAllChannels(context)
        }
        call.resolve(JSObject().apply {
            put("granted", postGranted && notificationsEnabled)
            put("notificationsEnabled", notificationsEnabled)
        })
    }

    @PluginMethod
    fun getFcmToken(call: PluginCall) {
        try {
            if (FirebaseApp.getApps(context).isEmpty()) {
                call.resolve(JSObject().apply {
                    put("configured", false)
                    put("token", null)
                })
                return
            }
            FirebaseMessaging.getInstance().token
                .addOnSuccessListener { token ->
                    val prefs = context.getSharedPreferences("se_native_prefs", Context.MODE_PRIVATE)
                    prefs.edit().putString("fcm_token", token).apply()
                    call.resolve(JSObject().apply {
                        put("configured", true)
                        put("token", token)
                    })
                }
                .addOnFailureListener {
                    call.resolve(JSObject().apply {
                        put("configured", false)
                        put("token", null)
                    })
                }
        } catch (_: Exception) {
            call.resolve(JSObject().apply {
                put("configured", false)
                put("token", null)
            })
        }
    }

    @PluginMethod
    fun syncAlertConfig(call: PluginCall) {
        val prefs = context.getSharedPreferences("se_native_prefs", Context.MODE_PRIVATE)
        val editor = prefs.edit()
        call.getDouble("volume")?.let { editor.putFloat("alert_volume", it.toFloat().coerceIn(0f, 1f)) }
        call.getString("alertType")?.let { editor.putString("alert_type", it) }
        call.getBoolean("vibrationEnabled")?.let { editor.putBoolean("vibration_enabled", it) }
        call.getInt("maxRepeats")?.let { editor.putInt("max_repeats", it.coerceIn(1, 30)) }
        call.getInt("repeatIntervalSec")?.let { editor.putInt("repeat_interval_sec", it.coerceIn(4, 20)) }
        call.getBoolean("soundEnabled")?.let { editor.putBoolean("sound_enabled", it) }
        call.getString("userRole")?.let { editor.putString("user_role", it) }
        call.getInt("userId")?.let { if (it > 0) editor.putLong("self_user_id", it.toLong()) }
        call.getBoolean("isOnline")?.let { editor.putBoolean("courier_online", it) }
        editor.apply()
        call.resolve(JSObject().apply { put("ok", true) })
    }

    @PluginMethod
    fun startContinuousAudio(call: PluginCall) {
        val sourceType = call.getString("sourceType") ?: ContinuousAudioService.currentSource
        val volume = call.getDouble("volume")?.toFloat() ?: ContinuousAudioService.currentVolume
        ContinuousAudioService.sendCommand(
            context = context,
            action = ContinuousAudioService.ACTION_START,
            sourceType = sourceType,
            volume = volume
        )
        call.resolve(JSObject().apply { put("ok", true) })
    }

    @PluginMethod
    fun pauseContinuousAudio(call: PluginCall) {
        ContinuousAudioService.sendCommand(context, ContinuousAudioService.ACTION_PAUSE)
        call.resolve(JSObject().apply { put("ok", true) })
    }

    @PluginMethod
    fun stopContinuousAudio(call: PluginCall) {
        ContinuousAudioService.sendCommand(context, ContinuousAudioService.ACTION_STOP)
        call.resolve(JSObject().apply { put("ok", true) })
    }

    @PluginMethod
    fun setContinuousVolume(call: PluginCall) {
        val volume = (call.getDouble("volume") ?: 0.65).toFloat().coerceIn(0f, 1f)
        ContinuousAudioService.sendCommand(
            context = context,
            action = ContinuousAudioService.ACTION_SET_VOLUME,
            volume = volume
        )
        call.resolve(JSObject().apply { put("ok", true) })
    }

    @PluginMethod
    fun saveCustomContinuousTrack(call: PluginCall) {
        val base64Data = call.getString("base64Data") ?: ""
        val fileName = call.getString("fileName") ?: "audio_personalizado.mp3"
        if (base64Data.isBlank()) {
            call.reject("Dados de áudio vazios.")
            return
        }
        try {
            val cleanBase64 = if (base64Data.contains(",")) base64Data.substringAfter(",") else base64Data
            val bytes = Base64.decode(cleanBase64, Base64.DEFAULT)
            val destFile = File(context.filesDir, "continuous_custom.audio")
            destFile.writeBytes(bytes)
            val prefs = context.getSharedPreferences("se_native_prefs", Context.MODE_PRIVATE)
            prefs.edit().putString("custom_track_name", fileName).apply()
            call.resolve(JSObject().apply {
                put("ok", true)
                put("fileName", fileName)
            })
        } catch (e: Exception) {
            call.reject("Falha ao gravar arquivo de áudio nativo: ${e.message}")
        }
    }

    @PluginMethod
    fun clearCustomContinuousTrack(call: PluginCall) {
        try {
            val destFile = File(context.filesDir, "continuous_custom.audio")
            if (destFile.exists()) destFile.delete()
            val prefs = context.getSharedPreferences("se_native_prefs", Context.MODE_PRIVATE)
            prefs.edit().remove("custom_track_name").apply()
        } catch (_: Exception) {
        }
        call.resolve(JSObject().apply { put("ok", true) })
    }

    @PluginMethod
    fun saveCustomAlertRingtone(call: PluginCall) {
        val base64Data = call.getString("base64Data") ?: ""
        val fileName = call.getString("fileName") ?: "toque_personalizado.mp3"
        if (base64Data.isBlank()) {
            call.reject("Dados de áudio vazios.")
            return
        }
        try {
            val cleanBase64 = if (base64Data.contains(",")) base64Data.substringAfter(",") else base64Data
            val bytes = Base64.decode(cleanBase64, Base64.DEFAULT)
            val destFile = File(context.filesDir, RideAlertForegroundService.CUSTOM_ALERT_FILENAME)
            destFile.writeBytes(bytes)
            val prefs = context.getSharedPreferences("se_native_prefs", Context.MODE_PRIVATE)
            prefs.edit().putString("custom_alert_ringtone_name", fileName).apply()
            call.resolve(JSObject().apply {
                put("ok", true)
                put("fileName", fileName)
            })
        } catch (e: Exception) {
            call.reject("Falha ao gravar toque personalizado: ${e.message}")
        }
    }

    @PluginMethod
    fun clearCustomAlertRingtone(call: PluginCall) {
        try {
            val destFile = File(context.filesDir, RideAlertForegroundService.CUSTOM_ALERT_FILENAME)
            if (destFile.exists()) destFile.delete()
            val prefs = context.getSharedPreferences("se_native_prefs", Context.MODE_PRIVATE)
            prefs.edit().remove("custom_alert_ringtone_name").apply()
        } catch (_: Exception) {
        }
        call.resolve(JSObject().apply { put("ok", true) })
    }

    @PluginMethod
    fun triggerNativeRideAlert(call: PluginCall) {
        val title = call.getString("title") ?: "Nova Corrida — Super Express"
        val body = call.getString("body") ?: "Teste com tela bloqueada e voz nativa."
        val orderId = call.getString("orderId") ?: ""
        val isSiren = call.getBoolean("isSiren") ?: false
        val delaySeconds = (call.getInt("delaySeconds") ?: 0).coerceIn(0, 30)
        val volume = call.getDouble("volume")?.toFloat()
        val alertType = call.getString("alertType")
        val vibrationEnabled = call.getBoolean("vibrationEnabled")
        val maxRepeats = call.getInt("maxRepeats") ?: 1
        val repeatIntervalSec = call.getInt("repeatIntervalSec")

        delayedTestRunnable?.let { mainHandler.removeCallbacks(it) }
        delayedTestRunnable = null
        releaseDelayedWakeLock()

        RideAlertForegroundService.startAlert(
            context = context,
            title = title,
            body = body,
            isSiren = isSiren,
            orderId = orderId,
            volumeOverride = volume,
            alertTypeOverride = alertType,
            vibrationOverride = vibrationEnabled,
            maxRepeatsOverride = maxRepeats,
            repeatIntervalOverride = repeatIntervalSec,
            delaySeconds = delaySeconds
        )
        call.resolve(JSObject().apply {
            put("ok", true)
            put("scheduled", delaySeconds > 0)
            if (delaySeconds > 0) put("delaySeconds", delaySeconds)
        })
    }

    @PluginMethod
    fun stopNativeRideAlert(call: PluginCall) {
        delayedTestRunnable?.let { mainHandler.removeCallbacks(it) }
        releaseDelayedWakeLock()
        val orderId = call.getString("orderId")
        RideAlertForegroundService.stopAlert(context, orderId)
        call.resolve(JSObject().apply { put("ok", true) })
    }

    @PluginMethod
    fun minimizeApp(call: PluginCall) {
        activity?.runOnUiThread {
            activity?.moveTaskToBack(true)
        }
        call.resolve(JSObject().apply { put("ok", true) })
    }

    @PluginMethod
    fun shareApp(call: PluginCall) {
        val title = call.getString("title") ?: "Super Express Motoboy"
        val text = call.getString("text") ?: "Acesse o aplicativo Super Express Motoboy:"
        val url = call.getString("url") ?: ""
        val combinedText = if (url.isNotBlank() && !text.contains(url)) "$text\n$url" else text

        val sendIntent = Intent(Intent.ACTION_SEND).apply {
            type = "text/plain"
            putExtra(Intent.EXTRA_SUBJECT, title)
            putExtra(Intent.EXTRA_TEXT, combinedText)
        }
        val chooser = Intent.createChooser(sendIntent, "Compartilhar Aplicativo").apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }

        val currentActivity = activity
        if (currentActivity != null) {
            currentActivity.runOnUiThread {
                try {
                    currentActivity.startActivity(chooser)
                    call.resolve(JSObject().apply { put("ok", true) })
                } catch (e: Exception) {
                    call.reject("Não foi possível abrir o compartilhamento nativo: ${e.message}")
                }
            }
        } else {
            try {
                context.startActivity(chooser)
                call.resolve(JSObject().apply { put("ok", true) })
            } catch (e: Exception) {
                call.reject("Não foi possível abrir o compartilhamento nativo: ${e.message}")
            }
        }
    }

    private fun releaseDelayedWakeLock() {
        try {
            if (delayedWakeLock?.isHeld == true) {
                delayedWakeLock?.release()
            }
        } catch (_: Exception) {
        }
        delayedWakeLock = null
    }
}
