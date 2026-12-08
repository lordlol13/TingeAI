package uz.tingeai.argon

import android.content.SharedPreferences
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.flow.take
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import uniffi.argon_core.ArgonCoreInterface
import uniffi.argon_core.Card
import uniffi.argon_core.CardNetwork
import uniffi.argon_core.ContactRecord
import uniffi.argon_core.LlmInfo
import uniffi.argon_core.LlmParams
import uniffi.argon_core.ModelKind
import uniffi.argon_core.ModelRecord
import uniffi.argon_core.TransactionReceipt
import uz.tingeai.argon.llm.LocalModelManager
import uz.tingeai.argon.llm.ModelCatalogEntry
import uz.tingeai.argon.notifications.ArgonNotificationListenerService
import uz.tingeai.argon.notifications.ShareReceiverActivity
import uz.tingeai.argon.security.AppLockManager
import uz.tingeai.argon.security.ConfirmationSigner
import uz.tingeai.argon.security.PinVerifyResult
import uz.tingeai.argon.ui.components.AvatarCacheStore
import uz.tingeai.argon.ui.components.computeCardRelativeDepth
import uz.tingeai.argon.ui.components.computeSafeActiveIndex
import uz.tingeai.argon.ui.components.formatTashkentDateLabel
import uz.tingeai.argon.ui.components.parseUzsToTiyinChecked
import uz.tingeai.argon.voice.AudioCapture
import uz.tingeai.argon.voice.SpeakerEmbedder
import java.io.File
import java.io.FileNotFoundException
import java.lang.reflect.Proxy
import java.net.InetAddress
import java.net.ServerSocket
import java.security.KeyPairGenerator
import java.security.MessageDigest
import java.security.Signature
import java.security.spec.ECGenParameterSpec
import java.nio.file.Files
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.sin
import kotlin.math.sqrt

class BugfixAndOptimizationTests {

    @Test
    fun cardStackRelativeDepthHandlesOutOfRangeActiveIndexWithoutNegatives() {
        assertEquals(0, computeSafeActiveIndex(-5, 3))
        assertEquals(2, computeSafeActiveIndex(99, 3))
        assertEquals(0, computeSafeActiveIndex(10, 0))

        for (active in listOf(-10, -1, 0, 1, 2, 3, 42)) {
            for (i in 0 until 4) {
                val depth = computeCardRelativeDepth(i, active, 4)
                assertTrue("depth=$depth must be in 0..3", depth in 0..3)
            }
        }
        assertEquals(3, computeCardRelativeDepth(0, 1, 4))
        assertEquals(0, computeCardRelativeDepth(1, 1, 4))
    }

    @Test
    fun avatarCacheStoreDecodesSpriteSheetOnceAndNegativeCachesMissingAssets() {
        val store = AvatarCacheStore<String>(
            maxCroppedBudget = 1024,
            maxFullBudget = 1024,
            sizeOf = { 64 }
        )

        val sheetDecodeCount = AtomicInteger(0)
        val crop1 = store.getOrLoad(
            cacheKey = "sheet.png:0:0:0.5:0.5",
            assetPath = "sheet.png",
            loadFull = {
                sheetDecodeCount.incrementAndGet()
                "FULL_SHEET"
            },
            crop = { "$it#topLeft" }
        )
        val crop2 = store.getOrLoad(
            cacheKey = "sheet.png:0.5:0:0.5:0.5",
            assetPath = "sheet.png",
            loadFull = {
                sheetDecodeCount.incrementAndGet()
                "FULL_SHEET"
            },
            crop = { "$it#topRight" }
        )
        assertEquals("FULL_SHEET#topLeft", crop1)
        assertEquals("FULL_SHEET#topRight", crop2)
        assertEquals("Full sprite sheet must only be decoded once across multiple crops", 1, sheetDecodeCount.get())

        val missingDecodeCount = AtomicInteger(0)
        repeat(4) {
            val missing = store.getOrLoad(
                cacheKey = "missing.png:0:0:1:1",
                assetPath = "missing.png",
                loadFull = {
                    missingDecodeCount.incrementAndGet()
                    throw FileNotFoundException("missing.png")
                },
                crop = { it }
            )
            assertNull(missing)
        }
        assertTrue(store.isMissingCached("missing.png"))
        assertEquals("Missing asset must not hit loader again once negative-cached", 1, missingDecodeCount.get())
    }

    private fun startMiniHttpServer(
        handler: (requestLine: String, headers: Map<String, String>) -> String
    ): Pair<ServerSocket, Thread> {
        val server = ServerSocket(0, 8, InetAddress.getByName("127.0.0.1"))
        val worker = Thread {
            while (!server.isClosed) {
                val sock = try {
                    server.accept()
                } catch (_: Exception) {
                    break
                }
                sock.use { s ->
                    val reader = s.getInputStream().bufferedReader(Charsets.UTF_8)
                    val requestLine = reader.readLine() ?: ""
                    val headers = HashMap<String, String>()
                    while (true) {
                        val line = reader.readLine() ?: break
                        if (line.isEmpty()) break
                        val colon = line.indexOf(':')
                        if (colon > 0) {
                            headers[line.substring(0, colon).trim().lowercase()] =
                                line.substring(colon + 1).trim()
                        }
                    }
                    val resp = handler(requestLine, headers)
                    s.getOutputStream().write(resp.toByteArray(Charsets.UTF_8))
                    s.getOutputStream().flush()
                }
            }
        }
        worker.isDaemon = true
        worker.start()
        return server to worker
    }

