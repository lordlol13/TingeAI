package uz.tingeai.argon

import android.app.Application
import android.content.ComponentCallbacks2
import android.content.Intent
import android.content.SharedPreferences
import android.graphics.Bitmap
import com.google.zxing.BarcodeFormat
import com.google.zxing.EncodeHintType
import com.google.zxing.qrcode.QRCodeWriter
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNotSame
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import uniffi.argon_core.ArgonCoreInterface
import uniffi.argon_core.CommandProposal
import uniffi.argon_core.IngestOutcome
import uniffi.argon_core.ModelKind
import uniffi.argon_core.ModelRecord
import uniffi.argon_core.ParseTier
import uniffi.argon_core.PendingTransaction
import uniffi.argon_core.ReconcileResult
import uz.tingeai.argon.llm.LocalModelManager
import uz.tingeai.argon.llm.ModelCatalogEntry
import uz.tingeai.argon.llm.NetworkMeteredState
import uz.tingeai.argon.notifications.ArgonNotificationListenerService
import uz.tingeai.argon.notifications.ShareReceiverActivity
import uz.tingeai.argon.security.AppLockManager
import uz.tingeai.argon.security.PinVerifyResult
import uz.tingeai.argon.ui.AppLockState
import uz.tingeai.argon.ui.WalletViewModel
import uz.tingeai.argon.vision.BillOcrEngine
import uz.tingeai.argon.vision.OcrBox
import uz.tingeai.argon.vision.OcrLineResult
import uz.tingeai.argon.voice.AudioCapture
import uz.tingeai.argon.voice.OfflineSpeechRecognizer
import uz.tingeai.argon.voice.SpeakerEmbedder
import uz.tingeai.argon.voice.SttRecognitionResult
import java.io.BufferedReader
import java.io.File
import java.io.InputStreamReader
import java.lang.reflect.Proxy
import java.net.InetAddress
import java.net.ServerSocket
import java.nio.file.Files
import java.security.MessageDigest
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference
import kotlin.concurrent.thread

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class Workstream2NativeAndSecurityTests {

    private class ThreadSafePrefs : SharedPreferences {
        private val data = ConcurrentHashMap<String, Any?>()

        override fun getAll(): MutableMap<String, *> = HashMap(data)
        override fun getString(key: String?, defValue: String?): String? = data[key] as? String ?: defValue
        @Suppress("UNCHECKED_CAST")
        override fun getStringSet(key: String?, defValues: MutableSet<String>?): MutableSet<String>? =
            (data[key] as? Set<String>)?.toMutableSet() ?: defValues
        override fun getInt(key: String?, defValue: Int): Int = data[key] as? Int ?: defValue
        override fun getLong(key: String?, defValue: Long): Long = data[key] as? Long ?: defValue
        override fun getFloat(key: String?, defValue: Float): Float = data[key] as? Float ?: defValue
        override fun getBoolean(key: String?, defValue: Boolean): Boolean = data[key] as? Boolean ?: defValue
        override fun contains(key: String?): Boolean = key != null && data.containsKey(key)
        override fun registerOnSharedPreferenceChangeListener(listener: SharedPreferences.OnSharedPreferenceChangeListener?) = Unit
        override fun unregisterOnSharedPreferenceChangeListener(listener: SharedPreferences.OnSharedPreferenceChangeListener?) = Unit
        override fun edit(): SharedPreferences.Editor = object : SharedPreferences.Editor {
            private val pending = HashMap<String, Any?>()
            private var clearAll = false
            override fun putString(key: String?, value: String?) = apply { if (key != null) pending[key] = value }
            override fun putStringSet(key: String?, values: MutableSet<String>?) = apply { if (key != null) pending[key] = values?.toSet() }
            override fun putInt(key: String?, value: Int) = apply { if (key != null) pending[key] = value }
            override fun putLong(key: String?, value: Long) = apply { if (key != null) pending[key] = value }
            override fun putFloat(key: String?, value: Float) = apply { if (key != null) pending[key] = value }
            override fun putBoolean(key: String?, value: Boolean) = apply { if (key != null) pending[key] = value }
            override fun remove(key: String?) = apply { if (key != null) pending[key] = null }
            override fun clear() = apply { clearAll = true; pending.clear() }
            override fun commit(): Boolean {
                if (clearAll) data.clear()
                for ((k, v) in pending) {
                    if (v == null) data.remove(k) else data[k] = v
                }
                return true
            }
            override fun apply() { commit() }
        }
    }

    @Test
    fun engineHolderReleaseNativeMemoryReleasesAllBackendsAndAllowsReinit() {
        val sttReleases = AtomicInteger(0)
        val speakerReleases = AtomicInteger(0)
        val ocrReleases = AtomicInteger(0)

        try {
            OfflineSpeechRecognizer.setBackendForTest(object : OfflineSpeechRecognizer.SttBackend {
                override val modelId: String = "stt-test"
                override fun transcribe(pcmFloatMono16k: FloatArray, sampleRateHz: Int): String = "привет"
                override fun release() { sttReleases.incrementAndGet() }
            })
            SpeakerEmbedder.setNeuralBackendForTest(object : SpeakerEmbedder.NeuralSpeakerBackend {
                override val modelId: String = "cam-test"
                override val embeddingDim: Int = 4
                override fun computeEmbedding(pcmFloatMono16k: FloatArray, sampleRateHz: Int): FloatArray =
                    floatArrayOf(1f, 0f, 0f, 0f)
                override fun release() { speakerReleases.incrementAndGet() }
            })
            BillOcrEngine.setBackendForTest(object : BillOcrEngine.OcrRuntimeBackend {
                override fun detectTextBoxes(argbPixels: IntArray, width: Int, height: Int): List<OcrBox> = emptyList()
                override fun recognizeTextLine(argbPixels: IntArray, width: Int, height: Int, box: OcrBox): OcrLineResult? = null
                override fun release() { ocrReleases.incrementAndGet() }
            })

            assertTrue(OfflineSpeechRecognizer.isReady())
            assertTrue(SpeakerEmbedder.isNeuralOnnxReady())
            assertTrue(BillOcrEngine.isOcrNeuralReady())

            EngineHolder.releaseNativeMemory()

            assertFalse(OfflineSpeechRecognizer.isReady())
            assertFalse(SpeakerEmbedder.isNeuralOnnxReady())
            assertFalse(BillOcrEngine.isOcrNeuralReady())
            assertEquals(1, sttReleases.get())
            assertEquals(1, speakerReleases.get())
            assertEquals(1, ocrReleases.get())

            // Re-initialization after release succeeds cleanly
            OfflineSpeechRecognizer.setBackendForTest(object : OfflineSpeechRecognizer.SttBackend {
                override val modelId: String = "stt-reinit"
                override fun transcribe(pcmFloatMono16k: FloatArray, sampleRateHz: Int): String = "снова готов"
                override fun release() { sttReleases.incrementAndGet() }
            })
            val res = OfflineSpeechRecognizer.transcribeInMemory(FloatArray(1600) { 0.1f })
            assertTrue(res is SttRecognitionResult.Success)
            assertEquals("stt-reinit", (res as SttRecognitionResult.Success).modelId)
        } finally {
            EngineHolder.releaseNativeMemory()
        }
    }

    @Test
    fun releaseNativeMemoryDefersDestroyWhileInferenceIsInFlight() {
        val entered = CountDownLatch(1)
        val allowExit = CountDownLatch(1)
        val sttReleases = AtomicInteger(0)

        try {
            OfflineSpeechRecognizer.setBackendForTest(object : OfflineSpeechRecognizer.SttBackend {
                override val modelId: String = "slow-stt"
                override fun transcribe(pcmFloatMono16k: FloatArray, sampleRateHz: Int): String {
                    entered.countDown()
                    allowExit.await(5, TimeUnit.SECONDS)
                    return "готово"
                }
                override fun release() { sttReleases.incrementAndGet() }
            })

            val workerResult = AtomicReference<SttRecognitionResult>()
            val worker = thread {
                workerResult.set(OfflineSpeechRecognizer.transcribeInMemory(FloatArray(1600) { 0.2f }))
            }
            assertTrue("Inference should enter backend", entered.await(5, TimeUnit.SECONDS))

            // Calling release on another thread must clear readiness immediately without blocking or premature native free
            EngineHolder.releaseNativeMemory()
            assertFalse(OfflineSpeechRecognizer.isReady())
            assertEquals("release() must be deferred while transcribe is in flight", 0, sttReleases.get())

            allowExit.countDown()
            worker.join(5_000L)
            assertTrue(workerResult.get() is SttRecognitionResult.Success)
            assertEquals("release() must fire once in-flight call exits", 1, sttReleases.get())
        } finally {
            allowExit.countDown()
            EngineHolder.releaseNativeMemory()
        }
    }

    @Test
    fun walletViewModelLockAppIfPinSetAndMainActivityLifecycleHooksWork() {
        val vm = WalletViewModel()
        assertEquals(AppLockState.LOADING, vm.uiState.value.lockState)
        vm.lockAppIfPinSet()
        assertEquals(AppLockState.LOADING, vm.uiState.value.lockState)

        vm.onSkipDemoMode()
        assertEquals(AppLockState.UNLOCKED_DEMO, vm.uiState.value.lockState)
        vm.lockAppIfPinSet()
        assertEquals("Demo mode without PIN must not lock", AppLockState.UNLOCKED_DEMO, vm.uiState.value.lockState)

        vm.onPinUnlocked()
        assertEquals(AppLockState.UNLOCKED_PIN, vm.uiState.value.lockState)
        vm.lockAppIfPinSet()
        assertEquals("PIN-protected app must lock on background", AppLockState.PIN_REQUIRED, vm.uiState.value.lockState)

        // MainActivity.onTrimMemory and onStop release native memory
        val ocrReleases = AtomicInteger(0)
        try {
            BillOcrEngine.setBackendForTest(object : BillOcrEngine.OcrRuntimeBackend {
                override fun detectTextBoxes(argbPixels: IntArray, width: Int, height: Int): List<OcrBox> = emptyList()
                override fun recognizeTextLine(argbPixels: IntArray, width: Int, height: Int, box: OcrBox): OcrLineResult? = null
                override fun release() { ocrReleases.incrementAndGet() }
            })
            val activity = Robolectric.buildActivity(MainActivity::class.java).get()

            // Below threshold should not release
            activity.onTrimMemory(ComponentCallbacks2.TRIM_MEMORY_RUNNING_MODERATE)
            assertTrue(BillOcrEngine.isOcrNeuralReady())

            // At/above TRIM_MEMORY_RUNNING_LOW releases native memory
            activity.onTrimMemory(ComponentCallbacks2.TRIM_MEMORY_RUNNING_LOW)
            assertFalse(BillOcrEngine.isOcrNeuralReady())
            assertEquals(1, ocrReleases.get())

            // Re-arm and verify onBackgroundStop releases native memory and locks PIN-protected ViewModel
            BillOcrEngine.setBackendForTest(object : BillOcrEngine.OcrRuntimeBackend {
                override fun detectTextBoxes(argbPixels: IntArray, width: Int, height: Int): List<OcrBox> = emptyList()
                override fun recognizeTextLine(argbPixels: IntArray, width: Int, height: Int, box: OcrBox): OcrLineResult? = null
                override fun release() { ocrReleases.incrementAndGet() }
            })
            val activityVm = WalletViewModel().apply { onPinUnlocked() }
            MainActivity::class.java.getDeclaredField("viewModel").apply {
                isAccessible = true
                set(activity, activityVm)
            }
            activity.onBackgroundStop()
            assertFalse(BillOcrEngine.isOcrNeuralReady())
            assertEquals(2, ocrReleases.get())
            assertEquals(AppLockState.PIN_REQUIRED, activityVm.uiState.value.lockState)
        } finally {
            EngineHolder.releaseNativeMemory()
        }
    }

    @Test
    fun appLockManagerGetLockoutRemainingMsIsSynchronizedUnderConcurrentWrites() {
        val prefs = ThreadSafePrefs()
        AppLockManager.setPinWithPrefs(prefs, "246810")
        val nowMs = 1_700_000_000_000L
        val elapsedMs = 100_000L

        repeat(5) {
            AppLockManager.verifyPinWithPrefs(prefs, "000000", nowMs, elapsedMs)
        }
        assertEquals(30_000L, AppLockManager.getLockoutRemainingMsWithPrefs(prefs, nowMs, elapsedMs))

        val stop = AtomicInteger(0)
        val invalidObserved = AtomicReference<Long?>(null)
        val writer = thread {
            val context = RuntimeEnvironment.getApplication()
            while (stop.get() == 0) {
                AppLockManager.verifyPinWithPrefs(prefs, "000000", nowMs, elapsedMs)
                // Also verify Robolectric Context wrapper path returns consistent bounds
                AppLockManager.getLockoutRemainingMs(context, nowMs)
            }
        }
        val reader = thread {
            for (i in 0 until 2_000) {
                val rem = AppLockManager.getLockoutRemainingMsWithPrefs(prefs, nowMs, elapsedMs)
                if (rem <= 0L || rem > AppLockManager.MAX_LOCKOUT_MS) {
                    invalidObserved.set(rem)
                    break
                }
            }
            stop.set(1)
        }
        reader.join(5_000L)
        stop.set(1)
        writer.join(5_000L)
        assertNull("Observed inconsistent lockout remaining ms: ${invalidObserved.get()}", invalidObserved.get())
    }

    @Test
    fun billOcrEngineReusesSingleGetPixelsPassAndTraversesBfsWithIntQueue() {
        val qrUrl = "https://ofd.soliq.uz/check?t=LG999&s=42000.00&i=55&f=112233"
        val size = 160
        val matrix = QRCodeWriter().encode(
            qrUrl,
            BarcodeFormat.QR_CODE,
            size,
            size,
            mapOf(EncodeHintType.MARGIN to 2)
        )
        val bitmap = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888)
        for (y in 0 until size) {
            for (x in 0 until size) {
                bitmap.setPixel(x, y, if (matrix.get(x, y)) 0xFF000000.toInt() else 0xFFFFFFFF.toInt())
            }
        }

        val fakeCore = Proxy.newProxyInstance(
            ArgonCoreInterface::class.java.classLoader,
            arrayOf(ArgonCoreInterface::class.java)
        ) { _, method, args ->
            when (method.name) {
                "analyzeMessageWithLlmRu" -> CommandProposal.PaymentProposed(
                    pendingTx = PendingTransaction(
                        id = "ptx_ws2_1",
                        sourceOrigin = "CHAT_SUGGESTION",
                        sourceCardId = args[0] as String,
                        recipientContactId = null,
                        recipientDisplay = args[2] as String,
                        recipientToken = "bill_tok",
                        amountTiyin = 4_200_000L,
                        currency = "UZS",
                        requiresBiometric = true,
                        payloadHash = "hash_ws2",
                        status = "AWAITING_CONFIRMATION",
                        createdAt = 1_735_000_000L,
                        expiresAt = 1_735_000_300L
                    ),
                    summaryRu = "Оплатить 42 000 сум",
                    tier = ParseTier.Tier0
                )
                else -> throw UnsupportedOperationException("Unexpected call: ${method.name}")
            }
        } as ArgonCoreInterface

        runBlocking {
            // 1. ML Kit returns null -> single pixelExtractor call shared with ZXing QR decode
            val extractCalls1 = AtomicInteger(0)
            val qrOutcome = BillOcrEngine.scanBillBitmapInternal(
                context = null,
                core = fakeCore,
                sourceCardId = "card_1",
                bitmap = bitmap,
                mlKitDecoder = { null },
                pixelExtractor = { bmp ->
                    extractCalls1.incrementAndGet()
                    IntArray(bmp.width * bmp.height).also {
                        bmp.getPixels(it, 0, bmp.width, 0, 0, bmp.width, bmp.height)
                    }
                }
            )
            assertEquals("Expected exactly 1 getPixels pass", 1, extractCalls1.get())
            assertEquals("SOLIQ_QR", qrOutcome.sourceKind)
            assertEquals(4_200_000L, qrOutcome.amountTiyin)

            // 2. ML Kit finds Soliq QR -> 0 getPixels passes
            val extractCalls2 = AtomicInteger(0)
            val mlKitOutcome = BillOcrEngine.scanBillBitmapInternal(
                context = null,
                core = fakeCore,
                sourceCardId = "card_1",
                bitmap = bitmap,
                mlKitDecoder = { qrUrl },
                pixelExtractor = { bmp ->
                    extractCalls2.incrementAndGet()
                    IntArray(bmp.width * bmp.height)
                }
            )
            assertEquals("Expected 0 getPixels passes when ML Kit decodes Soliq QR", 0, extractCalls2.get())
            assertEquals("SOLIQ_QR", mlKitOutcome.sourceKind)

            // 3. Non-QR receipt -> single getPixels pass reused for OCR backend
            val blankBitmap = Bitmap.createBitmap(80, 40, Bitmap.Config.ARGB_8888)
            val extractCalls3 = AtomicInteger(0)
            try {
                BillOcrEngine.setBackendForTest(object : BillOcrEngine.OcrRuntimeBackend {
                    override fun detectTextBoxes(argbPixels: IntArray, width: Int, height: Int): List<OcrBox> =
                        listOf(OcrBox(0, 0, width, height))
                    override fun recognizeTextLine(argbPixels: IntArray, width: Int, height: Int, box: OcrBox): OcrLineResult =
                        OcrLineResult("Итого: 75 000 сум", 0.9f, box)
                    override fun release() = Unit
                })
                val ocrOutcome = BillOcrEngine.scanBillBitmapInternal(
                    context = null,
                    core = fakeCore,
                    sourceCardId = "card_1",
                    bitmap = blankBitmap,
                    mlKitDecoder = { null },
                    pixelExtractor = { bmp ->
                        extractCalls3.incrementAndGet()
                        IntArray(bmp.width * bmp.height)
                    }
                )
                assertEquals("Expected exactly 1 getPixels pass across ZXing fallback + OCR", 1, extractCalls3.get())
                assertEquals("OCR_IMAGE", ocrOutcome.sourceKind)
                assertEquals(7_500_000L, ocrOutcome.amountTiyin)
            } finally {
                BillOcrEngine.setBackendForTest(null)
            }
        }

        // 4. L-shaped connected component BFS via primitive IntArray queue merges into 1 bounding box
        val mapW = 40
        val mapH = 40
        val probMap = FloatArray(mapW * mapH)
        for (y in 5..14) for (x in 5..9) probMap[y * mapW + x] = 0.9f
        for (y in 11..14) for (x in 5..24) probMap[y * mapW + x] = 0.9f
        val boxes = BillOcrEngine.extractTextBoxesFromProbMap(probMap, mapW, mapH, 400, 400)
        assertEquals("L-shaped connected component must produce 1 merged box", 1, boxes.size)
        assertTrue(boxes[0].width > boxes[0].height)
    }

    @Test
    fun localModelManagerUsesPerKindMutexesAndCancelsSha256() = runBlocking {
        // 1. Per-kind mutex normalization and isolation
        assertSame(LocalModelManager.downloadMutexForKind("LLM"), LocalModelManager.downloadMutexForKind("llm"))
        assertNotSame(LocalModelManager.downloadMutexForKind("LLM"), LocalModelManager.downloadMutexForKind("VAD"))

        // 2. Concurrent LLM (slow) and VAD (fast) downloads do not block each other
        val llmPayload = "LLM-BYTES".toByteArray(Charsets.UTF_8)
        val vadPayload = "VAD-BYTES".toByteArray(Charsets.UTF_8)
        val sha256 = { bytes: ByteArray ->
            MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }
        }
        val llmStarted = CompletableDeferred<Unit>()
        val releaseLlm = CountDownLatch(1)

        val server = ServerSocket(0, 8, InetAddress.getByName("127.0.0.1"))
        val acceptLoop = thread(isDaemon = true) {
            while (!server.isClosed) {
                val socket = try { server.accept() } catch (_: Exception) { break }
                thread(isDaemon = true) {
                    socket.use { s ->
                        val reader = BufferedReader(InputStreamReader(s.getInputStream(), Charsets.ISO_8859_1))
                        val requestLine = reader.readLine().orEmpty()
                        while (true) {
                            val line = reader.readLine() ?: break
                            if (line.isEmpty()) break
                        }
                        val out = s.getOutputStream()
                        if (requestLine.contains("/llm.gguf")) {
                            out.write("HTTP/1.1 200 OK\r\nContent-Length: ${llmPayload.size}\r\nConnection: close\r\n\r\n".toByteArray())
                            out.flush()
                            llmStarted.complete(Unit)
                            releaseLlm.await(5, TimeUnit.SECONDS)
                            out.write(llmPayload)
                        } else {
                            out.write("HTTP/1.1 200 OK\r\nContent-Length: ${vadPayload.size}\r\nConnection: close\r\n\r\n".toByteArray())
                            out.write(vadPayload)
                        }
                        out.flush()
                    }
                }
            }
        }

        val tempDir = Files.createTempDirectory("ws2_per_kind_mutex").toFile()
        try {
            val core = Proxy.newProxyInstance(
                ArgonCoreInterface::class.java.classLoader,
                arrayOf(ArgonCoreInterface::class.java)
            ) { _, method, args ->
                when (method.name) {
                    "logNetworkEvent" -> Unit
                    "registerModel" -> ModelRecord(
                        id = args[1] as String,
                        kind = args[0] as ModelKind,
                        path = args[2] as String,
                        sha256 = args[3] as String,
                        sizeBytes = args[4] as Long,
                        license = args[5] as String,
                        registeredAt = args[6] as Long
                    )
                    else -> throw UnsupportedOperationException("Unexpected call: ${method.name}")
                }
            } as ArgonCoreInterface

            val llmEntry = ModelCatalogEntry(
                id = "test-llm",
                kind = "LLM",
                url = "http://127.0.0.1:${server.localPort}/llm.gguf",
                sha256 = sha256(llmPayload),
                sizeBytes = llmPayload.size.toLong(),
                license = "Apache-2.0",
                source = "127.0.0.1",
                filename = "llm.gguf"
            )
            val vadEntry = ModelCatalogEntry(
                id = "test-vad",
                kind = "VAD",
                url = "http://127.0.0.1:${server.localPort}/vad.onnx",
                sha256 = sha256(vadPayload),
                sizeBytes = vadPayload.size.toLong(),
                license = "MIT",
                source = "127.0.0.1",
                filename = "vad.onnx"
            )

            val llmJob = async {
                LocalModelManager.downloadAndVerifyToDir(
                    modelsDir = tempDir,
                    prefs = ThreadSafePrefs(),
                    core = core,
                    entry = llmEntry,
                    availableBytesProvider = { 10L * 1024L * 1024L * 1024L },
                    networkStateProvider = { NetworkMeteredState.UNMETERED },
                    onProgress = {}
                )
            }
            llmStarted.await()

            // VAD download must complete while LLM is still blocked inside its HTTP body
            val vadResult = withTimeout(3_000L) {
                LocalModelManager.downloadAndVerifyToDir(
                    modelsDir = tempDir,
                    prefs = ThreadSafePrefs(),
                    core = core,
                    entry = vadEntry,
                    availableBytesProvider = { 10L * 1024L * 1024L * 1024L },
                    networkStateProvider = { NetworkMeteredState.UNMETERED },
                    onProgress = {}
                )
            }
            assertTrue("VAD download must not be blocked by LLM download mutex", vadResult.isSuccess)
            releaseLlm.countDown()
            assertTrue(llmJob.await().isSuccess)
        } finally {
            releaseLlm.countDown()
            server.close()
            acceptLoop.join(1_000L)
            tempDir.deleteRecursively()
        }

        // 3. computeSha256Hex respects coroutine cancellation
        val tmpShaFile = File.createTempFile("ws2_cancel_sha", ".bin")
        try {
            tmpShaFile.writeBytes(ByteArray(128 * 1024) { 0x42 })
            val cancelledJob = Job().apply { cancel() }
            var cancelled = false
            try {
                LocalModelManager.computeSha256Hex(tmpShaFile, cancelledJob)
            } catch (_: CancellationException) {
                cancelled = true
            }
            assertTrue("computeSha256Hex must throw CancellationException on cancelled context", cancelled)
        } finally {
            tmpShaFile.delete()
        }
    }

    @Test
    fun notificationListenerPreFiltersNonBankBeforeOpeningCoreAndHoistsDecimalRegex() = runBlocking {
        val service = ArgonNotificationListenerService()
        val coreProviderCalls = AtomicInteger(0)

        val fakeCore = Proxy.newProxyInstance(
            ArgonCoreInterface::class.java.classLoader,
            arrayOf(ArgonCoreInterface::class.java)
        ) { _, method, _ ->
            when (method.name) {
                "reconcileIncomingNotification" -> ReconcileResult.NoMatch
                "ingestNotificationWithTitle" -> IngestOutcome.RecordedExpense("tx_1", 5_000_000L, "DINING")
                else -> throw UnsupportedOperationException("Unexpected call: ${method.name}")
            }
        } as ArgonCoreInterface

        // Non-bank packages must NEVER invoke coreProvider (no SQLCipher open)
        assertFalse(
            service.processNotificationFields(
                sourcePackage = "com.instagram.android",
                title = "Instagram",
                bigText = null,
                text = "Оплата 50 000 сум в рекламе",
                textLines = null,
                postedEpochSec = 1_735_000_000L,
                coreProvider = { coreProviderCalls.incrementAndGet(); fakeCore },
                onVaultUpdated = {}
            )
        )
        assertFalse(
            service.processNotificationFields(
                sourcePackage = "org.telegram.messenger",
                title = "Алишер",
                bigText = null,
                text = "Перевод 100 000 сум на ужин",
                textLines = null,
                postedEpochSec = 1_735_000_000L,
                coreProvider = { coreProviderCalls.incrementAndGet(); fakeCore },
                onVaultUpdated = {}
            )
        )
        // Bank app promo notification without amount/financial text must NOT open SQLCipher
        assertFalse(
            service.processNotificationFields(
                sourcePackage = "uz.dida.payme",
                title = "Payme",
                bigText = null,
                text = "Кэшбэк до 10% в этом месяце!",
                textLines = null,
                postedEpochSec = 1_735_000_000L,
                coreProvider = { coreProviderCalls.incrementAndGet(); fakeCore },
                onVaultUpdated = {}
            )
        )
        // Non-financial SMS must NOT open SQLCipher
        assertFalse(
            service.processNotificationFields(
                sourcePackage = "com.google.android.apps.messaging",
                title = "Мама",
                bigText = null,
                text = "Купи пожалуйста хлеба по дороге",
                textLines = null,
                postedEpochSec = 1_735_000_000L,
                coreProvider = { coreProviderCalls.incrementAndGet(); fakeCore },
                onVaultUpdated = {}
            )
        )
        assertEquals("Non-financial / non-bank notifications must never open core", 0, coreProviderCalls.get())

        // Valid bank payment notification passes pre-filter and opens core once
        assertTrue(
            service.processNotificationFields(
                sourcePackage = "uz.dida.payme",
                title = "Payme",
                bigText = null,
                text = "Оплата 50 000 сум, EVOS",
                textLines = null,
                postedEpochSec = 1_735_000_000L,
                coreProvider = { coreProviderCalls.incrementAndGet(); fakeCore },
                onVaultUpdated = {}
            )
        )
        assertEquals(1, coreProviderCalls.get())

        // parseUzsWholeAmount coverage
        assertEquals(50_000L, ArgonNotificationListenerService.parseUzsWholeAmount("50 000"))
        assertEquals(85_000L, ArgonNotificationListenerService.parseUzsWholeAmount("85 000.00"))
        assertEquals(1_250_000L, ArgonNotificationListenerService.parseUzsWholeAmount("1\u00A0250\u00A0000,50"))
        assertEquals(500_000L, ArgonNotificationListenerService.parseUzsWholeAmount("500.000"))
        assertNull(ArgonNotificationListenerService.parseUzsWholeAmount("0"))
        assertNull(ArgonNotificationListenerService.parseUzsWholeAmount(""))
    }

    @Test
    fun shareReceiverActivityUsesCoreOnlyAndCompletesAfterOnDestroy() {
        val mainDir = listOf(
            File("src/main"),
            File("app/src/main"),
            File("android/app/src/main")
        ).first { File(it, "AndroidManifest.xml").isFile }
        val shareSrc = File(mainDir, "java/uz/tingeai/argon/notifications/ShareReceiverActivity.kt")
            .readText(Charsets.UTF_8)
        assertTrue("ShareReceiverActivity must use EngineHolder.getCoreOnly", shareSrc.contains("EngineHolder.getCoreOnly("))
        assertFalse("ShareReceiverActivity must not call EngineHolder.get(", shareSrc.contains("EngineHolder.get("))

        val app: Application = RuntimeEnvironment.getApplication()
        val entered = CountDownLatch(1)
        val release = CountDownLatch(1)
        val completed = CountDownLatch(1)

        val fakeCore = Proxy.newProxyInstance(
            ArgonCoreInterface::class.java.classLoader,
            arrayOf(ArgonCoreInterface::class.java)
        ) { _, method, _ ->
            when (method.name) {
                "ingestSharedText" -> {
                    entered.countDown()
                    release.await(5, TimeUnit.SECONDS)
                    completed.countDown()
                    IngestOutcome.DetectedIncomingBill(
                        chatItemId = "bill_1",
                        merchant = "Uztelecom",
                        amountTiyin = 12_000_000L
                    )
                }
                else -> throw UnsupportedOperationException("Unexpected call: ${method.name}")
            }
        } as ArgonCoreInterface

        ShareReceiverActivity.testCoreProviderOverride = { fakeCore }
        try {
            val sendIntent = Intent(Intent.ACTION_SEND).apply {
                type = "text/plain"
                putExtra(Intent.EXTRA_TEXT, "Payme: Счёт за интернет Uztelecom 120 000 сум")
            }
            val controller = Robolectric.buildActivity(ShareReceiverActivity::class.java, sendIntent)
                .create()
                .start()
                .resume()

            assertTrue("Share ingest should start on background scope", entered.await(5, TimeUnit.SECONDS))
            // Destroy Activity while IO work is still running: work must NOT be cancelled!
            controller.destroy()
            release.countDown()
            assertTrue("Share ingest must finish even after Activity.onDestroy()", completed.await(5, TimeUnit.SECONDS))

            // Drain main looper after Dispatchers.IO posts back to Dispatchers.Main
            var launched: Intent? = null
            val deadline = System.currentTimeMillis() + 5_000L
            while (launched == null && System.currentTimeMillis() < deadline) {
                shadowOf(app.mainLooper).idle()
                launched = shadowOf(app).nextStartedActivity
                if (launched == null) Thread.sleep(15L)
            }
            assertNotNull("MainActivity must be launched with forwarded bill text", launched)
            assertEquals(MainActivity::class.java.name, launched!!.component?.className)
            assertEquals(
                "Payme: Счёт за интернет Uztelecom 120 000 сум",
                launched.getStringExtra(ShareReceiverActivity.EXTRA_SHARED_MESSAGE_TEXT)
            )
            assertTrue(
                "Fallback launch after Activity destroy must include FLAG_ACTIVITY_NEW_TASK",
                (launched.flags and Intent.FLAG_ACTIVITY_NEW_TASK) != 0
            )
        } finally {
            release.countDown()
            ShareReceiverActivity.testCoreProviderOverride = null
        }
    }

    @Test
    fun audioCaptureReusesSileroVadAcrossCapturesAndRespectsCancellation() = runBlocking {
        val tmpVad = File.createTempFile("ws2_silero_vad", ".onnx")
        tmpVad.writeBytes(byteArrayOf(1, 2, 3, 4))
        val createdCount = AtomicInteger(0)
        val resetCount = AtomicInteger(0)
        val releaseCount = AtomicInteger(0)
        val speechFlag = AtomicInteger(1)

        AudioCapture.sileroVadHandleFactoryOverride = { _, _ ->
            createdCount.incrementAndGet()
            object : AudioCapture.SileroNativeVadHandle {
                override fun acceptWaveform(samples: FloatArray) = Unit
                override fun isSpeechDetected(): Boolean = speechFlag.get() == 1
                override fun empty(): Boolean = true
                override fun pop() = Unit
                override fun reset() { resetCount.incrementAndGet() }
                override fun release() { releaseCount.incrementAndGet() }
            }
        }

        try {
            // Capture 1 from first AudioCapture instance
            val cap1 = AudioCapture(sampleRateHz = 16_000, maxDurationSeconds = 2, sileroVadModelPath = tmpVad.absolutePath)
            val vad1 = cap1.createVadEngine()
            assertTrue(vad1.isNeuralSileroVad())
            var capturedLen1 = 0
            var calls1 = 0
            cap1.runCaptureLoop(
                readFrame = { buf, off, len ->
                    if (calls1++ >= 4) 0 else {
                        for (i in 0 until len) buf[off + i] = 1000
                        len
                    }
                },
                vad = vad1,
                shouldContinueRecording = { true },
                onAudioReady = { pcm -> capturedLen1 = pcm.size }
            )
            vad1.close()
            assertEquals(1, createdCount.get())
            assertEquals(0, releaseCount.get())
            assertTrue(capturedLen1 > 0)

            // Capture 2 from a brand-new AudioCapture instance reuses the same native Silero handle!
            val cap2 = AudioCapture(sampleRateHz = 16_000, maxDurationSeconds = 2, sileroVadModelPath = tmpVad.absolutePath)
            val vad2 = cap2.createVadEngine()
            assertSame("SileroSherpaVadEngine instance must be reused across captures", vad1, vad2)
            assertTrue("reset() must be called when reusing VAD", resetCount.get() >= 1)
            assertEquals(1, createdCount.get())

            // Coroutine cancellation mid-capture throws CancellationException and cleanly returns VAD
            var cancelFrames = 0
            var jobRef: Job? = null
            var cancelledDuringCapture = false
            jobRef = launch {
                try {
                    cap2.runCaptureLoop(
                        readFrame = { buf, off, len ->
                            cancelFrames++
                            if (cancelFrames == 3) {
                                jobRef?.cancel()
                            }
                            for (i in 0 until len) buf[off + i] = 500
                            len
                        },
                        vad = vad2,
                        shouldContinueRecording = { true },
                        onAudioReady = { throw AssertionError("Cancelled capture must not deliver audio") }
                    )
                } catch (_: CancellationException) {
                    cancelledDuringCapture = true
                }
            }
            jobRef.join()
            assertTrue("runCaptureLoop must abort via CancellationException", cancelledDuringCapture)
            assertEquals("Loop should stop on ensureActive() right after frame 3", 3, cancelFrames)
            vad2.close()
            assertEquals(0, releaseCount.get())

            // EngineHolder.releaseNativeMemory() releases the cached Silero VAD handle
            EngineHolder.releaseNativeMemory()
            assertEquals(1, releaseCount.get())
        } finally {
            AudioCapture.sileroVadHandleFactoryOverride = null
            AudioCapture.releaseCachedVad()
            tmpVad.delete()
        }
    }
}
