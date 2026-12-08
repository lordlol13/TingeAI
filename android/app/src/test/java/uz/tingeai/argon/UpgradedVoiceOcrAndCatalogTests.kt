package uz.tingeai.argon

import com.google.zxing.BarcodeFormat
import com.google.zxing.EncodeHintType
import com.google.zxing.qrcode.QRCodeWriter
import org.apache.commons.compress.archivers.tar.TarArchiveEntry
import org.apache.commons.compress.archivers.tar.TarArchiveOutputStream
import org.apache.commons.compress.archivers.tar.TarConstants
import org.apache.commons.compress.compressors.bzip2.BZip2CompressorOutputStream
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import uniffi.argon_core.ArgonCoreInterface
import uniffi.argon_core.CommandProposal
import uniffi.argon_core.ModelKind
import uniffi.argon_core.ParseTier
import uniffi.argon_core.PendingTransaction
import uz.tingeai.argon.llm.LocalModelManager
import uz.tingeai.argon.vision.BillOcrEngine
import uz.tingeai.argon.vision.OcrBox
import uz.tingeai.argon.vision.OcrLineResult
import uz.tingeai.argon.vision.PpOcrV5CyrillicDict
import uz.tingeai.argon.voice.AudioCapture
import uz.tingeai.argon.voice.OfflineSpeechRecognizer
import uz.tingeai.argon.voice.SpeakerEmbedder
import uz.tingeai.argon.voice.SttModelArchitecture
import uz.tingeai.argon.voice.SttRecognitionResult
import java.io.File
import java.io.FileOutputStream
import java.lang.reflect.Proxy
import java.nio.file.Files
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.sin
import kotlin.math.sqrt

class UpgradedVoiceOcrAndCatalogTests {

    private fun locateRepoRoot(): File {
        val candidates = listOf(
            File("."),
            File(".."),
            File("../..")
        )
        return candidates.firstOrNull {
            File(it, "config/models.json").isFile &&
                File(it, "android/app/src/main/assets/config/models.json").isFile
        } ?: throw AssertionError("Cannot locate repo root from ${File(".").absolutePath}")
    }

    private fun createFakeCoreCapturingAnalysis(
        capturedCalls: MutableList<Triple<String, String, String>>
    ): ArgonCoreInterface {
        return Proxy.newProxyInstance(
            ArgonCoreInterface::class.java.classLoader,
            arrayOf(ArgonCoreInterface::class.java)
        ) { _, method, args ->
            when (method.name) {
                "analyzeMessageWithLlmRu" -> {
                    val channel = args[1] as String
                    val senderLabel = args[2] as String
                    val messageText = args[3] as String
                    capturedCalls.add(Triple(channel, senderLabel, messageText))
                    CommandProposal.PaymentProposed(
                        pendingTx = PendingTransaction(
                            id = "ptx_test_1",
                            sourceOrigin = "CHAT_SUGGESTION",
                            sourceCardId = args[0] as String,
                            recipientContactId = null,
                            recipientDisplay = senderLabel,
                            recipientToken = "bill_tok",
                            amountTiyin = 8_500_000L,
                            currency = "UZS",
                            requiresBiometric = true,
                            payloadHash = "hash123",
                            status = "AWAITING_CONFIRMATION",
                            createdAt = 1_735_000_000L,
                            expiresAt = 1_735_000_300L
                        ),
                        summaryRu = "Оплатить $senderLabel 85 000 сум",
                        tier = ParseTier.Tier0
                    )
                }
                else -> throw UnsupportedOperationException("Unexpected call: ${method.name}")
            }
        } as ArgonCoreInterface
    }

