package uz.tingeai.argon.llm

import android.content.Context
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject
import uniffi.argon_core.ArgonCore
import uniffi.argon_core.LlmInfo
import uniffi.argon_core.LlmParams
import uniffi.argon_core.ModelKind
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest

data class ModelCatalogEntry(
    val id: String,
    val kind: String,
    val url: String,
    val sha256: String,
    val sizeBytes: Long,
    val license: String,
    val source: String
)

sealed class ModelDownloadState {
    data object Idle : ModelDownloadState()
    data class Downloading(val downloadedBytes: Long, val totalBytes: Long) : ModelDownloadState()
    data object Verifying : ModelDownloadState()
    data class Ready(val file: File, val sha256: String) : ModelDownloadState()
    data class Error(val message: String) : ModelDownloadState()
}

object LocalModelManager {
    const val DEFAULT_MODEL_FILENAME = "Qwen3-1.7B-Q4_K_M.gguf"

    fun parseLlmCatalogEntry(modelsJson: String): ModelCatalogEntry? {
        val root = JSONObject(modelsJson)
        val arr = root.optJSONArray("models") ?: return null
        for (i in 0 until arr.length()) {
            val obj = arr.optJSONObject(i) ?: continue
            if (obj.optString("kind") == "LLM") {
                return ModelCatalogEntry(
                    id = obj.optString("id"),
                    kind = obj.optString("kind"),
                    url = obj.optString("url"),
                    sha256 = obj.optString("sha256"),
                    sizeBytes = obj.optLong("size_bytes", 0L),
                    license = obj.optString("license", "Apache-2.0"),
                    source = obj.optString("source", "huggingface.co")
                )
            }
        }
        return null
    }

    fun recommendMobileLlmParams(
        availableCores: Int = Runtime.getRuntime().availableProcessors()
    ): LlmParams {
        val threads = (availableCores / 2).coerceIn(2, 6).toUInt()
        return LlmParams(
            nCtx = 1024u,
            nThreads = threads,
            maxTokens = 64u,
            temperature = 0.0f
        )
    }

    fun readCatalogFromAssets(context: Context): ModelCatalogEntry? {
        return try {
            val raw = context.assets.open("config/models.json")
                .bufferedReader(Charsets.UTF_8)
                .use { it.readText() }
            parseLlmCatalogEntry(raw)
        } catch (_: Exception) {
            null
        }
    }

    fun resolveLocalModelFile(context: Context): File? {
        val internal = File(File(context.filesDir, "models"), DEFAULT_MODEL_FILENAME)
        if (internal.exists() && internal.isFile && internal.length() > 100_000_000L) {
            return internal
        }
        val external = context.getExternalFilesDir("models")?.let { File(it, DEFAULT_MODEL_FILENAME) }
        if (external != null && external.exists() && external.isFile && external.length() > 100_000_000L) {
            return external
        }
        return null
    }

    fun computeSha256Hex(file: File): String {
        val digest = MessageDigest.getInstance("SHA-256")
        val buf = ByteArray(64 * 1024)
        FileInputStream(file).use { input ->
            while (true) {
                val read = input.read(buf)
                if (read <= 0) break
                digest.update(buf, 0, read)
            }
        }
        return digest.digest().joinToString("") { "%02x".format(it) }
    }

