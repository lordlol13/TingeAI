package uz.tingeai.argon.voice

import android.content.Context
import androidx.annotation.VisibleForTesting
import com.k2fsa.sherpa.onnx.SpeakerEmbeddingExtractor
import com.k2fsa.sherpa.onnx.SpeakerEmbeddingExtractorConfig
import uz.tingeai.argon.llm.LocalModelManager
import java.io.File
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.ln
import kotlin.math.log10
import kotlin.math.pow
import kotlin.math.roundToInt
import kotlin.math.sin
import kotlin.math.sqrt

data class SpeakerEmbeddingResult(
    val embedding: List<Float>,
    val modelId: String,
    val isNeuralOnnx: Boolean
)

/**
 * F8.2: Гибридный локальный извлекатель эмбеддингов говорящего (строго в RAM, без записи аудио на диск):
 * - При наличии скачанной ONNX-модели CAM++ (`wespeaker_en_voxceleb_CAM++_LM.onnx` или
 *   `3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx`) и нативного рантайма `sherpa-onnx`
 *   использует нейросетевую модель [extractEmbeddingWithMetadata].
 * - В JVM unit-тестах и до загрузки ONNX-весов честно работает на детерминированном
 *   256-мерном спектрально-кепстральном дескрипторе ([IS_NEURAL_ONNX_MODEL] == `false`).
 */
object SpeakerEmbedder {
    const val DEFAULT_MODEL_ID: String = "spectral-cepstral-heuristic-v1"
    const val IS_NEURAL_ONNX_MODEL: Boolean = false
    const val EMBEDDING_DIM: Int = 256

    private const val SAMPLE_RATE_HZ: Int = 16_000
    private const val FRAME_LEN: Int = 400 // 25 мс при 16 кГц
    private const val HOP_LEN: Int = 160 // 10 мс шаг (60 % перекрытие)
    private const val FFT_SIZE: Int = 512
    private const val SPECTRUM_BINS: Int = FFT_SIZE / 2 + 1 // 257 бинов (0..8000 Гц)
    private const val NUM_MEL_BANDS: Int = 60
    private const val NUM_CEPSTRAL: Int = 30
    private const val PRE_EMPHASIS: Double = 0.97
    private const val LOG_COMPRESSION_ALPHA: Double = 100.0
    private const val MIN_ACTIVE_ENERGY: Double = 1e-10
    private const val RELATIVE_ENERGY_FLOOR: Double = 0.01

    internal interface NeuralSpeakerBackend {
        val modelId: String
        val embeddingDim: Int
        fun computeEmbedding(pcmFloatMono16k: FloatArray, sampleRateHz: Int): FloatArray?
        fun release()
    }

    private class SherpaCamPlusBackend(
        override val modelId: String,
        modelFile: File
    ) : NeuralSpeakerBackend {
        private val extractor = SpeakerEmbeddingExtractor(
            assetManager = null,
            config = SpeakerEmbeddingExtractorConfig(
                model = modelFile.absolutePath,
                numThreads = 2,
                debug = false,
                provider = "cpu"
            )
        )

        override val embeddingDim: Int = extractor.dim()

        override fun computeEmbedding(pcmFloatMono16k: FloatArray, sampleRateHz: Int): FloatArray? {
            val stream = extractor.createStream()
            return try {
                stream.acceptWaveform(pcmFloatMono16k, sampleRateHz)
                if (!extractor.isReady(stream)) {
                    null
                } else {
                    extractor.compute(stream)
                }
            } finally {
                stream.release()
            }
        }

        override fun release() {
            extractor.release()
        }
    }

    @Volatile
    private var neuralBackend: NeuralSpeakerBackend? = null

    private val neuralLock = Any()

    private class MelFilterbank(
        val minBins: IntArray,
        val maxBins: IntArray,
        val weights: Array<DoubleArray>
    )

    private class FloatArrayList(private val data: FloatArray) : AbstractList<Float>(), RandomAccess {
        override val size: Int get() = data.size
        override fun get(index: Int): Float = data[index]

        fun rawArray(): FloatArray = data
    }

    private val hannWindow: DoubleArray = DoubleArray(FRAME_LEN) { i ->
        0.5 * (1.0 - cos(2.0 * PI * i.toDouble() / (FRAME_LEN - 1).toDouble()))
    }