    @Test
    fun modelsJsonCatalogIsSyncedVerifiedAndDistinctFilenamesResolveCleanly() {
        val root = locateRepoRoot()
        val rootModels = File(root, "config/models.json")
        val assetModels = File(root, "android/app/src/main/assets/config/models.json")

        val rootBytes = rootModels.readBytes()
        val assetBytes = assetModels.readBytes()
        assertTrue(
            "config/models.json and android/app/src/main/assets/config/models.json must be byte-for-byte in sync",
            rootBytes.contentEquals(assetBytes)
        )

        val entries = LocalModelManager.parseCatalogEntries(rootBytes.toString(Charsets.UTF_8))
        val byId = entries.associateBy { it.id }

        val requiredIds = listOf(
            "qwen3.5-2b-q4_k_m",
            "qwen3.5-0.8b-q4_k_m",
            "qwen3-1.7b-q4_k_m",
            "silero-vad",
            "gigaam-v3-russian-ctc-int8",
            "sense-voice-small-int8",
            "wespeaker-en-voxceleb-campplus-lm",
            "3dspeaker-campplus-zh-en-16k",
            "pp-ocrv5-mobile-det",
            "pp-ocrv5-cyrillic-mobile-rec"
        )
        for (id in requiredIds) {
            val e = byId[id]
            assertNotNull("Missing required catalog entry $id", e)
            assertTrue("$id URL must be HTTPS", e!!.url.startsWith("https://"))
            assertEquals("$id SHA-256 must be 64 hex chars", 64, e.sha256.length)
            assertTrue("$id SHA-256 must be lowercase hex", e.sha256.all { it in '0'..'9' || it in 'a'..'f' })
            assertTrue("$id sizeBytes must be positive", e.sizeBytes > 0L)
            assertTrue("$id license must be MIT or Apache-2.0", e.license in setOf("MIT", "Apache-2.0"))
        }

        // Primary LLM must resolve to Qwen3.5-2B-Q4_K_M while preserving Qwen3-1.7B compatibility
        val preferredLlm = LocalModelManager.parseLlmCatalogEntry(rootBytes.toString(Charsets.UTF_8))
        assertEquals("qwen3.5-2b-q4_k_m", preferredLlm?.id)

        // OCR det and rec share upstream basename "inference.onnx", so catalog filename must disambiguate them
        assertEquals("PP-OCRv5_mobile_det.onnx", LocalModelManager.resolveModelFilename(byId["pp-ocrv5-mobile-det"]))
        assertEquals("cyrillic_PP-OCRv5_mobile_rec.onnx", LocalModelManager.resolveModelFilename(byId["pp-ocrv5-cyrillic-mobile-rec"]))
        assertEquals("wespeaker_en_voxceleb_CAM++_LM.onnx", LocalModelManager.resolveModelFilename(byId["wespeaker-en-voxceleb-campplus-lm"]))

        assertEquals(ModelKind.LLM, LocalModelManager.mapCatalogKindToModelKind("LLM"))
        assertEquals(ModelKind.VAD, LocalModelManager.mapCatalogKindToModelKind("VAD"))
        assertEquals(ModelKind.STT, LocalModelManager.mapCatalogKindToModelKind("STT"))
        assertEquals(ModelKind.SPEAKER_EMBEDDING, LocalModelManager.mapCatalogKindToModelKind("SPEAKER_EMBEDDING"))
        assertNull(LocalModelManager.mapCatalogKindToModelKind("OCR_DET"))
        assertNull(LocalModelManager.mapCatalogKindToModelKind("OCR_REC"))
    }

