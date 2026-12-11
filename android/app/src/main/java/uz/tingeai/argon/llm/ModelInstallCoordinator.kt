package uz.tingeai.argon.llm

import android.content.Context
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.channels.BufferOverflow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import uniffi.argon_core.ArgonCore
import uniffi.argon_core.LlmStatus
import uniffi.argon_core.TxOrigin
import uz.tingeai.argon.vision.BillOcrEngine
import uz.tingeai.argon.voice.AudioCapture
import uz.tingeai.argon.voice.OfflineSpeechRecognizer
import uz.tingeai.argon.voice.SpeakerEmbedder
import java.io.File
import java.util.Locale
import kotlin.math.PI
import kotlin.math.sin

data class ModelInstallSnapshot(
    val state: String = "idle",
    val activeModelId: String? = null,
    val downloadedBytes: Long = 0L,
    val totalBytes: Long = 0L,
    val queueIndex: Int = 0,
    val queueTotal: Int = 0,
    val errorMessage: String? = null,
    val speedBytesPerSec: Long = 0L,
)

data class ModelSelfTestResult(
    val kind: String,
    val ok: Boolean,
    val modelId: String?,
    val latencyMs: Long,
    val details: String,
)

/**
 * Process-scoped coordinator for downloading, verifying, extracting, initializing, and
 * self-testing all local ML model subsystems (`LLM`, `VAD`, `STT`, `SPEAKER_EMBEDDING`, `OCR`).
 */
object ModelInstallCoordinator {
    private val coordinatorScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val lock = Any()

    @Volatile
    private var activeJob: Job? = null

    @Volatile
    private var currentSnapshot: ModelInstallSnapshot = ModelInstallSnapshot()

    private val _events = MutableSharedFlow<ModelInstallSnapshot>(
        extraBufferCapacity = 32,
        onBufferOverflow = BufferOverflow.DROP_OLDEST,
    )
    val events: SharedFlow<ModelInstallSnapshot> = _events.asSharedFlow()

    fun snapshot(): ModelInstallSnapshot = currentSnapshot

    fun clearError() {
        val snap = currentSnapshot
        if (snap.state == "error") {
            updateSnapshot(ModelInstallSnapshot(state = "idle"))
        }
    }

    fun startSingleDownload(
        context: Context,
        core: ArgonCore,
        modelId: String?,
        allowMetered: Boolean,
    ): ModelInstallSnapshot {
        val appCtx = context.applicationContext
        val entry = if (!modelId.isNullOrBlank()) {
            LocalModelManager.findCatalogEntryById(appCtx, modelId)
        } else {
            LocalModelManager.readCatalogFromAssets(appCtx)
        } ?: throw IllegalStateException("Модель $modelId не найдена в каталоге models.json")

        return startBundleDownload(
            context = appCtx,
            core = core,
            modelIds = listOf(entry.id),
            allowMetered = allowMetered,
        )
    }

    fun startBundleDownload(
        context: Context,
        core: ArgonCore,
        modelIds: List<String>,
        allowMetered: Boolean,
    ): ModelInstallSnapshot {
        val appCtx = context.applicationContext
        val entries = modelIds.distinct().mapNotNull { LocalModelManager.findCatalogEntryById(appCtx, it) }
        if (entries.isEmpty()) {
            throw IllegalStateException("Список моделей для установки пуст")
        }

        synchronized(lock) {
            if (activeJob?.isActive == true) {
                return currentSnapshot
            }
            val first = entries.first()
            updateSnapshot(
                ModelInstallSnapshot(
                    state = "downloading",
                    activeModelId = first.id,
                    downloadedBytes = 0L,
                    totalBytes = first.sizeBytes,
                    queueIndex = 1,
                    queueTotal = entries.size,
                    errorMessage = null,
                    speedBytesPerSec = 0L,
                ),
            )
            activeJob = coordinatorScope.launch {
                runQueue(appCtx, core, entries, allowMetered)
            }
            return currentSnapshot
        }
    }

    fun cancel(): ModelInstallSnapshot {
        synchronized(lock) {
            activeJob?.cancel()
            activeJob = null
            return updateSnapshot(ModelInstallSnapshot(state = "idle"))
        }
    }

