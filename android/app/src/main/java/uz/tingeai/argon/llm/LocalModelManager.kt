package uz.tingeai.argon.llm

import android.app.ActivityManager
import android.content.Context
import android.content.Intent
import android.content.SharedPreferences
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.StatFs
import android.speech.RecognizerIntent
import androidx.annotation.VisibleForTesting
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import org.apache.commons.compress.archivers.tar.TarArchiveInputStream
import org.apache.commons.compress.compressors.bzip2.BZip2CompressorInputStream
import org.json.JSONObject
import uniffi.argon_core.ArgonCore
import uniffi.argon_core.ArgonCoreInterface
import uniffi.argon_core.LlmInfo
import uniffi.argon_core.LlmParams
import uniffi.argon_core.ModelKind
import java.io.BufferedInputStream
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.security.MessageDigest
import java.util.Locale
import java.util.concurrent.ConcurrentHashMap
import kotlin.coroutines.CoroutineContext

data class ModelCatalogEntry(
    val id: String,
    val kind: String,
    val url: String,
    val sha256: String,
    val sizeBytes: Long,
    val license: String,
    val source: String,
    val filename: String? = null,
    val checkedAt: String? = null
)

sealed class ModelDownloadState {
    data object Idle : ModelDownloadState()
    data class Downloading(val downloadedBytes: Long, val totalBytes: Long) : ModelDownloadState()
    data object Verifying : ModelDownloadState()
    data class Ready(val file: File, val sha256: String) : ModelDownloadState()
    data class Error(val message: String) : ModelDownloadState()
}

enum class NetworkMeteredState {
    UNMETERED,
    METERED,
    OFFLINE,
    UNKNOWN
}

data class NetworkDownloadPolicy(
    val allowMetered: Boolean = false,
    val largeDownloadThresholdBytes: Long = 100L * 1024L * 1024L
) {
    fun shouldBlock(modelSizeBytes: Long, networkState: NetworkMeteredState): Boolean {
        if (networkState == NetworkMeteredState.OFFLINE) return true
        if (allowMetered) return false
        if (networkState != NetworkMeteredState.METERED) return false
        return modelSizeBytes <= 0L || modelSizeBytes >= largeDownloadThresholdBytes
    }
}

data class StoragePreflightResult(
    val sufficient: Boolean,
    val availableBytes: Long,
    val requiredBytes: Long,
    val missingBytes: Long
)

class InsufficientStorageException(message: String) : IllegalStateException(message)

class MeteredNetworkBlockedException(message: String) : IllegalStateException(message)

object LocalModelManager {
    const val DEFAULT_MODEL_FILENAME = "Qwen3-1.7B-Q4_K_M.gguf"
    const val PREFERRED_LLM_MODEL_ID = "qwen3.5-2b-q4_k_m"
    const val COMPACT_LLM_MODEL_ID = "qwen3.5-0.8b-q4_k_m"
    const val LEGACY_LLM_MODEL_ID = "qwen3-1.7b-q4_k_m"
    const val LOW_RAM_THRESHOLD_BYTES = 6L * 1024L * 1024L * 1024L
    const val STORAGE_SAFETY_BUFFER_BYTES = 500L * 1024L * 1024L
    const val QUARANTINE_DIR_NAME = "quarantine"

    private const val PREFS_MODEL_CACHE = "argon_verified_model_cache"
    private const val KEY_CACHED_MODEL_ID = "verified_model_id"
    private const val KEY_CACHED_PATH = "verified_model_path"
    private const val KEY_CACHED_SHA256 = "verified_model_sha256"
    private const val KEY_CACHED_SIZE_BYTES = "verified_model_size_bytes"
    private const val KEY_CACHED_LAST_MODIFIED_MS = "verified_model_last_modified_ms"
    private val downloadMutexes = ConcurrentHashMap<String, Mutex>()

    @VisibleForTesting
    internal fun downloadMutexForKind(kind: String): Mutex {
        val key = kind.trim().uppercase(Locale.US).ifEmpty { "UNKNOWN" }
        return downloadMutexes.computeIfAbsent(key) { Mutex() }
    }

    fun parseCatalogEntries(modelsJson: String): List<ModelCatalogEntry> {
        val root = JSONObject(modelsJson)
        val arr = root.optJSONArray("models") ?: return emptyList()
        val entries = ArrayList<ModelCatalogEntry>(arr.length())
        for (i in 0 until arr.length()) {
            val obj = arr.optJSONObject(i) ?: continue
            val id = obj.optString("id").trim()
            val kind = obj.optString("kind").trim()
            val url = obj.optString("url").trim()
            if (id.isEmpty() || kind.isEmpty() || url.isEmpty()) continue
            val filename = obj.optString("filename").trim().ifEmpty { null }
            val checkedAt = obj.optString("checked_at").trim().ifEmpty { null }
            entries.add(
                ModelCatalogEntry(
                    id = id,
                    kind = kind,
                    url = url,
                    sha256 = obj.optString("sha256").trim(),
                    sizeBytes = obj.optLong("size_bytes", 0L),
                    license = obj.optString("license", "Apache-2.0"),
                    source = obj.optString("source", "huggingface.co"),
                    filename = filename,
                    checkedAt = checkedAt
                )
            )
        }
        return entries
    }

    fun parseCatalogEntriesByKind(modelsJson: String, kind: String): List<ModelCatalogEntry> {
        return parseCatalogEntries(modelsJson).filter { it.kind.equals(kind, ignoreCase = true) }
    }

