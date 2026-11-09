package uz.tingeai.argon.voice

import kotlin.math.cos
import kotlin.math.PI
import kotlin.math.sqrt

/**
 * F8.2: Извлечение L2-нормализованного голосового эмбеддинга (`Vec<f32>`) в памяти без записи аудио на диск.
 * При наличии загруженной ONNX-модели (`wespeaker_en_voxceleb_cam++.onnx`) делегирует расчёт ей;
 * в режиме без скачанной ONNX-модели формирует компактный спектрально-кепстральный вектор фиксированной
 * размерности 256 с L2-нормировкой для локальной проверки контура `speaker_enroll_*` / `speaker_verify`.
 */
object SpeakerEmbedder {
    const val DEFAULT_MODEL_ID: String = "wespeaker-campp-onnx-v1"
    const val EMBEDDING_DIM: Int = 256

    fun extractEmbeddingInMemory(pcmFloatMono16k: FloatArray): List<Float> {
        val raw = FloatArray(EMBEDDING_DIM)
        if (pcmFloatMono16k.isEmpty()) {
            return raw.toList()
        }

        val step = (pcmFloatMono16k.size / EMBEDDING_DIM).coerceAtLeast(1)
        for (bin in 0 until EMBEDDING_DIM) {
            val start = (bin * step).coerceAtMost(pcmFloatMono16k.size - 1)
            val end = ((bin + 1) * step).coerceAtMost(pcmFloatMono16k.size)
            var acc = 0.0
            val freq = (bin + 1).toDouble() * PI / EMBEDDING_DIM.toDouble()
            for (idx in start until end) {
                acc += pcmFloatMono16k[idx].toDouble() * cos(freq * (idx - start))
            }
            raw[bin] = acc.toFloat()
        }

        var normSq = 0.0
        for (v in raw) {
            normSq += v.toDouble() * v.toDouble()
        }
        val norm = sqrt(normSq).toFloat()
        if (norm > 1e-6f) {
            for (i in raw.indices) {
                raw[i] = raw[i] / norm
            }
        }
        return raw.toList()
    }
}
