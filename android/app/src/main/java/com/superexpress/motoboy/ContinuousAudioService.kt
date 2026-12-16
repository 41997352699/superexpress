package com.superexpress.motoboy

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import androidx.annotation.OptIn
import androidx.core.content.ContextCompat
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.session.DefaultMediaNotificationProvider
import androidx.media3.session.MediaSession
import androidx.media3.session.MediaSessionService
import java.io.File

@OptIn(UnstableApi::class)
class ContinuousAudioService : MediaSessionService() {

    private var player: ExoPlayer? = null
    private var mediaSession: MediaSession? = null
    private var batteryReceiver: BroadcastReceiver? = null
    private val batteryHandler = Handler(Looper.getMainLooper())
    private var batteryHeartbeatRunnable: Runnable? = null

    companion object {
        const val ACTION_START = "com.superexpress.motoboy.action.CONTINUOUS_START"
        const val ACTION_PAUSE = "com.superexpress.motoboy.action.CONTINUOUS_PAUSE"
        const val ACTION_STOP = "com.superexpress.motoboy.action.CONTINUOUS_STOP"
        const val ACTION_SET_VOLUME = "com.superexpress.motoboy.action.CONTINUOUS_VOLUME"
        const val ACTION_SET_SOURCE = "com.superexpress.motoboy.action.CONTINUOUS_SOURCE"

        const val EXTRA_SOURCE = "sourceType"
        const val EXTRA_VOLUME = "volume"

        @Volatile
        var currentStatus: String = "stopped" // stopped | playing | paused
        @Volatile
        var currentSource: String = "ambient" // ambient | pulse | custom
        @Volatile
        var currentVolume: Float = 0.65f
        @Volatile
        var isDuckedByRideAlert: Boolean = false
        @Volatile
        var startedAtMs: Long = 0L

        private var activeInstance: ContinuousAudioService? = null

        fun setAlertDucking(ducked: Boolean) {
            isDuckedByRideAlert = ducked
            activeInstance?.applyEffectiveVolume()
        }

        fun sendCommand(
            context: android.content.Context,
            action: String,
            sourceType: String? = null,
            volume: Float? = null
        ) {
            NotificationChannels.ensureAllChannels(context)
            val intent = Intent(context, ContinuousAudioService::class.java).apply {
                this.action = action
                if (sourceType != null) putExtra(EXTRA_SOURCE, sourceType)
                if (volume != null) putExtra(EXTRA_VOLUME, volume)
            }
            if (action == ACTION_START) {
                try {
                    ContextCompat.startForegroundService(context, intent)
                } catch (_: Exception) {
                    // ignore ForegroundServiceStartNotAllowedException when invoked from background
                }
            } else {
                try {
                    context.startService(intent)
                } catch (_: Exception) {
                    // ignore if continuous service is not currently running
                }
            }
        }
    }