    fun parseLlmCatalogEntry(modelsJson: String): ModelCatalogEntry? {
        return parseCatalogEntriesByKind(modelsJson, "LLM").firstOrNull()
    }

    fun recommendMobileLlmParams(
        availableCores: Int = Runtime.getRuntime().availableProcessors()
    ): LlmParams {
        val decodeThreads = (availableCores / 2).coerceIn(2, 4).toUInt()
        val batchThreads = availableCores.coerceIn(4, 6).toUInt()
        return LlmParams(
            nCtx = 1024u,
            nThreads = decodeThreads,
            nThreadsBatch = batchThreads,
            maxTokens = 64u,
            temperature = 0.0f
        )
    }

    fun readAllCatalogEntriesFromAssets(context: Context): List<ModelCatalogEntry> {
        return try {
            val raw = context.assets.open("config/models.json")
                .bufferedReader(Charsets.UTF_8)
                .use { it.readText() }
            parseCatalogEntries(raw)
        } catch (_: Exception) {
            emptyList()
        }
    }

    internal fun selectPreferredLlmId(
        entries: List<ModelCatalogEntry>,
        totalRamBytes: Long
    ): String? {
        val llmEntries = entries.filter { it.kind.equals("LLM", ignoreCase = true) }
        if (llmEntries.isEmpty()) return null
        val availableIds = llmEntries.map { it.id }.toSet()
        val priorityOrder = if (totalRamBytes <= LOW_RAM_THRESHOLD_BYTES) {
            listOf(COMPACT_LLM_MODEL_ID, LEGACY_LLM_MODEL_ID, PREFERRED_LLM_MODEL_ID)
        } else {
            listOf(PREFERRED_LLM_MODEL_ID, LEGACY_LLM_MODEL_ID, COMPACT_LLM_MODEL_ID)
        }
        return priorityOrder.firstOrNull { it in availableIds } ?: llmEntries.first().id
    }

    internal fun getTotalDeviceRamBytes(context: Context): Long? {
        return try {
            val am = context.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager ?: return null
            val memInfo = ActivityManager.MemoryInfo()
            am.getMemoryInfo(memInfo)
            memInfo.totalMem.takeIf { it > 0L }
        } catch (_: Exception) {
            null
        }
    }

    fun readCatalogFromAssets(context: Context): ModelCatalogEntry? {
        val all = readAllCatalogEntriesFromAssets(context)
        val totalRam = getTotalDeviceRamBytes(context) ?: Long.MAX_VALUE
        val preferredId = selectPreferredLlmId(all, totalRam)
        return all.firstOrNull { it.id == preferredId }
            ?: all.firstOrNull { it.kind.equals("LLM", ignoreCase = true) }
    }

    fun findCatalogEntryById(context: Context, id: String): ModelCatalogEntry? {
        return readAllCatalogEntriesFromAssets(context).firstOrNull { it.id == id }
    }

    fun findCatalogEntriesByKind(context: Context, kind: String): List<ModelCatalogEntry> {
        return readAllCatalogEntriesFromAssets(context).filter {
            it.kind.equals(kind, ignoreCase = true)
        }
    }

    private fun isSafeFilename(candidate: String): Boolean {
        return candidate.isNotEmpty() &&
            candidate != "." &&
            candidate != ".." &&
            !candidate.contains('/') &&
            !candidate.contains('\\')
    }

    internal fun resolveModelFilename(entry: ModelCatalogEntry?): String {
        val explicitFilename = entry?.filename?.trim().orEmpty()
        if (isSafeFilename(explicitFilename)) {
            return explicitFilename
        }
        val urlStr = entry?.url?.trim().orEmpty()
        if (urlStr.isNotEmpty()) {
            val candidate = try {
                URL(urlStr).path.substringAfterLast('/')
            } catch (_: Exception) {
                urlStr.substringBefore('?').substringBefore('#').substringAfterLast('/')
            }.trim()
            if (isSafeFilename(candidate)) {
                return candidate
            }
        }
        return DEFAULT_MODEL_FILENAME
    }

    private fun isCandidateModelFile(file: File?, entry: ModelCatalogEntry?): Boolean {
        if (file == null || !file.exists() || !file.isFile) return false
        val isLlm = entry == null || entry.kind.equals("LLM", ignoreCase = true)
        val minBytes = when {
            entry != null && entry.sizeBytes > 0L && isLlm -> minOf(entry.sizeBytes, 100_000_000L)
            entry != null && entry.sizeBytes > 0L -> entry.sizeBytes
            isLlm -> 100_000_000L
            else -> 1L
        }
        return file.length() >= minBytes
    }

    fun resolveLocalModelFile(context: Context): File? {
        return resolveLocalModelEntryAndFile(context)?.second
    }

    fun resolveLocalModelEntryAndFile(context: Context): Pair<ModelCatalogEntry, File>? {
        val llmEntries = findCatalogEntriesByKind(context, "LLM")
        if (llmEntries.isEmpty()) return null
        val totalRam = getTotalDeviceRamBytes(context) ?: Long.MAX_VALUE
        val preferredId = selectPreferredLlmId(llmEntries, totalRam)
        val ordered = llmEntries.sortedBy { entry ->
            when (entry.id) {
                preferredId -> 0
                PREFERRED_LLM_MODEL_ID -> 1
                COMPACT_LLM_MODEL_ID -> 2
                LEGACY_LLM_MODEL_ID -> 3
                else -> 4
            }
        }
        for (entry in ordered) {
            val found = resolveLocalModelFile(context, entry)
            if (found != null) {
                return entry to found
            }
        }
        return null
    }