    private suspend fun runQueue(
        appCtx: Context,
        core: ArgonCore,
        entries: List<ModelCatalogEntry>,
        allowMetered: Boolean,
    ) {
        try {
            for ((idx, entry) in entries.withIndex()) {
                var speedLastAtMs = System.currentTimeMillis()
                var speedLastBytes = 0L
                var currentSpeed = 0L
                var lastEmitMs = 0L

                updateSnapshot(
                    ModelInstallSnapshot(
                        state = "downloading",
                        activeModelId = entry.id,
                        downloadedBytes = 0L,
                        totalBytes = entry.sizeBytes,
                        queueIndex = idx + 1,
                        queueTotal = entries.size,
                        errorMessage = null,
                        speedBytesPerSec = 0L,
                    ),
                )

                val res = LocalModelManager.downloadAndVerifyModel(
                    context = appCtx,
                    core = core,
                    entry = entry,
                    allowMetered = allowMetered,
                ) { dlState ->
                    val now = System.currentTimeMillis()
                    when (dlState) {
                        is ModelDownloadState.Idle -> Unit
                        is ModelDownloadState.Downloading -> {
                            val dtMs = now - speedLastAtMs
                            if (dtMs >= 800L && dlState.downloadedBytes >= speedLastBytes) {
                                currentSpeed = ((dlState.downloadedBytes - speedLastBytes) * 1000L) / dtMs.coerceAtLeast(1L)
                                speedLastAtMs = now
                                speedLastBytes = dlState.downloadedBytes
                            }
                            if (now - lastEmitMs >= 200L || (dlState.totalBytes > 0L && dlState.downloadedBytes >= dlState.totalBytes)) {
                                lastEmitMs = now
                                updateSnapshot(
                                    ModelInstallSnapshot(
                                        state = "downloading",
                                        activeModelId = entry.id,
                                        downloadedBytes = dlState.downloadedBytes,
                                        totalBytes = dlState.totalBytes,
                                        queueIndex = idx + 1,
                                        queueTotal = entries.size,
                                        errorMessage = null,
                                        speedBytesPerSec = currentSpeed,
                                    ),
                                )
                            }
                        }
                        is ModelDownloadState.Verifying -> {
                            val nextState = if (entry.kind.equals("STT", ignoreCase = true)) "extracting" else "verifying"
                            updateSnapshot(
                                ModelInstallSnapshot(
                                    state = nextState,
                                    activeModelId = entry.id,
                                    downloadedBytes = entry.sizeBytes,
                                    totalBytes = entry.sizeBytes,
                                    queueIndex = idx + 1,
                                    queueTotal = entries.size,
                                    errorMessage = null,
                                    speedBytesPerSec = 0L,
                                ),
                            )
                        }
                        is ModelDownloadState.Ready -> Unit
                        is ModelDownloadState.Error -> {
                            updateSnapshot(
                                ModelInstallSnapshot(
                                    state = "error",
                                    activeModelId = entry.id,
                                    downloadedBytes = 0L,
                                    totalBytes = entry.sizeBytes,
                                    queueIndex = idx + 1,
                                    queueTotal = entries.size,
                                    errorMessage = dlState.message,
                                    speedBytesPerSec = 0L,
                                ),
                            )
                        }
                    }
                }

                if (res.isFailure) {
                    val errMsg = res.exceptionOrNull()?.message ?: "Ошибка установки модели ${entry.id}"
                    updateSnapshot(
                        ModelInstallSnapshot(
                            state = "error",
                            activeModelId = entry.id,
                            downloadedBytes = 0L,
                            totalBytes = entry.sizeBytes,
                            queueIndex = idx + 1,
                            queueTotal = entries.size,
                            errorMessage = errMsg,
                            speedBytesPerSec = 0L,
                        ),
                    )
                    return
                }

                initializeSubsystemForEntry(appCtx, core, entry)
            }

            val lastEntry = entries.last()
            updateSnapshot(
                ModelInstallSnapshot(
                    state = "ready",
                    activeModelId = lastEntry.id,
                    downloadedBytes = lastEntry.sizeBytes,
                    totalBytes = lastEntry.sizeBytes,
                    queueIndex = entries.size,
                    queueTotal = entries.size,
                    errorMessage = null,
                    speedBytesPerSec = 0L,
                ),
            )
        } catch (e: CancellationException) {
            updateSnapshot(ModelInstallSnapshot(state = "idle"))
            throw e
        } catch (e: Exception) {
            updateSnapshot(
                ModelInstallSnapshot(
                    state = "error",
                    activeModelId = currentSnapshot.activeModelId,
                    errorMessage = e.message ?: "Не удалось завершить установку модели",
                ),
            )
        } finally {
            synchronized(lock) {
                activeJob = null
            }
        }
    }

