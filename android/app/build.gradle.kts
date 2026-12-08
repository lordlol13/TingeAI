import org.jetbrains.kotlin.gradle.dsl.JvmTarget
import java.io.File
import java.net.HttpURLConnection
import java.net.URI
import java.net.URL
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.security.MessageDigest

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
}

fun ensureVerifiedSherpaOnnxAar(): File {
    val version = "2.0.3"
    val expectedSize = 39999115L
    val expectedSha256 = "7744a3a8f08f017d59c2d8ed8d9b700345561f5abe9f4e06dc6eaef3a0b977b4"
    val downloadUrl =
        "https://github.com/k2-fsa/sherpa-onnx/releases/download/v$version/sherpa-onnx-static-link-onnxruntime-$version.aar"

    val cacheDir = File(gradle.gradleUserHomeDir, "caches/tingeai-aar/sherpa-onnx-$version")
    val aarFile = File(cacheDir, "sherpa-onnx-static-link-onnxruntime-$version.aar")
    val stampFile = File(cacheDir, "sherpa-onnx-static-link-onnxruntime-$version.sha256")

    if (aarFile.isFile &&
        aarFile.length() == expectedSize &&
        stampFile.isFile &&
        stampFile.readText(Charsets.UTF_8).trim().equals(expectedSha256, ignoreCase = true)
    ) {
        return aarFile
    }

    if (gradle.startParameter.isOffline) {
        throw GradleException(
            "Offline mode enabled, but cached sherpa-onnx AAR is missing or unverified at ${aarFile.absolutePath}. " +
                "Run without --offline once to download and verify it."
        )
    }

    cacheDir.mkdirs()
    val tmpFile = File(cacheDir, "${aarFile.name}.part")
    if (tmpFile.exists()) tmpFile.delete()

    var currentUrl = URI(downloadUrl).toURL()
    var conn: HttpURLConnection? = null
    for (hop in 0..8) {
        val c = (currentUrl.openConnection() as HttpURLConnection).apply {
            connectTimeout = 20_000
            readTimeout = 60_000
            instanceFollowRedirects = false
        }
        val code = c.responseCode
        if (code in listOf(301, 302, 303, 307, 308)) {
            val loc = c.getHeaderField("Location")
            c.disconnect()
            if (loc.isNullOrBlank()) {
                throw GradleException("Redirect HTTP $code without Location header for $currentUrl")
            }
            val nextUrl = currentUrl.toURI().resolve(loc).toURL()
            if (!nextUrl.protocol.equals("https", ignoreCase = true)) {
                throw GradleException("Refusing non-HTTPS redirect for sherpa-onnx AAR: $nextUrl")
            }
            currentUrl = nextUrl
            continue
        }
        conn = c
        break
    }

    val activeConn = conn ?: throw GradleException("Too many redirects downloading $downloadUrl")
    try {
        val code = activeConn.responseCode
        if (code !in 200..299) {
            throw GradleException("Failed to download sherpa-onnx AAR ($downloadUrl): HTTP $code")
        }
        val digest = MessageDigest.getInstance("SHA-256")
        activeConn.inputStream.use { input ->
            tmpFile.outputStream().use { output ->
                val buf = ByteArray(64 * 1024)
                while (true) {
                    val read = input.read(buf)
                    if (read <= 0) break
                    output.write(buf, 0, read)
                    digest.update(buf, 0, read)
                }
                output.flush()
            }
        }
        val actualSha = digest.digest().joinToString("") { "%02x".format(it) }
        if (tmpFile.length() != expectedSize || !actualSha.equals(expectedSha256, ignoreCase = true)) {
            tmpFile.delete()
            throw GradleException(
                "Checksum/size mismatch for sherpa-onnx AAR: expected size=$expectedSize sha256=$expectedSha256, " +
                    "got size=${tmpFile.length()} sha256=$actualSha"
            )
        }
        Files.move(tmpFile.toPath(), aarFile.toPath(), StandardCopyOption.REPLACE_EXISTING)
        stampFile.writeText(actualSha, Charsets.UTF_8)
        return aarFile
    } finally {
        activeConn.disconnect()
    }
}

val sherpaOnnxAarFile = ensureVerifiedSherpaOnnxAar()

android {
    namespace = "uz.tingeai.argon"
    compileSdk = 35

    defaultConfig {
        applicationId = "uz.tingeai.argon"
        minSdk = 26
        targetSdk = 35
        versionCode = 1
        versionName = "0.1.0"

        ndk {
            abiFilters += listOf("arm64-v8a")
        }
    }

    buildFeatures {
        compose = true
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
        }
    }

    testOptions {
        unitTests {
            isIncludeAndroidResources = true
        }
    }

    packaging {
        jniLibs {
            useLegacyPackaging = true
            excludes += listOf("lib/x86/**", "lib/x86_64/**", "lib/armeabi-v7a/**")
            pickFirsts += "**/libonnxruntime.so"
        }
        resources {
            excludes += listOf("/META-INF/{AL2.0,LGPL2.1}", "/META-INF/LICENSE*", "/META-INF/NOTICE*")
        }
    }
}

kotlin {
    compilerOptions {
        jvmTarget.set(JvmTarget.JVM_17)
    }
}

dependencies {
    // JNA AAR is required by UniFFI Kotlin bindings
    implementation("net.java.dev.jna:jna:5.14.0@aar")

    // On-device Voice (Silero VAD + GigaAM/SenseVoice STT + CAM++ Speaker Embeddings, static-linked ORT)
    implementation(files(sherpaOnnxAarFile))

    // ONNX Runtime Android for PP-OCRv5 Mobile receipt OCR
    implementation("com.microsoft.onnxruntime:onnxruntime-android:1.32.0")

    // Soliq.uz Fiscal QR decoding (ML Kit on Android + ZXing pure-JVM core)
    implementation("com.google.mlkit:barcode-scanning:17.3.0")
    implementation("com.google.zxing:core:3.5.3")

    // Tar.bz2 extraction for downloaded sherpa-onnx STT archives
    implementation("org.apache.commons:commons-compress:1.28.0")

    // Jetpack Compose & Material 3
    val composeBom = platform("androidx.compose:compose-bom:2024.10.01")
    implementation(composeBom)
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.activity:activity-compose:1.9.3")
    implementation("androidx.lifecycle:lifecycle-runtime-ktx:2.8.7")
    implementation("androidx.lifecycle:lifecycle-viewmodel-compose:2.8.7")
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.ui:ui-graphics")
    implementation("androidx.compose.ui:ui-tooling-preview")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.biometric:biometric:1.1.0")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.9.0")

    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20240303")
    testImplementation("org.robolectric:robolectric:4.14.1")
}
