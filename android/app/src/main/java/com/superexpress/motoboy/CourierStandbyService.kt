package com.superexpress.motoboy

import android.Manifest
import android.app.AlarmManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.os.Handler
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.net.wifi.WifiManager
import android.os.Build
import android.os.Bundle
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedReader
import java.io.InputStreamReader
import java.io.OutputStreamWriter
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.util.Locale
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.sin
import kotlin.math.sqrt

class CourierStandbyService : Service() {

    private var wakeLock: PowerManager.WakeLock? = null
    private var wifiLock: WifiManager.WifiLock? = null
    private var locationManager: LocationManager? = null
    private var locationListener: LocationListener? = null
    private val networkExecutor = Executors.newSingleThreadExecutor()
    private val batteryHandler = Handler(Looper.getMainLooper())
    private var batteryReceiver: BroadcastReceiver? = null
    private var batteryHeartbeatRunnable: Runnable? = null
    private var locationHeartbeatRunnable: Runnable? = null
    private var standbyWatchdogRunnable: Runnable? = null

    private val rideWatcherRunning = AtomicBoolean(false)
    @Volatile
    private var rideWatcherThread: Thread? = null
    @Volatile
    private var activeSseConn: HttpURLConnection? = null
    @Volatile
    private var sseConnected: Boolean = false

    @Volatile
    private var rideTrackingActive: Boolean = false
    @Volatile
    private var locationModeIsRide: Boolean = false
    @Volatile
    private var locationBoundWithFgsLoc: Boolean = false
    @Volatile
    private var fgsBoundWithLocation: Boolean = false
    @Volatile
    private var lastSentLat: Double = Double.NaN
    @Volatile
    private var lastSentLng: Double = Double.NaN
    @Volatile
    private var lastSentAtMs: Long = 0L
    @Volatile
    private var lastSentAccuracyM: Float = Float.MAX_VALUE
    @Volatile
    private var lastGoodGpsAtMs: Long = 0L
    @Volatile
    private var lastHttpSentAtMs: Long = 0L
    @Volatile
    private var lastHardwareFixTimeMs: Long = 0L

