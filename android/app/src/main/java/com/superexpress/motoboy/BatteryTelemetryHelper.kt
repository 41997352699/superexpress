package com.superexpress.motoboy

import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.BatteryManager
import org.json.JSONObject
import java.io.OutputStreamWriter
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors

object BatteryTelemetryHelper {

    private val networkExecutor = Executors.newSingleThreadExecutor()

    @Volatile
    private var lastSentPct: Int = -1

    @Volatile
    private var lastSentAtMs: Long = 0L

    data class BatteryStatus(
        val level: Int,
        val isCharging: Boolean,
    )

    fun readBatteryInfo(context: Context): BatteryStatus? {
        var level = -1
        var isCharging = false

        try {
            val statusIntent = context.registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED))
            if (statusIntent != null) {
                val rawLevel = statusIntent.getIntExtra(BatteryManager.EXTRA_LEVEL, -1)
                val scale = statusIntent.getIntExtra(BatteryManager.EXTRA_SCALE, -1)
                if (rawLevel >= 0 && scale > 0) {
                    level = ((rawLevel * 100f) / scale).toInt().coerceIn(0, 100)
                }
                val status = statusIntent.getIntExtra(BatteryManager.EXTRA_STATUS, -1)
                isCharging = status == BatteryManager.BATTERY_STATUS_CHARGING ||
                    status == BatteryManager.BATTERY_STATUS_FULL
            }
        } catch (_: Exception) {
        }

        if (level < 0) {
            try {
                val bm = context.getSystemService(Context.BATTERY_SERVICE) as? BatteryManager
                val cap = bm?.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY) ?: -1
                if (cap in 0..100) {
                    level = cap
                }
                if (bm != null && !isCharging) {
                    isCharging = bm.isCharging
                }
            } catch (_: Exception) {
            }
        }

        return if (level in 0..100) BatteryStatus(level = level, isCharging = isCharging) else null
    }

    fun saveTelemetryCredentials(
        context: Context,
        apiBase: String?,
        authToken: String?,
        enabled: Boolean,
    ) {
        val prefs = context.getSharedPreferences("se_native_prefs", Context.MODE_PRIVATE)
        val editor = prefs.edit().putBoolean("telemetry_battery_enabled", enabled)
        if (!apiBase.isNullOrBlank()) {
            editor.putString("tracking_api_base", apiBase.trim().trimEnd('/'))
        }
        if (!authToken.isNullOrBlank()) {
            editor.putString("tracking_auth_token", authToken.trim())
        } else if (!enabled) {
            editor.remove("tracking_auth_token")
        }
        editor.apply()

        if (!enabled) {
            lastSentPct = -1
            lastSentAtMs = 0L
        }
    }

    @Synchronized
    fun reportIfNeeded(context: Context, force: Boolean = false) {
        val prefs = context.getSharedPreferences("se_native_prefs", Context.MODE_PRIVATE)
        if (!prefs.getBoolean("telemetry_battery_enabled", false)) return
        val apiBase = (prefs.getString("tracking_api_base", null) ?: "").trimEnd('/')
        val authToken = prefs.getString("tracking_auth_token", null) ?: ""
        if (apiBase.isEmpty() || authToken.isEmpty()) return

        val info = readBatteryInfo(context) ?: return
        val now = System.currentTimeMillis()
        if (!force && info.level == lastSentPct && now - lastSentAtMs < 55_000L) {
            return
        }

        lastSentPct = info.level
        lastSentAtMs = now

        networkExecutor.execute {
            try {
                val url = URL("$apiBase/api/courier/telemetry")
                val conn = (url.openConnection() as HttpURLConnection).apply {
                    requestMethod = "POST"
                    connectTimeout = 4500
                    readTimeout = 4500
                    doOutput = true
                    setRequestProperty("Content-Type", "application/json")
                    setRequestProperty("Authorization", "Bearer $authToken")
                }
                val body = JSONObject().apply {
                    put("battery_level", info.level)
                }.toString()
                OutputStreamWriter(conn.outputStream, Charsets.UTF_8).use { writer ->
                    writer.write(body)
                    writer.flush()
                }
                conn.responseCode
                conn.disconnect()
            } catch (_: Exception) {
                // Allow retry on next cycle if network failed
                lastSentAtMs = 0L
            }
        }
    }
}