    private val bitReversal: IntArray = buildBitReversalTable(FFT_SIZE)
    private val melFilterbank: MelFilterbank = buildMelFilterbank()
    private val dctMatrix: Array<DoubleArray> = buildDctMatrix()
    private val zeroEmbeddingArray: FloatArray = FloatArray(EMBEDDING_DIM)
    private val zeroEmbeddingList: List<Float> = FloatArrayList(zeroEmbeddingArray)

    // Границы частотных диапазонов в индексах бинов БПФ (шаг 16000 / 512 = 31.25 Гц)
    private val lowBandMaxBin: Int = (500.0 * FFT_SIZE / SAMPLE_RATE_HZ).roundToInt().coerceIn(1, SPECTRUM_BINS - 1)
    private val midBandMaxBin: Int = (2500.0 * FFT_SIZE / SAMPLE_RATE_HZ).roundToInt().coerceIn(lowBandMaxBin + 1, SPECTRUM_BINS - 1)

    @VisibleForTesting
    internal fun melFilterBinRange(bandIndex: Int): IntRange {
        return melFilterbank.minBins[bandIndex]..melFilterbank.maxBins[bandIndex]
    }

    @VisibleForTesting
    internal fun setNeuralBackendForTest(backend: NeuralSpeakerBackend?) {
        synchronized(neuralLock) {
            neuralBackend?.release()
            neuralBackend = backend
        }
    }

    fun isNeuralOnnxReady(): Boolean = neuralBackend != null

    fun activeModelId(): String = neuralBackend?.modelId ?: DEFAULT_MODEL_ID

    fun initializeNeuralExtractor(context: Context): Boolean {
        synchronized(neuralLock) {
            if (neuralBackend != null) return true
            val resolved = LocalModelManager.resolveLocalArtifactByKind(context, "SPEAKER_EMBEDDING")
                ?: return false
            val (entry, modelFile) = resolved
            return try {
                neuralBackend = SherpaCamPlusBackend(entry.id, modelFile)
                true
            } catch (_: Throwable) {
                false
            }
        }
    }

    fun closeNeuralExtractor() {
        synchronized(neuralLock) {
            try {
                neuralBackend?.release()
            } catch (_: Exception) {
            } finally {
                neuralBackend = null
            }
        }
    }

    /**
     * Извлекает эмбеддинг с использованием загруженной ONNX-модели CAM++ (если доступна) или
     * безопасным фолбэком на 256-мерный спектрально-кепстральный дескриптор.
     */
    fun extractEmbeddingWithMetadata(
        pcmFloatMono16k: FloatArray,
        context: Context? = null
    ): SpeakerEmbeddingResult {
        if (context != null && neuralBackend == null) {
            initializeNeuralExtractor(context)
        }
        val backend = neuralBackend
        if (backend != null && hasSufficientSignalEnergy(pcmFloatMono16k)) {
            val sanitized = sanitizeWaveform(pcmFloatMono16k)
            val rawNeural = try {
                backend.computeEmbedding(sanitized, SAMPLE_RATE_HZ)
            } catch (_: Throwable) {
                null
            }
            if (rawNeural != null && rawNeural.isNotEmpty()) {
                val normalized = l2Normalize(rawNeural)
                if (normalized != null) {
                    return SpeakerEmbeddingResult(
                        embedding = FloatArrayList(normalized),
                        modelId = backend.modelId,
                        isNeuralOnnx = true
                    )
                }
            }
        }
        return SpeakerEmbeddingResult(
            embedding = extractEmbeddingInMemory(pcmFloatMono16k),
            modelId = DEFAULT_MODEL_ID,
            isNeuralOnnx = false
        )
    }

    /**
     * Извлекает 256-мерный L2-нормализованный вектор признаков говорящего строго в памяти.
     * Для пустого или полностью тихого буфера возвращает нулевой вектор длины [EMBEDDING_DIM].
     */
    fun extractEmbeddingInMemory(pcmFloatMono16k: FloatArray): List<Float> {
        val raw = extractEmbeddingArrayInMemory(pcmFloatMono16k)
        return if (raw === zeroEmbeddingArray) zeroEmbeddingList else FloatArrayList(raw)
    }