    companion object {
        const val ACTION_START_STANDBY = "com.superexpress.motoboy.action.START_STANDBY"
        const val ACTION_STOP_STANDBY = "com.superexpress.motoboy.action.STOP_STANDBY"
        const val ACTION_START_RIDE_TRACKING = "com.superexpress.motoboy.action.START_RIDE_TRACKING"
        const val ACTION_STOP_RIDE_TRACKING = "com.superexpress.motoboy.action.STOP_RIDE_TRACKING"
        const val ACTION_DOZE_HEARTBEAT = "com.superexpress.motoboy.action.DOZE_HEARTBEAT"
        const val EXTRA_API_BASE = "apiBase"
        const val EXTRA_AUTH_TOKEN = "authToken"
        const val EXTRA_USER_ID = "userId"
        const val EXTRA_IS_ONLINE = "isOnline"
        const val NOTIFICATION_ID = 41002
        private const val DOZE_ALARM_REQ_CODE = 41008

        private val alertedOrderTimesMs = ConcurrentHashMap<String, Long>()

        fun markOrderAlerted(orderId: String) {
            val clean = orderId.trim()
            if (clean.isEmpty()) return
            alertedOrderTimesMs[clean] = System.currentTimeMillis()
            if (alertedOrderTimesMs.size > 200) {
                val cutoff = System.currentTimeMillis() - 10 * 60 * 1000L
                val iter = alertedOrderTimesMs.entries.iterator()
                while (iter.hasNext()) {
                    if (iter.next().value < cutoff) iter.remove()
                }
            }
        }

        @Volatile
        var isRunning: Boolean = false

        @Volatile
        var isRideTrackingRunning: Boolean = false

        fun startStandby(
            context: Context,
            apiBase: String? = null,
            authToken: String? = null,
            userId: Long? = null,
            isOnline: Boolean? = null
        ) {
            NotificationChannels.ensureAllChannels(context)
            val prefs = context.getSharedPreferences("se_native_prefs", Context.MODE_PRIVATE)
            if (!apiBase.isNullOrBlank() && !authToken.isNullOrBlank()) {
                val trimmedBase = apiBase.trimEnd('/')
                BatteryTelemetryHelper.saveTelemetryCredentials(
                    context = context,
                    apiBase = trimmedBase,
                    authToken = authToken,
                    enabled = true
                )
                prefs.edit()
                    .putString("tracking_api_base", trimmedBase)
                    .putString("tracking_auth_token", authToken)
                    .apply()
            }
            if ((userId != null && userId > 0L) || isOnline != null) {
                prefs.edit().apply {
                    if (userId != null && userId > 0L) putLong("self_user_id", userId)
                    if (isOnline != null) putBoolean("courier_online", isOnline)
                }.apply()
            }
            val intent = Intent(context, CourierStandbyService::class.java).apply {
                action = ACTION_START_STANDBY
                if (!apiBase.isNullOrBlank()) putExtra(EXTRA_API_BASE, apiBase.trimEnd('/'))
                if (!authToken.isNullOrBlank()) putExtra(EXTRA_AUTH_TOKEN, authToken)
                if (userId != null && userId > 0L) putExtra(EXTRA_USER_ID, userId)
                if (isOnline != null) putExtra(EXTRA_IS_ONLINE, isOnline)
            }
            try {
                ContextCompat.startForegroundService(context, intent)
            } catch (_: Exception) {
                // ignore if blocked in background
            }
        }

        fun stopStandby(context: Context) {
            isRunning = false
            isRideTrackingRunning = false
            val intent = Intent(context, CourierStandbyService::class.java).apply {
                action = ACTION_STOP_STANDBY
            }
            try {
                context.startService(intent)
            } catch (_: Exception) {
                // ignore if service not running
            }
        }

        fun startRideTracking(context: Context, apiBase: String, authToken: String) {
            NotificationChannels.ensureAllChannels(context)
            val prefs = context.getSharedPreferences("se_native_prefs", Context.MODE_PRIVATE)
            prefs.edit()
                .putString("tracking_api_base", apiBase.trimEnd('/'))
                .putString("tracking_auth_token", authToken)
                .putBoolean("tracking_active", true)
                .apply()

            val intent = Intent(context, CourierStandbyService::class.java).apply {
                action = ACTION_START_RIDE_TRACKING
                putExtra(EXTRA_API_BASE, apiBase.trimEnd('/'))
                putExtra(EXTRA_AUTH_TOKEN, authToken)
            }
            try {
                ContextCompat.startForegroundService(context, intent)
            } catch (_: Exception) {
                try {
                    context.startService(intent)
                } catch (_: Exception) {
                }
            }
        }

        fun stopRideTracking(context: Context) {
            isRideTrackingRunning = false
            val prefs = context.getSharedPreferences("se_native_prefs", Context.MODE_PRIVATE)
            prefs.edit().putBoolean("tracking_active", false).apply()

            if (!isRunning) return
            val intent = Intent(context, CourierStandbyService::class.java).apply {
                action = ACTION_STOP_RIDE_TRACKING
            }
            try {
                context.startService(intent)
            } catch (_: Exception) {
            }
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val action = intent?.action
        if (action == ACTION_STOP_STANDBY) {
            stopStandbyInternal()
            return START_NOT_STICKY
        }

        val prefs = getSharedPreferences("se_native_prefs", MODE_PRIVATE)
        if (action == ACTION_STOP_RIDE_TRACKING) {
            rideTrackingActive = false
            isRideTrackingRunning = false
            // Keep online standby location tracking running smoothly at standby cadence
            val fgsWithLoc = startForegroundWithLocationCheck()
            startLocationUpdates(highFrequency = false, forceRestart = fgsWithLoc && !locationBoundWithFgsLoc)
            return START_STICKY
        }

        if (action == ACTION_DOZE_HEARTBEAT) {
            val courierOnlinePref = prefs.getBoolean("courier_online", false)
            val trackingActivePref = prefs.getBoolean("tracking_active", false)
            if (!courierOnlinePref && !trackingActivePref && !isRunning && !rideTrackingActive) {
                cancelDozeHeartbeat()
                stopStandbyInternal()
                return START_NOT_STICKY
            }
            if (trackingActivePref) {
                rideTrackingActive = true
                isRideTrackingRunning = true
            }
            NotificationChannels.ensureAllChannels(this)
            val started = startForegroundSafely(withLocation = hasLocationPermission())
            if (!started) {
                cancelDozeHeartbeat()
                isRunning = false
                isRideTrackingRunning = false
                stopSelf()
                return START_NOT_STICKY
            }
            acquireWakeLock()
            isRunning = true
            BatteryTelemetryHelper.reportIfNeeded(this, force = false)
            startRideWatcher()
            val shouldForceRestart = hasLocationPermission() && (!locationBoundWithFgsLoc || !fgsBoundWithLocation)
            startLocationUpdates(highFrequency = rideTrackingActive, forceRestart = shouldForceRestart)
            triggerActiveFreshFix(true)
            emitBestLastKnown(180_000L)
            if (!SuperExpressAudioPlugin.isActivityResumed) {
                networkExecutor.execute {
                    try {
                        val apiBase = (prefs.getString("tracking_api_base", null) ?: "").trimEnd('/')
                        val authToken = (prefs.getString("tracking_auth_token", null) ?: "").trim()
                        val userRole = prefs.getString("user_role", "courier") ?: "courier"
                        if (apiBase.isNotEmpty() && authToken.isNotEmpty() && userRole == "courier" && (courierOnlinePref || rideTrackingActive)) {
                            checkWaitingOrdersSnapshot(apiBase, authToken, initialSync = false)
                        }
                    } catch (_: Exception) {
                    }
                }
            }
            scheduleNextDozeHeartbeat()
            return START_STICKY
        }

        if (action == ACTION_START_STANDBY) {
            val base = intent?.getStringExtra(EXTRA_API_BASE)?.trimEnd('/') ?: ""
            val tok = intent?.getStringExtra(EXTRA_AUTH_TOKEN) ?: ""
            val uid = intent?.getLongExtra(EXTRA_USER_ID, 0L) ?: 0L
            val hasOnlineExtra = intent?.hasExtra(EXTRA_IS_ONLINE) == true
            val isOnlineExtra = intent?.getBooleanExtra(EXTRA_IS_ONLINE, true) ?: true
            if (base.isNotEmpty() && tok.isNotEmpty()) {
                BatteryTelemetryHelper.saveTelemetryCredentials(this, base, tok, true)
                prefs.edit()
                    .putString("tracking_api_base", base)
                    .putString("tracking_auth_token", tok)
                    .apply()
            }
            prefs.edit().apply {
                if (uid > 0L) putLong("self_user_id", uid)
                if (hasOnlineExtra) putBoolean("courier_online", isOnlineExtra)
            }.apply()
        } else if (action == ACTION_START_RIDE_TRACKING) {
            val base = intent?.getStringExtra(EXTRA_API_BASE)?.trimEnd('/') ?: ""
            val tok = intent?.getStringExtra(EXTRA_AUTH_TOKEN) ?: ""
            if (base.isNotEmpty() && tok.isNotEmpty()) {
                prefs.edit()
                    .putString("tracking_api_base", base)
                    .putString("tracking_auth_token", tok)
                    .putBoolean("tracking_active", true)
                    .putBoolean("telemetry_battery_enabled", true)
                    .apply()
            }
            rideTrackingActive = true
            isRideTrackingRunning = true
        } else if (intent == null && prefs.getBoolean("tracking_active", false)) {
            // Recreated via START_STICKY while ride was active
            rideTrackingActive = true
            isRideTrackingRunning = true
        }

        NotificationChannels.ensureAllChannels(this)
        val started = startForegroundSafely(withLocation = hasLocationPermission())
        if (!started) {
            isRunning = false
            isRideTrackingRunning = false
            stopSelf()
            return START_NOT_STICKY
        }

        acquireWakeLock()
        isRunning = true
        startBatteryMonitoring()
        BatteryTelemetryHelper.reportIfNeeded(this, force = false)
        startRideWatcher()

        // Stream live GPS both while online standby and (faster) during active rides
        val shouldForceRestart = hasLocationPermission() && (!locationBoundWithFgsLoc || !fgsBoundWithLocation)
        startLocationUpdates(highFrequency = rideTrackingActive, forceRestart = shouldForceRestart)
        scheduleNextDozeHeartbeat()
        return START_STICKY
    }

    private fun startForegroundWithLocationCheck(): Boolean {
        val withLoc = hasLocationPermission()
        startForegroundSafely(withLocation = withLoc)
        return withLoc
    }

    private fun hasLocationPermission(): Boolean {
        val fine = ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
        val coarse = ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED
        return fine || coarse
    }

    private fun startForegroundSafely(withLocation: Boolean): Boolean {
        val launchIntent = (packageManager.getLaunchIntentForPackage(packageName)
            ?: Intent(this, MainActivity::class.java)).apply {
            this.flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
        }
        val pendingOpen = PendingIntent.getActivity(
            this,
            402,
            launchIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val contentText = if (rideTrackingActive) {
            "Rastreamento ao vivo ativo durante a entrega (GPS em 2º plano)."
        } else {
            "Escutando novas corridas com som e voz em segundo plano."
        }

        val notif = NotificationCompat.Builder(this, NotificationChannels.CHANNEL_STANDBY)
            .setSmallIcon(android.R.drawable.ic_lock_idle_alarm)
            .setContentTitle(
                if (rideTrackingActive) "Super Express Motoboy — Em Entrega" else "Super Express Motoboy — Online"
            )
            .setContentText(contentText)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setOngoing(true)
            .setSilent(true)
            .setContentIntent(pendingOpen)
            .build()

        val desiredType = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            if (withLocation && Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK or ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION
            } else if (withLocation) {
                ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK or ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION
            } else {
                ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
            }
        } else {
            0
        }

        return try {
            ServiceCompat.startForeground(this, NOTIFICATION_ID, notif, desiredType)
            fgsBoundWithLocation = withLocation
            true
        } catch (_: Exception) {
            fgsBoundWithLocation = false
            // Fallback to mediaPlayback only if Android restricts location FGS type when started from background
            try {
                val fallbackType = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
                } else {
                    0
                }
                ServiceCompat.startForeground(this, NOTIFICATION_ID, notif, fallbackType)
                true
            } catch (_: Exception) {
                false
            }
        }
    }