    @Test
    fun tarBz2ArchiveExtractorUnpacksSafelyAndRejectsPathTraversal() {
        val tempDir = Files.createTempDirectory("tinge_tar_test").toFile()
        try {
            val okArchive = File(tempDir, "good.tar.bz2")
            BZip2CompressorOutputStream(FileOutputStream(okArchive)).use { bzOut ->
                TarArchiveOutputStream(bzOut).use { tarOut ->
                    val payload = "tokens".toByteArray(Charsets.UTF_8)
                    val entry = TarArchiveEntry("model-dir/tokens.txt").apply { size = payload.size.toLong() }
                    tarOut.putArchiveEntry(entry)
                    tarOut.write(payload)
                    tarOut.closeArchiveEntry()
                }
            }

            val outDir = File(tempDir, "extracted")
            assertTrue(LocalModelManager.extractTarBz2ArchiveSafely(okArchive, outDir))
            assertTrue(File(outDir, "tokens.txt").isFile)
            assertEquals("tokens", File(outDir, "tokens.txt").readText(Charsets.UTF_8))

            val badArchive = File(tempDir, "evil.tar.bz2")
            BZip2CompressorOutputStream(FileOutputStream(badArchive)).use { bzOut ->
                TarArchiveOutputStream(bzOut).use { tarOut ->
                    val payload = "pwn".toByteArray(Charsets.UTF_8)
                    val entry = TarArchiveEntry("top/../../evil.txt").apply { size = payload.size.toLong() }
                    tarOut.putArchiveEntry(entry)
                    tarOut.write(payload)
                    tarOut.closeArchiveEntry()
                }
            }
            try {
                LocalModelManager.extractTarBz2ArchiveSafely(badArchive, File(tempDir, "evil_out"))
                fail("Path traversal archive must throw SecurityException")
            } catch (_: SecurityException) {
                // expected
            }

            val symlinkArchive = File(tempDir, "symlink.tar.bz2")
            BZip2CompressorOutputStream(FileOutputStream(symlinkArchive)).use { bzOut ->
                TarArchiveOutputStream(bzOut).use { tarOut ->
                    val entry = TarArchiveEntry("model-dir/tokens.txt", TarConstants.LF_SYMLINK).apply {
                        linkName = "/etc/passwd"
                    }
                    tarOut.putArchiveEntry(entry)
                    tarOut.closeArchiveEntry()
                }
            }
            val symlinkOut = File(tempDir, "symlink_out")
            try {
                LocalModelManager.extractTarBz2ArchiveSafely(symlinkArchive, symlinkOut)
                fail("Symbolic link archive entry must throw SecurityException")
            } catch (_: SecurityException) {
                // expected
            }
            assertFalse("Rejected symlink extraction must not leave target directory", symlinkOut.exists())

            val hardlinkArchive = File(tempDir, "hardlink.tar.bz2")
            BZip2CompressorOutputStream(FileOutputStream(hardlinkArchive)).use { bzOut ->
                TarArchiveOutputStream(bzOut).use { tarOut ->
                    val entry = TarArchiveEntry("model-dir/hard.txt", TarConstants.LF_LINK).apply {
                        linkName = "model-dir/tokens.txt"
                    }
                    tarOut.putArchiveEntry(entry)
                    tarOut.closeArchiveEntry()
                }
            }
            try {
                LocalModelManager.extractTarBz2ArchiveSafely(hardlinkArchive, File(tempDir, "hardlink_out"))
                fail("Hard link archive entry must throw SecurityException")
            } catch (_: SecurityException) {
                // expected
            }
        } finally {
            tempDir.deleteRecursively()
        }
    }