    /**
     * Примитивный вариант [extractEmbeddingInMemory] без боксинга 256 `Float` в `List<Float>`.
     */
    fun extractEmbeddingArrayInMemory(pcmFloatMono16k: FloatArray): FloatArray {
        if (pcmFloatMono16k.isEmpty()) {
            return zeroEmbeddingArray
        }

        // Формируем число 25 мс кадров с шагом 10 мс без лишней аллокации IntArray
        val frameCount = if (pcmFloatMono16k.size <= FRAME_LEN) {
            1
        } else {
            (pcmFloatMono16k.size - FRAME_LEN) / HOP_LEN + 1
        }

        // Вычисляем энергию каждого кадра, чтобы отсечь тишину (инвариантность к паузам и сдвигам)
        val frameEnergies = DoubleArray(frameCount)
        var maxEnergy = 0.0
        for (f in 0 until frameCount) {
            val start = f * HOP_LEN
            val limit = minOf(FRAME_LEN, pcmFloatMono16k.size - start)
            var sumSq = 0.0
            for (i in 0 until limit) {
                val sample = sanitize(pcmFloatMono16k[start + i])
                sumSq += sample * sample
            }
            val energy = sumSq / FRAME_LEN.toDouble()
            frameEnergies[f] = energy
            if (energy > maxEnergy) {
                maxEnergy = energy
            }
        }

        if (maxEnergy <= MIN_ACTIVE_ENERGY) {
            return zeroEmbeddingArray
        }

        val energyThreshold = maxOf(MIN_ACTIVE_ENERGY, maxEnergy * RELATIVE_ENERGY_FLOOR)

        // Статистики по активным кадрам (алгоритм Уэлфорда / накопление сумм и сумм квадратов)
        val melSum = DoubleArray(NUM_MEL_BANDS)
        val melSqSum = DoubleArray(NUM_MEL_BANDS)
        val melDeltaSum = DoubleArray(NUM_MEL_BANDS)
        val prevMel = DoubleArray(NUM_MEL_BANDS)
        var hasPrevMel = false
        var deltaCount = 0

        val mfccSum = DoubleArray(NUM_CEPSTRAL)
        val mfccSqSum = DoubleArray(NUM_CEPSTRAL)

        // 8 скалярных акустических признаков на кадр
        val statSum = DoubleArray(8)
        val statSqSum = DoubleArray(8)

        val fftRe = DoubleArray(FFT_SIZE)
        val fftIm = DoubleArray(FFT_SIZE)
        val powerSpec = DoubleArray(SPECTRUM_BINS)
        val melLog = DoubleArray(NUM_MEL_BANDS)
        val melMinBins = melFilterbank.minBins
        val melMaxBins = melFilterbank.maxBins
        val melSparseWeights = melFilterbank.weights

        var activeFrames = 0

        for (f in 0 until frameCount) {
            if (frameEnergies[f] < energyThreshold) continue
            activeFrames++

            val start = f * HOP_LEN
            val limit = minOf(FRAME_LEN, pcmFloatMono16k.size - start)

            // 1. ZCR по сырому кадру + предыскажение и окно Ханна для БПФ
            var zcrCrossings = 0
            var prevRaw = 0.0
            for (i in 0 until FFT_SIZE) {
                fftRe[i] = 0.0
                fftIm[i] = 0.0
            }
            for (i in 0 until limit) {
                val cur = sanitize(pcmFloatMono16k[start + i])
                if (i > 0 && ((cur >= 0.0 && prevRaw < 0.0) || (cur < 0.0 && prevRaw >= 0.0))) {
                    zcrCrossings++
                }
                val preEmph = if (i == 0) cur else cur - PRE_EMPHASIS * prevRaw
                fftRe[i] = preEmph * hannWindow[i]
                prevRaw = cur
            }
            val zcr = if (limit > 1) zcrCrossings.toDouble() / (limit - 1).toDouble() else 0.0

            // 2. 512-точечное БПФ (in-place Radix-2 Cooley-Tukey)
            fftInPlace(fftRe, fftIm)

            // 3. Спектр мощности и глобальные спектральные характеристики
            var totalPower = 0.0
            var weightedBinSum = 0.0
            var lowPower = 0.0
            var midPower = 0.0
            var highPower = 0.0
            var logPowerSum = 0.0

            for (k in 0 until SPECTRUM_BINS) {
                val p = fftRe[k] * fftRe[k] + fftIm[k] * fftIm[k]
                powerSpec[k] = p
                totalPower += p
                weightedBinSum += k.toDouble() * p
                if (k <= lowBandMaxBin) {
                    lowPower += p
                } else if (k <= midBandMaxBin) {
                    midPower += p
                } else {
                    highPower += p
                }
                logPowerSum += ln(p + 1e-12)
            }

            val safeTotalPower = if (totalPower > 1e-12) totalPower else 1e-12
            val centroidBin = weightedBinSum / safeTotalPower
            val centroidNorm = centroidBin / (SPECTRUM_BINS - 1).toDouble()

            var spreadSum = 0.0
            var cumPower = 0.0
            var rolloffBin = SPECTRUM_BINS - 1
            val rolloffTarget = 0.85 * totalPower
            var rolloffFound = false
            for (k in 0 until SPECTRUM_BINS) {
                val p = powerSpec[k]
                val diff = k.toDouble() - centroidBin
                spreadSum += diff * diff * p
                cumPower += p
                if (!rolloffFound && cumPower >= rolloffTarget) {
                    rolloffBin = k
                    rolloffFound = true
                }
            }
            val bandwidthNorm = sqrt(spreadSum / safeTotalPower) / (SPECTRUM_BINS - 1).toDouble()
            val rolloffNorm = rolloffBin.toDouble() / (SPECTRUM_BINS - 1).toDouble()

            val arithMean = safeTotalPower / SPECTRUM_BINS.toDouble()
            val geomMean = exp(logPowerSum / SPECTRUM_BINS.toDouble())
            val flatness = (geomMean / (arithMean + 1e-12)).coerceIn(0.0, 1.0)

            val lowRatio = lowPower / safeTotalPower
            val midRatio = midPower / safeTotalPower
            val highRatio = highPower / safeTotalPower

            accumulateStat(statSum, statSqSum, 0, zcr)
            accumulateStat(statSum, statSqSum, 1, centroidNorm)
            accumulateStat(statSum, statSqSum, 2, bandwidthNorm)
            accumulateStat(statSum, statSqSum, 3, rolloffNorm)
            accumulateStat(statSum, statSqSum, 4, flatness)
            accumulateStat(statSum, statSqSum, 5, lowRatio)
            accumulateStat(statSum, statSqSum, 6, midRatio)
            accumulateStat(statSum, statSqSum, 7, highRatio)

            // 4. 60-полосный разреженный мел-фильтрбанк по заранее вычисленным [minBin..maxBin]
            var melBandPowerSum = 0.0
            for (m in 0 until NUM_MEL_BANDS) {
                val minBin = melMinBins[m]
                val maxBin = melMaxBins[m]
                val weights = melSparseWeights[m]
                var bandP = 0.0
                var wIdx = 0
                for (k in minBin..maxBin) {
                    bandP += weights[wIdx++] * powerSpec[k]
                }
                melLog[m] = bandP
                melBandPowerSum += bandP
            }

            val safeMelTotal = if (melBandPowerSum > 1e-12) melBandPowerSum else 1e-12
            for (m in 0 until NUM_MEL_BANDS) {
                val normBand = melLog[m] / safeMelTotal
                val logE = ln(1.0 + LOG_COMPRESSION_ALPHA * normBand)
                melLog[m] = logE
                melSum[m] += logE
                melSqSum[m] += logE * logE
                if (hasPrevMel) {
                    melDeltaSum[m] += abs(logE - prevMel[m])
                }
                prevMel[m] = logE
            }
            if (hasPrevMel) {
                deltaCount++
            }
            hasPrevMel = true

            // 5. DCT-II кепстральные коэффициенты (MFCC 1..30)
            for (c in 0 until NUM_CEPSTRAL) {
                val row = dctMatrix[c]
                var acc = 0.0
                for (m in 0 until NUM_MEL_BANDS) {
                    acc += row[m] * melLog[m]
                }
                mfccSum[c] += acc
                mfccSqSum[c] += acc * acc
            }
        }

        if (activeFrames == 0) {
            return zeroEmbeddingArray
        }

        val out = FloatArray(EMBEDDING_DIM)
        val invFrames = 1.0 / activeFrames.toDouble()
        val invDeltas = if (deltaCount > 0) 1.0 / deltaCount.toDouble() else 0.0

        // Заполняем 256 измерений:
        // [0..59]: среднее лог-энергий мел-полос
        // [60..119]: СКО лог-энергий мел-полос
        // [120..179]: средний модуль дельты мел-полос
        for (m in 0 until NUM_MEL_BANDS) {
            val mean = melSum[m] * invFrames
            val variance = (melSqSum[m] * invFrames - mean * mean).coerceAtLeast(0.0)
            out[m] = mean.toFloat()
            out[60 + m] = sqrt(variance).toFloat()
            out[120 + m] = (melDeltaSum[m] * invDeltas).toFloat()
        }

        // [180..209]: среднее MFCC 1..30
        // [210..239]: СКО MFCC 1..30
        for (c in 0 until NUM_CEPSTRAL) {
            val mean = mfccSum[c] * invFrames
            val variance = (mfccSqSum[c] * invFrames - mean * mean).coerceAtLeast(0.0)
            out[180 + c] = mean.toFloat()
            out[210 + c] = sqrt(variance).toFloat()
        }

        // [240..255]: 8 глобальных акустических статистик (среднее и СКО)
        for (s in 0 until 8) {
            val mean = statSum[s] * invFrames
            val variance = (statSqSum[s] * invFrames - mean * mean).coerceAtLeast(0.0)
            out[240 + s * 2] = mean.toFloat()
            out[240 + s * 2 + 1] = sqrt(variance).toFloat()
        }

        return l2Normalize(out) ?: zeroEmbeddingArray
    }

