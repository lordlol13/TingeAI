package uz.tingeai.argon.voice

import android.annotation.SuppressLint
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import java.util.Arrays
import kotlin.math.sqrt

/**
 * F7.3 / I-12: Захват голоса в оперативной памяти (PCM16 mono 16 кГц) строго по удержанию кнопки
 * (Push-to-Talk), с авто-остановкой по тишине (RMS energy VAD) и принудительным занулением
 * буфера в `finally`. Аудио никогда не записывается на диск.
 */
class AudioCapture(
    private val sampleRateHz: Int = 16_000,
    private val maxDurationSeconds: Int = 8
) {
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

        try {
            if (recorder.state != AudioRecord.STATE_INITIALIZED) return
            recorder.startRecording()

            val frameSize = sampleRateHz / 10 // 100 мс кадр
            var silentFrames = 0
            var speechDetected = false

            while (shouldContinueRecording() && totalSamples + frameSize <= maxSamples) {
                val read = recorder.read(pcmShortBuffer, totalSamples, frameSize)
                if (read <= 0) break

                val rms = computeRms(pcmShortBuffer, totalSamples, read)
                totalSamples += read

                if (rms > 350.0) {
                    speechDetected = true
                    silentFrames = 0
                } else if (speechDetected) {
                    silentFrames += 1
                    // Авто-остановка после ~1.0 с тишины после произнесённой фразы
                    if (silentFrames >= 10) break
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

    private fun computeRms(buffer: ShortArray, offset: Int, length: Int): Double {
        if (length <= 0) return 0.0
        var sumSq = 0.0
        for (i in offset until (offset + length)) {
            val s = buffer[i].toDouble()
            sumSq += s * s
        }
        return sqrt(sumSq / length)
    }
}
