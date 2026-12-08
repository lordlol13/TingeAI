package uz.tingeai.argon.voice

import android.content.Context
import androidx.annotation.VisibleForTesting
import com.k2fsa.sherpa.onnx.FeatureConfig
import com.k2fsa.sherpa.onnx.OfflineModelConfig
import com.k2fsa.sherpa.onnx.OfflineNemoEncDecCtcModelConfig
import com.k2fsa.sherpa.onnx.OfflineRecognizer
import com.k2fsa.sherpa.onnx.OfflineRecognizerConfig
import com.k2fsa.sherpa.onnx.OfflineSenseVoiceModelConfig
import com.k2fsa.sherpa.onnx.OfflineTransducerModelConfig
import uz.tingeai.argon.llm.LocalModelManager
import java.io.File

sealed class SttRecognitionResult {
    data class Success(
        val text: String,
        val modelId: String,
        val isNeuralOnnx: Boolean,
        val latencyMs: Long
    ) : SttRecognitionResult()

    data object Empty : SttRecognitionResult()

    data class Unavailable(val reason: String) : SttRecognitionResult()
}

internal enum class SttModelArchitecture {
    GIGAAM_NEMO_CTC,
    NEMO_TRANSDUCER,
    SENSE_VOICE
}

/**
 * Локальный офлайн-распознаватель речи поверх `sherpa-onnx` (`GigaAM v3 Russian CTC` или
 * `SenseVoiceSmall int8`) с безопасным фолбэком в JVM-тестах или до загрузки весов.
 * Аудио передаётся строго в оперативной памяти (I-12).
 */
object OfflineSpeechRecognizer {
    private const val DEFAULT_SAMPLE_RATE_HZ: Int = 16_000

    internal interface SttBackend {
        val modelId: String
        fun transcribe(pcmFloatMono16k: FloatArray, sampleRateHz: Int): String
        fun release()
    }

    private class SherpaOfflineSttBackend(
        override val modelId: String,
        modelDir: File,
        arch: SttModelArchitecture
    ) : SttBackend {
        private val recognizer = OfflineRecognizer(
            assetManager = null,
            config = buildOfflineRecognizerConfig(modelDir, arch)
        )

        override fun transcribe(pcmFloatMono16k: FloatArray, sampleRateHz: Int): String {
            val stream = recognizer.createStream()
            return try {
                stream.acceptWaveform(pcmFloatMono16k, sampleRateHz)
                recognizer.decode(stream)
                recognizer.getResult(stream).text.trim()
            } finally {
                stream.release()
            }
        }

        override fun release() {
            recognizer.release()
        }
    }

    @Volatile
    private var sttBackend: SttBackend? = null

    private val sttLock = Any()

    @VisibleForTesting
    internal fun setBackendForTest(backend: SttBackend?) {
        synchronized(sttLock) {
            sttBackend?.release()
            sttBackend = backend
        }
    }

    internal fun detectArchitecture(modelId: String, modelDir: File): SttModelArchitecture? {
        if (!LocalModelManager.hasSttModelFiles(modelDir)) return null
        val enc = File(modelDir, "encoder.int8.onnx")
        val dec = File(modelDir, "decoder.onnx")
        val join = File(modelDir, "joiner.onnx")
        if (enc.isFile && dec.isFile && join.isFile) {
            return SttModelArchitecture.NEMO_TRANSDUCER
        }
        return if (modelId.contains("sense-voice", ignoreCase = true)) {
            SttModelArchitecture.SENSE_VOICE
        } else {
            SttModelArchitecture.GIGAAM_NEMO_CTC
        }
    }

    internal fun buildOfflineRecognizerConfig(
        modelDir: File,
        arch: SttModelArchitecture
    ): OfflineRecognizerConfig {
        val tokensPath = File(modelDir, "tokens.txt").absolutePath
        val int8Model = File(modelDir, "model.int8.onnx")
        val fp32Model = File(modelDir, "model.onnx")
        val primaryModelPath = (if (int8Model.isFile) int8Model else fp32Model).absolutePath

        val modelConfig = when (arch) {
            SttModelArchitecture.SENSE_VOICE -> OfflineModelConfig(
                senseVoice = OfflineSenseVoiceModelConfig(
                    model = primaryModelPath,
                    language = "auto",
                    useInverseTextNormalization = true
                ),
                tokens = tokensPath,
                numThreads = 2,
                provider = "cpu"
            )
            SttModelArchitecture.NEMO_TRANSDUCER -> OfflineModelConfig(
                transducer = OfflineTransducerModelConfig(
                    encoder = File(modelDir, "encoder.int8.onnx").absolutePath,
                    decoder = File(modelDir, "decoder.onnx").absolutePath,
                    joiner = File(modelDir, "joiner.onnx").absolutePath
                ),
                tokens = tokensPath,
                modelType = "nemo_transducer",
                numThreads = 2,
                provider = "cpu"
            )
            SttModelArchitecture.GIGAAM_NEMO_CTC -> OfflineModelConfig(
                nemo = OfflineNemoEncDecCtcModelConfig(
                    model = primaryModelPath
                ),
                tokens = tokensPath,
                numThreads = 2,
                provider = "cpu"
            )
        }

        return OfflineRecognizerConfig(
            featConfig = FeatureConfig(sampleRate = DEFAULT_SAMPLE_RATE_HZ, featureDim = 80),
            modelConfig = modelConfig,
            decodingMethod = "greedy_search"
        )
    }

    fun isReady(): Boolean = sttBackend != null

    fun initialize(context: Context): Boolean {
        synchronized(sttLock) {
            if (sttBackend != null) return true
            val resolved = LocalModelManager.resolveExtractedSttModelDir(context) ?: return false
            val (entry, dir) = resolved
            val arch = detectArchitecture(entry.id, dir) ?: return false
            return try {
                sttBackend = SherpaOfflineSttBackend(entry.id, dir, arch)
                true
            } catch (_: Throwable) {
                false
            }
        }
    }

    fun transcribeInMemory(
        pcmFloatMono16k: FloatArray,
        sampleRateHz: Int = DEFAULT_SAMPLE_RATE_HZ,
        context: Context? = null
    ): SttRecognitionResult {
        if (pcmFloatMono16k.isEmpty()) {
            return SttRecognitionResult.Empty
        }
        if (context != null && sttBackend == null) {
            initialize(context)
        }
        val backend = sttBackend
            ?: return SttRecognitionResult.Unavailable(
                "Локальная STT-модель (GigaAM/SenseVoice) не загружена; используйте системный офлайн-ввод"
            )
        val t0 = System.nanoTime()
        return try {
            val text = backend.transcribe(pcmFloatMono16k, sampleRateHz).trim()
            val elapsedMs = ((System.nanoTime() - t0) / 1_000_000L).coerceAtLeast(0L)
            if (text.isEmpty()) {
                SttRecognitionResult.Empty
            } else {
                SttRecognitionResult.Success(
                    text = text,
                    modelId = backend.modelId,
                    isNeuralOnnx = true,
                    latencyMs = elapsedMs
                )
            }
        } catch (t: Throwable) {
            SttRecognitionResult.Unavailable(t.message ?: "Сбой локального STT-инференса")
        }
    }

    fun release() {
        synchronized(sttLock) {
            try {
                sttBackend?.release()
            } catch (_: Exception) {
            } finally {
                sttBackend = null
            }
        }
    }
}