    /**
     * Косинусное сходство двух векторов одинаковой размерности (в диапазоне [-1, 1]).
     */
    fun cosineSimilarity(a: List<Float>, b: List<Float>): Float {
        if (a is FloatArrayList && b is FloatArrayList) {
            return cosineSimilarityArray(a.rawArray(), b.rawArray())
        }
        if (a.isEmpty() || a.size != b.size) return 0f
        var dot = 0.0
        var normA = 0.0
        var normB = 0.0
        for (i in a.indices) {
            val av = a[i].toDouble()
            val bv = b[i].toDouble()
            dot += av * bv
            normA += av * av
            normB += bv * bv
        }
        val denom = sqrt(normA * normB)
        return if (denom > 1e-12) (dot / denom).toFloat() else 0f
    }

    /**
     * Косинусное сходство двух примитивных `FloatArray` без боксинга элементов.
     */
    fun cosineSimilarityArray(a: FloatArray, b: FloatArray): Float {
        if (a.isEmpty() || a.size != b.size) return 0f
        var dot = 0.0
        var normA = 0.0
        var normB = 0.0
        for (i in a.indices) {
            val av = a[i].toDouble()
            val bv = b[i].toDouble()
            dot += av * bv
            normA += av * av
            normB += bv * bv
        }
        val denom = sqrt(normA * normB)
        return if (denom > 1e-12) (dot / denom).toFloat() else 0f
    }