    suspend fun initializeSubsystemForEntry(
        context: Context,
        core: ArgonCore,
        entry: ModelCatalogEntry,
    ): Boolean {
        val appCtx = context.applicationContext
        return when (entry.kind.uppercase(Locale.ROOT)) {
            "LLM" -> LocalModelManager.loadModelById(appCtx, core, entry.id).isSuccess
            "STT" -> OfflineSpeechRecognizer.initialize(appCtx)
            "SPEAKER_EMBEDDING" -> SpeakerEmbedder.initializeNeuralExtractor(appCtx)
            "OCR_DET", "OCR_REC" -> BillOcrEngine.initialize(appCtx)
            "VAD" -> LocalModelManager.resolveLocalArtifactByKind(appCtx, "VAD") != null
            else -> false
        }
    }

    suspend fun initializeAllInstalledSubsystems(context: Context, core: ArgonCore) {
        val appCtx = context.applicationContext
        withContext(Dispatchers.IO) {
            runCatching { OfflineSpeechRecognizer.initialize(appCtx) }
            runCatching { SpeakerEmbedder.initializeNeuralExtractor(appCtx) }
            runCatching { BillOcrEngine.initialize(appCtx) }
            if (LocalModelManager.resolveLocalModelFile(appCtx) != null && core.llmStatus() is LlmStatus.NotLoaded) {
                runCatching { LocalModelManager.loadModelIfPresent(appCtx, core) }
            }
        }
    }