    @Test
    fun voiceEnginesFallbackGracefullyInJvmAndSupportNeuralBackends() {
        // 1. AudioCapture VAD fallback when no file or no native JNI
        val tmpVad = File.createTempFile("silero_vad_stub", ".onnx")
        try {
            tmpVad.writeBytes(byteArrayOf(1, 2, 3, 4))
            val capture = AudioCapture(sampleRateHz = 16_000, maxDurationSeconds = 5, sileroVadModelPath = tmpVad.absolutePath)
            val vad = capture.createVadEngine()
            assertFalse("JVM unit tests without Android JNI must fall back to AdaptiveVadTracker", vad.isNeuralSileroVad())
            val loudFrame = ShortArray(320) { 3000 }
            vad.processShortFrame(loudFrame, 0, loudFrame.size)
            vad.processShortFrame(loudFrame, 0, loudFrame.size)
            assertTrue(vad.isSpeechDetected())
            vad.close()
        } finally {
            tmpVad.delete()
        }

        // 2. SpeakerEmbedder neural backend + L2 normalization + fallback
        val chirp = FloatArray(8_000) { i -> (0.35 * sin(2.0 * PI * 240.0 * i / 16_000.0)).toFloat() }
        try {
            val heuristicRes = SpeakerEmbedder.extractEmbeddingWithMetadata(chirp)
            assertFalse(heuristicRes.isNeuralOnnx)
            assertEquals(SpeakerEmbedder.DEFAULT_MODEL_ID, heuristicRes.modelId)
            assertEquals(256, heuristicRes.embedding.size)

            SpeakerEmbedder.setNeuralBackendForTest(object : SpeakerEmbedder.NeuralSpeakerBackend {
                override val modelId: String = "wespeaker-en-voxceleb-campplus-lm"
                override val embeddingDim: Int = 512
                override fun computeEmbedding(pcmFloatMono16k: FloatArray, sampleRateHz: Int): FloatArray {
                    return FloatArray(512) { idx -> if (idx % 2 == 0) 3.0f else 4.0f }
                }
                override fun release() = Unit
            })
            assertTrue(SpeakerEmbedder.isNeuralOnnxReady())
            assertEquals("wespeaker-en-voxceleb-campplus-lm", SpeakerEmbedder.activeModelId())

            val neuralRes = SpeakerEmbedder.extractEmbeddingWithMetadata(chirp)
            assertTrue(neuralRes.isNeuralOnnx)
            assertEquals("wespeaker-en-voxceleb-campplus-lm", neuralRes.modelId)
            assertEquals(512, neuralRes.embedding.size)
            val norm = sqrt(neuralRes.embedding.sumOf { it.toDouble() * it.toDouble() })
            assertTrue("Neural embedding must be L2-normalized, norm=$norm", abs(norm - 1.0) < 1e-4)

            // Silent buffer must NOT pass through neural backend as valid embedding
            val silentRes = SpeakerEmbedder.extractEmbeddingWithMetadata(FloatArray(8_000))
            assertFalse(silentRes.isNeuralOnnx)
        } finally {
            SpeakerEmbedder.setNeuralBackendForTest(null)
        }

        // 3. OfflineSpeechRecognizer architecture detection and backend transcription
        val tempSttDir = Files.createTempDirectory("tinge_stt_test").toFile()
        try {
            File(tempSttDir, "tokens.txt").writeText("а 1\n")
            File(tempSttDir, "model.int8.onnx").writeBytes(byteArrayOf(1))
            assertEquals(
                SttModelArchitecture.GIGAAM_NEMO_CTC,
                OfflineSpeechRecognizer.detectArchitecture("gigaam-v3-russian-ctc-int8", tempSttDir)
            )
            assertEquals(
                SttModelArchitecture.SENSE_VOICE,
                OfflineSpeechRecognizer.detectArchitecture("sense-voice-small-int8", tempSttDir)
            )

            assertTrue(OfflineSpeechRecognizer.transcribeInMemory(chirp) is SttRecognitionResult.Unavailable)

            OfflineSpeechRecognizer.setBackendForTest(object : OfflineSpeechRecognizer.SttBackend {
                override val modelId: String = "gigaam-v3-russian-ctc-int8"
                override fun transcribe(pcmFloatMono16k: FloatArray, sampleRateHz: Int): String {
                    return "Узум, скинь папе 50 тысяч сум"
                }
                override fun release() = Unit
            })
            val sttRes = OfflineSpeechRecognizer.transcribeInMemory(chirp)
            assertTrue(sttRes is SttRecognitionResult.Success)
            val ok = sttRes as SttRecognitionResult.Success
            assertEquals("Узум, скинь папе 50 тысяч сум", ok.text)
            assertEquals("gigaam-v3-russian-ctc-int8", ok.modelId)
            assertTrue(ok.isNeuralOnnx)
        } finally {
            OfflineSpeechRecognizer.setBackendForTest(null)
            tempSttDir.deleteRecursively()
        }
    }