    @Test
    fun localModelManagerFollowsCrossPortRedirectsAndPreservesRangeHeader() {
        val observedRange = AtomicReference<String?>(null)
        val (cdnServer, _) = startMiniHttpServer { _, headers ->
            observedRange.set(headers["range"])
            "HTTP/1.1 206 Partial Content\r\nContent-Length: 5\r\nConnection: close\r\n\r\n56789"
        }
        val cdnUrl = "http://127.0.0.1:${cdnServer.localPort}/cdn/model.gguf"
        val (originServer, _) = startMiniHttpServer { requestLine, _ ->
            when {
                requestLine.startsWith("GET /resolve/") ->
                    "HTTP/1.1 302 Found\r\nLocation: $cdnUrl\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                requestLine.startsWith("GET /missing-location") ->
                    "HTTP/1.1 302 Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                else ->
                    "HTTP/1.1 302 Found\r\nLocation: /loop\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
            }
        }
        try {
            val conn = LocalModelManager.openConnectionFollowingRedirects(
                initialUrl = "http://127.0.0.1:${originServer.localPort}/resolve/model.gguf",
                rangeStart = 5L
            )
            try {
                assertEquals(206, conn.responseCode)
                assertEquals("bytes=5-", observedRange.get())
                assertEquals("56789", conn.inputStream.bufferedReader().readText())
            } finally {
                conn.disconnect()
            }

            var missingLocationFailed = false
            try {
                LocalModelManager.openConnectionFollowingRedirects(
                    initialUrl = "http://127.0.0.1:${originServer.localPort}/missing-location",
                    rangeStart = 0L
                ).disconnect()
            } catch (_: IllegalStateException) {
                missingLocationFailed = true
            }
            assertTrue("Redirect without Location must fail", missingLocationFailed)

            var loopFailed = false
            try {
                LocalModelManager.openConnectionFollowingRedirects(
                    initialUrl = "http://127.0.0.1:${originServer.localPort}/loop",
                    rangeStart = 0L,
                    maxRedirects = 3
                ).disconnect()
            } catch (_: IllegalStateException) {
                loopFailed = true
            }
            assertTrue("Redirect loop exceeding maxRedirects must fail", loopFailed)
        } finally {
            originServer.close()
            cdnServer.close()
        }
    }

    @Test
    fun parseUzsToTiyinCheckedHandlesSpacingRejectsOverflowAndNonPositive() {
        assertEquals(5_000_000L, parseUzsToTiyinChecked("50000"))
        assertEquals(25_000_000L, parseUzsToTiyinChecked("250 000"))
        assertEquals(12_345_600L, parseUzsToTiyinChecked(" 123\u00A0456 "))

        assertNull(parseUzsToTiyinChecked(""))
        assertNull(parseUzsToTiyinChecked("   "))
        assertNull(parseUzsToTiyinChecked("0"))
        assertNull(parseUzsToTiyinChecked("-50000"))
        assertNull(parseUzsToTiyinChecked("50.5"))
        assertNull(parseUzsToTiyinChecked("50k"))
        // Overflow guard: (Long.MAX_VALUE / 100) + 1
        assertNull(parseUzsToTiyinChecked(((Long.MAX_VALUE / 100L) + 1L).toString()))
    }

    @Test
    fun formatTashkentDateLabelRespectsUtcPlusFiveBoundaries() {
        // 2026-10-31T20:00:00Z == 2026-11-01 01:00:00 Asia/Tashkent
        val nowNov1Tashkent = 1793476800L
        // Same day in Tashkent (2026-11-01 22:30:00+05 == 2026-11-01T17:30:00Z)
        val sameDayLater = nowNov1Tashkent + (21L * 3600L + 1800L)
        // Previous day in Tashkent (2026-10-31 23:59:59+05 == 2026-10-31T18:59:59Z)
        val yesterdayLateTashkent = nowNov1Tashkent - 3601L
        // Two days earlier in Tashkent (2026-10-30 12:00:00+05)
        val twoDaysAgo = nowNov1Tashkent - (37L * 3600L)

        assertEquals("Сегодня", formatTashkentDateLabel(sameDayLater, nowNov1Tashkent))
        assertEquals("Вчера", formatTashkentDateLabel(yesterdayLateTashkent, nowNov1Tashkent))
        val formattedOlder = formatTashkentDateLabel(twoDaysAgo, nowNov1Tashkent)
        assertTrue(
            "Expected formatted date containing 2026, got '$formattedOlder'",
            formattedOlder.contains("2026") && !formattedOlder.startsWith("Сегодня")
        )
    }

    @Test
    fun androidManifestAndBackupRulesProtectVaultAndDisallowSmsPermissions() {
        val mainDir = listOf(
            File("src/main"),
            File("app/src/main"),
            File("android/app/src/main")
        ).firstOrNull { File(it, "AndroidManifest.xml").isFile }
            ?: throw AssertionError("Could not locate AndroidManifest.xml from ${File(".").absolutePath}")

        val manifest = File(mainDir, "AndroidManifest.xml").readText(Charsets.UTF_8)
        assertTrue(manifest.contains("android:allowBackup=\"false\""))
        assertTrue(manifest.contains("android:dataExtractionRules=\"@xml/data_extraction_rules\""))
        assertTrue(manifest.contains("android:fullBackupContent=\"@xml/backup_rules\""))
        assertTrue(manifest.contains("android:icon=\"@mipmap/ic_launcher\""))
        assertTrue(!manifest.contains("READ_SMS"))
        assertTrue(!manifest.contains("READ_CONTACTS"))

        val backupRules = File(mainDir, "res/xml/backup_rules.xml").readText(Charsets.UTF_8)
        assertTrue(backupRules.contains("domain=\"file\""))
        assertTrue(backupRules.contains("domain=\"database\""))
        assertTrue(backupRules.contains("domain=\"sharedpref\""))

        val dataExtraction = File(mainDir, "res/xml/data_extraction_rules.xml").readText(Charsets.UTF_8)
        assertTrue(dataExtraction.contains("<cloud-backup>"))
        assertTrue(dataExtraction.contains("<device-transfer>"))
        assertTrue(dataExtraction.contains("domain=\"database\""))
    }

