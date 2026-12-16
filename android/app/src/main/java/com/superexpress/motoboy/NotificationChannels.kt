package com.superexpress.motoboy

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Context
import android.media.AudioAttributes
import android.net.Uri
import android.os.Build

object NotificationChannels {
    // Versioned urgent/siren channel IDs so Android never keeps stale cached channel sound settings
    const val CHANNEL_RIDES_URGENT = "superexpress_rides_urgent_v4"
    const val CHANNEL_RIDES_SIREN = "superexpress_rides_siren_v4"
    const val CHANNEL_RIDES_FGS_HIGH = "superexpress_rides_fgs_v4"
    const val CHANNEL_RIDES_MEDIA_ALERT = "superexpress_rides_media_v4"
    const val CHANNEL_GENERAL = "superexpress_general"
    const val CHANNEL_CONTINUOUS_MEDIA = "superexpress_continuous_media"
    const val CHANNEL_STANDBY = "superexpress_standby"

    private const val LEGACY_CHANNEL_RIDES_URGENT = "superexpress_rides_urgent"
    private const val LEGACY_CHANNEL_RIDES_SIREN = "superexpress_rides_siren"
    private const val LEGACY_CHANNEL_RIDES_URGENT_V2 = "superexpress_rides_urgent_v2"
    private const val LEGACY_CHANNEL_RIDES_SIREN_V2 = "superexpress_rides_siren_v2"
    private const val LEGACY_CHANNEL_RIDES_URGENT_V3 = "superexpress_rides_urgent_v3"
    private const val LEGACY_CHANNEL_RIDES_SIREN_V3 = "superexpress_rides_siren_v3"
    private const val LEGACY_CHANNEL_RIDES_MEDIA_V3 = "superexpress_rides_media_v3"

    fun ensureAllChannels(context: Context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val manager = context.getSystemService(NotificationManager::class.java) ?: return

        try {
            manager.deleteNotificationChannel(LEGACY_CHANNEL_RIDES_URGENT)
            manager.deleteNotificationChannel(LEGACY_CHANNEL_RIDES_SIREN)
            manager.deleteNotificationChannel(LEGACY_CHANNEL_RIDES_URGENT_V2)
            manager.deleteNotificationChannel(LEGACY_CHANNEL_RIDES_SIREN_V2)
            manager.deleteNotificationChannel(LEGACY_CHANNEL_RIDES_URGENT_V3)
            manager.deleteNotificationChannel(LEGACY_CHANNEL_RIDES_SIREN_V3)
            manager.deleteNotificationChannel(LEGACY_CHANNEL_RIDES_MEDIA_V3)
        } catch (_: Exception) {
            // ignore legacy channel cleanup failures
        }

        val alarmAttrs = AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_ALARM)
            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
            .build()

        val notifRingAttrs = AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
            .build()

        val rideSoundUri = Uri.parse("android.resource://${context.packageName}/${R.raw.ride_alert}")
        val sirenSoundUri = Uri.parse("android.resource://${context.packageName}/${R.raw.ride_siren}")
        val defaultNotifSoundUri = android.media.RingtoneManager.getDefaultUri(
            android.media.RingtoneManager.TYPE_NOTIFICATION
        ) ?: rideSoundUri

        val urgentChannel = NotificationChannel(
            CHANNEL_RIDES_URGENT,
            "Novas Corridas (Prioridade Máxima)",
            NotificationManager.IMPORTANCE_HIGH
        ).apply {
            description = "Alertas urgentes de novas corridas com som exclusivo, voz, vibração e tela de bloqueio."
            lockscreenVisibility = Notification.VISIBILITY_PUBLIC
            enableLights(true)
            lightColor = android.graphics.Color.rgb(255, 87, 34)
            enableVibration(true)
            vibrationPattern = longArrayOf(0, 650, 180, 650, 180, 850)
            setSound(rideSoundUri, alarmAttrs)
            setBypassDnd(true)
            setShowBadge(true)
        }

