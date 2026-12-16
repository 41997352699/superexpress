package com.superexpress.motoboy

import android.app.KeyguardManager
import android.app.Notification
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.MediaPlayer
import android.media.RingtoneManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.os.VibrationAttributes
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.provider.Settings
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import java.io.File
import java.util.Locale
import java.util.concurrent.ConcurrentHashMap

class RideAlertForegroundService : Service(), TextToSpeech.OnInitListener {

    private var wakeLock: PowerManager.WakeLock? = null
    private var screenWakeLock: PowerManager.WakeLock? = null
    private var mediaPlayer: MediaPlayer? = null
    private var tts: TextToSpeech? = null
    private var ttsReady: Boolean = false
    private var pendingVoiceLine: String? = null
    private var pendingUsage: Int = AudioAttributes.USAGE_ALARM
    private var pendingStream: Int = AudioManager.STREAM_ALARM
    private var pendingVolume: Float = 1.0f
    private var pendingVoiceCallback: (() -> Unit)? = null
    private var activeUtteranceId: String? = null
    private var audioFocusRequest: AudioFocusRequest? = null
    private var audioManager: AudioManager? = null

    private val handler = Handler(Looper.getMainLooper())
    private var delayStartRunnable: Runnable? = null
    private var repeatRunnable: Runnable? = null
    private var voiceFallbackRunnable: Runnable? = null
    private var speechFinishFallbackRunnable: Runnable? = null
    private var stopTrailingRunnable: Runnable? = null
    private var remainingCycles = 0

    data class StreamTarget(val usage: Int, val contentType: Int, val streamType: Int)

