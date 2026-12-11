# Keep annotations, generic signatures, inner classes, and stack trace metadata
# required by JNA (@Structure.FieldOrder), UniFFI, Kotlin, and Compose under R8 full mode
-keepattributes *Annotation*,Signature,InnerClasses,EnclosingMethod,Exceptions,SourceFile,LineNumberTable

# UniFFI generated Kotlin bindings (argon-core FFI)
-keep class uniffi.argon_core.** { *; }

# JNA native bridge & reflection targets (Structure, Library, Callback, PointerType)
-keep class com.sun.jna.** { *; }
-keep class * implements com.sun.jna.Library { *; }
-keep class * implements com.sun.jna.Callback { *; }
-keep class * extends com.sun.jna.Structure { *; }
-keep class * extends com.sun.jna.PointerType { *; }
-keepclassmembers class * extends com.sun.jna.Structure {
    public <fields>;
    public <init>(...);
}
-keepclassmembers class * {
    native <methods>;
}

# AndroidX Lifecycle ViewModel subclasses (e.g., WalletViewModel)
-keepclassmembers class * extends androidx.lifecycle.ViewModel {
    public <init>(...);
}

# org.json (used by LocalModelManager & A2UiProtocol)
-keep class org.json.** { *; }
-dontwarn org.json.**

# Sherpa-ONNX JNI classes (accessed natively from libsherpa-onnx-jni.so)
-keep class com.k2fsa.sherpa.onnx.** { *; }

# ONNX Runtime Android JNI classes (accessed natively from libonnxruntime4j_jni.so)
-keep class ai.onnxruntime.** { *; }

# JNA desktop AWT/Swing/Beans classes are not present on Android
-dontwarn java.awt.**
-dontwarn javax.swing.**
-dontwarn java.beans.**

# Keep WebView @JavascriptInterface bridge methods under R8 full mode
-keepclassmembers class uz.tingeai.argon.ui.web.** {
    @android.webkit.JavascriptInterface <methods>;
}