    @Test
    fun localModelManagerRejectsInsecureNonLoopbackHttpAndDowngradeRedirects() {
        var rejectedDirect = false
        try {
            LocalModelManager.openConnectionFollowingRedirects("http://example.com/model.gguf", 0L)
        } catch (_: SecurityException) {
            rejectedDirect = true
        }
        assertTrue("Non-loopback HTTP URL must throw SecurityException", rejectedDirect)

        val (server, _) = startMiniHttpServer { _, _ ->
            "HTTP/1.1 302 Found\r\n" +
                "Location: http://example.com/evil.gguf\r\n" +
                "Content-Length: 0\r\n" +
                "Connection: close\r\n\r\n"
        }
        try {
            var rejectedRedirect = false
            try {
                LocalModelManager.openConnectionFollowingRedirects(
                    "http://127.0.0.1:${server.localPort}/start.gguf",
                    0L
                ).disconnect()
            } catch (_: SecurityException) {
                rejectedRedirect = true
            }
            assertTrue("Redirect to non-loopback HTTP must throw SecurityException", rejectedRedirect)
        } finally {
            server.close()
        }
    }

    // =========================================================================
    // ANDROID BACKEND BUGFIX & OPTIMIZATION TESTS
    // =========================================================================

    private class InMemorySharedPreferences : SharedPreferences {
        private val data = ConcurrentHashMap<String, Any?>()

        override fun getAll(): MutableMap<String, *> = HashMap(data)
        override fun getString(key: String?, defValue: String?): String? =
            (data[key] as? String) ?: defValue

        @Suppress("UNCHECKED_CAST")
        override fun getStringSet(key: String?, defValues: MutableSet<String>?): MutableSet<String>? =
            (data[key] as? Set<String>)?.toMutableSet() ?: defValues

        override fun getInt(key: String?, defValue: Int): Int = (data[key] as? Int) ?: defValue
        override fun getLong(key: String?, defValue: Long): Long = (data[key] as? Long) ?: defValue
        override fun getFloat(key: String?, defValue: Float): Float = (data[key] as? Float) ?: defValue
        override fun getBoolean(key: String?, defValue: Boolean): Boolean =
            (data[key] as? Boolean) ?: defValue

        override fun contains(key: String?): Boolean = key != null && data.containsKey(key)

        override fun edit(): SharedPreferences.Editor = object : SharedPreferences.Editor {
            private val pending = HashMap<String, Any?>()
            private var clearAll = false

            override fun putString(key: String?, value: String?) = apply {
                if (key != null) pending[key] = value
            }

            override fun putStringSet(key: String?, values: MutableSet<String>?) = apply {
                if (key != null) pending[key] = values?.toSet()
            }

            override fun putInt(key: String?, value: Int) = apply {
                if (key != null) pending[key] = value
            }

            override fun putLong(key: String?, value: Long) = apply {
                if (key != null) pending[key] = value
            }

            override fun putFloat(key: String?, value: Float) = apply {
                if (key != null) pending[key] = value
            }

            override fun putBoolean(key: String?, value: Boolean) = apply {
                if (key != null) pending[key] = value
            }

            override fun remove(key: String?) = apply {
                if (key != null) pending[key] = null
            }

            override fun clear() = apply {
                clearAll = true
                pending.clear()
            }

            override fun commit(): Boolean {
                if (clearAll) data.clear()
                for ((k, v) in pending) {
                    if (v == null) data.remove(k) else data[k] = v
                }
                return true
            }

            override fun apply() {
                commit()
            }
        }

        override fun registerOnSharedPreferenceChangeListener(
            listener: SharedPreferences.OnSharedPreferenceChangeListener?
        ) = Unit

        override fun unregisterOnSharedPreferenceChangeListener(
            listener: SharedPreferences.OnSharedPreferenceChangeListener?
        ) = Unit
    }

    private fun createFakeArgonCore(
        registeredPubkeys: MutableList<ByteArray> = mutableListOf(),
        registeredBioPubkeyHexes: MutableList<String> = mutableListOf(),
        registeredModels: MutableList<ModelRecord> = mutableListOf(),
        llmLoadCounter: AtomicInteger = AtomicInteger(0)
    ): ArgonCoreInterface {
        return Proxy.newProxyInstance(
            ArgonCoreInterface::class.java.classLoader,
            arrayOf(ArgonCoreInterface::class.java)
        ) { _, method, args ->
            when (method.name) {
                "registerConfirmationPublicKey" -> {
                    registeredPubkeys.add((args[0] as ByteArray).copyOf())
                    Unit
                }
                "registerBiometricConfirmationPubkeyHex" -> {
                    registeredBioPubkeyHexes.add(args[0] as String)
                    Unit
                }
                "listModels" -> registeredModels.toList()
                "registerModel" -> {
                    val rec = ModelRecord(
                        id = args[1] as String,
                        kind = args[0] as ModelKind,
                        path = args[2] as String,
                        sha256 = args[3] as String,
                        sizeBytes = args[4] as Long,
                        license = args[5] as String,
                        registeredAt = args[6] as Long
                    )
                    registeredModels.removeAll { it.id == rec.id && it.kind == rec.kind }
                    registeredModels.add(rec)
                    rec
                }
                "llmLoad" -> {
                    llmLoadCounter.incrementAndGet()
                    val params = args[1] as LlmParams
                    LlmInfo(
                        modelId = "qwen3-1.7b-q4_k_m",
                        promptVersion = "tool_call_v1",
                        nCtx = params.nCtx
                    )
                }
                else -> throw UnsupportedOperationException("Unexpected call in fake ArgonCore: ${method.name}")
            }
        } as ArgonCoreInterface
    }