    @Test
    fun billOcrEngineDecodesRealSoliqQrCtcLogitsDbNetBoxesAndFeedsArgonCore() {
        // 1. Dictionary covers Russian & Uzbek Cyrillic
        assertEquals(850, PpOcrV5CyrillicDict.CHARACTERS.size)
        for (ch in listOf("А", "я", "Ё", "ё", "Ў", "ў", "Қ", "қ", "Ғ", "ғ", "Ҳ", "ҳ")) {
            assertTrue("Missing Cyrillic char $ch", PpOcrV5CyrillicDict.CHARACTERS.contains(ch))
        }

        // 2. Soliq.uz QR URL exact BigDecimal tiyin parsing
        val qrUrl = "https://ofd.soliq.uz/check?t=LG123456&s=85000.50&i=771&f=99887766"
        val parsedQr = BillOcrEngine.parseSoliqQrUrl(qrUrl)
        assertNotNull(parsedQr)
        assertEquals(8_500_050L, parsedQr!!.totalAmountTiyin)
        assertEquals("771", parsedQr.fiscalReceiptId)
        assertEquals("99887766", parsedQr.fiscalSign)
        assertNull(BillOcrEngine.parseSoliqQrUrl("https://ofd.soliq.uz/check?s=0"))

        // 3. Real ZXing QR encoding -> ARGB pixel array -> BillOcrEngine.scanBillPixels -> ArgonCoreInterface
        val size = 160
        val matrix = QRCodeWriter().encode(
            qrUrl,
            BarcodeFormat.QR_CODE,
            size,
            size,
            mapOf(EncodeHintType.MARGIN to 2)
        )
        val qrPixels = IntArray(size * size) { idx ->
            val x = idx % size
            val y = idx / size
            if (matrix.get(x, y)) 0xFF000000.toInt() else 0xFFFFFFFF.toInt()
        }

        val capturedCoreCalls = mutableListOf<Triple<String, String, String>>()
        val fakeCore = createFakeCoreCapturingAnalysis(capturedCoreCalls)
        val qrOutcome = BillOcrEngine.scanBillPixels(
            context = null,
            core = fakeCore,
            sourceCardId = "card_uzum_1",
            argbPixels = qrPixels,
            width = size,
            height = size,
            nowTs = 1_735_000_000L
        )
        assertEquals("SOLIQ_QR", qrOutcome.sourceKind)
        assertEquals(8_500_050L, qrOutcome.amountTiyin)
        assertNotNull(qrOutcome.proposal)
        assertEquals(1, capturedCoreCalls.size)
        assertEquals("SOLIQ_QR", capturedCoreCalls[0].first)
        assertTrue(capturedCoreCalls[0].third.contains("85000.50"))

        // 4. Detection preprocessing & DBNet box extraction
        val detTensor = BillOcrEngine.preprocessDetectionImage(qrPixels, size, size)
        assertEquals(0, detTensor.width % 32)
        assertEquals(0, detTensor.height % 32)
        assertEquals(3 * detTensor.width * detTensor.height, detTensor.chw.size)

        val mapW = 64
        val mapH = 64
        val probMap = FloatArray(mapW * mapH)
        for (y in 10..15) for (x in 8..30) probMap[y * mapW + x] = 0.9f
        for (y in 40..46) for (x in 12..45) probMap[y * mapW + x] = 0.85f
        val boxes = BillOcrEngine.extractTextBoxesFromProbMap(probMap, mapW, mapH, 320, 320)
        assertEquals(2, boxes.size)
        assertTrue(boxes[0].top < boxes[1].top)

        // 5. CTC decoding with blanks (0), repeated characters, Cyrillic + digits + space (851)
        val vocabSize = 852
        fun idxOf(token: String): Int = PpOcrV5CyrillicDict.CHARACTERS.indexOf(token) + 1
        val seqIndices = listOf(
            idxOf("С"), idxOf("С"), 0, idxOf("ч"), idxOf("ё"), idxOf("т"),
            851, // space
            idxOf("8"), idxOf("5"), 851, idxOf("0"), 0, idxOf("0"), 0, idxOf("0")
        )
        val logits = Array(seqIndices.size) { t ->
            FloatArray(vocabSize) { -5.0f }.also { row ->
                row[seqIndices[t]] = 6.0f
            }
        }
        val (decoded, conf) = BillOcrEngine.decodeCtcLogits(logits)
        assertEquals("Счёт 85 000", decoded)
        assertTrue(conf > 0.9f)

        // 6. OCR backend -> PAN masking -> ArgonCoreInterface submission
        try {
            BillOcrEngine.setBackendForTest(object : BillOcrEngine.OcrRuntimeBackend {
                override fun detectTextBoxes(argbPixels: IntArray, width: Int, height: Int): List<OcrBox> {
                    return listOf(OcrBox(0, 0, width, height / 2), OcrBox(0, height / 2, width, height))
                }
                override fun recognizeTextLine(argbPixels: IntArray, width: Int, height: Int, box: OcrBox): OcrLineResult {
                    return if (box.top == 0) {
                        OcrLineResult("Квитанция: Худудгаз карта 8600 4912 3456 7890", 0.95f, box)
                    } else {
                        OcrLineResult("Итого к оплате: 85 000 сум", 0.94f, box)
                    }
                }
                override fun release() = Unit
            })
            val blankImage = IntArray(100 * 60) { 0xFFFFFFFF.toInt() }
            val ocrOutcome = BillOcrEngine.scanBillPixels(
                context = null,
                core = fakeCore,
                sourceCardId = "card_uzum_1",
                argbPixels = blankImage,
                width = 100,
                height = 60,
                nowTs = 1_735_000_010L
            )
            assertEquals("OCR_IMAGE", ocrOutcome.sourceKind)
            assertEquals(8_500_000L, ocrOutcome.amountTiyin)
            assertEquals("Худудгаз", ocrOutcome.merchant)
            assertFalse("PAN middle digits must be masked", ocrOutcome.maskedText.contains("4912 3456"))
            assertTrue(ocrOutcome.maskedText.contains("8600 **** **** 7890"))
            assertEquals(2, capturedCoreCalls.size)
            assertEquals("RECEIPT_OCR", capturedCoreCalls[1].first)
            assertFalse(capturedCoreCalls[1].third.contains("4912 3456"))
        } finally {
            BillOcrEngine.setBackendForTest(null)
        }
    }

