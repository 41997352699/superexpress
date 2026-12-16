# R8 / ProGuard keep rules for Super Express Motoboy (Capacitor + FCM + Media3)

# Keep our app's plugins, services, activities, and helper classes
-keep class com.superexpress.motoboy.** { *; }

# Capacitor core & plugins (invoked via reflection from WebView bridge)
-keep class com.getcapacitor.** { *; }
-keep class com.capacitorjs.** { *; }
-keep @com.getcapacitor.annotation.CapacitorPlugin class * { *; }
-keepclassmembers class * {
    @com.getcapacitor.PluginMethod <methods>;
    @android.webkit.JavascriptInterface <methods>;
}

# Preserve WebView JS interface annotations
-keepattributes *Annotation*,Signature,InnerClasses,EnclosingMethod

# Firebase Cloud Messaging
-keep class com.google.firebase.messaging.** { *; }
-keep class com.google.firebase.iid.** { *; }

# AndroidX Media3 ExoPlayer & MediaSessionService
-keep class androidx.media3.exoplayer.** { *; }
-keep class androidx.media3.session.** { *; }
-keep class androidx.media3.common.** { *; }

# Keep raw audio resources used via android.resource:// URI
-keepclassmembers class **.R$raw {
    public static <fields>;
}

# Remove verbose debug logs in release APK
-assumenosideeffects class android.util.Log {
    public static int v(...);
    public static int d(...);
}