    @Test
    fun engineHolderVaultEventsDropsOldestOnOverflow() = runBlocking {
        withTimeout(5_000L) {
            val gate = CompletableDeferred<Unit>()
            val subscribed = CompletableDeferred<Unit>()
            val collected = mutableListOf<Long>()

            val collectorJob = launch(start = CoroutineStart.UNDISPATCHED) {
                EngineHolder.vaultEvents.take(17).collect { value ->
                    if (!subscribed.isCompleted) {
                        subscribed.complete(Unit)
                        gate.await()
                    }
                    collected.add(value)
                }
            }

            // First event triggers collector and suspends on gate while buffer fills.
            EngineHolder.notifyVaultUpdated()
            subscribed.await()

            repeat(25) {
                EngineHolder.notifyVaultUpdated()
            }
            gate.complete(Unit)
            collectorJob.join()

            assertEquals("Expected 1 first event + 16 buffered events without blocking", 17, collected.size)
            for (i in 1 until collected.size) {
                assertTrue("Timestamps must remain non-decreasing", collected[i] >= collected[i - 1])
            }
        }
    }

    @Test
    fun appLockManagerHardensLockoutAgainstWallClockManipulationAndReboots() {
        val prefs = InMemorySharedPreferences()
        AppLockManager.setPinWithPrefs(prefs, "135790")

        var wallMs = 1_700_000_000_000L
        var elapsedMs = 500_000L

        // 4 wrong attempts -> WrongPin without lockout yet
        for (attempt in 1..4) {
            val res = AppLockManager.verifyPinWithPrefs(prefs, "000000", wallMs, elapsedMs)
            assertTrue(res is PinVerifyResult.WrongPin)
            assertEquals(0L, (res as PinVerifyResult.WrongPin).lockoutRemainingMs)
            wallMs += 1_000L
            elapsedMs += 1_000L
        }

        // 5th wrong attempt triggers 30_000 ms lockout
        val fifth = AppLockManager.verifyPinWithPrefs(prefs, "000000", wallMs, elapsedMs) as PinVerifyResult.WrongPin
        assertEquals(30_000L, fifth.lockoutRemainingMs)

        // Attack 1: jump wall clock +2 hours forward while monotonic elapsed time only moved 5s
        val forwardWall = wallMs + 7_200_000L
        val after5sElapsed = elapsedMs + 5_000L
        val lockedForward = AppLockManager.verifyPinWithPrefs(prefs, "135790", forwardWall, after5sElapsed)
        assertTrue("Wall-clock forward jump must NOT bypass lockout", lockedForward is PinVerifyResult.LockedOut)
        assertEquals(25_000L, (lockedForward as PinVerifyResult.LockedOut).lockoutRemainingMs)

        // Attack 2: jump wall clock -1 day backward, then wait 31s in monotonic elapsed time -> unlocks cleanly
        val backwardWall = wallMs - 86_400_000L
        val after31sElapsed = elapsedMs + 31_000L
        val unlocked = AppLockManager.verifyPinWithPrefs(prefs, "135790", backwardWall, after31sElapsed)
        assertEquals(PinVerifyResult.Success, unlocked)

        // Reboot case: elapsedRealtime resets below startedElapsed -> safely bounded by wallRemaining
        val rebootRemaining = AppLockManager.computeEffectiveRemainingLockoutMs(
            lockoutUntilWallMs = 1_700_000_030_000L,
            lockoutDurationMs = 30_000L,
            lockoutStartedWallMs = 1_700_000_000_000L,
            lockoutStartedElapsedMs = 10_000_000L,
            nowMs = 1_700_000_020_000L,
            elapsedRealtimeMs = 4_000L // rebooted
        )
        assertEquals(10_000L, rebootRemaining)

        // Reboot + backward clock cannot exceed lockoutDurationMs
        val rebootBackward = AppLockManager.computeEffectiveRemainingLockoutMs(
            lockoutUntilWallMs = 1_700_000_030_000L,
            lockoutDurationMs = 30_000L,
            lockoutStartedWallMs = 1_700_000_000_000L,
            lockoutStartedElapsedMs = 10_000_000L,
            nowMs = 1_699_990_000_000L,
            elapsedRealtimeMs = 4_000L
        )
        assertEquals(30_000L, rebootBackward)
    }

    @Test
    fun confirmationSignerRegistersDualKeysIndependentlyWithoutOverwritingStandardSlot() {
        val stdPubkeys = mutableListOf<ByteArray>()
        val bioPubkeyHexes = mutableListOf<String>()
        val core = createFakeArgonCore(
            registeredPubkeys = stdPubkeys,
            registeredBioPubkeyHexes = bioPubkeyHexes
        )
        val stdKey = byteArrayOf(0x01, 0x02, 0x03, 0x04)
        var bioKey = byteArrayOf(0x10, 0x20, 0x30, 0x40)

        val kpg = KeyPairGenerator.getInstance("EC")
        kpg.initialize(ECGenParameterSpec("secp256r1"))
        val kp = kpg.generateKeyPair()

        try {
            ConfirmationSigner.setTestKeyProvider(object : ConfirmationSigner.KeyProvider {
                override fun getStandardPublicKeySpki(): ByteArray = stdKey
                override fun signWithStandardKey(payloadHash: String): String = "deadbeef"
                override fun getBiometricPublicKeySpki(): ByteArray = bioKey
                override fun prepareBiometricSignature(): Signature =
                    Signature.getInstance("SHA256withECDSA").apply { initSign(kp.private) }
                override fun regenerateBiometricKeySpki(): ByteArray {
                    bioKey = byteArrayOf(0x55, 0x66, 0x77, 0x88.toByte())
                    return bioKey
                }
            })

            ConfirmationSigner.ensureRegisteredWithCoreInternal(core)
            ConfirmationSigner.ensureRegisteredWithCoreInternal(core)
            ConfirmationSigner.ensureRegisteredWithCoreInternal(core)
            assertEquals("Repeated standard key registrations must write only once", 1, stdPubkeys.size)
            assertTrue(stdKey.contentEquals(stdPubkeys[0]))
            assertEquals(0, bioPubkeyHexes.size)

            ConfirmationSigner.ensureBiometricKeyRegisteredWithCoreInternal(core)
            ConfirmationSigner.ensureBiometricKeyRegisteredWithCoreInternal(core)
            assertEquals("Biometric key must register via biometric slot once", 1, bioPubkeyHexes.size)
            assertEquals(ConfirmationSigner.bytesToHex(bioKey), bioPubkeyHexes[0])
            assertEquals("Biometric registration must not overwrite standard slot", 1, stdPubkeys.size)

            // Standard key remains cached after biometric registration
            ConfirmationSigner.ensureRegisteredWithCoreInternal(core)
            assertEquals("Standard slot must still be cached and skipped", 1, stdPubkeys.size)

            // Regenerated biometric key updates only the biometric slot
            bioKey = byteArrayOf(0x55, 0x66, 0x77, 0x88.toByte())
            ConfirmationSigner.ensureBiometricKeyRegisteredWithCoreInternal(core)
            assertEquals(2, bioPubkeyHexes.size)
            assertEquals(ConfirmationSigner.bytesToHex(bioKey), bioPubkeyHexes[1])
            assertEquals(1, stdPubkeys.size)

            assertEquals("deadbeef", ConfirmationSigner.signPayloadHashHex("abc123"))
        } finally {
            ConfirmationSigner.setTestKeyProvider(null)
        }
    }