    private fun computeFixAgeMs(loc: Location, nowWallMs: Long): Long {
        return try {
            val elapsedMs = (SystemClock.elapsedRealtimeNanos() - loc.elapsedRealtimeNanos) / 1_000_000L
            if (elapsedMs >= 0L) {
                elapsedMs
            } else if (loc.time > 0L) {
                (nowWallMs - loc.time).coerceAtLeast(0L)
            } else {
                0L
            }
        } catch (_: Exception) {
            if (loc.time > 0L) (nowWallMs - loc.time).coerceAtLeast(0L) else 0L
        }
    }

    private fun startLocationUpdates(highFrequency: Boolean, forceRestart: Boolean = false) {
        if (!hasLocationPermission()) {
            locationBoundWithFgsLoc = false
            return
        }
        if (!forceRestart && locationListener != null && locationModeIsRide == highFrequency) return
        if (locationListener != null) {
            stopLocationUpdates()
        }

        val lm = (getSystemService(Context.LOCATION_SERVICE) as? LocationManager) ?: return
        locationManager = lm
        locationModeIsRide = highFrequency
        locationBoundWithFgsLoc = fgsBoundWithLocation

        val listener = object : LocationListener {
            override fun onLocationChanged(location: Location) {
                handleNewLocation(location, fromHeartbeat = false)
            }

            @Deprecated("Deprecated in Java")
            override fun onStatusChanged(provider: String?, status: Int, extras: Bundle?) {}
            override fun onProviderEnabled(provider: String) {}
            override fun onProviderDisabled(provider: String) {}
        }
        locationListener = listener

        val gpsMinTimeMs = if (highFrequency) 3000L else 4000L
        val netMinTimeMs = if (highFrequency) 4000L else 5000L

        // Always use minDistance = 0f so stationary or slow-moving couriers still receive periodic GPS updates
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            try {
                if (lm.isProviderEnabled(LocationManager.FUSED_PROVIDER)) {
                    lm.requestLocationUpdates(
                        LocationManager.FUSED_PROVIDER,
                        gpsMinTimeMs,
                        0f,
                        listener,
                        Looper.getMainLooper()
                    )
                }
            } catch (_: SecurityException) {
            } catch (_: Exception) {
            }
        }

        try {
            if (lm.isProviderEnabled(LocationManager.GPS_PROVIDER)) {
                lm.requestLocationUpdates(
                    LocationManager.GPS_PROVIDER,
                    gpsMinTimeMs,
                    0f,
                    listener,
                    Looper.getMainLooper()
                )
            }
        } catch (_: SecurityException) {
        } catch (_: Exception) {
        }

        try {
            if (lm.isProviderEnabled(LocationManager.NETWORK_PROVIDER)) {
                lm.requestLocationUpdates(
                    LocationManager.NETWORK_PROVIDER,
                    netMinTimeMs,
                    0f,
                    listener,
                    Looper.getMainLooper()
                )
            }
        } catch (_: SecurityException) {
        } catch (_: Exception) {
        }

        try {
            if (lm.isProviderEnabled(LocationManager.PASSIVE_PROVIDER)) {
                lm.requestLocationUpdates(
                    LocationManager.PASSIVE_PROVIDER,
                    gpsMinTimeMs,
                    0f,
                    listener,
                    Looper.getMainLooper()
                )
            }
        } catch (_: SecurityException) {
        } catch (_: Exception) {
        }

        // Request an active hardware fix immediately and accept cached fix only if <= 180s old
        triggerActiveFreshFix(true)
        emitBestLastKnown(180_000L)

