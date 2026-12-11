package uz.tingeai.argon.voice

import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.speech.RecognizerIntent
import androidx.annotation.VisibleForTesting
import com.k2fsa.sherpa.onnx.SileroVadModelConfig
import com.k2fsa.sherpa.onnx.Vad
import com.k2fsa.sherpa.onnx.VadModelConfig
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import uz.tingeai.argon.llm.LocalModelManager
import java.io.File
import java.util.Arrays
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.sqrt

/**
 * F7.3 / I-12: Захват голоса в оперативной памяти (PCM16 mono 16 кГц) строго по удержанию кнопки
 * (Push-to-Talk), с авто-остановкой по тишине через Silero VAD (sherpa-onnx, если загружена ONNX-модель)
 * или адаптивный RMS energy VAD фолбэк и принудительным занулением буфера в `finally`.
 * Аудио никогда не записывается на диск.
 */
class AudioCapture(
    private val sampleRateHz: Int = 16_000,
    private val maxDurationSeconds: Int = 8,
    private val sileroVadModelPath: String? = null
) {
    init {
        require(sampleRateHz > 0) { "sampleRateHz должен быть положительным" }
        require(maxDurationSeconds in 1..60) { "maxDurationSeconds должен быть в диапазоне 1..60" }
    }

    internal interface VadEngine {
        fun processShortFrame(samples: ShortArray, offset: Int, length: Int): Boolean
        fun isSpeechDetected(): Boolean
        fun isNeuralSileroVad(): Boolean
        fun close()
    }

    internal interface SileroNativeVadHandle {
        fun acceptWaveform(samples: FloatArray)
        fun isSpeechDetected(): Boolean
        fun empty(): Boolean
        fun pop()
        fun reset()
        fun release()
    }

    private class SherpaVadHandle(
        modelPath: String,
        sampleRateHz: Int,
        windowSamples: Int
    ) : SileroNativeVadHandle {
        private val vad = Vad(
            assetManager = null,
            config = VadModelConfig(
                sileroVadModelConfig = SileroVadModelConfig(
                    model = modelPath,
                    threshold = 0.5f,
                    minSilenceDuration = 0.25f,
                    minSpeechDuration = 0.08f,
                    windowSize = windowSamples,
                    maxSpeechDuration = 8.0f
                ),
                sampleRate = sampleRateHz,
                numThreads = 1,
                provider = "cpu",
                debug = false
            )
        )

        override fun acceptWaveform(samples: FloatArray) = vad.acceptWaveform(samples)
        override fun isSpeechDetected(): Boolean = vad.isSpeechDetected()
        override fun empty(): Boolean = vad.empty()
        override fun pop() = vad.pop()
        override fun reset() {
            vad.clear()
            vad.reset()
        }
        override fun release() = vad.release()
    }

    /**
     * Записывает фрагмент речи в памяти и передаёт нормализованный PCM `FloatArray` в [onAudioReady],
     * после чего гарантированно зануляет все временные буферы (`Arrays.fill(..., 0)`).
     */
    @SuppressLint("MissingPermission")
    suspend fun capturePushToTalkInMemory(
        shouldContinueRecording: () -> Boolean,
        onAudioReady: (FloatArray) -> Unit
    ) {
        val minBufBytes = AudioRecord.getMinBufferSize(
            sampleRateHz,
            AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT
        ).coerceAtLeast(sampleRateHz * 2 / 5)

        val recorder = AudioRecord(
            MediaRecorder.AudioSource.VOICE_RECOGNITION,
            sampleRateHz,
            AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT,
            minBufBytes
        )
        val vad = createVadEngine(sileroVadModelPath, sampleRateHz)

        try {
            if (recorder.state != AudioRecord.STATE_INITIALIZED) return
            recorder.startRecording()

            runCaptureLoop(
                readFrame = { buf, offset, len -> recorder.read(buf, offset, len) },
                vad = vad,
                shouldContinueRecording = shouldContinueRecording,
                onAudioReady = onAudioReady
            )
        } finally {
            try {
                vad.close()
            } catch (_: Exception) {
            }
            try {
                if (recorder.recordingState == AudioRecord.RECORDSTATE_RECORDING) {
                    recorder.stop()
                }
            } catch (_: Exception) {
            }
            recorder.release()
        }
    }

    @VisibleForTesting
    internal suspend fun runCaptureLoop(
        readFrame: (ShortArray, Int, Int) -> Int,
        vad: VadEngine,
        shouldContinueRecording: () -> Boolean,
        onAudioReady: (FloatArray) -> Unit
    ) {
        val maxSamples = sampleRateHz * maxDurationSeconds
        val pcmShortBuffer = ShortArray(maxSamples)
        var totalSamples = 0
        var floatSamples = FloatArray(0)

        try {
            val frameSize = frameSizeSamples(sampleRateHz) // 20 мс кадр

            while (shouldContinueRecording() && totalSamples < maxSamples) {
                currentCoroutineContext().ensureActive()
                val toRead = minOf(frameSize, maxSamples - totalSamples)
                val read = readFrame(pcmShortBuffer, totalSamples, toRead)
                if (read <= 0) break

                val frameOffset = totalSamples
                totalSamples += read

                if (vad.processShortFrame(pcmShortBuffer, frameOffset, read)) {
                    break
                }
            }

            currentCoroutineContext().ensureActive()
            if (totalSamples > 0) {
                floatSamples = FloatArray(totalSamples) { i ->
                    pcmShortBuffer[i] / 32768.0f
                }
                onAudioReady(floatSamples)
            }
        } finally {
            Arrays.fill(pcmShortBuffer, 0.toShort())
            if (floatSamples.isNotEmpty()) {
                Arrays.fill(floatSamples, 0.0f)
            }
        }
    }

    internal fun createVadEngine(
        modelPath: String? = sileroVadModelPath,
        sampleRate: Int = sampleRateHz
    ): VadEngine {
        if (!modelPath.isNullOrBlank() && sampleRate == 16_000) {
            val file = File(modelPath)
            if (file.isFile && file.length() > 0L) {
                try {
                    return acquireSileroVadEngine(file.absolutePath, sampleRate)
                } catch (_: Throwable) {
                    // Clean fallback when native JNI is unavailable (e.g. JVM unit tests)
                }
            }
        }
        return AdaptiveVadTracker()
    }

    internal class SileroSherpaVadEngine(
        private val nativeVad: SileroNativeVadHandle,
        private val windowSamples: Int = SILERO_WINDOW_SAMPLES,
        private val maxSilentWindows: Int = SILERO_TRAILING_SILENCE_WINDOWS,
        private val onReturnToPool: ((SileroSherpaVadEngine) -> Unit)? = null
    ) : VadEngine {
        private val windowBuffer = FloatArray(windowSamples)
        private val destroyed = AtomicBoolean(false)
        private var buffered = 0
        private var speechDetected = false
        private var silentWindowsAfterSpeech = 0

        internal var inUse: Boolean = false
        internal var destroyOnReturn: Boolean = false

        constructor(
            modelPath: String,
            sampleRateHz: Int = 16_000,
            windowSamples: Int = SILERO_WINDOW_SAMPLES,
            maxSilentWindows: Int = SILERO_TRAILING_SILENCE_WINDOWS
        ) : this(
            nativeVad = SherpaVadHandle(modelPath, sampleRateHz, windowSamples),
            windowSamples = windowSamples,
            maxSilentWindows = maxSilentWindows,
            onReturnToPool = null
        )

        internal fun resetForReuse() {
            Arrays.fill(windowBuffer, 0.0f)
            buffered = 0
            speechDetected = false
            silentWindowsAfterSpeech = 0
            nativeVad.reset()
        }

        override fun processShortFrame(samples: ShortArray, offset: Int, length: Int): Boolean {
            for (i in 0 until length) {
                windowBuffer[buffered++] = samples[offset + i] / 32768.0f
                if (buffered == windowSamples) {
                    nativeVad.acceptWaveform(windowBuffer)
                    val activeSpeech = nativeVad.isSpeechDetected() || !nativeVad.empty()
                    while (!nativeVad.empty()) {
                        nativeVad.pop()
                    }
                    if (activeSpeech) {
                        speechDetected = true
                        silentWindowsAfterSpeech = 0
                    } else if (speechDetected) {
                        silentWindowsAfterSpeech++
                        if (silentWindowsAfterSpeech >= maxSilentWindows) {
                            buffered = 0
                            return true
                        }
                    }
                    buffered = 0
                }
            }
            return false
        }

        override fun isSpeechDetected(): Boolean = speechDetected

        override fun isNeuralSileroVad(): Boolean = true

        override fun close() {
            val poolReturn = onReturnToPool
            if (poolReturn != null) {
                runCatching { resetForReuse() }
                poolReturn(this)
            } else {
                destroyNative()
            }
        }

        internal fun destroyNative() {
            if (destroyed.compareAndSet(false, true)) {
                Arrays.fill(windowBuffer, 0.0f)
                nativeVad.release()
            }
        }
    }

    @VisibleForTesting
    internal class AdaptiveVadTracker(
        initialNoiseFloorRms: Double = 120.0,
        private val minSpeechRms: Double = 220.0,
        private val speechToNoiseRatio: Double = 2.4,
        private val speechMarginRms: Double = 100.0,
        private val onsetFramesRequired: Int = 2,
        private val maxSilentFrames: Int = TRAILING_SILENCE_FRAMES,
        private val maxNoiseFloorRms: Double = 2500.0
    ) : VadEngine {
        private var noiseFloorRms: Double = initialNoiseFloorRms.coerceIn(10.0, maxNoiseFloorRms)
        private var speechStreak: Int = 0
        private var silentFrames: Int = 0
        private var speechDetected: Boolean = false

        fun currentThresholdRms(): Double {
            return maxOf(
                minSpeechRms,
                noiseFloorRms * speechToNoiseRatio,
                noiseFloorRms + speechMarginRms
            )
        }

        fun currentNoiseFloorRms(): Double = noiseFloorRms

        override fun isSpeechDetected(): Boolean = speechDetected

        override fun isNeuralSileroVad(): Boolean = false

        override fun close() = Unit

        override fun processShortFrame(samples: ShortArray, offset: Int, length: Int): Boolean {
            return processFrame(computeRms(samples, offset, length))
        }

        /**
         * Обрабатывает RMS очередного 20 мс кадра и возвращает `true`, если после речи
         * накоплено достаточно тишины для авто-остановки записи.
         */
        fun processFrame(rms: Double): Boolean {
            val safeRms = if (rms.isFinite() && rms >= 0.0) rms else 0.0
            val threshold = currentThresholdRms()

            if (safeRms > threshold) {
                speechStreak += 1
                silentFrames = 0
                if (!speechDetected && speechStreak >= onsetFramesRequired) {
                    speechDetected = true
                }
                noiseFloorRms = ((1.0 - 0.04) * noiseFloorRms + 0.04 * safeRms)
                    .coerceAtMost(maxNoiseFloorRms)
            } else {
                speechStreak = 0
                val alpha = if (safeRms < noiseFloorRms) 0.25 else 0.12
                noiseFloorRms = ((1.0 - alpha) * noiseFloorRms + alpha * safeRms)
                    .coerceIn(10.0, maxNoiseFloorRms)
                if (speechDetected) {
                    silentFrames += 1
                    if (silentFrames >= maxSilentFrames) {
                        return true
                    }
                }
            }
            return false
        }
    }

    companion object {
        internal const val FRAME_DURATION_MS: Int = 20
        internal const val TRAILING_SILENCE_FRAMES: Int = 50 // 50 * 20 мс = 1.0 с
        internal const val SILERO_WINDOW_SAMPLES: Int = 512 // 32 мс при 16 кГц
        internal const val SILERO_TRAILING_SILENCE_WINDOWS: Int = 31 // ~1.0 с при 32 мс окнах

        private data class SileroVadCacheKey(
            val modelPath: String,
            val sampleRateHz: Int
        )

        private val vadCacheLock = Any()
        private var cachedSileroKey: SileroVadCacheKey? = null
        private var cachedSileroEngine: SileroSherpaVadEngine? = null

        @VisibleForTesting
        @Volatile
        internal var sileroVadHandleFactoryOverride: ((String, Int) -> SileroNativeVadHandle)? = null

        internal fun acquireSileroVadEngine(
            modelPath: String,
            sampleRateHz: Int
        ): SileroSherpaVadEngine {
            val key = SileroVadCacheKey(modelPath, sampleRateHz)
            var retiredEngine: SileroSherpaVadEngine? = null
            var canCacheNew = false

            synchronized(vadCacheLock) {
                val existing = cachedSileroEngine
                if (existing != null && cachedSileroKey == key && !existing.inUse && !existing.destroyOnReturn) {
                    existing.inUse = true
                    existing.resetForReuse()
                    return existing
                }
                if (existing != null && cachedSileroKey != key) {
                    cachedSileroEngine = null
                    cachedSileroKey = null
                    if (existing.inUse) {
                        existing.destroyOnReturn = true
                    } else {
                        retiredEngine = existing
                    }
                }
                canCacheNew = (cachedSileroEngine == null)
            }

            retiredEngine?.let { runCatching { it.destroyNative() } }

            val handle = sileroVadHandleFactoryOverride?.invoke(modelPath, sampleRateHz)
                ?: SherpaVadHandle(modelPath, sampleRateHz, SILERO_WINDOW_SAMPLES)

            if (!canCacheNew) {
                return SileroSherpaVadEngine(
                    nativeVad = handle,
                    windowSamples = SILERO_WINDOW_SAMPLES,
                    maxSilentWindows = SILERO_TRAILING_SILENCE_WINDOWS,
                    onReturnToPool = null
                )
            }

            var discardDuplicate: SileroSherpaVadEngine? = null
            val engine = SileroSherpaVadEngine(
                nativeVad = handle,
                windowSamples = SILERO_WINDOW_SAMPLES,
                maxSilentWindows = SILERO_TRAILING_SILENCE_WINDOWS,
                onReturnToPool = ::returnSileroVadEngine
            )
            synchronized(vadCacheLock) {
                if (cachedSileroEngine == null) {
                    engine.inUse = true
                    cachedSileroKey = key
                    cachedSileroEngine = engine
                    return engine
                }
                // Another thread filled the cache while we constructed; keep as non-pooled for this call.
                discardDuplicate = SileroSherpaVadEngine(
                    nativeVad = handle,
                    windowSamples = SILERO_WINDOW_SAMPLES,
                    maxSilentWindows = SILERO_TRAILING_SILENCE_WINDOWS,
                    onReturnToPool = null
                )
            }
            return discardDuplicate!!
        }

        private fun returnSileroVadEngine(engine: SileroSherpaVadEngine) {
            val shouldDestroy = synchronized(vadCacheLock) {
                engine.inUse = false
                if (engine.destroyOnReturn || cachedSileroEngine !== engine) {
                    if (cachedSileroEngine === engine) {
                        cachedSileroEngine = null
                        cachedSileroKey = null
                    }
                    true
                } else {
                    false
                }
            }
            if (shouldDestroy) {
                runCatching { engine.destroyNative() }
            }
        }

        fun releaseCachedVad() {
            val toDestroy = synchronized(vadCacheLock) {
                val existing = cachedSileroEngine
                cachedSileroEngine = null
                cachedSileroKey = null
                if (existing != null) {
                    existing.destroyOnReturn = true
                    if (!existing.inUse) existing else null
                } else {
                    null
                }
            }
            toDestroy?.let { runCatching { it.destroyNative() } }
        }

        fun withContext(
            context: Context,
            sampleRateHz: Int = 16_000,
            maxDurationSeconds: Int = 8
        ): AudioCapture {
            val vadFile = LocalModelManager.resolveLocalArtifactByKind(context, "VAD")?.second
            return AudioCapture(
                sampleRateHz = sampleRateHz,
                maxDurationSeconds = maxDurationSeconds,
                sileroVadModelPath = vadFile?.absolutePath
            )
        }

        fun testSileroVadModel(modelPath: String): Boolean {
            val file = File(modelPath)
            if (!file.isFile || file.length() <= 0L) return false
            val capture = AudioCapture(sampleRateHz = 16_000, maxDurationSeconds = 1, sileroVadModelPath = modelPath)
            val vad = capture.createVadEngine(modelPath, 16_000)
            return try {
                if (!vad.isNeuralSileroVad()) return false
                val probe = ShortArray(SILERO_WINDOW_SAMPLES) { idx ->
                    if (idx % 2 == 0) 600 else -600
                }
                vad.processShortFrame(probe, 0, probe.size)
                true
            } finally {
                runCatching { vad.close() }
            }
        }

        internal fun computeRms(buffer: ShortArray, offset: Int, length: Int): Double {
            if (length <= 0) return 0.0
            var sumSq = 0.0
            for (i in offset until (offset + length)) {
                val s = buffer[i].toDouble()
                sumSq += s * s
            }
            return sqrt(sumSq / length)
        }

        internal fun frameSizeSamples(sampleRateHz: Int): Int {
            return (sampleRateHz * FRAME_DURATION_MS / 1000).coerceAtLeast(1)
        }

        /**
         * Создаёт системный [Intent] распознавания речи с приоритетом офлайн-распознавания
         * (`RecognizerIntent.EXTRA_PREFER_OFFLINE = true`).
         */
        fun buildOfflineSpeechIntent(
            promptRu: String,
            languageTag: String = "ru-RU"
        ): Intent {
            return Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
                putExtra(
                    RecognizerIntent.EXTRA_LANGUAGE_MODEL,
                    RecognizerIntent.LANGUAGE_MODEL_FREE_FORM
                )
                putExtra(RecognizerIntent.EXTRA_LANGUAGE, languageTag)
                putExtra(RecognizerIntent.EXTRA_PROMPT, promptRu)
                putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true)
            }
        }
    }
}