    suspend fun runSelfTest(
        context: Context,
        core: ArgonCore,
        kind: String,
    ): ModelSelfTestResult = withContext(Dispatchers.IO) {
        val appCtx = context.applicationContext
        val normKind = kind.trim().uppercase(Locale.ROOT)
        val t0 = System.nanoTime()

        when (normKind) {
            "LLM" -> {
                if (core.llmStatus() !is LlmStatus.Ready) {
                    val loadRes = LocalModelManager.loadModelIfPresent(appCtx, core)
                    if (loadRes.isFailure) {
                        val ms = (System.nanoTime() - t0) / 1_000_000L
                        return@withContext ModelSelfTestResult(
                            kind = "LLM",
                            ok = false,
                            modelId = null,
                            latencyMs = ms,
                            details = loadRes.exceptionOrNull()?.message ?: "LLM не скачана или не загружена",
                        )
                    }
                }
                val loadedId = (core.llmStatus() as? LlmStatus.Ready)?.modelId
                val cards = runCatching { core.listUserCards() }.getOrDefault(emptyList())
                val firstCardId = cards.firstOrNull()?.id.orEmpty()
                val nowSec = System.currentTimeMillis() / 1000L
                val res = if (firstCardId.isNotEmpty()) {
                    runCatching {
                        core.proposeCommandWithLlmRu(
                            sourceCardId = firstCardId,
                            rawCommandRu = "Сколько я потратил за месяц?",
                            origin = TxOrigin.TEXT,
                            nowTs = nowSec,
                        )
                    }
                } else {
                    Result.success(null)
                }
                val ms = ((System.nanoTime() - t0) / 1_000_000L).coerceAtLeast(1L)
                val stats = core.llmStats()
                val speed = stats?.let { "%.1f tok/s".format(Locale.US, it.lastDecodeTokPerSec) } ?: "ok"
                ModelSelfTestResult(
                    kind = "LLM",
                    ok = res.isSuccess && core.llmStatus() is LlmStatus.Ready,
                    modelId = loadedId,
                    latencyMs = ms,
                    details = if (res.isSuccess) {
                        "Модель $loadedId отвечает локально ($speed, ${ms} мс)"
                    } else {
                        res.exceptionOrNull()?.message ?: "Ошибка инференса LLM"
                    },
                )
            }

            "VAD" -> {
                val resolved = LocalModelManager.resolveLocalArtifactByKind(appCtx, "VAD")
                val ms0 = System.nanoTime()
                if (resolved == null) {
                    return@withContext ModelSelfTestResult(
                        kind = "VAD",
                        ok = false,
                        modelId = null,
                        latencyMs = 0L,
                        details = "Модель Silero VAD не скачана",
                    )
                }
                val (entry, file) = resolved
                val ok = runCatching { AudioCapture.testSileroVadModel(file.absolutePath) }.getOrDefault(false)
                val ms = ((System.nanoTime() - ms0) / 1_000_000L).coerceAtLeast(1L)
                ModelSelfTestResult(
                    kind = "VAD",
                    ok = ok,
                    modelId = entry.id,
                    latencyMs = ms,
                    details = if (ok) "Silero VAD (${entry.id}) инициализирован и прошёл тест" else "Не удалось запустить Silero VAD ONNX",
                )
            }

            "STT" -> {
                val resolved = LocalModelManager.resolveExtractedSttModelDir(appCtx)
                if (resolved == null) {
                    return@withContext ModelSelfTestResult(
                        kind = "STT",
                        ok = false,
                        modelId = null,
                        latencyMs = 0L,
                        details = "STT модель (GigaAM / SenseVoice) не скачана или не распакована",
                    )
                }
                val ok = runCatching { OfflineSpeechRecognizer.initialize(appCtx) }.getOrDefault(false) &&
                    OfflineSpeechRecognizer.isReady()
                val ms = ((System.nanoTime() - t0) / 1_000_000L).coerceAtLeast(1L)
                val id = OfflineSpeechRecognizer.activeModelId() ?: resolved.first.id
                ModelSelfTestResult(
                    kind = "STT",
                    ok = ok,
                    modelId = id,
                    latencyMs = ms,
                    details = if (ok) "Sherpa-ONNX STT ($id) готов к распознаванию речи" else "Ошибка инициализации Sherpa-ONNX STT",
                )
            }

            "SPEAKER_EMBEDDING" -> {
                val resolved = LocalModelManager.resolveLocalArtifactByKind(appCtx, "SPEAKER_EMBEDDING")
                if (resolved == null) {
                    return@withContext ModelSelfTestResult(
                        kind = "SPEAKER_EMBEDDING",
                        ok = false,
                        modelId = null,
                        latencyMs = 0L,
                        details = "Модель голоса (CAM++) не скачана",
                    )
                }
                runCatching { SpeakerEmbedder.initializeNeuralExtractor(appCtx) }
                val probeAudio = FloatArray(24_000) { idx ->
                    (0.15 * sin(2.0 * PI * 220.0 * idx / 16_000.0)).toFloat()
                }
                val embRes = runCatching {
                    SpeakerEmbedder.extractEmbeddingWithMetadata(probeAudio, appCtx)
                }.getOrNull()
                val ms = ((System.nanoTime() - t0) / 1_000_000L).coerceAtLeast(1L)
                val ok = embRes != null && embRes.isNeuralOnnx && embRes.embedding.isNotEmpty()
                ModelSelfTestResult(
                    kind = "SPEAKER_EMBEDDING",
                    ok = ok,
                    modelId = embRes?.modelId ?: resolved.first.id,
                    latencyMs = ms,
                    details = if (ok) {
                        "ONNX CAM++ (${embRes?.modelId}, ${embRes?.embedding?.size}D) работает"
                    } else {
                        "Используется эвристика; ONNX CAM++ не активирован"
                    },
                )
            }

            "OCR" -> {
                val detReady = LocalModelManager.resolveLocalArtifactFile(appCtx, BillOcrEngine.MODEL_DET_ID) != null
                val recReady = LocalModelManager.resolveLocalArtifactFile(appCtx, BillOcrEngine.MODEL_REC_ID) != null
                if (!detReady || !recReady) {
                    return@withContext ModelSelfTestResult(
                        kind = "OCR",
                        ok = false,
                        modelId = null,
                        latencyMs = 0L,
                        details = "Установите обе модели PP-OCRv5 (det + cyrillic rec)",
                    )
                }
                val ok = runCatching { BillOcrEngine.initialize(appCtx) }.getOrDefault(false) &&
                    BillOcrEngine.isOcrNeuralReady()
                val ms = ((System.nanoTime() - t0) / 1_000_000L).coerceAtLeast(1L)
                ModelSelfTestResult(
                    kind = "OCR",
                    ok = ok,
                    modelId = "pp-ocrv5-cyrillic",
                    latencyMs = ms,
                    details = if (ok) {
                        "PP-OCRv5 ONNX Runtime + ML Kit QR активны (${ms} мс)"
                    } else {
                        "Ошибка инициализации сессий ONNX PP-OCRv5"
                    },
                )
            }

            else -> ModelSelfTestResult(
                kind = normKind,
                ok = false,
                modelId = null,
                latencyMs = 0L,
                details = "Неизвестная подсистема: $kind",
            )
        }
    }

    private fun updateSnapshot(next: ModelInstallSnapshot): ModelInstallSnapshot {
        currentSnapshot = next
        _events.tryEmit(next)
        return next
    }
}
