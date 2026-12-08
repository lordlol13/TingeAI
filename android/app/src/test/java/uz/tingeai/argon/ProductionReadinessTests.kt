package uz.tingeai.argon

import android.content.SharedPreferences
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import uniffi.argon_core.ArgonCoreInterface
import uniffi.argon_core.ModelKind
import uniffi.argon_core.ModelRecord
import uz.tingeai.argon.llm.InsufficientStorageException
import uz.tingeai.argon.llm.LocalModelManager
import uz.tingeai.argon.llm.MeteredNetworkBlockedException
import uz.tingeai.argon.llm.ModelCatalogEntry
import uz.tingeai.argon.llm.ModelDownloadState
import uz.tingeai.argon.llm.NetworkDownloadPolicy
import uz.tingeai.argon.llm.NetworkMeteredState
import java.io.BufferedReader
import java.io.File
import java.io.InputStreamReader
import java.lang.reflect.Proxy
import java.net.InetAddress
import java.net.ServerSocket
import java.nio.file.Files
import java.security.MessageDigest
import java.util.concurrent.atomic.AtomicInteger
import kotlin.concurrent.thread

class ProductionReadinessTests {

    private class LocalInMemoryPrefs : SharedPreferences {
        private val map = LinkedHashMap<String, Any?>()
        override fun getAll(): MutableMap<String, *> = LinkedHashMap(map)
        override fun getString(key: String?, defValue: String?): String? = map[key] as? String ?: defValue
        override fun getStringSet(key: String?, defValues: MutableSet<String>?): MutableSet<String>? = defValues
        override fun getInt(key: String?, defValue: Int): Int = map[key] as? Int ?: defValue
        override fun getLong(key: String?, defValue: Long): Long = map[key] as? Long ?: defValue
        override fun getFloat(key: String?, defValue: Float): Float = map[key] as? Float ?: defValue
        override fun getBoolean(key: String?, defValue: Boolean): Boolean = map[key] as? Boolean ?: defValue
        override fun contains(key: String?): Boolean = map.containsKey(key)
        override fun registerOnSharedPreferenceChangeListener(listener: SharedPreferences.OnSharedPreferenceChangeListener?) = Unit
        override fun unregisterOnSharedPreferenceChangeListener(listener: SharedPreferences.OnSharedPreferenceChangeListener?) = Unit
        override fun edit(): SharedPreferences.Editor = object : SharedPreferences.Editor {
            private val pending = LinkedHashMap<String, Any?>()
            private var clearAll = false
            override fun putString(key: String?, value: String?): SharedPreferences.Editor = apply { if (key != null) pending[key] = value }
            override fun putStringSet(key: String?, values: MutableSet<String>?): SharedPreferences.Editor = this
            override fun putInt(key: String?, value: Int): SharedPreferences.Editor = apply { if (key != null) pending[key] = value }
            override fun putLong(key: String?, value: Long): SharedPreferences.Editor = apply { if (key != null) pending[key] = value }
            override fun putFloat(key: String?, value: Float): SharedPreferences.Editor = apply { if (key != null) pending[key] = value }
            override fun putBoolean(key: String?, value: Boolean): SharedPreferences.Editor = apply { if (key != null) pending[key] = value }
            override fun remove(key: String?): SharedPreferences.Editor = apply { if (key != null) pending[key] = null }
            override fun clear(): SharedPreferences.Editor = apply { clearAll = true }
            override fun commit(): Boolean {
                if (clearAll) map.clear()
                for ((k, v) in pending) {
                    if (v == null) map.remove(k) else map[k] = v
                }
                return true
            }
            override fun apply() { commit() }
        }
    }

    private fun startScriptedHttpServer(handler: (requestNumber: Int) -> ByteArray): ServerSocket {
        val server = ServerSocket(0, 16, InetAddress.getByName("127.0.0.1"))
        val counter = AtomicInteger(0)
        thread(isDaemon = true, name = "prod-readiness-http") {
            while (!server.isClosed) {
                val socket = try {
                    server.accept()
                } catch (_: Exception) {
                    break
                }
                thread(isDaemon = true) {
                    socket.use { s ->
                        val reader = BufferedReader(InputStreamReader(s.getInputStream(), Charsets.ISO_8859_1))
                        while (true) {
                            val line = reader.readLine() ?: break
                            if (line.isEmpty()) break
                        }
                        val reqNo = counter.getAndIncrement()
                        val raw = handler(reqNo)
                        s.getOutputStream().write(raw)
                        s.getOutputStream().flush()
                    }
                }
            }
        }
        return server
    }