    override fun onCreate() {
        super.onCreate()
        NotificationChannels.ensureAllChannels(this)
        val mediaNotificationProvider = DefaultMediaNotificationProvider.Builder(this)
            .setChannelId(NotificationChannels.CHANNEL_CONTINUOUS_MEDIA)
            .setChannelName(R.string.continuous_media_channel_name)
            .build().apply {
                setSmallIcon(android.R.drawable.ic_media_play)
            }
        setMediaNotificationProvider(mediaNotificationProvider)
        activeInstance = this

        val audioAttrs = AudioAttributes.Builder()
            .setUsage(C.USAGE_MEDIA)
            .setContentType(C.AUDIO_CONTENT_TYPE_MUSIC)
            .build()

        val exo = ExoPlayer.Builder(this)
            .setAudioAttributes(audioAttrs, true)
            .setHandleAudioBecomingNoisy(true)
            .setWakeMode(C.WAKE_MODE_LOCAL)
            .build().apply {
                repeatMode = Player.REPEAT_MODE_ONE
                addListener(object : Player.Listener {
                    override fun onIsPlayingChanged(isPlaying: Boolean) {
                        currentStatus = when {
                            isPlaying -> {
                                if (startedAtMs == 0L) startedAtMs = System.currentTimeMillis()
                                "playing"
                            }
                            playbackState == Player.STATE_IDLE -> {
                                startedAtMs = 0L
                                "stopped"
                            }
                            else -> "paused"
                        }
                        SuperExpressAudioPlugin.emitContinuousState()
                    }
                })
            }

        player = exo

        val launchIntent = packageManager.getLaunchIntentForPackage(packageName)
        val sessionActivityPending = launchIntent?.let {
            PendingIntent.getActivity(
                this,
                401,
                it,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
        }

        val sessionBuilder = MediaSession.Builder(this, exo)
        if (sessionActivityPending != null) {
            sessionBuilder.setSessionActivity(sessionActivityPending)
        }
        mediaSession = sessionBuilder.build()

        val bReceiver = object : BroadcastReceiver() {
            override fun onReceive(ctx: Context?, intent: Intent?) {
                BatteryTelemetryHelper.reportIfNeeded(this@ContinuousAudioService, force = false)
            }
        }
        batteryReceiver = bReceiver
        try {
            ContextCompat.registerReceiver(
                this,
                bReceiver,
                IntentFilter(Intent.ACTION_BATTERY_CHANGED),
                ContextCompat.RECEIVER_NOT_EXPORTED
            )
        } catch (_: Exception) {
        }
        val hb = object : Runnable {
            override fun run() {
                BatteryTelemetryHelper.reportIfNeeded(this@ContinuousAudioService, force = false)
                batteryHandler.postDelayed(this, 45_000L)
            }
        }
        batteryHeartbeatRunnable = hb
        batteryHandler.postDelayed(hb, 45_000L)
    }

    override fun onGetSession(controllerInfo: MediaSession.ControllerInfo): MediaSession? {
        return mediaSession
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        super.onStartCommand(intent, flags, startId)
        val action = intent?.action ?: ACTION_START
        val reqSource = intent?.getStringExtra(EXTRA_SOURCE)
        val reqVolume = if (intent?.hasExtra(EXTRA_VOLUME) == true) {
            intent.getFloatExtra(EXTRA_VOLUME, currentVolume)
        } else {
            null
        }

        if (reqVolume != null) {
            currentVolume = reqVolume.coerceIn(0f, 1f)
            applyEffectiveVolume()
        }
        if (!reqSource.isNullOrBlank()) {
            currentSource = reqSource
        }

        when (action) {
            ACTION_START -> startOrResumePlayback(forceReloadSource = !reqSource.isNullOrBlank())
            ACTION_SET_SOURCE -> {
                if (currentStatus == "playing") {
                    startOrResumePlayback(forceReloadSource = true)
                } else {
                    loadMediaItem(currentSource)
                    SuperExpressAudioPlugin.emitContinuousState()
                }
            }
            ACTION_PAUSE -> {
                player?.pause()
                currentStatus = "paused"
                SuperExpressAudioPlugin.emitContinuousState()
            }
            ACTION_STOP -> {
                player?.stop()
                player?.clearMediaItems()
                currentStatus = "stopped"
                startedAtMs = 0L
                SuperExpressAudioPlugin.emitContinuousState()
                stopForeground(STOP_FOREGROUND_REMOVE)
                stopSelf()
            }
            ACTION_SET_VOLUME -> {
                applyEffectiveVolume()
                SuperExpressAudioPlugin.emitContinuousState()
            }
        }

        return START_STICKY
    }

    private fun startOrResumePlayback(forceReloadSource: Boolean) {
        val exo = player ?: return
        if (forceReloadSource || exo.mediaItemCount == 0) {
            loadMediaItem(currentSource)
        }
        applyEffectiveVolume()
        exo.prepare()
        exo.playWhenReady = true
        exo.play()
        if (startedAtMs == 0L) startedAtMs = System.currentTimeMillis()
        currentStatus = "playing"
        SuperExpressAudioPlugin.emitContinuousState()
    }

    private fun loadMediaItem(sourceType: String) {
        val exo = player ?: return
        val customFile = File(filesDir, "continuous_custom.audio")
        val resolvedUri: Uri
        val title: String

        if (sourceType == "custom" && customFile.exists() && customFile.length() > 100L) {
            resolvedUri = Uri.fromFile(customFile)
            val prefs = getSharedPreferences("se_native_prefs", MODE_PRIVATE)
            title = prefs.getString("custom_track_name", "Áudio Personalizado") ?: "Áudio Personalizado"
        } else if (sourceType == "pulse") {
            resolvedUri = Uri.parse("android.resource://$packageName/${R.raw.pulse_loop}")
            title = "Sinal Operacional Contínuo"
        } else {
            resolvedUri = Uri.parse("android.resource://$packageName/${R.raw.ambient_loop}")
            title = "Áudio Ambiente Contínuo"
        }

        val item = MediaItem.Builder()
            .setUri(resolvedUri)
            .setMediaMetadata(
                MediaMetadata.Builder()
                    .setTitle(title)
                    .setArtist("Super Express Motoboy · Segundo Plano")
                    .setExtras(Bundle().apply { putString("source", sourceType) })
                    .build()
            )
            .build()

        exo.setMediaItem(item)
    }

    private fun applyEffectiveVolume() {
        val target = if (isDuckedByRideAlert) minOf(currentVolume, 0.12f) else currentVolume
        player?.volume = target.coerceIn(0f, 1f)
    }

    override fun onDestroy() {
        batteryHeartbeatRunnable?.let { batteryHandler.removeCallbacks(it) }
        batteryHeartbeatRunnable = null
        batteryReceiver?.let { r ->
            try {
                unregisterReceiver(r)
            } catch (_: Exception) {
            }
        }
        batteryReceiver = null
        activeInstance = null
        currentStatus = "stopped"
        startedAtMs = 0L
        mediaSession?.run {
            player.release()
            release()
            mediaSession = null
        }
        player = null
        SuperExpressAudioPlugin.emitContinuousState()
        super.onDestroy()
    }
}