    @Test
    fun shareReceiverAndNotificationListenerHandleMimeParamsAndInboxStyleLines() {
        assertTrue(ShareReceiverActivity.isPlainTextMimeType("text/plain"))
        assertTrue(ShareReceiverActivity.isPlainTextMimeType("text/plain; charset=utf-8"))
        assertTrue(ShareReceiverActivity.isPlainTextMimeType("TEXT/PLAIN;charset=UTF-8"))
        assertFalse(ShareReceiverActivity.isPlainTextMimeType(null))
        assertFalse(ShareReceiverActivity.isPlainTextMimeType(""))
        assertFalse(ShareReceiverActivity.isPlainTextMimeType("text/plaintext"))
        assertFalse(ShareReceiverActivity.isPlainTextMimeType("image/png"))

        // InboxStyle grouped notification uses EXTRA_TEXT_LINES instead of summary EXTRA_TEXT
        val inboxTexts = ArgonNotificationListenerService.extractNotificationTexts(
            title = "Uzum Bank",
            bigText = null,
            text = "2 новых сообщения",
            textLines = arrayOf(
                "Покупка: 50 000 сум карта *4911, Корзинка",
                "   ",
                null,
                "Оплата: 20 000 сум карта *4911, Яндекс Такси"
            )
        )
        assertEquals(
            listOf(
                "Покупка: 50 000 сум карта *4911, Корзинка",
                "Оплата: 20 000 сум карта *4911, Яндекс Такси"
            ),
            inboxTexts
        )

        // BigTextStyle takes precedence when present
        val bigTexts = ArgonNotificationListenerService.extractNotificationTexts(
            title = "9900",
            bigText = "Списание 100 000 сум карта *1201, Makro",
            text = "Списание...",
            textLines = arrayOf("ignored line")
        )
        assertEquals(listOf("Списание 100 000 сум карта *1201, Makro"), bigTexts)
    }

    @Test
    fun localModelManagerResolvesFilenameFromUrlAndCachesVerifiedHashBySizeAndMtime() {
        val entry = ModelCatalogEntry(
            id = "custom-qwen-gguf",
            kind = "LLM",
            url = "https://huggingface.co/org/repo/resolve/main/Custom-Qwen3-2B-Q4_K_M.gguf?download=true",
            sha256 = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
            sizeBytes = 12L,
            license = "Apache-2.0",
            source = "huggingface.co"
        )
        assertEquals("Custom-Qwen3-2B-Q4_K_M.gguf", LocalModelManager.resolveModelFilename(entry))
        assertEquals(
            LocalModelManager.DEFAULT_MODEL_FILENAME,
            LocalModelManager.resolveModelFilename(entry.copy(url = "https://example.com/.."))
        )

        val tmpFile = File.createTempFile("tinge_model_cache_", ".gguf")
        try {
            tmpFile.writeBytes("123456789012".toByteArray(Charsets.UTF_8))
            tmpFile.setLastModified(1_700_000_000_000L)

            val prefs = InMemorySharedPreferences()
            val models = mutableListOf<ModelRecord>()
            val loadCount = AtomicInteger(0)
            val hashCount = AtomicInteger(0)
            val core = createFakeArgonCore(registeredModels = models, llmLoadCounter = loadCount)

            val res1 = LocalModelManager.loadModelIfPresentWithPrefs(
                modelFile = tmpFile,
                prefs = prefs,
                core = core,
                entry = entry,
                hashCompute = {
                    hashCount.incrementAndGet()
                    entry.sha256
                }
            )
            assertTrue(res1.isSuccess)
            assertEquals("First load must compute SHA-256 once", 1, hashCount.get())
            assertEquals(1, loadCount.get())

            // Second load with identical size, lastModified, and registered ModelRecord skips hashing
            val res2 = LocalModelManager.loadModelIfPresentWithPrefs(
                modelFile = tmpFile,
                prefs = prefs,
                core = core,
                entry = entry,
                hashCompute = {
                    hashCount.incrementAndGet()
                    entry.sha256
                }
            )
            assertTrue(res2.isSuccess)
            assertEquals("Second load with matching size+mtime must skip re-hashing", 1, hashCount.get())
            assertEquals(2, loadCount.get())

            // Changing mtime invalidates cache and forces re-hash
            tmpFile.setLastModified(1_700_000_060_000L)
            val res3 = LocalModelManager.loadModelIfPresentWithPrefs(
                modelFile = tmpFile,
                prefs = prefs,
                core = core,
                entry = entry,
                hashCompute = {
                    hashCount.incrementAndGet()
                    entry.sha256
                }
            )
            assertTrue(res3.isSuccess)
            assertEquals("Modified mtime must trigger re-hash", 2, hashCount.get())
            assertEquals(3, loadCount.get())

            // Clearing registered models (e.g. wipeAllData) invalidates cache even if mtime matches
            models.clear()
            val res4 = LocalModelManager.loadModelIfPresentWithPrefs(
                modelFile = tmpFile,
                prefs = prefs,
                core = core,
                entry = entry,
                hashCompute = {
                    hashCount.incrementAndGet()
                    entry.sha256
                }
            )
            assertTrue(res4.isSuccess)
            assertEquals("Missing SQLite ModelRecord must force re-hash", 3, hashCount.get())
        } finally {
            tmpFile.delete()
        }
    }