    private fun createMockCore(networkEvents: AtomicInteger): ArgonCoreInterface {
        return Proxy.newProxyInstance(
            ArgonCoreInterface::class.java.classLoader,
            arrayOf(ArgonCoreInterface::class.java)
        ) { _, method, args ->
            when (method.name) {
                "logNetworkEvent" -> {
                    networkEvents.incrementAndGet()
                    Unit
                }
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
    }

    @Test
    fun sha256MismatchAutoQuarantinesAndSucceedsOnSingleCleanRetry() = runBlocking {
        val validPayload = "VALID-QWEN35-0.8B-PAYLOAD-BYTES".toByteArray(Charsets.UTF_8)
        val corruptPayload = "X".repeat(validPayload.size).toByteArray(Charsets.UTF_8)
        val validSha = MessageDigest.getInstance("SHA-256")
            .digest(validPayload)
            .joinToString("") { "%02x".format(it) }

        val hits = AtomicInteger(0)
        val server = startScriptedHttpServer { reqNo ->
            hits.incrementAndGet()
            val body = if (reqNo == 0) corruptPayload else validPayload
            val hdr = "HTTP/1.1 200 OK\r\nContent-Length: ${body.size}\r\nConnection: close\r\n\r\n"
            hdr.toByteArray(Charsets.ISO_8859_1) + body
        }

        val tempDir = Files.createTempDirectory("tiyin_quarantine_retry").toFile()
        try {
            val networkEvents = AtomicInteger(0)
            val core = createMockCore(networkEvents)
            val entry = ModelCatalogEntry(
                id = LocalModelManager.COMPACT_LLM_MODEL_ID,
                kind = "LLM",
                url = "http://127.0.0.1:${server.localPort}/Qwen3.5-0.8B-Q4_K_M.gguf",
                sha256 = validSha,
                sizeBytes = validPayload.size.toLong(),
                license = "Apache-2.0",
                source = "127.0.0.1",
                filename = "Qwen3.5-0.8B-Q4_K_M.gguf"
            )

            val states = mutableListOf<ModelDownloadState>()
            val res = LocalModelManager.downloadAndVerifyToDir(
                modelsDir = tempDir,
                prefs = LocalInMemoryPrefs(),
                core = core,
                entry = entry,
                allowMetered = false,
                availableBytesProvider = { 2L * 1024L * 1024L * 1024L },
                networkStateProvider = { NetworkMeteredState.UNMETERED },
                onProgress = { states.add(it) }
            )

            assertTrue("Single retry after quarantine must succeed: ${res.exceptionOrNull()}", res.isSuccess)
            assertEquals(2, hits.get())
            assertTrue(File(tempDir, "Qwen3.5-0.8B-Q4_K_M.gguf").readBytes().contentEquals(validPayload))
            assertFalse(File(tempDir, "Qwen3.5-0.8B-Q4_K_M.gguf.part").exists())
            val quarantineFiles = File(tempDir, LocalModelManager.QUARANTINE_DIR_NAME).listFiles().orEmpty()
            assertEquals("Corrupt first attempt must be quarantined", 1, quarantineFiles.size)
            assertTrue(quarantineFiles[0].readBytes().contentEquals(corruptPayload))
            assertTrue(states.last() is ModelDownloadState.Ready)
            assertEquals(1, networkEvents.get())
        } finally {
            server.close()
            tempDir.deleteRecursively()
        }
    }

    @Test
    fun sha256MismatchTwiceStopsAfterSingleRetryWithClearErrorState() = runBlocking {
        val validPayload = "VALID-BYTES-12345".toByteArray(Charsets.UTF_8)
        val corruptPayload = "C".repeat(validPayload.size).toByteArray(Charsets.UTF_8)
        val validSha = MessageDigest.getInstance("SHA-256")
            .digest(validPayload)
            .joinToString("") { "%02x".format(it) }

        val hits = AtomicInteger(0)
        val server = startScriptedHttpServer {
            hits.incrementAndGet()
            val hdr = "HTTP/1.1 200 OK\r\nContent-Length: ${corruptPayload.size}\r\nConnection: close\r\n\r\n"
            hdr.toByteArray(Charsets.ISO_8859_1) + corruptPayload
        }

        val tempDir = Files.createTempDirectory("tiyin_quarantine_fail").toFile()
        try {
            val core = createMockCore(AtomicInteger(0))
            val entry = ModelCatalogEntry(
                id = "pp-ocrv5-mobile-det",
                kind = "OCR_DET",
                url = "http://127.0.0.1:${server.localPort}/PP-OCRv5_mobile_det.onnx",
                sha256 = validSha,
                sizeBytes = validPayload.size.toLong(),
                license = "Apache-2.0",
                source = "127.0.0.1",
                filename = "PP-OCRv5_mobile_det.onnx"
            )

            val states = mutableListOf<ModelDownloadState>()
            val res = LocalModelManager.downloadAndVerifyToDir(
                modelsDir = tempDir,
                prefs = LocalInMemoryPrefs(),
                core = core,
                entry = entry,
                allowMetered = false,
                availableBytesProvider = { 2L * 1024L * 1024L * 1024L },
                networkStateProvider = { NetworkMeteredState.UNMETERED },
                onProgress = { states.add(it) }
            )

            assertTrue(res.isFailure)
            assertEquals("Must perform at most 1 retry (2 total HTTP attempts)", 2, hits.get())
            assertTrue(states.last() is ModelDownloadState.Error)
            assertFalse(File(tempDir, "PP-OCRv5_mobile_det.onnx").exists())
            assertFalse(File(tempDir, "PP-OCRv5_mobile_det.onnx.part").exists())
        } finally {
            server.close()
            tempDir.deleteRecursively()
        }
    }

    @Test
    fun preflightStorageCheckEnforces500MbBufferAndBlocksBeforeNetwork() = runBlocking {
        val modelBytes = 532_517_120L // qwen3.5-0.8b-q4_k_m
        val buffer = LocalModelManager.STORAGE_SAFETY_BUFFER_BYTES

        val exactFit = LocalModelManager.evaluateStoragePreflight(
            requiredModelBytes = modelBytes,
            existingPartialBytes = 0L,
            availableBytes = modelBytes + buffer
        )
        assertTrue(exactFit.sufficient)
        assertEquals(0L, exactFit.missingBytes)

        val oneByteShort = LocalModelManager.evaluateStoragePreflight(
            requiredModelBytes = modelBytes,
            existingPartialBytes = 0L,
            availableBytes = modelBytes + buffer - 1L
        )
        assertFalse(oneByteShort.sufficient)
        assertEquals(1L, oneByteShort.missingBytes)

        val resumedPartial = LocalModelManager.evaluateStoragePreflight(
            requiredModelBytes = modelBytes,
            existingPartialBytes = 400_000_000L,
            availableBytes = (modelBytes - 400_000_000L) + buffer
        )
        assertTrue(resumedPartial.sufficient)

        val hits = AtomicInteger(0)
        val server = startScriptedHttpServer {
            hits.incrementAndGet()
            "HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n".toByteArray(Charsets.ISO_8859_1)
        }
        val tempDir = Files.createTempDirectory("tiyin_low_storage").toFile()
        try {
            val states = mutableListOf<ModelDownloadState>()
            val entry = ModelCatalogEntry(
                id = LocalModelManager.COMPACT_LLM_MODEL_ID,
                kind = "LLM",
                url = "http://127.0.0.1:${server.localPort}/model.gguf",
                sha256 = "a".repeat(64),
                sizeBytes = modelBytes,
                license = "Apache-2.0",
                source = "127.0.0.1"
            )
            val res = LocalModelManager.downloadAndVerifyToDir(
                modelsDir = tempDir,
                prefs = LocalInMemoryPrefs(),
                core = createMockCore(AtomicInteger(0)),
                entry = entry,
                allowMetered = true,
                availableBytesProvider = { modelBytes + 100L * 1024L * 1024L },
                networkStateProvider = { NetworkMeteredState.UNMETERED },
                onProgress = { states.add(it) }
            )
            assertTrue(res.isFailure)
            assertTrue(res.exceptionOrNull() is InsufficientStorageException)
            assertEquals("Must NOT hit network when preflight storage fails", 0, hits.get())
            assertTrue(states.last() is ModelDownloadState.Error)
        } finally {
            server.close()
            tempDir.deleteRecursively()
        }
    }

    @Test
    fun meteredNetworkPolicyBlocksLargeCellularDownloadsUnlessAllowed() = runBlocking {
        val blockPolicy = NetworkDownloadPolicy(allowMetered = false)
        assertTrue(blockPolicy.shouldBlock(532_517_120L, NetworkMeteredState.METERED))
        assertTrue(blockPolicy.shouldBlock(1_280_835_840L, NetworkMeteredState.METERED))
        assertFalse(blockPolicy.shouldBlock(532_517_120L, NetworkMeteredState.UNMETERED))
        assertTrue(blockPolicy.shouldBlock(532_517_120L, NetworkMeteredState.OFFLINE))

        val allowPolicy = NetworkDownloadPolicy(allowMetered = true)
        assertFalse(allowPolicy.shouldBlock(1_280_835_840L, NetworkMeteredState.METERED))
        assertTrue(allowPolicy.shouldBlock(1_280_835_840L, NetworkMeteredState.OFFLINE))

        val payload = "METERED-ALLOW-OK".toByteArray(Charsets.UTF_8)
        val sha = MessageDigest.getInstance("SHA-256")
            .digest(payload)
            .joinToString("") { "%02x".format(it) }
        val hits = AtomicInteger(0)
        val server = startScriptedHttpServer {
            hits.incrementAndGet()
            val hdr = "HTTP/1.1 200 OK\r\nContent-Length: ${payload.size}\r\nConnection: close\r\n\r\n"
            hdr.toByteArray(Charsets.ISO_8859_1) + payload
        }
        val tempDir = Files.createTempDirectory("tiyin_metered_test").toFile()
        try {
            val entry = ModelCatalogEntry(
                id = LocalModelManager.PREFERRED_LLM_MODEL_ID,
                kind = "LLM",
                url = "http://127.0.0.1:${server.localPort}/Qwen3.5-2B-Q4_K_M.gguf",
                sha256 = sha,
                sizeBytes = 1_280_835_840L,
                license = "Apache-2.0",
                source = "127.0.0.1"
            )

            val blockedStates = mutableListOf<ModelDownloadState>()
            val blocked = LocalModelManager.downloadAndVerifyToDir(
                modelsDir = tempDir,
                prefs = LocalInMemoryPrefs(),
                core = createMockCore(AtomicInteger(0)),
                entry = entry,
                allowMetered = false,
                availableBytesProvider = { 5L * 1024L * 1024L * 1024L },
                networkStateProvider = { NetworkMeteredState.METERED },
                onProgress = { blockedStates.add(it) }
            )
            assertTrue(blocked.isFailure)
            assertTrue(blocked.exceptionOrNull() is MeteredNetworkBlockedException)
            assertEquals("Blocked metered download must not connect", 0, hits.get())
            assertTrue(blockedStates.last() is ModelDownloadState.Error)

            // With allowMetered = true and actual payload size, download proceeds
            val smallLargeEntry = entry.copy(sizeBytes = payload.size.toLong())
            val allowed = LocalModelManager.downloadAndVerifyToDir(
                modelsDir = tempDir,
                prefs = LocalInMemoryPrefs(),
                core = createMockCore(AtomicInteger(0)),
                entry = smallLargeEntry,
                allowMetered = true,
                availableBytesProvider = { 5L * 1024L * 1024L * 1024L },
                networkStateProvider = { NetworkMeteredState.METERED },
                onProgress = {}
            )
            assertTrue("allowMetered=true must permit cellular download: ${allowed.exceptionOrNull()}", allowed.isSuccess)
            assertEquals(1, hits.get())
        } finally {
            server.close()
            tempDir.deleteRecursively()
        }
    }
}