        val sirenChannel = NotificationChannel(
            CHANNEL_RIDES_SIREN,
            "Corridas Full e Agendadas (Sirene)",
            NotificationManager.IMPORTANCE_HIGH
        ).apply {
            description = "Sirene de alta prioridade para corridas Full, agendadas e emergências."
            lockscreenVisibility = Notification.VISIBILITY_PUBLIC
            enableLights(true)
            lightColor = android.graphics.Color.RED
            enableVibration(true)
            vibrationPattern = longArrayOf(0, 550, 120, 550, 120, 800)
            setSound(sirenSoundUri, alarmAttrs)
            setBypassDnd(true)
            setShowBadge(true)
        }

        val fgsHighChannel = NotificationChannel(
            CHANNEL_RIDES_FGS_HIGH,
            "Alerta Ativo de Corrida (Heads-up + Voz)",
            NotificationManager.IMPORTANCE_HIGH
        ).apply {
            description = "Notificação persistente de alta importância enquanto o motor nativo toca o som e a voz."
            lockscreenVisibility = Notification.VISIBILITY_PUBLIC
            enableLights(true)
            lightColor = android.graphics.Color.rgb(255, 87, 34)
            enableVibration(true)
            vibrationPattern = longArrayOf(0, 650, 180, 650, 180, 850)
            setSound(null, null)
            setBypassDnd(true)
            setShowBadge(true)
        }

        val mediaAlertChannel = NotificationChannel(
            CHANNEL_RIDES_MEDIA_ALERT,
            "Alertas de Corrida (Toque / Vibração)",
            NotificationManager.IMPORTANCE_HIGH
        ).apply {
            description = "Desperta a tela bloqueada com Heads-Up e vibração para alertas personalizados."
            lockscreenVisibility = Notification.VISIBILITY_PUBLIC
            enableLights(true)
            lightColor = android.graphics.Color.rgb(255, 87, 34)
            enableVibration(true)
            vibrationPattern = longArrayOf(0, 650, 180, 650, 180, 850)
            setSound(defaultNotifSoundUri, notifRingAttrs)
            setBypassDnd(true)
            setShowBadge(true)
        }

        val generalChannel = NotificationChannel(
            CHANNEL_GENERAL,
            "Avisos e Mensagens do Chat",
            NotificationManager.IMPORTANCE_DEFAULT
        ).apply {
            description = "Mensagens do chat e atualizações operacionais da Central."
            lockscreenVisibility = Notification.VISIBILITY_PUBLIC
            enableVibration(true)
        }

        val mediaChannel = NotificationChannel(
            CHANNEL_CONTINUOUS_MEDIA,
            "Áudio Contínuo em Segundo Plano",
            NotificationManager.IMPORTANCE_LOW
        ).apply {
            description = "Mantém o canal de áudio contínuo ativo com tela apagada."
            lockscreenVisibility = Notification.VISIBILITY_PUBLIC
            setSound(null, null)
            enableVibration(false)
        }

        val standbyChannel = NotificationChannel(
            CHANNEL_STANDBY,
            "Conexão em Segundo Plano (Online)",
            NotificationManager.IMPORTANCE_LOW
        ).apply {
            description = "Mantém o recebimento instantâneo de corridas ativo quando minimizado ou com tela bloqueada."
            lockscreenVisibility = Notification.VISIBILITY_PUBLIC
            setSound(null, null)
            enableVibration(false)
        }

        manager.createNotificationChannel(urgentChannel)
        manager.createNotificationChannel(sirenChannel)
        manager.createNotificationChannel(fgsHighChannel)
        manager.createNotificationChannel(mediaAlertChannel)
        manager.createNotificationChannel(generalChannel)
        manager.createNotificationChannel(mediaChannel)
        manager.createNotificationChannel(standbyChannel)
    }
}
