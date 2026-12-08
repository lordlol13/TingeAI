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
import uz.tingeai.argon.llm.LocalModelManager
import java.io.File
import java.util.Arrays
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

    /**
     * Записывает фрагмент речи в памяти и передаёт нормализованный PCM `FloatArray` в [onAudioReady],
     * после чего гарантированно зануляет все временные буферы (`Arrays.fill(..., 0)`).
     */
    @SuppressLint("MissingPermission")
    fun capturePushToTalkInMemory(
        shouldContinueRecording: () -> Boolean,
        onAudioReady: (FloatArray) -> Unit
    ) {
        val minBufBytes = AudioRecord.getMinBufferSize(
            sampleRateHz,
            AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT
        ).coerceAtLeast(sampleRateHz * 2 / 5)

        val maxSamples = sampleRateHz * maxDurationSeconds
        val pcmShortBuffer = ShortArray(maxSamples)
        var totalSamples = 0
        var floatSamples = FloatArray(0)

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

            val frameSize = frameSizeSamples(sampleRateHz) // 20 мс кадр

            while (shouldContinueRecording() && totalSamples < maxSamples) {
                val toRead = minOf(frameSize, maxSamples - totalSamples)
                val read = recorder.read(pcmShortBuffer, totalSamples, toRead)
                if (read <= 0) break

                val frameOffset = totalSamples
                totalSamples += read

                if (vad.processShortFrame(pcmShortBuffer, frameOffset, read)) {
                    break
                }
            }

            if (totalSamples > 0) {
                floatSamples = FloatArray(totalSamples) { i ->
                    pcmShortBuffer[i] / 32768.0f
                }
                onAudioReady(floatSamples)
            }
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
                    return SileroSherpaVadEngine(file.absolutePath, sampleRate)
                } catch (_: Throwable) {
                    // Clean fallback when native JNI is unavailable (e.g. JVM unit tests)
                }
            }
        }
        return AdaptiveVadTracker()
    }

    internal class SileroSherpaVadEngine(
        modelPath: String,
        sampleRateHz: Int = 16_000,
        private val windowSamples: Int = SILERO_WINDOW_SAMPLES,
        private val maxSilentWindows: Int = SILERO_TRAILING_SILENCE_WINDOWS
    ) : VadEngine {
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
        private val windowBuffer = FloatArray(windowSamples)
        private var buffered = 0
        private var speechDetected = false
        private var silentWindowsAfterSpeech = 0

        override fun processShortFrame(samples: ShortArray, offset: Int, length: Int): Boolean {
            for (i in 0 until length) {
                windowBuffer[buffered++] = samples[offset + i] / 32768.0f
                if (buffered == windowSamples) {
                    vad.acceptWaveform(windowBuffer)
                    val activeSpeech = vad.isSpeechDetected() || !vad.empty()
                    while (!vad.empty()) {
                        vad.pop()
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
            Arrays.fill(windowBuffer, 0.0f)
            vad.release()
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