    internal fun resolveLocalModelFile(context: Context, entry: ModelCatalogEntry?): File? {
        val filename = resolveModelFilename(entry)
        val internal = File(File(context.filesDir, "models"), filename)
        if (isCandidateModelFile(internal, entry)) {
            return internal
        }
        val external = context.getExternalFilesDir("models")?.let { File(it, filename) }
        if (isCandidateModelFile(external, entry)) {
            return external
        }
        return null
    }

    fun resolveLocalArtifactFile(context: Context, modelId: String): File? {
        val entry = findCatalogEntryById(context, modelId) ?: return null
        return resolveLocalModelFile(context, entry)
    }

    fun resolveLocalArtifactByKind(context: Context, kind: String): Pair<ModelCatalogEntry, File>? {
        val entries = findCatalogEntriesByKind(context, kind)
        for (entry in entries) {
            val file = resolveLocalModelFile(context, entry)
            if (file != null) {
                return entry to file
            }
        }
        return null
    }

    fun resolveExtractedSttModelDir(context: Context): Pair<ModelCatalogEntry, File>? {
        val sttEntries = findCatalogEntriesByKind(context, "STT")
        val roots = listOfNotNull(
            File(context.filesDir, "models"),
            context.getExternalFilesDir("models")
        )
        for (entry in sttEntries) {
            for (root in roots) {
                val byId = File(root, entry.id)
                if (hasSttModelFiles(byId)) {
                    return entry to byId
                }
                val archiveBase = resolveModelFilename(entry).removeSuffix(".tar.bz2")
                val byArchive = File(root, archiveBase)
                if (hasSttModelFiles(byArchive)) {
                    return entry to byArchive
                }
            }
        }
        return null
    }

    internal fun hasSttModelFiles(dir: File): Boolean {
        if (!dir.isDirectory) return false
        val tokens = File(dir, "tokens.txt")
        if (!tokens.isFile) return false
        return File(dir, "model.int8.onnx").isFile ||
            File(dir, "model.onnx").isFile ||
            (File(dir, "encoder.int8.onnx").isFile &&
                File(dir, "decoder.onnx").isFile &&
                File(dir, "joiner.onnx").isFile)
    }

    fun computeSha256Hex(file: File): String = computeSha256Hex(file, coroutineContext = null)

    fun computeSha256Hex(file: File, coroutineContext: CoroutineContext?): String {
        val digest = MessageDigest.getInstance("SHA-256")
        val buf = ByteArray(64 * 1024)
        FileInputStream(file).use { input ->
            while (true) {
                coroutineContext?.ensureActive()
                val read = input.read(buf)
                if (read <= 0) break
                digest.update(buf, 0, read)
            }
        }
        coroutineContext?.ensureActive()
        return digest.digest().joinToString("") { "%02x".format(it) }
    }

    internal fun evaluateStoragePreflight(
        requiredModelBytes: Long,
        existingPartialBytes: Long,
        availableBytes: Long,
        safetyBufferBytes: Long = STORAGE_SAFETY_BUFFER_BYTES
    ): StoragePreflightResult {
        val remaining = (requiredModelBytes.coerceAtLeast(0L) - existingPartialBytes.coerceAtLeast(0L))
            .coerceAtLeast(0L)
        val totalRequired = remaining + safetyBufferBytes.coerceAtLeast(0L)
        val missing = (totalRequired - availableBytes).coerceAtLeast(0L)
        return StoragePreflightResult(
            sufficient = availableBytes >= totalRequired,
            availableBytes = availableBytes,
            requiredBytes = totalRequired,
            missingBytes = missing
        )
    }

    internal fun queryAvailableStorageBytes(dir: File): Long {
        return try {
            val target = if (dir.exists()) dir else (dir.parentFile ?: dir)
            val stat = StatFs(target.absolutePath)
            stat.availableBytes
        } catch (_: Throwable) {
            dir.usableSpace.takeIf { it > 0L } ?: Long.MAX_VALUE
        }
    }

