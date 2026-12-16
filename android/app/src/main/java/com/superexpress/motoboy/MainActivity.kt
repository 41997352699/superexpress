package com.superexpress.motoboy

import android.app.KeyguardManager
import android.content.Context
import android.content.Intent
import android.content.pm.ActivityInfo
import android.os.Build
import android.os.Bundle
import android.view.WindowManager
import com.getcapacitor.BridgeActivity

class MainActivity : BridgeActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        NotificationChannels.ensureAllChannels(this)
        registerPlugin(SuperExpressAudioPlugin::class.java)
        super.onCreate(savedInstanceState)
        requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_FULL_SENSOR
        try {
            bridge?.webView?.settings?.setGeolocationEnabled(true)
        } catch (_: Exception) {
        }

        applyLockScreenWakeFlags(intent?.getBooleanExtra("fromNotification", false) == true)
        SuperExpressAudioPlugin.handleLaunchIntent(this, intent)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        applyLockScreenWakeFlags(intent.getBooleanExtra("fromNotification", false))
        SuperExpressAudioPlugin.handleLaunchIntent(this, intent)
    }

    private fun applyLockScreenWakeFlags(dismissKeyguard: Boolean) {
        if (dismissKeyguard) {
            window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            window.decorView.postDelayed({
                try {
                    window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                } catch (_: Exception) {
                }
            }, 20_000L)
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
            setShowWhenLocked(true)
            setTurnScreenOn(true)
            if (dismissKeyguard) {
                val km = getSystemService(Context.KEYGUARD_SERVICE) as? KeyguardManager
                km?.requestDismissKeyguard(this, null)
            }
        } else {
            @Suppress("DEPRECATION")
            window.addFlags(
                WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or
                    WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON or
                    (if (dismissKeyguard) WindowManager.LayoutParams.FLAG_DISMISS_KEYGUARD else 0)
            )
        }
    }
}