    @Test
    fun speakerEmbedderUsesSparseMelRangesAndAudioCaptureAdaptiveVadWorksInQuietAndNoisyRooms() {
        // 1. Sparse mel filter ranges must be strictly smaller than full 256-bin scan
        for (m in 0 until 60) {
            val range = SpeakerEmbedder.melFilterBinRange(m)
            assertTrue(range.first >= 1 && range.last <= 256)
            assertTrue("Mel band $m range $range should be sparse", (range.last - range.first + 1) < 64)
        }

        // Primitive FloatArray embedding matches List<Float> wrapper and L2 norm ~ 1.0
        val pcm = FloatArray(16_000) { i ->
            (0.4 * sin(2.0 * PI * 220.0 * i / 16_000.0)).toFloat()
        }
        val listEmb = SpeakerEmbedder.extractEmbeddingInMemory(pcm)
        val arrEmb = SpeakerEmbedder.extractEmbeddingArrayInMemory(pcm)
        assertEquals(SpeakerEmbedder.EMBEDDING_DIM, arrEmb.size)
        assertEquals(1.0f, SpeakerEmbedder.cosineSimilarity(listEmb, listEmb), 1e-4f)
        assertEquals(1.0f, SpeakerEmbedder.cosineSimilarityArray(arrEmb, arrEmb), 1e-4f)
        for (i in arrEmb.indices) {
            assertEquals(arrEmb[i], listEmb[i], 0.0f)
        }

        // 2. AudioCapture 20ms frames and adaptive VAD
        assertEquals(320, AudioCapture.frameSizeSamples(16_000))

        // Quiet room (50 RMS) + quiet speech (320 RMS) + 1.0s silence auto-stop
        val quietVad = AudioCapture.AdaptiveVadTracker()
        repeat(10) { assertFalse(quietVad.processFrame(50.0)) }
        assertFalse(quietVad.isSpeechDetected())
        // Single transient click must not trigger speech
        assertFalse(quietVad.processFrame(600.0))
        assertFalse(quietVad.processFrame(50.0))
        assertFalse(quietVad.isSpeechDetected())
        // Quiet speech (320 RMS < legacy 350 fixed threshold!) is detected
        assertFalse(quietVad.processFrame(320.0))
        assertFalse(quietVad.processFrame(320.0))
        assertTrue("Quiet speech (320 RMS) must be detected in quiet room", quietVad.isSpeechDetected())
        // Trailing silence stops after 50 * 20ms = 1.0s
        var stopped = false
        for (i in 1..49) {
            assertFalse(quietVad.processFrame(50.0))
        }
        stopped = quietVad.processFrame(50.0)
        assertTrue("VAD must auto-stop after 50 frames (1.0s) of trailing silence", stopped)

        // Noisy room (450 RMS > legacy 350 fixed threshold) -> noise floor adapts above 450,
        // speech at 1400 RMS resets silence, then returning to 450 RMS still auto-stops!
        val noisyVad = AudioCapture.AdaptiveVadTracker()
        repeat(20) { noisyVad.processFrame(450.0) }
        assertTrue(
            "Threshold (${noisyVad.currentThresholdRms()}) must adapt above 450 RMS noise",
            noisyVad.currentThresholdRms() > 450.0
        )
        repeat(5) { assertFalse(noisyVad.processFrame(1400.0)) }
        assertTrue(noisyVad.isSpeechDetected())
        var noisyStopped = false
        for (i in 1..60) {
            if (noisyVad.processFrame(450.0)) {
                noisyStopped = true
                break
            }
        }
        assertTrue("VAD must auto-stop when speech ends in noisy 450 RMS room", noisyStopped)
    }