    private fun hasSufficientSignalEnergy(samples: FloatArray): Boolean {
        if (samples.isEmpty()) return false
        var sumSq = 0.0
        for (s in samples) {
            val v = sanitize(s)
            sumSq += v * v
        }
        return (sumSq / samples.size.toDouble()) > MIN_ACTIVE_ENERGY
    }

    private fun sanitizeWaveform(samples: FloatArray): FloatArray {
        return FloatArray(samples.size) { i ->
            val v = samples[i]
            if (v.isFinite()) v else 0.0f
        }
    }

    internal fun l2Normalize(vec: FloatArray): FloatArray? {
        if (vec.isEmpty()) return null
        val out = FloatArray(vec.size)
        var normSq = 0.0
        for (i in vec.indices) {
            val v = if (vec[i].isFinite()) vec[i].toDouble() else 0.0
            out[i] = v.toFloat()
            normSq += v * v
        }
        val norm = sqrt(normSq).toFloat()
        if (norm <= 1e-6f) return null
        for (i in out.indices) {
            out[i] = out[i] / norm
        }
        return out
    }

    private fun sanitize(sample: Float): Double {
        return if (sample.isFinite()) sample.toDouble() else 0.0
    }

    private fun accumulateStat(sum: DoubleArray, sqSum: DoubleArray, index: Int, value: Double) {
        sum[index] += value
        sqSum[index] += value * value
    }

    private fun buildBitReversalTable(n: Int): IntArray {
        val bits = Integer.numberOfTrailingZeros(n)
        return IntArray(n) { i ->
            Integer.reverse(i) ushr (32 - bits)
        }
    }

