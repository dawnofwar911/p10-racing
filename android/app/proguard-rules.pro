# Add project specific ProGuard rules here.
# You can control the set of applied configuration files using the
# proguardFiles setting in build.gradle.
#
# For more details, see
#   http://developer.android.com/guide/developing/tools/proguard.html

# If your project uses WebView with JS, uncomment the following
# and specify the fully qualified class name to the JavaScript interface
# class:
#-keepclassmembers class fqcn.of.javascript.interface.for.webview {
#   public *;
#}

# Uncomment this to preserve the line number information for
# debugging stack traces.
#-keepattributes SourceFile,LineNumberTable

# If you keep the line number information, uncomment this to
# hide the original source file name.
#-renamesourcefileattribute SourceFile

# --- P10 Racing: R8 rules (Capacitor plugins ship their own consumer rules) ---
# Keep line numbers so Play Console stack traces deobfuscate with the uploaded mapping.
-keepattributes SourceFile,LineNumberTable,*Annotation*,Signature,InnerClasses,EnclosingMethod
-renamesourcefileattribute SourceFile
# WebView JS bridge methods are called by name from JavaScript.
-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}
-keep class com.getcapacitor.Bridge { *; }
-keep class com.getcapacitor.MessageHandler { *; }

# --- Crash-on-launch fix after enabling R8: keep the native bridge layer intact ---
# Capacitor/Cordova resolve plugins, bridge calls and config by class/method name at runtime.
-keep class com.getcapacitor.** { *; }
-keep class com.capacitorjs.** { *; }
-keep class org.apache.cordova.** { *; }
-keep class * extends com.getcapacitor.Plugin { *; }
-keep class * extends org.apache.cordova.CordovaPlugin { *; }
-dontwarn com.getcapacitor.**
-dontwarn org.apache.cordova.**

# --- Play "deprecated edge-to-edge APIs" warning (Window.setStatusBarColor / setNavigationBarColor) ---
# Material's EdgeToEdgeUtils.applyEdgeToEdge still references these (guarded on API 35+), and R8 keeps it
# via MaterialDatePicker, which the app never shows. Play's static scan flags any reference.
# Dropping calls to this Material-internal helper removes the references. It does not touch
# androidx.activity's EdgeToEdge.enable() used in MainActivity.
-assumenosideeffects class com.google.android.material.internal.EdgeToEdgeUtils {
    static void applyEdgeToEdge(...);
}

# --- Play "Edge-to-edge may not display for all users" ---
# Play looks for a call to androidx.activity.EdgeToEdge.enable(). R8 renames and inlines it into
# MainActivity, so Play's scan can't see it. Keep the class and its methods under their real names.
-keep class androidx.activity.EdgeToEdge { *; }
-keep class androidx.activity.SystemBarStyle { *; }
-keep class androidx.activity.SystemBarStyle$Companion { *; }