    @Test
    fun localModelManagerSelectsRamTieredLlmAndResumesDownloadsViaHttpRange() = runBlocking {
        val gib = 1024L * 1024L * 1024L
        val entries = listOf(
            ModelCatalogEntry(
                id = LocalModelManager.PREFERRED_LLM_MODEL_ID,
                kind = "LLM",
                url = "https://example.com/2b.gguf",
                sha256 = "a".repeat(64),
                sizeBytes = 100L,
                license = "Apache-2.0",
                source = "hf"
            ),
            ModelCatalogEntry(
                id = LocalModelManager.COMPACT_LLM_MODEL_ID,
                kind = "LLM",
                url = "https://example.com/0.8b.gguf",
                sha256 = "b".repeat(64),
                sizeBytes = 50L,
                license = "Apache-2.0",
                source = "hf"
            ),
            ModelCatalogEntry(
                id = LocalModelManager.LEGACY_LLM_MODEL_ID,
                kind = "LLM",
                url = "https://example.com/1.7b.gguf",
                sha256 = "c".repeat(64),
                sizeBytes = 80L,
                license = "Apache-2.0",
                source = "hf"
            ),
            ModelCatalogEntry(
                id = "silero-vad",
                kind = "VAD",
                url = "https://example.com/vad.onnx",
                sha256 = "d".repeat(64),
                sizeBytes = 10L,
                license = "MIT",
                source = "gh"
            )
        )

        assertEquals(LocalModelManager.COMPACT_LLM_MODEL_ID, LocalModelManager.selectPreferredLlmId(entries, 4L * gib))
        assertEquals(LocalModelManager.COMPACT_LLM_MODEL_ID, LocalModelManager.selectPreferredLlmId(entries, 6L * gib))
        assertEquals(LocalModelManager.PREFERRED_LLM_MODEL_ID, LocalModelManager.selectPreferredLlmId(entries, 6L * gib + 1L))
        assertEquals(LocalModelManager.PREFERRED_LLM_MODEL_ID, LocalModelManager.selectPreferredLlmId(entries, 8L * gib))
        assertEquals(
            LocalModelManager.LEGACY_LLM_MODEL_ID,
            LocalModelManager.selectPreferredLlmId(
                entries.filter { it.id == LocalModelManager.LEGACY_LLM_MODEL_ID },
                4L * gib
            )
        )
        assertNull(LocalModelManager.selectPreferredLlmId(entries.filter { it.kind == "VAD" }, 8L * gib))

        // HTTP Range resume (206 Partial Content), 200 OK full reset, incomplete EOF preservation, SHA mismatch
        val payload = "HELLO-WORLD-RANGE-RESUME".toByteArray(Charsets.UTF_8)
        val expectedSha = MessageDigest.getInstance("SHA-256")
            .digest(payload)
            .joinToString("") { "%02x".format(it) }

        val tempDir = Files.createTempDirectory("tinge_range_test").toFile()
        val mode = AtomicReference("206")
        val observedRange = AtomicReference<String?>(null)
        val (server, _) = startMiniHttpServer { _, headers ->
            observedRange.set(headers["range"])
            when (mode.get()) {
                "206" -> {
                    val rest = payload.copyOfRange(5, payload.size).toString(Charsets.UTF_8)
                    "HTTP/1.1 206 Partial Content\r\n" +
                        "Content-Range: bytes 5-${payload.size - 1}/${payload.size}\r\n" +
                        "Content-Length: ${rest.length}\r\n" +
                        "Connection: close\r\n\r\n$rest"
                }
                "200" -> {
                    val full = payload.toString(Charsets.UTF_8)
                    "HTTP/1.1 200 OK\r\n" +
                        "Content-Length: ${full.length}\r\n" +
                        "Connection: close\r\n\r\n$full"
                }
                "TRUNCATED" -> {
                    "HTTP/1.1 206 Partial Content\r\n" +
                        "Content-Range: bytes 5-7/${payload.size}\r\n" +
                        "Content-Length: 3\r\n" +
                        "Connection: close\r\n\r\n-WO"
                }
                else -> {
                    val corrupt = "X".repeat(payload.size)
                    "HTTP/1.1 200 OK\r\n" +
                        "Content-Length: ${corrupt.length}\r\n" +
                        "Connection: close\r\n\r\n$corrupt"
                }
            }
        }
        try {
            val networkEvents = AtomicInteger(0)
            val registeredModels = mutableListOf<ModelRecord>()
            val core = Proxy.newProxyInstance(
                ArgonCoreInterface::class.java.classLoader,
                arrayOf(ArgonCoreInterface::class.java)
            ) { _, method, args ->
                when (method.name) {
                    "logNetworkEvent" -> {
                        networkEvents.incrementAndGet()
                        Unit
                    }
                    "registerModel" -> {
                        val rec = ModelRecord(
                            id = args[1] as String,
                            kind = args[0] as ModelKind,
                            path = args[2] as String,
                            sha256 = args[3] as String,
                            sizeBytes = args[4] as Long,
                            license = args[5] as String,
                            registeredAt = args[6] as Long
                        )
                        registeredModels.add(rec)
                        rec
                    }
                    else -> throw UnsupportedOperationException("Unexpected call: ${method.name}")
                }
            } as ArgonCoreInterface

            val entry = ModelCatalogEntry(
                id = "test-range-llm",
                kind = "LLM",
                url = "http://127.0.0.1:${server.localPort}/test-range.gguf",
                sha256 = expectedSha,
                sizeBytes = payload.size.toLong(),
                license = "Apache-2.0",
                source = "127.0.0.1",
                filename = "test-range.gguf"
            )

            // Case 1: 206 Partial Content appends remainder to .part and verifies full SHA-256
            val dir1 = File(tempDir, "case206").apply { mkdirs() }
            File(dir1, "test-range.gguf.part").writeBytes(payload.copyOfRange(0, 5))
            val res206 = LocalModelManager.downloadAndVerifyToDir(dir1, InMemorySharedPreferences(), core, entry) {}
            assertTrue("206 Range resume must succeed: ${res206.exceptionOrNull()}", res206.isSuccess)
            assertEquals("bytes=5-", observedRange.get())
            assertTrue(File(dir1, "test-range.gguf").readBytes().contentEquals(payload))
            assertFalse(File(dir1, "test-range.gguf.part").exists())
            assertEquals(1, networkEvents.get())

            // Case 2: 200 OK ignores stale .part and overwrites cleanly from offset 0
            mode.set("200")
            val dir2 = File(tempDir, "case200").apply { mkdirs() }
            File(dir2, "test-range.gguf.part").writeBytes("STALE".toByteArray(Charsets.UTF_8))
            val res200 = LocalModelManager.downloadAndVerifyToDir(dir2, InMemorySharedPreferences(), core, entry) {}
            assertTrue("200 OK full reset must succeed: ${res200.exceptionOrNull()}", res200.isSuccess)
            assertTrue(File(dir2, "test-range.gguf").readBytes().contentEquals(payload))

            // Case 3: Incomplete EOF preserves .part for subsequent resume
            mode.set("TRUNCATED")
            val dir3 = File(tempDir, "caseTruncated").apply { mkdirs() }
            File(dir3, "test-range.gguf.part").writeBytes(payload.copyOfRange(0, 5))
            val resTrunc = LocalModelManager.downloadAndVerifyToDir(dir3, InMemorySharedPreferences(), core, entry) {}
            assertTrue("Truncated stream must fail", resTrunc.isFailure)
            assertEquals(8L, File(dir3, "test-range.gguf.part").length())
            assertFalse(File(dir3, "test-range.gguf").exists())

            // Case 4: Full-size SHA-256 mismatch deletes .part and fails
            mode.set("BAD_SHA")
            val dir4 = File(tempDir, "caseBadSha").apply { mkdirs() }
            val resBad = LocalModelManager.downloadAndVerifyToDir(dir4, InMemorySharedPreferences(), core, entry) {}
            assertTrue("SHA mismatch must fail", resBad.isFailure)
            assertFalse(File(dir4, "test-range.gguf.part").exists())
            assertFalse(File(dir4, "test-range.gguf").exists())
        } finally {
            server.close()
            tempDir.deleteRecursively()
        }
    }