    fun detectNetworkMeteredState(context: Context): NetworkMeteredState {
        return try {
            val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
                ?: return NetworkMeteredState.UNKNOWN
            val active = cm.activeNetwork ?: return NetworkMeteredState.OFFLINE
            val caps = cm.getNetworkCapabilities(active) ?: return NetworkMeteredState.UNKNOWN
            if (!caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)) {
                return NetworkMeteredState.OFFLINE
            }
            if (cm.isActiveNetworkMetered) {
                NetworkMeteredState.METERED
            } else {
                NetworkMeteredState.UNMETERED
            }
        } catch (_: Throwable) {
            NetworkMeteredState.UNKNOWN
        }
    }

    fun isActiveNetworkMetered(context: Context): Boolean {
        return detectNetworkMeteredState(context) == NetworkMeteredState.METERED
    }

    internal fun shouldBlockDownloadForNetwork(
        modelSizeBytes: Long,
        networkState: NetworkMeteredState,
        policy: NetworkDownloadPolicy = NetworkDownloadPolicy()
    ): Boolean = policy.shouldBlock(modelSizeBytes, networkState)

    internal fun quarantineCorruptFile(modelsDir: File, corruptFile: File): File? {
        if (!corruptFile.exists()) return null
        val quarantineDir = File(modelsDir, QUARANTINE_DIR_NAME).apply { mkdirs() }
        val target = File(quarantineDir, "${corruptFile.name}.${System.currentTimeMillis()}.corrupt")
        return try {
            Files.move(
                corruptFile.toPath(),
                target.toPath(),
                StandardCopyOption.REPLACE_EXISTING
            )
            target
        } catch (_: Exception) {
            if (corruptFile.renameTo(target)) {
                target
            } else {
                corruptFile.delete()
                null
            }
        }
    }

    suspend fun downloadAndVerifyLlm(
        context: Context,
        core: ArgonCore,
        onProgress: (ModelDownloadState) -> Unit
    ): Result<File> = downloadAndVerifyLlm(
        context = context,
        core = core,
        modelId = null,
        allowMetered = false,
        onProgress = onProgress
    )

    suspend fun downloadAndVerifyLlm(
        context: Context,
        core: ArgonCoreInterface,
        modelId: String? = null,
        onProgress: (ModelDownloadState) -> Unit
    ): Result<File> = downloadAndVerifyLlm(
        context = context,
        core = core,
        modelId = modelId,
        allowMetered = false,
        onProgress = onProgress
    )

    suspend fun downloadAndVerifyLlm(
        context: Context,
        core: ArgonCoreInterface,
        modelId: String?,
        allowMetered: Boolean,
        onProgress: (ModelDownloadState) -> Unit
    ): Result<File> {
        val entry = if (modelId != null) {
            findCatalogEntryById(context, modelId)
        } else {
            readCatalogFromAssets(context)
        } ?: return Result.failure(IllegalStateException("Каталог models.json не найден"))
        return downloadAndVerifyModel(context, core, entry, allowMetered, onProgress)
    }

    suspend fun downloadAndVerifyModel(
        context: Context,
        core: ArgonCoreInterface,
        entry: ModelCatalogEntry,
        onProgress: (ModelDownloadState) -> Unit
    ): Result<File> = downloadAndVerifyModel(context, core, entry, allowMetered = false, onProgress = onProgress)

    suspend fun downloadAndVerifyModel(
        context: Context,
        core: ArgonCoreInterface,
        entry: ModelCatalogEntry,
        allowMetered: Boolean,
        onProgress: (ModelDownloadState) -> Unit
    ): Result<File> {
        val modelsDir = File(context.filesDir, "models")
        val prefs = context.getSharedPreferences(PREFS_MODEL_CACHE, Context.MODE_PRIVATE)
        val networkState = detectNetworkMeteredState(context)
        return downloadAndVerifyToDir(
            modelsDir = modelsDir,
            prefs = prefs,
            core = core,
            entry = entry,
            allowMetered = allowMetered,
            networkStateProvider = { networkState },
            onProgress = onProgress
        )
    }

    @VisibleForTesting
    internal suspend fun downloadAndVerifyToDir(
        modelsDir: File,
        prefs: SharedPreferences?,
        core: ArgonCoreInterface,
        entry: ModelCatalogEntry,
        allowMetered: Boolean = false,
        availableBytesProvider: (File) -> Long = ::queryAvailableStorageBytes,
        networkStateProvider: () -> NetworkMeteredState = { NetworkMeteredState.UNKNOWN },
        onProgress: (ModelDownloadState) -> Unit
    ): Result<File> = withContext(Dispatchers.IO) {
        downloadMutexForKind(entry.kind).withLock {
            try {
                if (entry.sha256.isBlank()) {
                    val err = "В каталоге models.json отсутствует SHA-256 модели (${entry.id})"
                    onProgress(ModelDownloadState.Error(err))
                    return@withLock Result.failure(IllegalStateException(err))
                }

                val modelFilename = resolveModelFilename(entry)
                modelsDir.mkdirs()
                val destFile = File(modelsDir, modelFilename)
                val partFile = File(modelsDir, "$modelFilename.part")

                if (destFile.exists() && (entry.sizeBytes <= 0L || destFile.length() == entry.sizeBytes)) {
                    onProgress(ModelDownloadState.Verifying)
                    val actual = computeSha256Hex(destFile, coroutineContext)
                    if (actual.equals(entry.sha256, ignoreCase = true)) {
                        val nowSec = System.currentTimeMillis() / 1000L
                        registerCatalogEntryIfSupported(core, entry, destFile, actual, nowSec)
                        if (prefs != null && entry.kind.equals("LLM", ignoreCase = true)) {
                            saveVerifiedModelCache(prefs, entry, destFile, actual)
                        }
                        if (modelFilename.endsWith(".tar.bz2", ignoreCase = true)) {
                            extractTarBz2ArchiveSafely(destFile, File(modelsDir, entry.id))
                        }
                        val ready = ModelDownloadState.Ready(destFile, actual)
                        onProgress(ready)
                        return@withLock Result.success(destFile)
                    } else {
                        if (prefs != null && entry.kind.equals("LLM", ignoreCase = true)) {
                            clearVerifiedModelCache(prefs)
                        }
                        quarantineCorruptFile(modelsDir, destFile)
                    }
                }

                val netState = networkStateProvider()
                val netPolicy = NetworkDownloadPolicy(allowMetered = allowMetered)
                if (netPolicy.shouldBlock(entry.sizeBytes, netState)) {
                    val msg = if (netState == NetworkMeteredState.OFFLINE) {
                        "Нет подключения к интернету для загрузки модели (${entry.id})"
                    } else {
                        val sizeMb = if (entry.sizeBytes > 0L) "${entry.sizeBytes / (1024L * 1024L)} МиБ" else "крупный файл"
                        "Обнаружена мобильная/тарифицируемая сеть ($sizeMb). Подключите Wi-Fi или разрешите загрузку по сотовой сети."
                    }
                    onProgress(ModelDownloadState.Error(msg))
                    return@withLock Result.failure(MeteredNetworkBlockedException(msg))
                }

                val existingPartForPreflight = if (partFile.exists()) partFile.length() else 0L
                val preflight = evaluateStoragePreflight(
                    requiredModelBytes = entry.sizeBytes,
                    existingPartialBytes = existingPartForPreflight,
                    availableBytes = availableBytesProvider(modelsDir)
                )
                if (!preflight.sufficient) {
                    val reqMb = preflight.requiredBytes / (1024L * 1024L)
                    val availMb = preflight.availableBytes / (1024L * 1024L)
                    val err = "Недостаточно свободного места: требуется $reqMb МиБ (включая буфер 500 МиБ), доступно $availMb МиБ"
                    onProgress(ModelDownloadState.Error(err))
                    return@withLock Result.failure(InsufficientStorageException(err))
                }

                var finalSha = ""
                var verifiedOk = false
                for (attempt in 0..1) {
                    var alreadyCompletePart = false
                    if (entry.sizeBytes > 0L && partFile.exists()) {
                        when {
                            partFile.length() > entry.sizeBytes -> quarantineCorruptFile(modelsDir, partFile)
                            partFile.length() == entry.sizeBytes -> {
                                onProgress(ModelDownloadState.Verifying)
                                val candidateSha = computeSha256Hex(partFile, coroutineContext)
                                if (candidateSha.equals(entry.sha256, ignoreCase = true)) {
                                    alreadyCompletePart = true
                                    finalSha = candidateSha
                                } else {
                                    quarantineCorruptFile(modelsDir, partFile)
                                }
                            }
                        }
                    }

                    if (!alreadyCompletePart) {
                        var streamCompleted = false
                        var lastStreamError: IOException? = null
                        val maxIoRetries = 4
                        for (ioRetry in 0 until maxIoRetries) {
                            coroutineContext.ensureActive()
                            var existingPart = if (partFile.exists()) partFile.length() else 0L
                            var conn = openConnectionFollowingRedirects(entry.url, existingPart)
                            try {
                                var code = conn.responseCode
                                if (code == 416 && existingPart > 0L) {
                                    conn.disconnect()
                                    partFile.delete()
                                    existingPart = 0L
                                    conn = openConnectionFollowingRedirects(entry.url, 0L)
                                    code = conn.responseCode
                                }
                                if (code !in 200..299) {
                                    val msg = "Ошибка загрузки модели (HTTP $code)"
                                    onProgress(ModelDownloadState.Error(msg))
                                    return@withLock Result.failure(IllegalStateException(msg))
                                }

                                var appendMode = (code == HttpURLConnection.HTTP_PARTIAL && existingPart > 0L)
                                if (appendMode) {
                                    val rangeStart = parseContentRangeStart(conn.getHeaderField("Content-Range"))
                                    if (rangeStart != null && rangeStart != existingPart) {
                                        if (rangeStart == 0L) {
                                            appendMode = false
                                        } else {
                                            val msg = "Некорректный смещённый диапазон Content-Range: ${conn.getHeaderField("Content-Range")}"
                                            onProgress(ModelDownloadState.Error(msg))
                                            return@withLock Result.failure(IllegalStateException(msg))
                                        }
                                    }
                                }

                                var downloaded = if (appendMode) existingPart else 0L
                                val contentLen = conn.contentLengthLong
                                val total = when {
                                    entry.sizeBytes > 0L -> entry.sizeBytes
                                    contentLen > 0L && appendMode -> existingPart + contentLen
                                    contentLen > 0L -> contentLen
                                    else -> -1L
                                }
                                if (downloaded > 0L || ioRetry > 0) {
                                    onProgress(ModelDownloadState.Downloading(downloaded, total))
                                }

                                conn.inputStream.use { input ->
                                    FileOutputStream(partFile, appendMode).use { output ->
                                        val buffer = ByteArray(64 * 1024)
                                        var lastReport = downloaded
                                        val reportStepBytes = 262_144L
                                        while (true) {
                                            coroutineContext.ensureActive()
                                            val read = input.read(buffer)
                                            if (read <= 0) break
                                            output.write(buffer, 0, read)
                                            downloaded += read
                                            if (downloaded - lastReport >= reportStepBytes || (total > 0L && downloaded >= total)) {
                                                lastReport = downloaded
                                                onProgress(ModelDownloadState.Downloading(downloaded, total))
                                            }
                                        }
                                        output.flush()
                                    }
                                }
                                streamCompleted = true
                                break
                            } catch (e: CancellationException) {
                                throw e
                            } catch (e: IOException) {
                                lastStreamError = e
                                if (ioRetry + 1 < maxIoRetries) {
                                    delay(1000L * (ioRetry + 1))
                                }
                            } finally {
                                conn.disconnect()
                            }
                        }
                        if (!streamCompleted && lastStreamError != null) {
                            throw lastStreamError
                        }
                    }

                    if (entry.sizeBytes > 0L && partFile.length() < entry.sizeBytes) {
                        val err = "Загрузка прервана: получено ${partFile.length()} из ${entry.sizeBytes} байт"
                        onProgress(ModelDownloadState.Error(err))
                        return@withLock Result.failure(IllegalStateException(err))
                    }

                    onProgress(ModelDownloadState.Verifying)
                    finalSha = computeSha256Hex(partFile, coroutineContext)
                    if (finalSha.equals(entry.sha256, ignoreCase = true)) {
                        verifiedOk = true
                        break
                    }

                    // Checksum mismatch: move corrupt file to quarantine/ and allow 1 clean retry
                    quarantineCorruptFile(modelsDir, partFile)
                    if (attempt == 0) {
                        // Before retry, ensure sufficient space (purge quarantine only if space is tight)
                        val retryPreflight = evaluateStoragePreflight(
                            requiredModelBytes = entry.sizeBytes,
                            existingPartialBytes = 0L,
                            availableBytes = availableBytesProvider(modelsDir)
                        )
                        if (!retryPreflight.sufficient) {
                            File(modelsDir, QUARANTINE_DIR_NAME).deleteRecursively()
                        }
                    }
                }

                if (!verifiedOk) {
                    val err = "Контрольная сумма SHA-256 не совпала после повторной загрузки (повреждённый файл помещён в карантин)"
                    onProgress(ModelDownloadState.Error(err))
                    return@withLock Result.failure(IllegalStateException(err))
                }

                val moved = try {
                    Files.move(
                        partFile.toPath(),
                        destFile.toPath(),
                        StandardCopyOption.REPLACE_EXISTING
                    )
                    true
                } catch (_: Exception) {
                    if (destFile.exists()) destFile.delete()
                    partFile.renameTo(destFile)
                }
                if (!moved) {
                    val err = "Не удалось сохранить файл модели"
                    onProgress(ModelDownloadState.Error(err))
                    return@withLock Result.failure(IllegalStateException(err))
                }

                if (modelFilename.endsWith(".tar.bz2", ignoreCase = true)) {
                    extractTarBz2ArchiveSafely(destFile, File(modelsDir, entry.id))
                }

                val nowSec = System.currentTimeMillis() / 1000L
                val host = try {
                    URL(entry.url).host
                } catch (_: Exception) {
                    "huggingface.co"
                }
                core.logNetworkEvent(host, "MODEL_DOWNLOAD", destFile.length(), nowSec)
                registerCatalogEntryIfSupported(core, entry, destFile, finalSha, nowSec)
                if (prefs != null && entry.kind.equals("LLM", ignoreCase = true)) {
                    saveVerifiedModelCache(prefs, entry, destFile, finalSha)
                }

                onProgress(ModelDownloadState.Ready(destFile, finalSha))
                Result.success(destFile)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                val msg = e.message ?: "Сбой загрузки модели"
                onProgress(ModelDownloadState.Error(msg))
                Result.failure(e)
            }
        }
    }

    private fun parseContentRangeStart(header: String?): Long? {
        if (header.isNullOrBlank()) return null
        val match = Regex("""^bytes\s+(\d+)-""", RegexOption.IGNORE_CASE).find(header.trim()) ?: return null
        return match.groupValues[1].toLongOrNull()
    }

    internal fun mapCatalogKindToModelKind(kind: String): ModelKind? {
        return when (kind.uppercase()) {
            "LLM" -> ModelKind.LLM
            "STT" -> ModelKind.STT
            "VAD" -> ModelKind.VAD
            "SPEAKER_EMBEDDING" -> ModelKind.SPEAKER_EMBEDDING
            else -> null
        }
    }

    private fun registerCatalogEntryIfSupported(
        core: ArgonCoreInterface,
        entry: ModelCatalogEntry,
        destFile: File,
        sha256: String,
        nowSec: Long
    ) {
        val modelKind = mapCatalogKindToModelKind(entry.kind) ?: return
        core.registerModel(
            modelKind,
            entry.id,
            destFile.absolutePath,
            sha256,
            destFile.length(),
            entry.license,
            nowSec
        )
    }

    /**
     * Safely unpacks a `.tar.bz2` model archive into [targetDir], flattening a single top-level
     * directory wrapper if present and rejecting any path-traversal entries.
     */
    internal fun extractTarBz2ArchiveSafely(archiveFile: File, targetDir: File): Boolean {
        if (!archiveFile.isFile) return false
        val stagingDir = File(targetDir.parentFile, "${targetDir.name}.extract_tmp").apply {
            if (exists()) deleteRecursively()
            mkdirs()
        }
        val canonicalStaging = stagingDir.canonicalFile
        return try {
            FileInputStream(archiveFile).use { fis ->
                BufferedInputStream(fis).use { bis ->
                    BZip2CompressorInputStream(bis).use { bzIn ->
                        TarArchiveInputStream(bzIn).use { tarIn ->
                            val buf = ByteArray(64 * 1024)
                            while (true) {
                                val entry = tarIn.nextEntry ?: break
                                if (entry.isSymbolicLink || entry.isLink) {
                                    throw SecurityException("Символические ссылки в архиве модели запрещены: ${entry.name}")
                                }
                                if (entry.isDirectory) continue
                                val rawName = entry.name.replace('\\', '/').trimStart('/')
                                // Strip optional top-level archive folder (e.g. sherpa-onnx-.../model.int8.onnx -> model.int8.onnx)
                                val relName = rawName.substringAfter('/', rawName)
                                if (relName.isBlank() || relName.contains("..")) {
                                    throw SecurityException("Небезопасный путь в архиве модели: ${entry.name}")
                                }
                                val outFile = File(canonicalStaging, relName).canonicalFile
                                if (!outFile.path.startsWith(canonicalStaging.path + File.separator)) {
                                    throw SecurityException("Path traversal в архиве модели: ${entry.name}")
                                }
                                outFile.parentFile?.mkdirs()
                                FileOutputStream(outFile).use { out ->
                                    while (true) {
                                        val read = tarIn.read(buf)
                                        if (read <= 0) break
                                        out.write(buf, 0, read)
                                    }
                                }
                            }
                        }
                    }
                }
            }
            if (targetDir.exists()) targetDir.deleteRecursively()
            try {
                Files.move(stagingDir.toPath(), targetDir.toPath(), StandardCopyOption.REPLACE_EXISTING)
                true
            } catch (_: Exception) {
                stagingDir.renameTo(targetDir)
            }
        } catch (e: Exception) {
            stagingDir.deleteRecursively()
            throw e
        }
    }

    private fun validateModelDownloadUrl(url: URL, requireHttps: Boolean) {
        val protocol = url.protocol.lowercase()
        if (protocol == "https") return
        val host = url.host.lowercase()
        val isLoopback = host == "127.0.0.1" || host == "localhost" || host == "::1" || host == "[::1]"
        if (!requireHttps && protocol == "http" && isLoopback) return
        throw SecurityException("Небезопасный протокол загрузки модели ($protocol): требуется HTTPS")
    }

    internal fun openConnectionFollowingRedirects(
        initialUrl: String,
        rangeStart: Long,
        maxRedirects: Int = 8
    ): HttpURLConnection {
        var currentParsed = URL(initialUrl)
        var requireHttps = currentParsed.protocol.equals("https", ignoreCase = true)
        validateModelDownloadUrl(currentParsed, requireHttps)
        for (hop in 0..maxRedirects) {
            val conn = (currentParsed.openConnection() as HttpURLConnection).apply {
                connectTimeout = 25_000
                readTimeout = 60_000
                instanceFollowRedirects = false
                setRequestProperty("User-Agent", "TiyinWallet/1.0 (Android)")
                setRequestProperty("Accept", "*/*")
                if (rangeStart > 0L) {
                    setRequestProperty("Range", "bytes=$rangeStart-")
                }
            }
            val code = try {
                conn.connect()
                conn.responseCode
            } catch (e: Throwable) {
                conn.disconnect()
                throw e
            }
            if (code == 301 || code == 302 || code == 303 || code == 307 || code == 308) {
                val location = conn.getHeaderField("Location")
                conn.disconnect()
                if (location.isNullOrBlank()) {
                    throw IllegalStateException("Редирект HTTP $code без заголовка Location")
                }
                val nextParsed = URL(currentParsed, location)
                validateModelDownloadUrl(nextParsed, requireHttps)
                requireHttps = requireHttps || nextParsed.protocol.equals("https", ignoreCase = true)
                currentParsed = nextParsed
                if (hop == maxRedirects) {
                    throw IllegalStateException("Слишком много редиректов при загрузке модели")
                }
                continue
            }
            return conn
        }
        throw IllegalStateException("Не удалось установить HTTP-соединение для загрузки модели")
    }

    suspend fun loadModelIfPresent(context: Context, core: ArgonCore): Result<LlmInfo> =
        loadModelIfPresentInternal(context, core)

    suspend fun loadModelById(context: Context, core: ArgonCore, modelId: String): Result<LlmInfo> {
        val entry = findCatalogEntryById(context, modelId)
            ?: return Result.failure(IllegalStateException("Модель $modelId не найдена в каталоге"))
        return loadModelIfPresentInternal(context, core, catalogOverride = entry)
    }

    fun isCatalogModelInstalled(context: Context, entry: ModelCatalogEntry): Boolean {
        if (entry.kind.equals("STT", ignoreCase = true)) {
            val roots = listOfNotNull(
                File(context.filesDir, "models"),
                context.getExternalFilesDir("models")
            )
            val archiveBase = resolveModelFilename(entry).removeSuffix(".tar.bz2")
            return roots.any { root ->
                hasSttModelFiles(File(root, entry.id)) || hasSttModelFiles(File(root, archiveBase))
            }
        }
        return resolveLocalModelFile(context, entry) != null
    }

    fun deleteCatalogModel(context: Context, modelId: String): Boolean {
        val entry = findCatalogEntryById(context, modelId) ?: return false
        val filename = resolveModelFilename(entry)
        val roots = listOfNotNull(
            File(context.filesDir, "models"),
            context.getExternalFilesDir("models")
        )
        var deletedAny = false
        for (root in roots) {
            listOf(
                File(root, filename),
                File(root, "$filename.part")
            ).forEach { file ->
                if (file.exists() && file.delete()) {
                    deletedAny = true
                }
            }
            if (entry.kind.equals("STT", ignoreCase = true)) {
                val archiveBase = filename.removeSuffix(".tar.bz2")
                listOf(
                    File(root, entry.id),
                    File(root, archiveBase),
                    File(root, "${entry.id}.extract_tmp")
                ).forEach { dir ->
                    if (dir.exists() && dir.deleteRecursively()) {
                        deletedAny = true
                    }
                }
            }
        }
        if (entry.kind.equals("LLM", ignoreCase = true)) {
            clearVerifiedModelCache(context)
        }
        return deletedAny
    }

    fun recommendedBundleIds(context: Context): List<String> {
        val preferredLlm = COMPACT_LLM_MODEL_ID
        val wanted = listOf(
            preferredLlm,
            "silero-vad-int8",
            "gigaam-v3-russian-ctc-int8",
            "wespeaker-en-voxceleb-campplus-lm",
            "pp-ocrv5-mobile-det",
            "pp-ocrv5-cyrillic-mobile-rec"
        )
        val availableIds = readAllCatalogEntriesFromAssets(context).map { it.id }.toSet()
        return wanted.filter { it in availableIds }
    }

    @VisibleForTesting
    internal suspend fun loadModelIfPresentInternal(
        context: Context,
        core: ArgonCoreInterface,
        catalogOverride: ModelCatalogEntry? = null,
        hashCompute: ((File) -> String)? = null
    ): Result<LlmInfo> =
        withContext(Dispatchers.IO) {
            try {
                val resolved = if (catalogOverride != null) {
                    val f = resolveLocalModelFile(context, catalogOverride)
                        ?: return@withContext Result.failure(IllegalStateException("Файл GGUF не найден на устройстве"))
                    catalogOverride to f
                } else {
                    resolveLocalModelEntryAndFile(context)
                        ?: return@withContext Result.failure(IllegalStateException("Файл GGUF не найден на устройстве"))
                }
                val (entry, modelFile) = resolved
                val prefs = context.getSharedPreferences(PREFS_MODEL_CACHE, Context.MODE_PRIVATE)
                val effectiveHashCompute = hashCompute ?: { f -> computeSha256Hex(f, coroutineContext) }
                loadModelIfPresentWithPrefs(modelFile, prefs, core, entry, effectiveHashCompute)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                Result.failure(e)
            }
        }

    @VisibleForTesting
    internal fun loadModelIfPresentWithPrefs(
        modelFile: File,
        prefs: SharedPreferences,
        core: ArgonCoreInterface,
        entry: ModelCatalogEntry,
        hashCompute: (File) -> String = ::computeSha256Hex
    ): Result<LlmInfo> {
        return try {
            if (entry.sha256.isBlank()) {
                return Result.failure(
                    SecurityException("В каталоге models.json отсутствует SHA-256 модели")
                )
            }
            if (!modelFile.exists() || !modelFile.isFile) {
                return Result.failure(IllegalStateException("Файл GGUF не найден на устройстве"))
            }

            if (!isVerifiedModelCacheValid(prefs, core, entry, modelFile)) {
                val actualSha = hashCompute(modelFile)
                if (!actualSha.equals(entry.sha256, ignoreCase = true)) {
                    clearVerifiedModelCache(prefs)
                    return Result.failure(
                        SecurityException("Контрольная сумма SHA-256 локальной модели не совпадает с каталогом")
                    )
                }
                core.registerModel(
                    ModelKind.LLM,
                    entry.id,
                    modelFile.absolutePath,
                    actualSha,
                    modelFile.length(),
                    entry.license,
                    System.currentTimeMillis() / 1000L
                )
                saveVerifiedModelCache(prefs, entry, modelFile, actualSha)
            }

            val info = core.llmLoad(modelFile.absolutePath, recommendMobileLlmParams())
            Result.success(info)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Result.failure(e)
        }
    }

    private fun isVerifiedModelCacheValid(
        prefs: SharedPreferences,
        core: ArgonCoreInterface,
        entry: ModelCatalogEntry,
        modelFile: File
    ): Boolean {
        if (!modelFile.exists() || !modelFile.isFile) return false
        val actualSize = modelFile.length()
        if (entry.sizeBytes > 0L && actualSize != entry.sizeBytes) return false
        val actualLastModified = modelFile.lastModified()
        if (actualLastModified <= 0L) return false

        val cachedId = prefs.getString(KEY_CACHED_MODEL_ID, null)
        val cachedPath = prefs.getString(KEY_CACHED_PATH, null)
        val cachedSha = prefs.getString(KEY_CACHED_SHA256, null)
        val cachedSize = prefs.getLong(KEY_CACHED_SIZE_BYTES, -1L)
        val cachedMtime = prefs.getLong(KEY_CACHED_LAST_MODIFIED_MS, -1L)

        if (cachedId != entry.id ||
            cachedPath != modelFile.absolutePath ||
            cachedSha == null ||
            !cachedSha.equals(entry.sha256, ignoreCase = true) ||
            cachedSize != actualSize ||
            cachedMtime != actualLastModified
        ) {
            return false
        }

        return try {
            core.listModels().any { record ->
                record.kind == ModelKind.LLM &&
                    record.id == entry.id &&
                    record.path == modelFile.absolutePath &&
                    record.sha256.equals(entry.sha256, ignoreCase = true) &&
                    record.sizeBytes == actualSize
            }
        } catch (_: Exception) {
            false
        }
    }

    private fun saveVerifiedModelCache(
        context: Context,
        entry: ModelCatalogEntry,
        modelFile: File,
        sha256Hex: String
    ) {
        val prefs = context.getSharedPreferences(PREFS_MODEL_CACHE, Context.MODE_PRIVATE)
        saveVerifiedModelCache(prefs, entry, modelFile, sha256Hex)
    }

    private fun saveVerifiedModelCache(
        prefs: SharedPreferences,
        entry: ModelCatalogEntry,
        modelFile: File,
        sha256Hex: String
    ) {
        prefs.edit()
            .putString(KEY_CACHED_MODEL_ID, entry.id)
            .putString(KEY_CACHED_PATH, modelFile.absolutePath)
            .putString(KEY_CACHED_SHA256, sha256Hex.lowercase())
            .putLong(KEY_CACHED_SIZE_BYTES, modelFile.length())
            .putLong(KEY_CACHED_LAST_MODIFIED_MS, modelFile.lastModified())
            .commit()
    }

    private fun clearVerifiedModelCache(context: Context) {
        val prefs = context.getSharedPreferences(PREFS_MODEL_CACHE, Context.MODE_PRIVATE)
        clearVerifiedModelCache(prefs)
    }

    private fun clearVerifiedModelCache(prefs: SharedPreferences) {
        prefs.edit().clear().commit()
    }

    /**
     * Создаёт системный [Intent] распознавания речи с флагом `RecognizerIntent.EXTRA_PREFER_OFFLINE = true`
     * для минимизации отправки аудио в облако (до или в качестве фолбэка к локальному Sherpa-ONNX STT).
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
