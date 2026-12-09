import org.jetbrains.kotlin.gradle.dsl.JvmTarget
import java.io.File
import java.net.HttpURLConnection
import java.net.URI
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.security.MessageDigest

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
}

abstract class EnsureVerifiedSherpaOnnxAarTask : DefaultTask() {
    @get:Input
    abstract val version: Property<String>

    @get:Input
    abstract val expectedSize: Property<Long>

    @get:Input
    abstract val expectedSha256: Property<String>

    @get:Input
    abstract val downloadUrl: Property<String>

    @get:Input
    abstract val offlineMode: Property<Boolean>

    @get:OutputFile
    abstract val aarFile: RegularFileProperty

    @get:OutputFile
    abstract val stampFile: RegularFileProperty

    @TaskAction
    fun ensure() {
        val targetAar = aarFile.get().asFile
        val targetStamp = stampFile.get().asFile
        val size = expectedSize.get()
        val sha256 = expectedSha256.get()

        if (targetAar.isFile &&
            targetAar.length() == size &&
            targetStamp.isFile &&
            targetStamp.readText(Charsets.UTF_8).trim().equals(sha256, ignoreCase = true)
        ) {
            return
        }

        if (offlineMode.get()) {
            throw GradleException(
                "Offline mode enabled, but cached sherpa-onnx AAR is missing or unverified at ${targetAar.absolutePath}. " +
                    "Run without --offline once to download and verify it."
            )
        }

        val cacheDir = targetAar.parentFile
        cacheDir.mkdirs()
        val tmpPath = Files.createTempFile(cacheDir.toPath(), "${targetAar.name}.", ".part")
        val tmpFile = tmpPath.toFile()

        try {
            var currentUrl = URI(downloadUrl.get()).toURL()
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

            val activeConn = conn ?: throw GradleException("Too many redirects downloading ${downloadUrl.get()}")
            try {
                val code = activeConn.responseCode
                if (code !in 200..299) {
                    throw GradleException("Failed to download sherpa-onnx AAR (${downloadUrl.get()}): HTTP $code")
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
                val actualSize = tmpFile.length()
                if (actualSize != size || !actualSha.equals(sha256, ignoreCase = true)) {
                    throw GradleException(
                        "Checksum/size mismatch for sherpa-onnx AAR: expected size=$size sha256=$sha256, " +
                            "got size=$actualSize sha256=$actualSha"
                    )
                }
                Files.move(tmpPath, targetAar.toPath(), StandardCopyOption.REPLACE_EXISTING)
                targetStamp.writeText(actualSha, Charsets.UTF_8)
            } finally {
                activeConn.disconnect()
            }
        } finally {
            Files.deleteIfExists(tmpPath)
        }
    }
}

val sherpaOnnxVersion = "2.0.3"
val sherpaOnnxAarName = "sherpa-onnx-static-link-onnxruntime-$sherpaOnnxVersion.aar"
val sherpaOnnxCacheDir = File(gradle.gradleUserHomeDir, "caches/tingeai-aar/sherpa-onnx-$sherpaOnnxVersion")

val ensureSherpaOnnxAar = tasks.register<EnsureVerifiedSherpaOnnxAarTask>("ensureSherpaOnnxAar") {
    group = "build setup"
    description = "Downloads and verifies the cached sherpa-onnx AAR if missing or unverified."
    version.set(sherpaOnnxVersion)
    expectedSize.set(39999115L)
    expectedSha256.set("7744a3a8f08f017d59c2d8ed8d9b700345561f5abe9f4e06dc6eaef3a0b977b4")
    downloadUrl.set(
        "https://github.com/k2-fsa/sherpa-onnx/releases/download/v$sherpaOnnxVersion/$sherpaOnnxAarName"
    )
    offlineMode.set(gradle.startParameter.isOffline)
    aarFile.set(File(sherpaOnnxCacheDir, sherpaOnnxAarName))
    stampFile.set(File(sherpaOnnxCacheDir, "sherpa-onnx-static-link-onnxruntime-$sherpaOnnxVersion.sha256"))
}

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
    implementation(files(ensureSherpaOnnxAar.flatMap { it.aarFile }))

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