    @Test
    fun engineHolderSeparatesCoreOnlyColdStartFromFullDemoSeedingAndNotificationsAvoidLlmLoad() {
        val openCalls = AtomicInteger(0)
        val keyRegCalls = AtomicInteger(0)
        val cards = mutableListOf<Card>()
        val contacts = mutableListOf<ContactRecord>()
        val incomingCalls = AtomicInteger(0)

        val fakeCore = Proxy.newProxyInstance(
            ArgonCoreInterface::class.java.classLoader,
            arrayOf(ArgonCoreInterface::class.java)
        ) { _, method, args ->
            when (method.name) {
                "listUserCards" -> cards.toList()
                "addUserCard" -> {
                    val pan = args[0] as String
                    val card = Card(
                        id = "card_${cards.size + 1}",
                        panMasked = pan,
                        cardLast4 = pan.takeLast(4),
                        network = CardNetwork.VISA,
                        issuerName = "Test",
                        balanceTiyin = args[1] as Long,
                        isDefault = args[2] as Boolean
                    )
                    cards.add(card)
                    card
                }
                "addContactWithAliases" -> {
                    @Suppress("UNCHECKED_CAST")
                    val rec = ContactRecord(
                        id = "c_${contacts.size + 1}",
                        displayName = args[0] as String,
                        cardPanMasked = args[1] as String,
                        cardToken = args[2] as String,
                        network = CardNetwork.UZCARD,
                        aliasesRu = args[3] as List<String>
                    )
                    contacts.add(rec)
                    rec
                }
                "recordIncomingTransfer" -> {
                    incomingCalls.incrementAndGet()
                    TransactionReceipt(
                        transactionId = "tx_${incomingCalls.get()}",
                        pendingTxId = "ptx_${incomingCalls.get()}",
                        amountTiyin = args[2] as Long,
                        newBalanceTiyin = 0L,
                        executedAt = args[3] as Long
                    )
                }
                else -> throw UnsupportedOperationException("Unexpected call: ${method.name}")
            }
        } as ArgonCoreInterface

        val coordinator = CoreBootstrapCoordinator<ArgonCoreInterface>()
        val coreOnly = coordinator.getCoreOnly {
            openCalls.incrementAndGet()
            fakeCore
        }
        assertEquals(1, openCalls.get())
        assertTrue(coordinator.isInitialized())
        assertFalse(coordinator.isFullInitialized())
        assertEquals("getCoreOnly must not seed demo cards", 0, cards.size)
        assertEquals("getCoreOnly must not seed demo contacts", 0, contacts.size)

        // Subsequent UI full bootstrap reuses the already-opened core and runs seeding once
        val full1 = coordinator.getFull(
            openCore = {
                openCalls.incrementAndGet()
                fakeCore
            },
            onFullBootstrap = { core ->
                keyRegCalls.incrementAndGet()
                EngineHolder.seedFigmaDemoDataIfEmpty(core)
            }
        )
        assertTrue(coreOnly === full1)
        assertEquals("getFull after getCoreOnly must reuse existing core instance", 1, openCalls.get())
        assertEquals(1, keyRegCalls.get())
        assertTrue(coordinator.isFullInitialized())
        assertEquals(5, cards.size)
        assertEquals(5, contacts.size)
        assertEquals(3, incomingCalls.get())

        // Repeat getFull is idempotent
        val full2 = coordinator.getFull(
            openCore = {
                openCalls.incrementAndGet()
                fakeCore
            },
            onFullBootstrap = {
                keyRegCalls.incrementAndGet()
            }
        )
        assertTrue(full1 === full2)
        assertEquals(1, openCalls.get())
        assertEquals(1, keyRegCalls.get())

        // Invariant I-06: notifications/ must use getCoreOnly and must never reference llm_load / llmLoad
        val mainDir = listOf(
            File("src/main"),
            File("app/src/main"),
            File("android/app/src/main")
        ).firstOrNull { File(it, "AndroidManifest.xml").isFile }
            ?: throw AssertionError("Could not locate src/main")
        val notifDir = File(mainDir, "java/uz/tingeai/argon/notifications")
        val listenerSrc = File(notifDir, "ArgonNotificationListenerService.kt").readText(Charsets.UTF_8)
        assertTrue(
            "ArgonNotificationListenerService must call EngineHolder.getCoreOnly",
            listenerSrc.contains("EngineHolder.getCoreOnly(")
        )
        assertFalse(
            "ArgonNotificationListenerService must not call full EngineHolder.get(",
            listenerSrc.contains("EngineHolder.get(")
        )
        notifDir.walkTopDown().filter { it.isFile && it.extension == "kt" }.forEach { f ->
            val txt = f.readText(Charsets.UTF_8)
            assertFalse("${f.name} violates I-06 (llm_load)", txt.contains("llm_load"))
            assertFalse("${f.name} violates I-06 (llmLoad)", txt.contains("llmLoad"))
        }
    }
}