    companion object {
        const val ACTION_START_ALERT = "com.superexpress.motoboy.action.START_RIDE_ALERT"
        const val ACTION_STOP_ALERT = "com.superexpress.motoboy.action.STOP_RIDE_ALERT"
        const val NOTIFICATION_ID = 41001
        const val FALLBACK_NOTIFICATION_ID = 41099
        const val CUSTOM_ALERT_FILENAME = "alert_custom.audio"

        private val recentlyStoppedOrderTimesMs = ConcurrentHashMap<String, Long>()

        @Volatile
        var isAlertRunning: Boolean = false
        @Volatile
        var activeOrderId: String? = null
        @Volatile
        var activeIsSiren: Boolean = false
        @Volatile
        var lastTriggeredAtMs: Long = 0L
        @Volatile
        var lastAlertSource: String = "none"
        @Volatile
        var lastTtsStatus: String = "uninitialized"
        @Volatile
        var lastAlertError: String? = null

        fun markOrderStopped(orderId: String?) {
            val clean = (orderId ?: "").trim()
            if (clean.isEmpty()) return
            val now = System.currentTimeMillis()
            recentlyStoppedOrderTimesMs[clean] = now
            if (recentlyStoppedOrderTimesMs.size > 150) {
                val cutoff = now - 120_000L
                val iter = recentlyStoppedOrderTimesMs.entries.iterator()
                while (iter.hasNext()) {
                    if (iter.next().value < cutoff) iter.remove()
                }
            }
        }

        fun clearOrderStopped(orderId: String?) {
            val clean = (orderId ?: "").trim()
            if (clean.isNotEmpty()) {
                recentlyStoppedOrderTimesMs.remove(clean)
            }
        }

        fun wasOrderRecentlyStopped(orderId: String?, withinMs: Long = 30_000L): Boolean {
            val clean = (orderId ?: "").trim()
            if (clean.isEmpty()) return false
            val stoppedAt = recentlyStoppedOrderTimesMs[clean] ?: return false
            val diff = System.currentTimeMillis() - stoppedAt
            return diff in 0L..withinMs
        }

        fun resolveBestStreamTarget(context: Context): StreamTarget {
            val am = context.getSystemService(Context.AUDIO_SERVICE) as? AudioManager
                ?: return StreamTarget(AudioAttributes.USAGE_ALARM, AudioAttributes.CONTENT_TYPE_SONIFICATION, AudioManager.STREAM_ALARM)

            val alarmVol = am.getStreamVolume(AudioManager.STREAM_ALARM)
            val alarmMax = am.getStreamMaxVolume(AudioManager.STREAM_ALARM).coerceAtLeast(1)
            val alarmRatio = alarmVol.toFloat() / alarmMax.toFloat()

            val musicVol = am.getStreamVolume(AudioManager.STREAM_MUSIC)
            val musicMax = am.getStreamMaxVolume(AudioManager.STREAM_MUSIC).coerceAtLeast(1)
            val musicRatio = musicVol.toFloat() / musicMax.toFloat()

            val ringVol = am.getStreamVolume(AudioManager.STREAM_RING)
            val ringMax = am.getStreamMaxVolume(AudioManager.STREAM_RING).coerceAtLeast(1)
            val ringRatio = ringVol.toFloat() / ringMax.toFloat()

            return when {
                alarmRatio >= 0.25f ->
                    StreamTarget(AudioAttributes.USAGE_ALARM, AudioAttributes.CONTENT_TYPE_SONIFICATION, AudioManager.STREAM_ALARM)
                musicRatio >= 0.15f ->
                    StreamTarget(AudioAttributes.USAGE_MEDIA, AudioAttributes.CONTENT_TYPE_MUSIC, AudioManager.STREAM_MUSIC)
                am.ringerMode == AudioManager.RINGER_MODE_NORMAL && ringRatio >= 0.20f ->
                    StreamTarget(AudioAttributes.USAGE_NOTIFICATION_RINGTONE, AudioAttributes.CONTENT_TYPE_SONIFICATION, AudioManager.STREAM_RING)
                else ->
                    StreamTarget(AudioAttributes.USAGE_ALARM, AudioAttributes.CONTENT_TYPE_SONIFICATION, AudioManager.STREAM_ALARM)
            }
        }

        fun startAlert(
            context: Context,
            title: String,
            body: String,
            isSiren: Boolean,
            orderId: String = "",
            volumeOverride: Float? = null,
            alertTypeOverride: String? = null,
            vibrationOverride: Boolean? = null,
            maxRepeatsOverride: Int? = null,
            repeatIntervalOverride: Int? = null,
            delaySeconds: Int = 0,
            bypassStoppedGuard: Boolean = false
        ) {
            val cleanOrderId = orderId.trim()
            val cleanDelay = delaySeconds.coerceIn(0, 30)

            if (bypassStoppedGuard && cleanOrderId.isNotEmpty()) {
                clearOrderStopped(cleanOrderId)
            } else if (cleanDelay == 0 && cleanOrderId.isNotEmpty() && wasOrderRecentlyStopped(cleanOrderId)) {
                return
            }

            if (
                cleanDelay == 0 &&
                isAlertRunning &&
                cleanOrderId.isNotEmpty() &&
                cleanOrderId == activeOrderId &&
                (!isSiren || activeIsSiren)
            ) {
                return
            }

            NotificationChannels.ensureAllChannels(context)
            lastTriggeredAtMs = System.currentTimeMillis()
            lastAlertError = null

            val intent = Intent(context, RideAlertForegroundService::class.java).apply {
                action = ACTION_START_ALERT
                putExtra("title", title)
                putExtra("body", body)
                putExtra("isSiren", isSiren)
                putExtra("orderId", cleanOrderId)
                putExtra("delaySeconds", cleanDelay)
                putExtra("bypassStoppedGuard", bypassStoppedGuard)
                if (volumeOverride != null) putExtra("volume", volumeOverride)
                if (alertTypeOverride != null) putExtra("alertType", alertTypeOverride)
                if (vibrationOverride != null) putExtra("vibrationEnabled", vibrationOverride)
                if (maxRepeatsOverride != null) putExtra("maxRepeats", maxRepeatsOverride)
                if (repeatIntervalOverride != null) putExtra("repeatIntervalSec", repeatIntervalOverride)
            }

            try {
                ContextCompat.startForegroundService(context, intent)
            } catch (e: Exception) {
                lastAlertError = "fgs_start_blocked:${e.javaClass.simpleName}:${e.message}"
                lastAlertSource = "fgs_blocked_channel_fallback"
                postChannelSoundFallbackNotification(
                    context = context,
                    title = title,
                    body = body,
                    isSiren = isSiren,
                    vibrationEnabled = vibrationOverride ?: true,
                    orderId = cleanOrderId
                )
            }
        }

        fun stopAlert(context: Context, orderId: String? = null) {
            val resolvedOrderId = (orderId ?: activeOrderId)?.trim()
            if (!resolvedOrderId.isNullOrEmpty()) {
                markOrderStopped(resolvedOrderId)
            }
            isAlertRunning = false
            activeOrderId = null
            activeIsSiren = false
            val intent = Intent(context, RideAlertForegroundService::class.java).apply {
                action = ACTION_STOP_ALERT
                if (!resolvedOrderId.isNullOrEmpty()) {
                    putExtra("orderId", resolvedOrderId)
                }
            }
            try {
                context.startService(intent)
            } catch (_: Exception) {
                // ignore if service not running
            }
            cancelAlertNotifications(context)
        }

        fun cancelAlertNotifications(context: Context) {
            try {
                val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
                nm?.cancel(NOTIFICATION_ID)
                nm?.cancel(FALLBACK_NOTIFICATION_ID)
            } catch (_: Exception) {
            }
        }

        fun buildLaunchIntent(context: Context, orderId: String?): Intent {
            val cleanOrderId = (orderId ?: "").trim()
            return (context.packageManager.getLaunchIntentForPackage(context.packageName)
                ?: Intent(context, MainActivity::class.java)).apply {
                flags = Intent.FLAG_ACTIVITY_NEW_TASK or
                    Intent.FLAG_ACTIVITY_CLEAR_TOP or
                    Intent.FLAG_ACTIVITY_SINGLE_TOP or
                    Intent.FLAG_ACTIVITY_REORDER_TO_FRONT
                putExtra("fromNotification", true)
                if (cleanOrderId.isNotEmpty()) {
                    action = "com.superexpress.motoboy.OPEN_RIDE_$cleanOrderId"
                    putExtra("orderId", cleanOrderId)
                }
            }
        }

        fun buildOpenRidePendingIntent(
            context: Context,
            orderId: String?,
            reqCodeBase: Int
        ): PendingIntent? {
            val cleanOrderId = (orderId ?: "").trim()
            val openIntent = buildLaunchIntent(context, cleanOrderId)
            val reqCode = if (cleanOrderId.isNotEmpty()) reqCodeBase + cleanOrderId.hashCode() else reqCodeBase
            return PendingIntent.getActivity(
                context,
                reqCode,
                openIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
        }

        fun launchRideScreenIfAllowed(context: Context, orderId: String? = null) {
            if (SuperExpressAudioPlugin.isActivityResumed) return
            val hasOverlayExemption = Build.VERSION.SDK_INT < Build.VERSION_CODES.Q ||
                Settings.canDrawOverlays(context)
            if (!hasOverlayExemption) return
            try {
                context.startActivity(buildLaunchIntent(context, orderId))
            } catch (_: Exception) {
                // Ignore if Android background activity start is restricted on this OEM
            }
        }

        private fun postChannelSoundFallbackNotification(
            context: Context,
            title: String,
            body: String,
            isSiren: Boolean,
            vibrationEnabled: Boolean,
            orderId: String? = null
        ) {
            try {
                NotificationChannels.ensureAllChannels(context)
                val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
                val channelId = if (isSiren) NotificationChannels.CHANNEL_RIDES_SIREN else NotificationChannels.CHANNEL_RIDES_URGENT
                val targetOrderId = orderId ?: activeOrderId
                val openPending = buildOpenRidePendingIntent(context, targetOrderId, 509)
                val canFsi = OemBatteryHelper.canUseFullScreenIntent(context)
                val builder = NotificationCompat.Builder(context, channelId)
                    .setSmallIcon(android.R.drawable.ic_dialog_info)
                    .setContentTitle(title)
                    .setContentText(body)
                    .setStyle(NotificationCompat.BigTextStyle().bigText(body))
                    .setPriority(NotificationCompat.PRIORITY_MAX)
                    .setCategory(NotificationCompat.CATEGORY_ALARM)
                    .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                    .setSilent(false)
                    .setAutoCancel(true)
                    .apply {
                        if (openPending != null) {
                            setContentIntent(openPending)
                            if (canFsi) {
                                setFullScreenIntent(openPending, true)
                            }
                        }
                    }
                nm.notify(FALLBACK_NOTIFICATION_ID, builder.build())
                wakeScreenBriefly(context, 20_000L)
                launchRideScreenIfAllowed(context, targetOrderId)

                if (vibrationEnabled) {
                    triggerStaticVibration(context, isSiren)
                }
                playStaticFallbackRingtone(context, isSiren)
            } catch (_: Exception) {
                // ignore fallback error
            }
        }

        private fun playStaticFallbackRingtone(context: Context, isSiren: Boolean) {
            try {
                val resId = if (isSiren) R.raw.ride_siren else R.raw.ride_alert
                val uri = Uri.parse("android.resource://${context.packageName}/$resId")
                val target = resolveBestStreamTarget(context)
                val attrs = AudioAttributes.Builder()
                    .setUsage(target.usage)
                    .setContentType(target.contentType)
                    .build()
                val mp = MediaPlayer().apply {
                    setAudioAttributes(attrs)
                    setDataSource(context, uri)
                    setVolume(1.0f, 1.0f)
                    setOnCompletionListener { player ->
                        runCatching { player.release() }
                    }
                    setOnErrorListener { player, _, _ ->
                        runCatching { player.release() }
                        true
                    }
                    prepare()
                    start()
                }
                Handler(Looper.getMainLooper()).postDelayed({
                    runCatching {
                        if (mp.isPlaying) mp.stop()
                        mp.release()
                    }
                }, 8000L)
            } catch (_: Exception) {
            }
        }

        @Suppress("DEPRECATION")
        fun wakeScreenBriefly(context: Context, durationMs: Long = 15_000L) {
            try {
                val pm = context.getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return
                val km = context.getSystemService(Context.KEYGUARD_SERVICE) as? KeyguardManager
                if (!pm.isInteractive || km?.isKeyguardLocked == true) {
                    val wl = pm.newWakeLock(
                        PowerManager.SCREEN_BRIGHT_WAKE_LOCK or
                            PowerManager.ACQUIRE_CAUSES_WAKEUP or
                            PowerManager.ON_AFTER_RELEASE,
                        "SuperExpress:StaticScreenWake"
                    )
                    wl.setReferenceCounted(false)
                    wl.acquire(durationMs.coerceIn(5000L, 20_000L))
                }
            } catch (_: Exception) {
            }
        }

        private fun triggerStaticVibration(context: Context, isSiren: Boolean) {
            val pattern = if (isSiren) {
                longArrayOf(0, 550, 120, 550, 120, 750)
            } else {
                longArrayOf(0, 650, 180, 650, 180, 850)
            }
            try {
                val vibrator = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    (context.getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as? VibratorManager)?.defaultVibrator
                } else {
                    @Suppress("DEPRECATION")
                    context.getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
                } ?: return

                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    val vibAttrs = VibrationAttributes.Builder()
                        .setUsage(VibrationAttributes.USAGE_ALARM)
                        .build()
                    vibrator.vibrate(VibrationEffect.createWaveform(pattern, -1), vibAttrs)
                } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    val alarmAttrs = AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_ALARM)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                        .build()
                    @Suppress("DEPRECATION")
                    vibrator.vibrate(VibrationEffect.createWaveform(pattern, -1), alarmAttrs)
                } else {
                    @Suppress("DEPRECATION")
                    vibrator.vibrate(pattern, -1)
                }
            } catch (_: Exception) {
            }
        }
    }

    override fun onCreate() {
        super.onCreate()
        NotificationChannels.ensureAllChannels(this)
        audioManager = getSystemService(Context.AUDIO_SERVICE) as? AudioManager
        tts = TextToSpeech(this, this).apply {
            setOnUtteranceProgressListener(object : UtteranceProgressListener() {
                override fun onStart(utteranceId: String?) {}
                override fun onDone(utteranceId: String?) {
                    if (utteranceId == null || utteranceId == activeUtteranceId) {
                        handler.post { completePendingSpeech() }
                    }
                }

                @Deprecated("Deprecated in Java")
                override fun onError(utteranceId: String?) {
                    if (utteranceId == null || utteranceId == activeUtteranceId) {
                        handler.post { completePendingSpeech() }
                    }
                }

                override fun onError(utteranceId: String?, errorCode: Int) {
                    lastTtsStatus = "utterance_error_$errorCode"
                    if (utteranceId == null || utteranceId == activeUtteranceId) {
                        handler.post { completePendingSpeech() }
                    }
                }
            })
        }
    }

    override fun onInit(status: Int) {
        if (status == TextToSpeech.SUCCESS) {
            val engine = tts
            var langResult = engine?.setLanguage(Locale("pt", "BR")) ?: TextToSpeech.LANG_NOT_SUPPORTED
            lastTtsStatus = "ready_pt_br"
            if (langResult == TextToSpeech.LANG_MISSING_DATA || langResult == TextToSpeech.LANG_NOT_SUPPORTED) {
                langResult = engine?.setLanguage(Locale("pt", "PT")) ?: TextToSpeech.LANG_NOT_SUPPORTED
                lastTtsStatus = "ready_pt_pt"
            }
            if (langResult == TextToSpeech.LANG_MISSING_DATA || langResult == TextToSpeech.LANG_NOT_SUPPORTED) {
                langResult = engine?.setLanguage(Locale("pt")) ?: TextToSpeech.LANG_NOT_SUPPORTED
                lastTtsStatus = "ready_pt"
            }
            if (langResult == TextToSpeech.LANG_MISSING_DATA || langResult == TextToSpeech.LANG_NOT_SUPPORTED) {
                engine?.setLanguage(Locale.getDefault())
                lastTtsStatus = "ready_default_locale"
            }

            ttsReady = true
            pendingVoiceLine?.let { line ->
                val cb = pendingVoiceCallback
                val usage = pendingUsage
                val stream = pendingStream
                val vol = pendingVolume
                pendingVoiceLine = null
                pendingVoiceCallback = null
                speakLine(line, usage, stream, vol, cb)
            }
        } else {
            ttsReady = false
            lastTtsStatus = "init_failed_$status"
            pendingVoiceLine = null
            val cb = pendingVoiceCallback
            pendingVoiceCallback = null
            cb?.invoke()
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP_ALERT) {
            val stopId = intent.getStringExtra("orderId")
            stopAlertInternal(stopId)
            return START_NOT_STICKY
        }

        val prefs = getSharedPreferences("se_native_prefs", MODE_PRIVATE)
        val title = intent?.getStringExtra("title") ?: "Nova Corrida — Super Express"
        val body = intent?.getStringExtra("body") ?: "Toque para visualizar a corrida."
        val isSiren = intent?.getBooleanExtra("isSiren", false) ?: false
        val incomingOrderId = (intent?.getStringExtra("orderId") ?: "").trim()
        val delaySeconds = (intent?.getIntExtra("delaySeconds", 0) ?: 0).coerceIn(0, 30)
        val bypassStoppedGuard = intent?.getBooleanExtra("bypassStoppedGuard", false) ?: false

        if (bypassStoppedGuard && incomingOrderId.isNotEmpty()) {
            clearOrderStopped(incomingOrderId)
        } else if (delaySeconds == 0 && incomingOrderId.isNotEmpty() && wasOrderRecentlyStopped(incomingOrderId)) {
            cancelAlertNotifications(this)
            stopSelf()
            return START_NOT_STICKY
        }

        val volume = if (intent?.hasExtra("volume") == true) {
            intent.getFloatExtra("volume", prefs.getFloat("alert_volume", 1.0f))
        } else {
            prefs.getFloat("alert_volume", 1.0f)
        }.coerceIn(0f, 1f)

        val alertType = intent?.getStringExtra("alertType")
            ?: prefs.getString("alert_type", "standard")
            ?: "standard"

        val vibrationEnabled = if (intent?.hasExtra("vibrationEnabled") == true) {
            intent.getBooleanExtra("vibrationEnabled", prefs.getBoolean("vibration_enabled", true))
        } else {
            prefs.getBoolean("vibration_enabled", true)
        }

        val maxRepeats = (if (intent?.hasExtra("maxRepeats") == true) {
            intent.getIntExtra("maxRepeats", prefs.getInt("max_repeats", 8))
        } else {
            prefs.getInt("max_repeats", 8)
        }).coerceIn(1, 30)

        val repeatIntervalSec = (if (intent?.hasExtra("repeatIntervalSec") == true) {
            intent.getIntExtra("repeatIntervalSec", prefs.getInt("repeat_interval_sec", 6))
        } else {
            prefs.getInt("repeat_interval_sec", 6)
        }).coerceIn(4, 20)

        isAlertRunning = true
        activeOrderId = incomingOrderId.ifEmpty { null }
        activeIsSiren = isSiren
        lastTriggeredAtMs = System.currentTimeMillis()
        clearScheduledRepeats()
        acquireWakeLock()
        if (delaySeconds == 0) {
            acquireScreenWakeLock()
        }

        val fgsType = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
        } else {
            0
        }

        if (delaySeconds > 0) {
            val waitingNotif = buildDelayCountdownNotification(title, delaySeconds)
            try {
                ServiceCompat.startForeground(this, NOTIFICATION_ID, waitingNotif, fgsType)
            } catch (e: Exception) {
                lastAlertError = "fgs_delay_blocked:${e.javaClass.simpleName}:${e.message}"
                lastAlertSource = "fgs_blocked_channel_fallback"
                postChannelSoundFallbackNotification(
                    context = this,
                    title = title,
                    body = body,
                    isSiren = isSiren,
                    vibrationEnabled = vibrationEnabled,
                    orderId = incomingOrderId
                )
                stopSelf()
                return START_NOT_STICKY
            }
            lastAlertSource = "delayed_countdown_${delaySeconds}s"

            val r = Runnable {
                delayStartRunnable = null
                activateUrgentAlertNow(
                    title = title,
                    body = body,
                    isSiren = isSiren,
                    volume = volume,
                    alertType = alertType,
                    vibrationEnabled = vibrationEnabled,
                    maxRepeats = maxRepeats,
                    repeatIntervalSec = repeatIntervalSec,
                    fgsType = fgsType
                )
            }
            delayStartRunnable = r
            handler.postDelayed(r, delaySeconds * 1000L)
            return START_NOT_STICKY
        }

        activateUrgentAlertNow(
            title = title,
            body = body,
            isSiren = isSiren,
            volume = volume,
            alertType = alertType,
            vibrationEnabled = vibrationEnabled,
            maxRepeats = maxRepeats,
            repeatIntervalSec = repeatIntervalSec,
            fgsType = fgsType
        )
        return START_NOT_STICKY
    }

    private fun activateUrgentAlertNow(
        title: String,
        body: String,
        isSiren: Boolean,
        volume: Float,
        alertType: String,
        vibrationEnabled: Boolean,
        maxRepeats: Int,
        repeatIntervalSec: Int,
        fgsType: Int
    ) {
        val streamTarget = resolveBestStreamTarget(this)
        requestTransientDuckFocus(streamTarget)
        ContinuousAudioService.setAlertDucking(true)
        acquireScreenWakeLock()

        val isMutedOrVibrationOnly = alertType == "vibration_only" || volume <= 0.01f

        // Post an immediate high-importance Heads-up + lock-screen notification on CHANNEL_RIDES_FGS_HIGH
        // (channel sound = null so MediaPlayer + TTS execute directly on Cycle 1 without echo or silent OEM suppression)
        val notification = buildLockScreenNotification(
            title = title,
            body = body,
            channelId = NotificationChannels.CHANNEL_RIDES_FGS_HIGH,
            silent = isMutedOrVibrationOnly,
            onlyAlertOnce = false
        )
        try {
            ServiceCompat.startForeground(this, NOTIFICATION_ID, notification, fgsType)
        } catch (e: Exception) {
            lastAlertError = "fgs_activate_blocked:${e.javaClass.simpleName}:${e.message}"
            lastAlertSource = "fgs_blocked_channel_fallback"
            postChannelSoundFallbackNotification(
                context = this,
                title = title,
                body = body,
                isSiren = isSiren,
                vibrationEnabled = vibrationEnabled
            )
            // Continue attempting direct MediaPlayer + TTS while WakeLock / FCM window is active
        }

        launchRideScreenIfAllowed(this, activeOrderId)

        var cycleNumber = 0
        remainingCycles = maxRepeats
        val runCycle = object : Runnable {
            override fun run() {
                if (remainingCycles <= 0) {
                    stopAlertInternal()
                    return
                }
                cycleNumber += 1
                remainingCycles -= 1
                triggerSingleCycle(
                    title = title,
                    body = body,
                    isSiren = isSiren,
                    volume = volume,
                    alertType = alertType,
                    vibrationEnabled = vibrationEnabled,
                    streamTarget = streamTarget,
                    voiceText = "Super Express! Nova corrida!",
                    onCycleFinished = {
                        if (remainingCycles > 0) {
                            val delayMs = (repeatIntervalSec * 1000L).coerceAtLeast(3200L)
                            repeatRunnable = this
                            handler.postDelayed(this, delayMs)
                        } else {
                            val finishTask = Runnable { stopAlertInternal() }
                            stopTrailingRunnable = finishTask
                            handler.postDelayed(finishTask, 1000L)
                        }
                    }
                )
            }
        }
        repeatRunnable = runCycle
        handler.post(runCycle)
    }

    private fun triggerSingleCycle(
        title: String,
        body: String,
        isSiren: Boolean,
        volume: Float,
        alertType: String,
        vibrationEnabled: Boolean,
        streamTarget: StreamTarget,
        voiceText: String,
        onCycleFinished: () -> Unit
    ) {
        if (vibrationEnabled || alertType == "vibration_only") {
            triggerVibration(isSiren)
        }

        if (alertType == "vibration_only" || volume <= 0.01f) {
            lastAlertSource = "vibration_or_muted"
            onCycleFinished()
            return
        }

        val playSirenSound = isSiren || alertType == "siren_all"
        val customAlertFile = File(filesDir, CUSTOM_ALERT_FILENAME)
        val useCustomFile =
            !playSirenSound &&
                alertType != "chime" &&
                customAlertFile.exists() &&
                customAlertFile.length() > 128L
        val includeVoice = alertType != "tone_only"

        val chimeDefaultUri = if (alertType == "chime" && !playSirenSound) {
            RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION)
                ?: Uri.parse("android.resource://$packageName/${R.raw.ride_alert}")
        } else {
            null
        }

        val primaryUri = when {
            useCustomFile -> Uri.fromFile(customAlertFile)
            playSirenSound -> Uri.parse("android.resource://$packageName/${R.raw.ride_siren}")
            chimeDefaultUri != null -> chimeDefaultUri
            else -> Uri.parse("android.resource://$packageName/${R.raw.ride_alert}")
        }
        lastAlertSource = when {
            useCustomFile -> "custom_file"
            playSirenSound -> "raw_siren"
            chimeDefaultUri != null -> "chime_default"
            else -> "raw_alert"
        }
        val fallbackResId = if (playSirenSound) R.raw.ride_siren else R.raw.ride_alert

        playSoundAndThenSpeak(
            title = title,
            body = body,
            isSiren = isSiren,
            primaryUri = primaryUri,
            fallbackResId = fallbackResId,
            volume = volume,
            streamTarget = streamTarget,
            voiceText = if (includeVoice) voiceText else null,
            onCycleFinished = onCycleFinished
        )
    }

    private fun playSoundAndThenSpeak(
        title: String,
        body: String,
        isSiren: Boolean,
        primaryUri: Uri,
        fallbackResId: Int,
        volume: Float,
        streamTarget: StreamTarget,
        voiceText: String?,
        onCycleFinished: () -> Unit
    ) {
        cancelVoiceFallback()
        var soundDone = false
        val handleSoundCompleted = {
            if (!soundDone) {
                soundDone = true
                cancelVoiceFallback()
                if (!voiceText.isNullOrBlank()) {
                    speakLine(
                        line = voiceText,
                        usage = streamTarget.usage,
                        stream = streamTarget.streamType,
                        volume = volume,
                        onDone = onCycleFinished
                    )
                } else {
                    onCycleFinished()
                }
            }
        }

        val startedPrimary = startMediaPlayerUri(
            uri = primaryUri,
            volume = volume,
            streamTarget = streamTarget,
            onPreparedDurationMs = { durationMs ->
                val maxWaitMs = if (durationMs > 0) durationMs.coerceIn(700L, 12000L) + 250L else 3200L
                scheduleVoiceFallback(maxWaitMs, handleSoundCompleted)
            },
            onCompleted = handleSoundCompleted
        )

        if (!startedPrimary) {
            val fallbackUri = Uri.parse("android.resource://$packageName/$fallbackResId")
            val startedFallback = if (primaryUri != fallbackUri) {
                lastAlertSource = if (isSiren) "raw_siren_fallback" else "raw_alert_fallback"
                startMediaPlayerUri(
                    uri = fallbackUri,
                    volume = volume,
                    streamTarget = streamTarget,
                    onPreparedDurationMs = { durationMs ->
                        val maxWaitMs = if (durationMs > 0) durationMs.coerceIn(700L, 6000L) + 250L else 3000L
                        scheduleVoiceFallback(maxWaitMs, handleSoundCompleted)
                    },
                    onCompleted = handleSoundCompleted
                )
            } else {
                false
            }
            if (!startedFallback) {
                lastAlertError = "mediaplayer_failed_using_channel_sound"
                lastAlertSource = "channel_sound_fallback"
                val nm = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
                nm?.notify(
                    FALLBACK_NOTIFICATION_ID,
                    buildLockScreenNotification(
                        title = title,
                        body = body,
                        channelId = if (isSiren) NotificationChannels.CHANNEL_RIDES_SIREN else NotificationChannels.CHANNEL_RIDES_URGENT,
                        silent = false,
                        onlyAlertOnce = false
                    )
                )
                handleSoundCompleted()
            }
        }
    }

    private fun startMediaPlayerUri(
        uri: Uri,
        volume: Float,
        streamTarget: StreamTarget,
        onPreparedDurationMs: (Long) -> Unit,
        onCompleted: () -> Unit
    ): Boolean {
        return try {
            mediaPlayer?.release()
            mediaPlayer = null
            val attrs = AudioAttributes.Builder()
                .setUsage(streamTarget.usage)
                .setContentType(streamTarget.contentType)
                .build()

            val mp = MediaPlayer().apply {
                setAudioAttributes(attrs)
                setDataSource(this@RideAlertForegroundService, uri)
                setVolume(volume, volume)
                setOnCompletionListener { player ->
                    try {
                        player.release()
                    } catch (_: Exception) {
                    }
                    if (mediaPlayer === player) mediaPlayer = null
                    onCompleted()
                }
                setOnErrorListener { player, what, extra ->
                    lastAlertError = "mp_error_${what}_$extra"
                    try {
                        player.release()
                    } catch (_: Exception) {
                    }
                    if (mediaPlayer === player) mediaPlayer = null
                    onCompleted()
                    true
                }
                prepare()
                val durMs = duration.toLong()
                onPreparedDurationMs(durMs)
                start()
            }
            mediaPlayer = mp
            true
        } catch (e: Exception) {
            lastAlertError = "mp_exception:${e.message}"
            false
        }
    }

    private fun scheduleVoiceFallback(delayMs: Long, action: () -> Unit) {
        cancelVoiceFallback()
        val r = Runnable { action() }
        voiceFallbackRunnable = r
        handler.postDelayed(r, delayMs)
    }

    private fun cancelVoiceFallback() {
        voiceFallbackRunnable?.let { handler.removeCallbacks(it) }
        voiceFallbackRunnable = null
    }

    private fun completePendingSpeech() {
        speechFinishFallbackRunnable?.let { handler.removeCallbacks(it) }
        speechFinishFallbackRunnable = null
        activeUtteranceId = null
        val cb = pendingVoiceCallback
        pendingVoiceCallback = null
        cb?.invoke()
    }

    private fun speakLine(
        line: String,
        usage: Int,
        stream: Int,
        volume: Float,
        onDone: (() -> Unit)? = null
    ) {
        speechFinishFallbackRunnable?.let { handler.removeCallbacks(it) }
        speechFinishFallbackRunnable = null
        val safeSpeechVol = volume.coerceIn(0.15f, 1.0f)

        if (!ttsReady) {
            pendingVoiceLine = line
            pendingUsage = usage
            pendingStream = stream
            pendingVolume = safeSpeechVol
            pendingVoiceCallback = onDone
            val waitFallback = Runnable {
                pendingVoiceLine = null
                completePendingSpeech()
            }
            speechFinishFallbackRunnable = waitFallback
            handler.postDelayed(waitFallback, 4000L)
            return
        }

        try {
            val uttId = "se_ride_voice_${System.currentTimeMillis()}"
            activeUtteranceId = uttId
            pendingVoiceCallback = onDone

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                tts?.setAudioAttributes(
                    AudioAttributes.Builder()
                        .setUsage(usage)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                        .build()
                )
            }
            val params = Bundle().apply {
                putInt(TextToSpeech.Engine.KEY_PARAM_STREAM, stream)
                putFloat(TextToSpeech.Engine.KEY_PARAM_VOLUME, safeSpeechVol)
            }

            val safetyRunnable = Runnable { completePendingSpeech() }
            speechFinishFallbackRunnable = safetyRunnable
            handler.postDelayed(safetyRunnable, 4200L)

            val res = tts?.speak(line, TextToSpeech.QUEUE_FLUSH, params, uttId) ?: TextToSpeech.ERROR
            if (res == TextToSpeech.ERROR) {
                lastTtsStatus = "speak_error"
                completePendingSpeech()
            }
        } catch (e: Exception) {
            lastTtsStatus = "speak_exception:${e.message}"
            completePendingSpeech()
        }
    }

    private fun triggerVibration(isSiren: Boolean) {
        triggerStaticVibration(this, isSiren)
    }

    private fun buildDelayCountdownNotification(title: String, delaySeconds: Int): Notification {
        val channelId = NotificationChannels.CHANNEL_STANDBY
        val openIntent = packageManager.getLaunchIntentForPackage(packageName)?.apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
        }
        val openPending = openIntent?.let {
            PendingIntent.getActivity(
                this,
                503,
                it,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
        }
        val stopIntent = Intent(this, RideAlertForegroundService::class.java).apply {
            action = ACTION_STOP_ALERT
        }
        val stopPending = PendingIntent.getService(
            this,
            504,
            stopIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        return NotificationCompat.Builder(this, channelId)
            .setSmallIcon(android.R.drawable.ic_lock_idle_alarm)
            .setContentTitle("⏳ Teste agendado (${delaySeconds}s) — $title")
            .setContentText("Minimize ou bloqueie/apague a tela agora para testar o alerta nativo.")
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setSilent(true)
            .setOngoing(true)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .apply {
                if (openPending != null) setContentIntent(openPending)
            }
            .addAction(android.R.drawable.ic_lock_silent_mode, "Cancelar", stopPending)
            .build()
    }

    private fun buildLockScreenNotification(
        title: String,
        body: String,
        channelId: String,
        silent: Boolean,
        onlyAlertOnce: Boolean = false
    ): Notification {
        val openPending = buildOpenRidePendingIntent(this, activeOrderId, 501)
        val canFsi = OemBatteryHelper.canUseFullScreenIntent(this)

        val stopIntent = Intent(this, RideAlertForegroundService::class.java).apply {
            action = ACTION_STOP_ALERT
            if (!activeOrderId.isNullOrEmpty()) {
                putExtra("orderId", activeOrderId)
            }
        }
        val stopPending = PendingIntent.getService(
            this,
            502,
            stopIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        return NotificationCompat.Builder(this, channelId)
            .setSmallIcon(android.R.drawable.ic_dialog_info)
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(body))
            .setPriority(NotificationCompat.PRIORITY_MAX)
            .setCategory(NotificationCompat.CATEGORY_ALARM)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setSilent(silent)
            .setOnlyAlertOnce(onlyAlertOnce)
            .setOngoing(true)
            .setAutoCancel(false)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .apply {
                if (openPending != null) {
                    setContentIntent(openPending)
                    if (canFsi) {
                        setFullScreenIntent(openPending, true)
                    }
                    addAction(android.R.drawable.ic_menu_view, "Ver Corrida", openPending)
                }
            }
            .addAction(android.R.drawable.ic_lock_silent_mode, "Silenciar", stopPending)
            .build()
    }

    private fun acquireWakeLock() {
        val pm = getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return
        if (wakeLock?.isHeld == true) return
        wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "SuperExpress:RideAlertWakeLock").apply {
            setReferenceCounted(false)
            acquire(5 * 60 * 1000L)
        }
    }

    @Suppress("DEPRECATION")
    private fun acquireScreenWakeLock() {
        try {
            val pm = getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return
            val km = getSystemService(Context.KEYGUARD_SERVICE) as? KeyguardManager
            if (!pm.isInteractive || km?.isKeyguardLocked == true) {
                try {
                    if (screenWakeLock?.isHeld == true) {
                        screenWakeLock?.release()
                    }
                } catch (_: Exception) {
                }
                screenWakeLock = pm.newWakeLock(
                    PowerManager.SCREEN_BRIGHT_WAKE_LOCK or
                        PowerManager.ACQUIRE_CAUSES_WAKEUP or
                        PowerManager.ON_AFTER_RELEASE,
                    "SuperExpress:RideScreenWakeLock"
                ).apply {
                    setReferenceCounted(false)
                    acquire(15_000L)
                }
            }
        } catch (_: Exception) {
        }
    }

    private fun releaseWakeLock() {
        try {
            if (screenWakeLock?.isHeld == true) {
                screenWakeLock?.release()
            }
        } catch (_: Exception) {
        }
        screenWakeLock = null
        try {
            if (wakeLock?.isHeld == true) {
                wakeLock?.release()
            }
        } catch (_: Exception) {
        }
        wakeLock = null
    }

    private fun requestTransientDuckFocus(streamTarget: StreamTarget) {
        val am = audioManager ?: return
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val req = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
                .setAudioAttributes(
                    AudioAttributes.Builder()
                        .setUsage(streamTarget.usage)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                        .build()
                )
                .build()
            audioFocusRequest = req
            am.requestAudioFocus(req)
        } else {
            @Suppress("DEPRECATION")
            am.requestAudioFocus(
                null,
                streamTarget.streamType,
                AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK
            )
        }
    }

    private fun abandonAudioFocus() {
        val am = audioManager ?: return
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            audioFocusRequest?.let { am.abandonAudioFocusRequest(it) }
            audioFocusRequest = null
        } else {
            @Suppress("DEPRECATION")
            am.abandonAudioFocus(null)
        }
    }

    private fun clearScheduledRepeats() {
        delayStartRunnable?.let { handler.removeCallbacks(it) }
        delayStartRunnable = null
        cancelVoiceFallback()
        speechFinishFallbackRunnable?.let { handler.removeCallbacks(it) }
        speechFinishFallbackRunnable = null
        repeatRunnable?.let { handler.removeCallbacks(it) }
        repeatRunnable = null
        stopTrailingRunnable?.let { handler.removeCallbacks(it) }
        stopTrailingRunnable = null
    }

    private fun stopAlertInternal(explicitOrderId: String? = null) {
        val targetId = (explicitOrderId ?: activeOrderId)?.trim()
        if (!targetId.isNullOrEmpty()) {
            markOrderStopped(targetId)
        }
        isAlertRunning = false
        activeOrderId = null
        activeIsSiren = false
        pendingVoiceLine = null
        pendingVoiceCallback = null
        activeUtteranceId = null
        clearScheduledRepeats()
        remainingCycles = 0
        try {
            mediaPlayer?.stop()
            mediaPlayer?.release()
        } catch (_: Exception) {
        }
        mediaPlayer = null
        try {
            tts?.stop()
        } catch (_: Exception) {
        }
        ContinuousAudioService.setAlertDucking(false)
        abandonAudioFocus()
        releaseWakeLock()
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        cancelAlertNotifications(this)
        stopSelf()
    }

    override fun onDestroy() {
        isAlertRunning = false
        activeOrderId = null
        activeIsSiren = false
        pendingVoiceLine = null
        pendingVoiceCallback = null
        clearScheduledRepeats()
        try {
            mediaPlayer?.release()
        } catch (_: Exception) {
        }
        mediaPlayer = null
        try {
            tts?.shutdown()
        } catch (_: Exception) {
        }
        tts = null
        ContinuousAudioService.setAlertDucking(false)
        abandonAudioFocus()
        releaseWakeLock()
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null
}