    private fun fftInPlace(re: DoubleArray, im: DoubleArray) {
        val n = re.size
        for (i in 0 until n) {
            val j = bitReversal[i]
            if (j > i) {
                val tmpRe = re[i]
                re[i] = re[j]
                re[j] = tmpRe
                val tmpIm = im[i]
                im[i] = im[j]
                im[j] = tmpIm
            }
        }

        var len = 2
        while (len <= n) {
            val half = len ushr 1
            val angle = -2.0 * PI / len.toDouble()
            val wLenRe = cos(angle)
            val wLenIm = sin(angle)
            var i = 0
            while (i < n) {
                var wRe = 1.0
                var wIm = 0.0
                for (j in 0 until half) {
                    val uRe = re[i + j]
                    val uIm = im[i + j]
                    val idxV = i + j + half
                    val vRe = re[idxV] * wRe - im[idxV] * wIm
                    val vIm = re[idxV] * wIm + im[idxV] * wRe
                    re[i + j] = uRe + vRe
                    im[i + j] = uIm + vIm
                    re[idxV] = uRe - vRe
                    im[idxV] = uIm - vIm
                    val nextWRe = wRe * wLenRe - wIm * wLenIm
                    wIm = wRe * wLenIm + wIm * wLenRe
                    wRe = nextWRe
                }
                i += len
            }
            len = len shl 1
        }
    }

    private fun hzToMel(hz: Double): Double = 2595.0 * log10(1.0 + hz / 700.0)

    private fun melToHz(mel: Double): Double = 700.0 * (10.0.pow(mel / 2595.0) - 1.0)

    private fun buildMelFilterbank(): MelFilterbank {
        val lowMel = hzToMel(60.0)
        val highMel = hzToMel(7600.0)
        val melPoints = DoubleArray(NUM_MEL_BANDS + 2) { i ->
            lowMel + (highMel - lowMel) * i.toDouble() / (NUM_MEL_BANDS + 1).toDouble()
        }
        val binPoints = DoubleArray(NUM_MEL_BANDS + 2) { i ->
            melToHz(melPoints[i]) * FFT_SIZE.toDouble() / SAMPLE_RATE_HZ.toDouble()
        }

        val minBins = IntArray(NUM_MEL_BANDS)
        val maxBins = IntArray(NUM_MEL_BANDS)
        val sparseWeights = Array(NUM_MEL_BANDS) { DoubleArray(0) }
        val scratch = DoubleArray(SPECTRUM_BINS)

        for (m in 0 until NUM_MEL_BANDS) {
            val left = binPoints[m]
            val center = binPoints[m + 1]
            val right = binPoints[m + 2]
            var sumW = 0.0
            var firstNonZero = -1
            var lastNonZero = -1

            for (k in 1 until SPECTRUM_BINS) {
                val kf = k.toDouble()
                val w = when {
                    kf > left && kf <= center && center > left -> (kf - left) / (center - left)
                    kf > center && kf < right && right > center -> (right - kf) / (right - center)
                    else -> 0.0
                }
                scratch[k] = w
                if (w > 0.0) {
                    if (firstNonZero < 0) firstNonZero = k
                    lastNonZero = k
                    sumW += w
                }
            }

            if (sumW <= 1e-9 || firstNonZero < 0) {
                val nearest = center.roundToInt().coerceIn(1, SPECTRUM_BINS - 1)
                minBins[m] = nearest
                maxBins[m] = nearest
                sparseWeights[m] = doubleArrayOf(1.0)
            } else {
                minBins[m] = firstNonZero
                maxBins[m] = lastNonZero
                val len = lastNonZero - firstNonZero + 1
                sparseWeights[m] = DoubleArray(len) { idx ->
                    scratch[firstNonZero + idx] / sumW
                }
            }
        }
        return MelFilterbank(minBins, maxBins, sparseWeights)
    }

    private fun buildDctMatrix(): Array<DoubleArray> {
        val scale = sqrt(2.0 / NUM_MEL_BANDS.toDouble())
        return Array(NUM_CEPSTRAL) { c ->
            val k = (c + 1).toDouble() // c_1..c_30 (пропускаем постоянную составляющую c_0)
            DoubleArray(NUM_MEL_BANDS) { m ->
                scale * cos(PI * k * (m + 0.5) / NUM_MEL_BANDS.toDouble())
            }
        }
    }
}