        // Check every 8s and wake the GPS/Fused/Network provider for a genuine coordinate if callbacks pause
        locationHeartbeatRunnable?.let { batteryHandler.removeCallbacks(it) }
        val locHeartbeat = object : Runnable {
            override fun run() {
                if (!isRunning && !rideTrackingActive) return
                val silenceMs = System.currentTimeMillis() - lastSentAtMs
                if (silenceMs >= 7_000L) {
                    triggerActiveFreshFix(silenceMs >= 15_000L)
                    emitBestLastKnown(180_000L)
                }
                batteryHandler.postDelayed(this, 8_000L)
            }
        }
        locationHeartbeatRunnable = locHeartbeat
        batteryHandler.postDelayed(locHeartbeat, 8_000L)
    }

    private fun requestFixFromProvider(provider: String) {
        val lm = locationManager ?: (getSystemService(Context.LOCATION_SERVICE) as? LocationManager) ?: return
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                lm.getCurrentLocation(
                    provider,
                    null,
                    ContextCompat.getMainExecutor(this)
                ) { freshLoc ->
                    if (freshLoc != null) {
                        handleNewLocation(freshLoc, fromHeartbeat = false)
                    }
                }
            } else {
                @Suppress("DEPRECATION")
                lm.requestSingleUpdate(
                    provider,
                    object : LocationListener {
                        override fun onLocationChanged(location: Location) {
                            handleNewLocation(location, fromHeartbeat = false)
                        }
                        @Deprecated("Deprecated in Java")
                        override fun onStatusChanged(provider: String?, status: Int, extras: Bundle?) {}
                        override fun onProviderEnabled(provider: String) {}
                        override fun onProviderDisabled(provider: String) {}
                    },
                    Looper.getMainLooper()
                )
            }
        } catch (_: SecurityException) {
        } catch (_: Exception) {
        }
    }

    private fun triggerActiveFreshFix(includeNetworkFallback: Boolean) {
        if (!hasLocationPermission()) return
        val lm = locationManager ?: (getSystemService(Context.LOCATION_SERVICE) as? LocationManager) ?: return
        val primaryProvider = when {
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
                lm.isProviderEnabled(LocationManager.FUSED_PROVIDER) -> LocationManager.FUSED_PROVIDER
            lm.isProviderEnabled(LocationManager.GPS_PROVIDER) -> LocationManager.GPS_PROVIDER
            lm.isProviderEnabled(LocationManager.NETWORK_PROVIDER) -> LocationManager.NETWORK_PROVIDER
            else -> null
        }
        if (primaryProvider != null) {
            requestFixFromProvider(primaryProvider)
        }
        if (
            includeNetworkFallback &&
            primaryProvider != LocationManager.NETWORK_PROVIDER &&
            lm.isProviderEnabled(LocationManager.NETWORK_PROVIDER)
        ) {
            requestFixFromProvider(LocationManager.NETWORK_PROVIDER)
        }
    }

    private fun emitBestLastKnown(maxAgeMs: Long) {
        if (!hasLocationPermission()) return
        val lm = locationManager ?: (getSystemService(Context.LOCATION_SERVICE) as? LocationManager) ?: return
        try {
            val fusedLoc = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                runCatching { lm.getLastKnownLocation(LocationManager.FUSED_PROVIDER) }.getOrNull()
            } else {
                null
            }
            val nowMs = System.currentTimeMillis()
            val candidates = listOfNotNull(
                fusedLoc,
                runCatching { lm.getLastKnownLocation(LocationManager.GPS_PROVIDER) }.getOrNull(),
                runCatching { lm.getLastKnownLocation(LocationManager.NETWORK_PROVIDER) }.getOrNull(),
                runCatching { lm.getLastKnownLocation(LocationManager.PASSIVE_PROVIDER) }.getOrNull()
            ).filter {
                val age = computeFixAgeMs(it, nowMs)
                age >= 0L && age <= maxAgeMs
            }
            val best = candidates.minByOrNull {
                computeFixAgeMs(it, nowMs) + (if (it.hasAccuracy() && it.accuracy > 80f) 20_000L else 0L)
            }
            if (best != null) {
                handleNewLocation(best, fromHeartbeat = true)
            }
        } catch (_: SecurityException) {
        } catch (_: Exception) {
        }
    }

    private fun dozeHeartbeatPendingIntent(): PendingIntent {
        val intent = Intent(this, CourierStandbyService::class.java).apply {
            action = ACTION_DOZE_HEARTBEAT
        }
        val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            PendingIntent.getForegroundService(this, DOZE_ALARM_REQ_CODE, intent, flags)
        } else {
            PendingIntent.getService(this, DOZE_ALARM_REQ_CODE, intent, flags)
        }
    }

    private fun scheduleNextDozeHeartbeat() {
        if (!isRunning && !rideTrackingActive) return
        val am = getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return
        val intervalMs = if (rideTrackingActive) 45_000L else 60_000L
        val triggerAtElapsed = SystemClock.elapsedRealtime() + intervalMs
        val pi = dozeHeartbeatPendingIntent()
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                if (am.canScheduleExactAlarms()) {
                    am.setExactAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, triggerAtElapsed, pi)
                } else {
                    am.setAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, triggerAtElapsed, pi)
                }
            } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                am.setExactAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, triggerAtElapsed, pi)
            } else {
                am.setExact(AlarmManager.ELAPSED_REALTIME_WAKEUP, triggerAtElapsed, pi)
            }
        } catch (_: SecurityException) {
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                    am.setAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, triggerAtElapsed, pi)
                } else {
                    am.set(AlarmManager.ELAPSED_REALTIME_WAKEUP, triggerAtElapsed, pi)
                }
            } catch (_: Exception) {
            }
        } catch (_: Exception) {
        }
    }

    private fun cancelDozeHeartbeat() {
        try {
            val am = getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return
            am.cancel(dozeHeartbeatPendingIntent())
        } catch (_: Exception) {
        }
    }

    private fun stopLocationUpdates() {
        locationHeartbeatRunnable?.let { batteryHandler.removeCallbacks(it) }
        locationHeartbeatRunnable = null
        try {
            locationListener?.let { listener ->
                locationManager?.removeUpdates(listener)
            }
        } catch (_: Exception) {
        }
        locationListener = null
        locationBoundWithFgsLoc = false
    }

    private fun handleNewLocation(loc: Location, fromHeartbeat: Boolean = false) {
        if (!isRunning && !rideTrackingActive) return
        val lat = loc.latitude
        val lng = loc.longitude
        if (!lat.isFinite() || !lng.isFinite() || (lat == 0.0 && lng == 0.0)) return

        val now = System.currentTimeMillis()
        val elapsed = now - lastSentAtMs
        val fixAgeMs = computeFixAgeMs(loc, now)
        val maxFixAgeMs = if (fromHeartbeat) 180_000L else 120_000L
        if (fixAgeMs > maxFixAgeMs) {
            return
        }

        val minIntervalMs = if (rideTrackingActive) 3000L else 3500L
        val minMovedMeters = if (rideTrackingActive) 3.0 else 4.0
        val heartbeatMs = if (rideTrackingActive) 6000L else 9000L

        // Only deduplicate identical loc.time on rapid heartbeat ticks; allow stationary keep-alives after heartbeatMs
        if (fromHeartbeat && loc.time > 0L && loc.time <= lastHardwareFixTimeMs && elapsed < 12_000L) {
            return
        }

        val providerName = loc.provider ?: ""
        val isCoarseProvider =
            providerName == LocationManager.NETWORK_PROVIDER ||
            providerName == LocationManager.PASSIVE_PROVIDER
        val accuracyM = if (loc.hasAccuracy() && loc.accuracy > 0f) loc.accuracy else 999f

        // Never let coarse Network/Passive cell-tower fixes overwrite or throttle fresh GPS/Fused fixes
        if (isCoarseProvider && accuracyM > 80f && (now - lastGoodGpsAtMs) < 25_000L) {
            return
        }

        val muchBetterAccuracy = accuracyM <= 35f && lastSentAccuracyM > 60f

        if (!lastSentLat.isNaN() && !lastSentLng.isNaN() && !muchBetterAccuracy) {
            val movedMeters = haversineMeters(lastSentLat, lastSentLng, lat, lng)
            if (elapsed < minIntervalMs || (movedMeters < minMovedMeters && elapsed < heartbeatMs)) {
                return
            }
        }

        if (!isCoarseProvider && accuracyM <= 45f) {
            lastGoodGpsAtMs = now
        }
        val fixTimeMs = if (loc.time > 0L) loc.time else now
        if (loc.time > lastHardwareFixTimeMs) {
            lastHardwareFixTimeMs = loc.time
        }
        lastSentLat = lat
        lastSentLng = lng
        lastSentAtMs = now
        lastSentAccuracyM = accuracyM

        val hasBearing = loc.hasBearing()
        val bearingVal = if (hasBearing) loc.bearing.toDouble() else null
        val hasSpeed = loc.hasSpeed()
        val speedVal = if (hasSpeed) loc.speed.toDouble() else null

        // Forward immediately to WebView so WebSocket can stream instantaneously when app is open
        SuperExpressAudioPlugin.emitNativeLocation(lat, lng, bearingVal, speedVal, fixTimeMs, fixAgeMs)

        // When app is active in foreground, keep an 8s HTTP safety check alongside WebSocket; in background send every 3-5s
        if (SuperExpressAudioPlugin.isActivityResumed && (now - lastHttpSentAtMs) < 8_000L) {
            return
        }

        val prefs = getSharedPreferences("se_native_prefs", Context.MODE_PRIVATE)
        val apiBase = (prefs.getString("tracking_api_base", null) ?: "").trimEnd('/')
        val authToken = prefs.getString("tracking_auth_token", null) ?: ""
        if (apiBase.isEmpty() || authToken.isEmpty()) return
        lastHttpSentAtMs = now

        networkExecutor.execute {
            try {
                val url = URL("$apiBase/api/courier/location")
                val conn = (url.openConnection() as HttpURLConnection).apply {
                    requestMethod = "POST"
                    connectTimeout = 4500
                    readTimeout = 4500
                    doOutput = true
                    setRequestProperty("Content-Type", "application/json")
                    setRequestProperty("Authorization", "Bearer $authToken")
                }
                val battPct = BatteryTelemetryHelper.readBatteryInfo(this)?.level
                val body = JSONObject().apply {
                    put("lat", lat)
                    put("lng", lng)
                    put("fix_at_ms", fixTimeMs)
                    put("fix_age_ms", fixAgeMs)
                    if (bearingVal != null && bearingVal.isFinite()) {
                        put("heading", bearingVal)
                    }
                    if (speedVal != null && speedVal.isFinite()) {
                        put("speed", speedVal)
                    }
                    if (battPct != null) {
                        put("battery_level", battPct)
                    }
                }.toString()
                OutputStreamWriter(conn.outputStream, Charsets.UTF_8).use { writer ->
                    writer.write(body)
                    writer.flush()
                }
                conn.responseCode
                conn.disconnect()
            } catch (_: Exception) {
                // ignore transient network errors
            }
        }
    }

    private fun haversineMeters(lat1: Double, lon1: Double, lat2: Double, lon2: Double): Double {
        val r = 6371000.0
        val dLat = Math.toRadians(lat2 - lat1)
        val dLon = Math.toRadians(lon2 - lon1)
        val a = sin(dLat / 2) * sin(dLat / 2) +
            cos(Math.toRadians(lat1)) * cos(Math.toRadians(lat2)) *
            sin(dLon / 2) * sin(dLon / 2)
        return r * 2.0 * atan2(sqrt(a), sqrt(1.0 - a))
    }

    private fun acquireWakeLock() {
        val pm = getSystemService(Context.POWER_SERVICE) as? PowerManager
        if (pm != null && wakeLock?.isHeld != true) {
            wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "SuperExpress:StandbyWakeLock").apply {
                setReferenceCounted(false)
                acquire(6 * 60 * 60 * 1000L)
            }
        }
        try {
            val wm = applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager
            if (wm != null && wifiLock?.isHeld != true) {
                val mode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    WifiManager.WIFI_MODE_FULL_LOW_LATENCY
                } else {
                    @Suppress("DEPRECATION")
                    WifiManager.WIFI_MODE_FULL_HIGH_PERF
                }
                wifiLock = wm.createWifiLock(mode, "SuperExpress:StandbyWifiLock").apply {
                    setReferenceCounted(false)
                    acquire()
                }
            }
        } catch (_: Exception) {
        }
    }

    private fun releaseWakeLock() {
        try {
            if (wifiLock?.isHeld == true) {
                wifiLock?.release()
            }
        } catch (_: Exception) {
        }
        wifiLock = null
        try {
            if (wakeLock?.isHeld == true) {
                wakeLock?.release()
            }
        } catch (_: Exception) {
        }
        wakeLock = null
    }

    private fun startBatteryMonitoring() {
        if (batteryReceiver == null) {
            val receiver = object : BroadcastReceiver() {
                override fun onReceive(ctx: Context?, intent: Intent?) {
                    BatteryTelemetryHelper.reportIfNeeded(this@CourierStandbyService, force = false)
                }
            }
            batteryReceiver = receiver
            try {
                ContextCompat.registerReceiver(
                    this,
                    receiver,
                    IntentFilter(Intent.ACTION_BATTERY_CHANGED),
                    ContextCompat.RECEIVER_NOT_EXPORTED
                )
            } catch (_: Exception) {
            }
        }
        if (batteryHeartbeatRunnable == null) {
            val runnable = object : Runnable {
                override fun run() {
                    if (!isRunning) return
                    BatteryTelemetryHelper.reportIfNeeded(this@CourierStandbyService, force = false)
                    batteryHandler.postDelayed(this, 45_000L)
                }
            }
            batteryHeartbeatRunnable = runnable
            batteryHandler.postDelayed(runnable, 45_000L)
        }
    }

    private fun stopBatteryMonitoring() {
        batteryHeartbeatRunnable?.let { batteryHandler.removeCallbacks(it) }
        batteryHeartbeatRunnable = null
        batteryReceiver?.let { r ->
            try {
                unregisterReceiver(r)
            } catch (_: Exception) {
            }
        }
        batteryReceiver = null
    }

    private fun startRideWatcher() {
        startStandbyWatchdog()
        if (rideWatcherRunning.get() && rideWatcherThread?.isAlive == true) return
        rideWatcherRunning.set(true)
        val t = Thread({
            runRideWatcherLoop()
        }, "SuperExpress-NativeRideWatcher").apply {
            isDaemon = true
        }
        rideWatcherThread = t
        t.start()
    }

    private fun startStandbyWatchdog() {
        if (standbyWatchdogRunnable != null) return
        val watchdog = object : Runnable {
            override fun run() {
                if (!isRunning && !rideTrackingActive) return
                if (!SuperExpressAudioPlugin.isActivityResumed && !sseConnected) {
                    networkExecutor.execute {
                        try {
                            val prefs = getSharedPreferences("se_native_prefs", Context.MODE_PRIVATE)
                            val apiBase = (prefs.getString("tracking_api_base", null) ?: "").trimEnd('/')
                            val authToken = (prefs.getString("tracking_auth_token", null) ?: "").trim()
                            val userRole = prefs.getString("user_role", "courier") ?: "courier"
                            val courierOnline = prefs.getBoolean("courier_online", true)
                            if (apiBase.isNotEmpty() && authToken.isNotEmpty() && userRole == "courier" && courierOnline) {
                                checkWaitingOrdersSnapshot(apiBase, authToken, initialSync = false)
                            }
                        } catch (_: Exception) {
                        }
                    }
                }
                batteryHandler.postDelayed(this, 20_000L)
            }
        }
        standbyWatchdogRunnable = watchdog
        batteryHandler.postDelayed(watchdog, 20_000L)
    }

    private fun stopStandbyWatchdog() {
        standbyWatchdogRunnable?.let { batteryHandler.removeCallbacks(it) }
        standbyWatchdogRunnable = null
    }

    private fun stopRideWatcher() {
        stopStandbyWatchdog()
        rideWatcherRunning.set(false)
        sseConnected = false
        try {
            activeSseConn?.disconnect()
        } catch (_: Exception) {
        }
        activeSseConn = null
        try {
            rideWatcherThread?.interrupt()
        } catch (_: Exception) {
        }
        rideWatcherThread = null
    }

    private fun runRideWatcherLoop() {
        var backoffMs = 3000L
        while (rideWatcherRunning.get() && (isRunning || rideTrackingActive)) {
            val prefs = getSharedPreferences("se_native_prefs", Context.MODE_PRIVATE)
            val apiBase = (prefs.getString("tracking_api_base", null) ?: "").trimEnd('/')
            val authToken = (prefs.getString("tracking_auth_token", null) ?: "").trim()
            val userRole = prefs.getString("user_role", "courier") ?: "courier"
            val courierOnline = prefs.getBoolean("courier_online", true)

            if (apiBase.isEmpty() || authToken.isEmpty() || userRole != "courier" || (!courierOnline && !rideTrackingActive)) {
                sseConnected = false
                try {
                    Thread.sleep(3000L)
                } catch (_: InterruptedException) {
                    break
                }
                continue
            }

            var conn: HttpURLConnection? = null
            try {
                val encodedTok = URLEncoder.encode(authToken, "UTF-8")
                val url = URL("$apiBase/api/events?token=$encodedTok")
                conn = (url.openConnection() as HttpURLConnection).apply {
                    requestMethod = "GET"
                    connectTimeout = 10_000
                    readTimeout = 22_000
                    useCaches = false
                    setRequestProperty("Accept", "text/event-stream")
                    setRequestProperty("Cache-Control", "no-cache")
                    setRequestProperty("Authorization", "Bearer $authToken")
                }
                activeSseConn = conn
                val status = conn.responseCode
                if (status == 401 || status == 403) {
                    conn.disconnect()
                    activeSseConn = null
                    sseConnected = false
                    try {
                        Thread.sleep(15_000L)
                    } catch (_: InterruptedException) {
                        break
                    }
                    continue
                }
                if (status !in 200..299) {
                    throw RuntimeException("SSE HTTP $status")
                }

                sseConnected = true
                backoffMs = 3000L
                checkWaitingOrdersSnapshot(apiBase, authToken, initialSync = true)
                var lastSnapshotAtMs = System.currentTimeMillis()

                BufferedReader(InputStreamReader(conn.inputStream, Charsets.UTF_8)).use { reader ->
                    var currentEvent = ""
                    val dataBuilder = StringBuilder()
                    while (rideWatcherRunning.get() && (isRunning || rideTrackingActive)) {
                        val line = reader.readLine() ?: break
                        if (line.isEmpty()) {
                            if (dataBuilder.isNotEmpty()) {
                                handleSseEvent(
                                    eventName = currentEvent.ifEmpty { "message" },
                                    rawData = dataBuilder.toString()
                                )
                                dataBuilder.setLength(0)
                            }
                            currentEvent = ""
                        } else if (line.startsWith("event:")) {
                            currentEvent = line.substring(6).trim()
                        } else if (line.startsWith("data:")) {
                            if (dataBuilder.isNotEmpty()) dataBuilder.append('\n')
                            dataBuilder.append(line.substring(5).trim())
                        }
                        val now = System.currentTimeMillis()
                        if (!SuperExpressAudioPlugin.isActivityResumed && now - lastSnapshotAtMs >= 25_000L) {
                            lastSnapshotAtMs = now
                            checkWaitingOrdersSnapshot(apiBase, authToken, initialSync = false)
                        }
                    }
                }
            } catch (_: InterruptedException) {
                break
            } catch (_: Exception) {
                // Fall back to waiting orders poll while reconnecting
                if (!SuperExpressAudioPlugin.isActivityResumed) {
                    checkWaitingOrdersSnapshot(apiBase, authToken, initialSync = false)
                }
            } finally {
                sseConnected = false
                try {
                    conn?.disconnect()
                } catch (_: Exception) {
                }
                if (activeSseConn === conn) {
                    activeSseConn = null
                }
            }

            if (!rideWatcherRunning.get() || (!isRunning && !rideTrackingActive)) break
            try {
                Thread.sleep(backoffMs)
            } catch (_: InterruptedException) {
                break
            }
            backoffMs = (backoffMs * 2L).coerceAtMost(10_000L)
        }
        sseConnected = false
    }

    private fun jsonArrayContainsId(arr: JSONArray?, targetId: Long): Boolean {
        if (arr == null || targetId <= 0L) return false
        for (i in 0 until arr.length()) {
            if (arr.optLong(i, -1L) == targetId) return true
        }
        return false
    }

    private fun formatCurrencyBr(amount: Double): String {
        val safe = if (amount.isFinite()) amount else 0.0
        return String.format(Locale("pt", "BR"), "R$ %.2f", safe)
    }

    private fun handleSseEvent(eventName: String, rawData: String) {
        val payload = runCatching { JSONObject(rawData) }.getOrNull() ?: return
        val prefs = getSharedPreferences("se_native_prefs", Context.MODE_PRIVATE)

        if (eventName == "connected") {
            val uid = payload.optLong("userId", 0L)
            if (uid > 0L) {
                prefs.edit().putLong("self_user_id", uid).apply()
            }
            return
        }

        val selfUserId = prefs.getLong("self_user_id", 0L)

        if (eventName == "force_logout") {
            stopStandbyInternal()
            return
        }

        if (eventName == "courier_status") {
            val uObj = payload.optJSONObject("user") ?: return
            if (selfUserId <= 0L || uObj.optLong("id", 0L) == selfUserId) {
                val nowOnline = uObj.optInt("is_online", 0) == 1
                prefs.edit().putBoolean("courier_online", nowOnline).apply()
                if (!nowOnline && !rideTrackingActive) {
                    RideAlertForegroundService.stopAlert(this)
                }
            }
            return
        }

        if (eventName == "order_deleted") {
            val deletedId = payload.optLong("orderId", 0L)
            if (deletedId > 0L) {
                val deletedIdStr = deletedId.toString()
                RideAlertForegroundService.markOrderStopped(deletedIdStr)
                if (RideAlertForegroundService.activeOrderId == deletedIdStr) {
                    RideAlertForegroundService.stopAlert(this, deletedIdStr)
                }
            }
            return
        }

        val order = payload.optJSONObject("order") ?: return
        val orderId = order.optLong("id", 0L)
        if (orderId <= 0L) return
        val orderIdStr = orderId.toString()
        val status = order.optString("status", "")
        val assignedCourierId = if (order.isNull("courier_id")) 0L else order.optLong("courier_id", 0L)
        val isRejected = jsonArrayContainsId(order.optJSONArray("rejected_by_couriers"), selfUserId)
        val isExcluded = jsonArrayContainsId(order.optJSONArray("excluded_courier_ids"), selfUserId)

        if (eventName == "order_updated") {
            val invalidForCourier =
                status != "waiting" ||
                    (assignedCourierId > 0L && selfUserId > 0L && assignedCourierId != selfUserId) ||
                    isRejected ||
                    isExcluded
            if (invalidForCourier) {
                RideAlertForegroundService.markOrderStopped(orderIdStr)
                if (RideAlertForegroundService.activeOrderId == orderIdStr) {
                    RideAlertForegroundService.stopAlert(this, orderIdStr)
                }
            }
            return
        }

        val isRideEvent = eventName == "order_created" ||
            eventName == "order_assigned" ||
            eventName == "scheduled_opened" ||
            eventName == "order_scheduled" ||
            eventName == "scheduled_reminder" ||
            eventName == "order_alert_repeat"
        if (!isRideEvent) return

        val courierOnline = prefs.getBoolean("courier_online", true)
        val userRole = prefs.getString("user_role", "courier") ?: "courier"
        if (userRole != "courier" || !courierOnline) return
        if (!prefs.getBoolean("sound_enabled", true)) return
        if (isRejected || isExcluded) return

        if (eventName == "order_assigned") {
            val targetCourierId = payload.optLong("targetCourierId", assignedCourierId)
            if (selfUserId > 0L && targetCourierId != selfUserId && assignedCourierId != selfUserId) return
            if (status != "waiting") return
        } else if (eventName == "order_created" || eventName == "scheduled_opened" || eventName == "order_alert_repeat") {
            if (status != "waiting") return
            if (assignedCourierId > 0L && selfUserId > 0L && assignedCourierId != selfUserId) return
        } else {
            // order_scheduled / scheduled_reminder
            if (assignedCourierId > 0L && selfUserId > 0L && assignedCourierId != selfUserId) return
        }

        val reactivated = payload.optBoolean("reactivated", false)
        if (!reactivated && RideAlertForegroundService.wasOrderRecentlyStopped(orderIdStr)) {
            return
        }

        val isRepeat = eventName == "order_alert_repeat" && !reactivated
        val now = System.currentTimeMillis()
        val prevAlertAt = alertedOrderTimesMs[orderIdStr] ?: 0L
        if (isRepeat) {
            if (RideAlertForegroundService.isAlertRunning && RideAlertForegroundService.activeOrderId == orderIdStr) {
                return
            }
            if (now - prevAlertAt < 18_000L) {
                return
            }
        } else if (now - prevAlertAt < 10_000L && RideAlertForegroundService.isAlertRunning) {
            return
        }

        val isFull = order.optInt("is_full", 0) == 1
        val isScheduled = order.optInt("is_scheduled", 0) == 1
        val isSiren = isFull || isScheduled || eventName == "order_scheduled" ||
            eventName == "scheduled_opened" || eventName == "scheduled_reminder"
        val destino = order.optString("delivery_neighborhood", "").ifBlank { "Curitiba" }
        val coleta = order.optString("pickup_neighborhood", "").ifBlank { "Curitiba" }
        val orderCode = order.optString("order_code", "#$orderId")
        val valor = formatCurrencyBr(order.optDouble("total_amount", 0.0))

        val title = when {
            isFull && isScheduled -> "🚨 SIRENE FULL AGENDADA — Super Express!"
            isFull -> "🚨 SIRENE CORRIDA FULL — Super Express!"
            isScheduled || eventName == "order_scheduled" || eventName == "scheduled_reminder" ->
                "🚨 SIRENE CORRIDA AGENDADA — Super Express!"
            else -> "🔔 Nova Corrida — Super Express"
        }
        val body = "${if (isFull) "[FULL] " else ""}Destino: $destino · Valor: $valor · Coleta: $coleta ($orderCode)"

        markOrderAlerted(orderIdStr)
        RideAlertForegroundService.startAlert(
            context = this,
            title = title,
            body = body,
            isSiren = isSiren,
            orderId = orderIdStr,
            bypassStoppedGuard = reactivated
        )
    }

    private fun checkWaitingOrdersSnapshot(apiBase: String, authToken: String, initialSync: Boolean) {
        val prefs = getSharedPreferences("se_native_prefs", Context.MODE_PRIVATE)
        if (prefs.getString("user_role", "courier") != "courier") return
        if (!prefs.getBoolean("courier_online", true)) return

        var conn: HttpURLConnection? = null
        try {
            val url = URL("$apiBase/api/orders")
            conn = (url.openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                connectTimeout = 5000
                readTimeout = 6000
                useCaches = false
                setRequestProperty("Authorization", "Bearer $authToken")
                setRequestProperty("Accept", "application/json")
            }
            if (conn.responseCode !in 200..299) return
            val raw = conn.inputStream.bufferedReader(Charsets.UTF_8).use { it.readText() }
            val json = JSONObject(raw)
            val arr = json.optJSONArray("orders") ?: return
            val selfUserId = prefs.getLong("self_user_id", 0L)
            val soundEnabled = prefs.getBoolean("sound_enabled", true)
            val now = System.currentTimeMillis()
            val waitingIds = HashSet<String>()

            for (i in 0 until arr.length()) {
                val order = arr.optJSONObject(i) ?: continue
                val oid = order.optLong("id", 0L)
                if (oid <= 0L) continue
                val oidStr = oid.toString()
                val status = order.optString("status", "")
                val isScheduled = order.optInt("is_scheduled", 0) == 1
                val scheduleOpened = order.optInt("schedule_opened", 0) == 1
                if (status != "waiting") continue
                if (isScheduled && !scheduleOpened) continue
                if (jsonArrayContainsId(order.optJSONArray("rejected_by_couriers"), selfUserId)) continue
                if (jsonArrayContainsId(order.optJSONArray("excluded_courier_ids"), selfUserId)) continue

                waitingIds.add(oidStr)

                if (!soundEnabled) continue
                if (RideAlertForegroundService.wasOrderRecentlyStopped(oidStr)) continue
                // Only fire snapshot alert when WebView is paused/screen off (or missed initial sync)
                if (SuperExpressAudioPlugin.isActivityResumed && !initialSync) continue
                val prevAt = alertedOrderTimesMs[oidStr] ?: 0L
                if (now - prevAt < 45_000L) continue
                if (RideAlertForegroundService.isAlertRunning && RideAlertForegroundService.activeOrderId == oidStr) {
                    continue
                }

                val isFull = order.optInt("is_full", 0) == 1
                val isSiren = isFull || isScheduled
                val destino = order.optString("delivery_neighborhood", "").ifBlank { "Curitiba" }
                val coleta = order.optString("pickup_neighborhood", "").ifBlank { "Curitiba" }
                val orderCode = order.optString("order_code", "#$oid")
                val valor = formatCurrencyBr(order.optDouble("total_amount", 0.0))
                val title = when {
                    isFull -> "🚨 SIRENE CORRIDA FULL — Super Express!"
                    isScheduled -> "🚨 SIRENE CORRIDA AGENDADA — Super Express!"
                    else -> "🔔 Nova Corrida — Super Express"
                }
                val body = "${if (isFull) "[FULL] " else ""}Destino: $destino · Valor: $valor · Coleta: $coleta ($orderCode)"

                markOrderAlerted(oidStr)
                RideAlertForegroundService.startAlert(
                    context = this,
                    title = title,
                    body = body,
                    isSiren = isSiren,
                    orderId = oidStr
                )
            }

            val currentAlertId = RideAlertForegroundService.activeOrderId
            if (RideAlertForegroundService.isAlertRunning &&
                !currentAlertId.isNullOrEmpty() &&
                !waitingIds.contains(currentAlertId)
            ) {
                RideAlertForegroundService.stopAlert(this, currentAlertId)
            }
        } catch (_: Exception) {
        } finally {
            try {
                conn?.disconnect()
            } catch (_: Exception) {
            }
        }
    }

    private fun stopStandbyInternal() {
        isRunning = false
        isRideTrackingRunning = false
        rideTrackingActive = false
        getSharedPreferences("se_native_prefs", Context.MODE_PRIVATE).edit()
            .putBoolean("courier_online", false)
            .putBoolean("tracking_active", false)
            .apply()
        cancelDozeHeartbeat()
        stopRideWatcher()
        stopBatteryMonitoring()
        stopLocationUpdates()
        releaseWakeLock()
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    override fun onDestroy() {
        isRunning = false
        isRideTrackingRunning = false
        rideTrackingActive = false
        cancelDozeHeartbeat()
        stopRideWatcher()
        stopBatteryMonitoring()
        stopLocationUpdates()
        releaseWakeLock()
        networkExecutor.shutdownNow()
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null
}