    suspend fun downloadAndVerifyLlm(
        context: Context,
        core: ArgonCore,
        onProgress: (ModelDownloadState) -> Unit
    ): Result<File> = withContext(Dispatchers.IO) {
        try {
            val entry = readCatalogFromAssets(context)
                ?: return@withContext Result.failure(IllegalStateException("Каталог models.json не найден"))

            val modelsDir = File(context.filesDir, "models").apply { mkdirs() }
            val destFile = File(modelsDir, DEFAULT_MODEL_FILENAME)
            val partFile = File(modelsDir, "$DEFAULT_MODEL_FILENAME.part")

            if (destFile.exists() && destFile.length() == entry.sizeBytes) {
                onProgress(ModelDownloadState.Verifying)
                val actual = computeSha256Hex(destFile)
                if (actual.equals(entry.sha256, ignoreCase = true)) {
                    val nowSec = System.currentTimeMillis() / 1000L
                    core.registerModel(
                        ModelKind.LLM,
                        entry.id,
                        destFile.absolutePath,
                        actual,
                        destFile.length(),
                        entry.license,
                        nowSec
                    )
                    val ready = ModelDownloadState.Ready(destFile, actual)
                    onProgress(ready)
                    return@withContext Result.success(destFile)
                } else {
                    destFile.delete()
                }
            }

            val existingPart = if (partFile.exists()) partFile.length() else 0L
            val conn = (URL(entry.url).openConnection() as HttpURLConnection).apply {
                connectTimeout = 20_000
                readTimeout = 30_000
                instanceFollowRedirects = true
                if (existingPart > 0L) {
                    setRequestProperty("Range", "bytes=$existingPart-")
                }
            }

            conn.connect()
            val code = conn.responseCode
            val appendMode = (code == HttpURLConnection.HTTP_PARTIAL && existingPart > 0L)
            if (code !in 200..299) {
                conn.disconnect()
                val msg = "Ошибка загрузки модели (HTTP $code)"
                onProgress(ModelDownloadState.Error(msg))
                return@withContext Result.failure(IllegalStateException(msg))
            }

            var downloaded = if (appendMode) existingPart else 0L
            val total = if (entry.sizeBytes > 0L) entry.sizeBytes else conn.contentLengthLong

            conn.inputStream.use { input ->
                FileOutputStream(partFile, appendMode).use { output ->
                    val buffer = ByteArray(64 * 1024)
                    var lastReport = 0L
                    while (true) {
                        val read = input.read(buffer)
                        if (read <= 0) break
                        output.write(buffer, 0, read)
                        downloaded += read
                        if (downloaded - lastReport >= 1_048_576L || downloaded == total) {
                            lastReport = downloaded
                            onProgress(ModelDownloadState.Downloading(downloaded, total))
                        }
                    }
                    output.flush()
                }
            }
            conn.disconnect()

            onProgress(ModelDownloadState.Verifying)
            val actualSha = computeSha256Hex(partFile)
            if (!actualSha.equals(entry.sha256, ignoreCase = true)) {
                partFile.delete()
                val err = "Контрольная сумма SHA-256 не совпала (файл повреждён)"
                onProgress(ModelDownloadState.Error(err))
                return@withContext Result.failure(IllegalStateException(err))
            }

            if (destFile.exists()) destFile.delete()
            if (!partFile.renameTo(destFile)) {
                val err = "Не удалось сохранить файл модели"
                onProgress(ModelDownloadState.Error(err))
                return@withContext Result.failure(IllegalStateException(err))
            }

            val nowSec = System.currentTimeMillis() / 1000L
            val host = try {
                URL(entry.url).host
            } catch (_: Exception) {
                "huggingface.co"
            }
            core.logNetworkEvent(host, "MODEL_DOWNLOAD", destFile.length(), nowSec)
            core.registerModel(
                ModelKind.LLM,
                entry.id,
                destFile.absolutePath,
                actualSha,
                destFile.length(),
                entry.license,
                nowSec
            )

            onProgress(ModelDownloadState.Ready(destFile, actualSha))
            Result.success(destFile)
        } catch (e: Exception) {
            val msg = e.message ?: "Сбой загрузки модели"
            onProgress(ModelDownloadState.Error(msg))
            Result.failure(e)
        }
    }

    suspend fun loadModelIfPresent(context: Context, core: ArgonCore): Result<LlmInfo> =
        withContext(Dispatchers.IO) {
            try {
                val modelFile = resolveLocalModelFile(context)
                    ?: return@withContext Result.failure(IllegalStateException("Файл GGUF не найден на устройстве"))
                val info = core.llmLoad(modelFile.absolutePath, recommendMobileLlmParams())
                Result.success(info)
            } catch (e: Exception) {
                Result.failure(e)
            }
        }
}