    @Test
    fun billOcrEngineMasksCyrillicAdjacentPansWhilePreserving20DigitAccountsAndBoundsThreads() {
        assertEquals(
            "карта8600 **** **** 7890сум",
            BillOcrEngine.maskSensitiveReceiptNumbers("карта8600491234567890сум")
        )
        assertEquals(
            "оплата карта 4242 **** **** 4242 за газ",
            BillOcrEngine.maskSensitiveReceiptNumbers("оплата карта 4242-4912-3456-4242 за газ")
        )
        assertEquals(
            "счёт4187 **** **** 0123итого",
            BillOcrEngine.maskSensitiveReceiptNumbers("счёт4187800012345670123итого")
        )
        // 20-digit bank settlement accounts (р/с) must NOT be masked
        val unspacedAccount = "Р/С 20208000900123456789 сумма 100 000"
        assertEquals(unspacedAccount, BillOcrEngine.maskSensitiveReceiptNumbers(unspacedAccount))

        val spacedAccount = "Счёт 2020 8000 9001 2345 6789 банк"
        assertEquals(spacedAccount, BillOcrEngine.maskSensitiveReceiptNumbers(spacedAccount))

        assertEquals(2, BillOcrEngine.resolveOcrIntraOpThreads(2))
        assertEquals(2, BillOcrEngine.resolveOcrIntraOpThreads(4))
        assertEquals(3, BillOcrEngine.resolveOcrIntraOpThreads(6))
        assertEquals(4, BillOcrEngine.resolveOcrIntraOpThreads(8))
        assertEquals(4, BillOcrEngine.resolveOcrIntraOpThreads(16))
    }
}
