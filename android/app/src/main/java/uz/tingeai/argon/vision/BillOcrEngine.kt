package uz.tingeai.argon.vision

import ai.onnxruntime.OnnxTensor
import ai.onnxruntime.OrtEnvironment
import ai.onnxruntime.OrtSession
import android.content.Context
import android.graphics.Bitmap
import androidx.annotation.VisibleForTesting
import com.google.mlkit.vision.barcode.BarcodeScannerOptions
import com.google.mlkit.vision.barcode.BarcodeScanning
import com.google.mlkit.vision.barcode.common.Barcode
import com.google.mlkit.vision.common.InputImage
import com.google.zxing.BarcodeFormat
import com.google.zxing.BinaryBitmap
import com.google.zxing.DecodeHintType
import com.google.zxing.MultiFormatReader
import com.google.zxing.PlanarYUVLuminanceSource
import com.google.zxing.RGBLuminanceSource
import com.google.zxing.common.HybridBinarizer
import kotlinx.coroutines.suspendCancellableCoroutine
import uniffi.argon_core.ArgonCoreInterface
import uniffi.argon_core.CommandProposal
import uz.tingeai.argon.ManagedBackendSlot
import uz.tingeai.argon.llm.LocalModelManager
import java.io.File
import java.math.BigDecimal
import java.math.RoundingMode
import java.nio.FloatBuffer
import kotlin.coroutines.resume
import kotlin.math.exp
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

data class SoliqQrPayload(
    val fiscalDriveId: String,
    val fiscalReceiptId: String,
    val fiscalSign: String,
    val timestampRaw: String,
    val totalAmountTiyin: Long,
    val rawUrl: String
)

data class OcrBox(
    val left: Int,
    val top: Int,
    val right: Int,
    val bottom: Int
) {
    val width: Int get() = (right - left).coerceAtLeast(0)
    val height: Int get() = (bottom - top).coerceAtLeast(0)
}

data class OcrLineResult(
    val text: String,
    val confidence: Float,
    val box: OcrBox
)

data class BillScanOutcome(
    val sourceKind: String,
    val rawExtractedText: String,
    val maskedText: String,
    val soliqQr: SoliqQrPayload?,
    val ocrLines: List<OcrLineResult>,
    val amountTiyin: Long?,
    val merchant: String?,
    val proposal: CommandProposal?
)

data class ParsedPaymentQr(
    val qrType: String,
    val rawQr: String,
    val merchant: String?,
    val amountTiyin: Long?,
    val cardPan: String?,
    val providerHint: String?,
    val soliq: SoliqQrPayload?,
)

internal data class PreparedImageTensor(
    val chw: FloatArray,
    val width: Int,
    val height: Int
)

/**
 * Независимый от UI движок локального распознавания фискальных чеков и счетов:
 * 1. Декодирование фискальных QR-кодов Soliq.uz (`ML Kit Barcode Scanning` + pure-JVM `ZXing` фолбэк).
 * 2. Распознавание кириллического текста чеков (`PP-OCRv5 Mobile Det + Cyrillic Rec` через `ONNX Runtime`).
 * 3. Маскирование номеров карт и передача очищенных данных в `ArgonCoreInterface` (Tier 0 / Tier 1).
 */
object BillOcrEngine {
    const val MODEL_DET_ID: String = "pp-ocrv5-mobile-det"
    const val MODEL_REC_ID: String = "pp-ocrv5-cyrillic-mobile-rec"

    private const val DET_RESIZE_LONG: Int = 960
    private const val DET_THRESH: Float = 0.30f
    private const val REC_HEIGHT: Int = 48
    private const val REC_MAX_WIDTH: Int = 320
    private val DET_MEAN = floatArrayOf(0.485f, 0.456f, 0.406f)
    private val DET_STD = floatArrayOf(0.229f, 0.224f, 0.225f)
    private val PAN_REGEX = Regex("""\d(?:[ -]*\d){12,}""")
    private val AMOUNT_REGEX = Regex(
        """(?iu)(?:итого|к\s*оплате|сумма|всего|сч[её]т[^:\n]{0,20}:?|total)?\s*(\d{1,3}(?:[ \u00A0]\d{3})+|\d{4,9})(?:[.,](\d{1,2}))?\s*(?:сум|uzs|сўм|so'm)?"""
    )
    private val MERCHANT_REGEX = Regex(
        """(?iu)(?:квитанция|поставщик|услуга|сч[её]т\s+за)\s*:?\s*([а-яёўқғҳa-z0-9 «»"'-]{2,40})"""
    )

    internal interface OcrRuntimeBackend {
        fun detectTextBoxes(argbPixels: IntArray, width: Int, height: Int): List<OcrBox>
        fun recognizeTextLine(argbPixels: IntArray, width: Int, height: Int, box: OcrBox): OcrLineResult?
        fun release()
    }

    private class OnnxRuntimeOcrBackend(
        detModelPath: String,
        recModelPath: String
    ) : OcrRuntimeBackend {
        private val env: OrtEnvironment = OrtEnvironment.getEnvironment()
        private val intraThreads: Int = resolveOcrIntraOpThreads()
        private val detSession: OrtSession = createOptimizedSession(env, detModelPath, intraThreads)
        private val recSession: OrtSession = try {
            createOptimizedSession(env, recModelPath, intraThreads)
        } catch (t: Throwable) {
            runCatching { detSession.close() }
            throw t
        }
        private val detInputName: String = detSession.inputNames.first()
        private val recInputName: String = recSession.inputNames.first()

        override fun detectTextBoxes(argbPixels: IntArray, width: Int, height: Int): List<OcrBox> {
            val prepared = preprocessDetectionImage(argbPixels, width, height)
            val shape = longArrayOf(1L, 3L, prepared.height.toLong(), prepared.width.toLong())
            OnnxTensor.createTensor(env, FloatBuffer.wrap(prepared.chw), shape).use { inputTensor ->
                detSession.run(mapOf(detInputName to inputTensor)).use { result ->
                    @Suppress("UNCHECKED_CAST")
                    val output4d = result[0].value as Array<Array<Array<FloatArray>>>
                    val map2d = output4d[0][0]
                    val mapH = map2d.size
                    val mapW = if (mapH > 0) map2d[0].size else 0
                    val flat = FloatArray(mapH * mapW)
                    for (y in 0 until mapH) {
                        System.arraycopy(map2d[y], 0, flat, y * mapW, mapW)
                    }
                    return extractTextBoxesFromProbMap(flat, mapW, mapH, width, height)
                }
            }
        }

        override fun recognizeTextLine(
            argbPixels: IntArray,
            width: Int,
            height: Int,
            box: OcrBox
        ): OcrLineResult? {
            val prepared = preprocessRecognitionCrop(argbPixels, width, height, box)
            val shape = longArrayOf(1L, 3L, prepared.height.toLong(), prepared.width.toLong())
            OnnxTensor.createTensor(env, FloatBuffer.wrap(prepared.chw), shape).use { inputTensor ->
                recSession.run(mapOf(recInputName to inputTensor)).use { result ->
                    @Suppress("UNCHECKED_CAST")
                    val output3d = result[0].value as Array<Array<FloatArray>>
                    val logits = output3d.firstOrNull() ?: return null
                    val (text, confidence) = decodeCtcLogits(logits)
                    if (text.isBlank()) return null
                    return OcrLineResult(text = text, confidence = confidence, box = box)
                }
            }
        }

        override fun release() {
            try {
                detSession.close()
            } catch (_: Exception) {
            }
            try {
                recSession.close()
            } catch (_: Exception) {
            }
        }
    }

    private val ocrSlot = ManagedBackendSlot<OcrRuntimeBackend> { it.release() }

    @VisibleForTesting
    internal fun setBackendForTest(backend: OcrRuntimeBackend?) {
        ocrSlot.setForTest(backend)
    }

    fun isOcrNeuralReady(): Boolean = ocrSlot.isReady()

    private fun createOcrBackend(context: Context): OcrRuntimeBackend? {
        val detFile = LocalModelManager.resolveLocalArtifactFile(context, MODEL_DET_ID) ?: return null
        val recFile = LocalModelManager.resolveLocalArtifactFile(context, MODEL_REC_ID) ?: return null
        return OnnxRuntimeOcrBackend(detFile.absolutePath, recFile.absolutePath)
    }

    fun initialize(context: Context): Boolean {
        return ocrSlot.ensureInitialized { createOcrBackend(context) }
    }

    fun release() {
        ocrSlot.release()
    }

    /**
     * Классифицирует любой QR-код из Узбекистана:
     * - фискальный чек Soliq.uz (`SOLIQ_FISCAL`)
     * - платёжный QR Payme / Click / Uzum / HUMO EMVCo (`UZBEK_PAYMENT_QR`)
     * - номер карты 16 цифр (`CARD_PAN`)
     * - произвольный QR (`GENERIC_QR`)
     */
    fun parsePaymentQrPayload(rawQr: String): ParsedPaymentQr {
        val trimmed = rawQr.trim()
        val soliq = parseSoliqQrUrl(trimmed)
        if (soliq != null) {
            return ParsedPaymentQr(
                qrType = "SOLIQ_FISCAL",
                rawQr = trimmed,
                merchant = "Чек Soliq #${soliq.fiscalReceiptId}",
                amountTiyin = soliq.totalAmountTiyin,
                cardPan = null,
                providerHint = "Soliq.uz",
                soliq = soliq,
            )
        }

        val lower = trimmed.lowercase()
        val provider = when {
            lower.contains("payme") -> "Payme"
            lower.contains("click.uz") || lower.contains("my.click") -> "Click"
            lower.contains("uzum") -> "Uzum"
            lower.contains("humo") -> "HUMO"
            lower.contains("uzcard") -> "Uzcard"
            else -> null
        }

        // EMVCo Merchant Presented QR (starts with "000201")
        if (trimmed.startsWith("000201") && trimmed.length >= 16) {
            val tlv = parseEmvTlvTags(trimmed)
            val merchant = tlv["59"]?.trim()?.ifEmpty { null } ?: provider ?: "HUMO / Uzcard QR"
            val rawAmt = tlv["54"]?.trim()
            val amountTiyin = rawAmt?.let { s ->
                runCatching {
                    BigDecimal(s.replace(',', '.'))
                        .multiply(BigDecimal(100))
                        .setScale(0, RoundingMode.HALF_UP)
                        .longValueExact()
                }.getOrNull()?.takeIf { it > 0L }
            }
            return ParsedPaymentQr(
                qrType = "UZBEK_PAYMENT_QR",
                rawQr = trimmed,
                merchant = merchant,
                amountTiyin = amountTiyin,
                cardPan = null,
                providerHint = provider ?: "EMV QR",
                soliq = null,
            )
        }

        // URL / deep link with Payme / Click / Uzum amount query param
        if (provider != null) {
            val queryAmount = Regex("""(?i)(?:^|[?&#])(?:amount|a|sum|s)=([0-9]+(?:[.,][0-9]{1,2})?)""")
                .find(trimmed)?.groupValues?.getOrNull(1)
            val amountTiyin = queryAmount?.let { s ->
                runCatching {
                    val bd = BigDecimal(s.replace(',', '.'))
                    // Payme links often pass amount in tiyin if >= 100_000 and integer, otherwise soums
                    val rawLong = bd.toLong()
                    if (!s.contains('.') && !s.contains(',') && lower.contains("payme") && rawLong >= 100_000L) {
                        rawLong
                    } else {
                        bd.multiply(BigDecimal(100)).setScale(0, RoundingMode.HALF_UP).longValueExact()
                    }
                }.getOrNull()?.takeIf { it > 0L }
            }
            val merchantParam = Regex("""(?i)(?:^|[?&#])(?:merchant|m|name|recipient)=([^&#]+)""")
                .find(trimmed)?.groupValues?.getOrNull(1)?.take(48)
            return ParsedPaymentQr(
                qrType = "UZBEK_PAYMENT_QR",
                rawQr = trimmed,
                merchant = merchantParam ?: "$provider QR",
                amountTiyin = amountTiyin,
                cardPan = null,
                providerHint = provider,
                soliq = null,
            )
        }

        val compactDigits = trimmed.replace(" ", "").replace("-", "")
        if (compactDigits.length == 16 && compactDigits.all { it.isDigit() }) {
            return ParsedPaymentQr(
                qrType = "CARD_PAN",
                rawQr = trimmed,
                merchant = "Карта ••${compactDigits.takeLast(4)}",
                amountTiyin = null,
                cardPan = compactDigits,
                providerHint = null,
                soliq = null,
            )
        }

        return ParsedPaymentQr(
            qrType = "GENERIC_QR",
            rawQr = trimmed,
            merchant = null,
            amountTiyin = extractMaxReceiptAmountTiyin(trimmed),
            cardPan = null,
            providerHint = null,
            soliq = null,
        )
    }

    private fun parseEmvTlvTags(emv: String): Map<String, String> {
        val out = HashMap<String, String>()
        var idx = 0
        while (idx + 4 <= emv.length) {
            val tag = emv.substring(idx, idx + 2)
            val len = emv.substring(idx + 2, idx + 4).toIntOrNull() ?: break
            val valStart = idx + 4
            val valEnd = valStart + len
            if (len < 0 || valEnd > emv.length) break
            out[tag] = emv.substring(valStart, valEnd)
            idx = valEnd
        }
        return out
    }

    /**
     * Разбирает содержимое фискального QR-кода Soliq.uz (`https://ofd.soliq.uz/check?...`
     * или `t=...&s=85000.00&i=...&f=...`) без потери точности при переводе сумов в тийины.
     */
    fun parseSoliqQrUrl(rawQr: String): SoliqQrPayload? {
        val trimmed = rawQr.trim()
        if (trimmed.isEmpty()) return null
        val query = trimmed.substringAfter('?', trimmed)
        val kv = HashMap<String, String>()
        for (pair in query.split('&')) {
            val eqIdx = pair.indexOf('=')
            if (eqIdx > 0) {
                val k = pair.substring(0, eqIdx).trim().lowercase()
                val v = pair.substring(eqIdx + 1).trim()
                if (k.isNotEmpty()) kv[k] = v
            }
        }
        val rawSum = kv["s"] ?: return null
        val normalizedSum = rawSum.replace(',', '.').replace(" ", "")
        val sumBd = normalizedSum.toBigDecimalOrNull() ?: return null
        if (sumBd <= BigDecimal.ZERO || sumBd > BigDecimal("10000000000000")) return null
        val totalTiyin = try {
            sumBd.multiply(BigDecimal(100)).setScale(0, RoundingMode.HALF_UP).longValueExact()
        } catch (_: ArithmeticException) {
            return null
        }
        if (totalTiyin <= 0L) return null

        val isSoliqDomain = trimmed.contains("soliq.uz", ignoreCase = true)
        val hasFiscalKeys = kv.containsKey("fn") || kv.containsKey("t") || kv.containsKey("i") || kv.containsKey("f")
        if (!isSoliqDomain && !hasFiscalKeys) return null

        return SoliqQrPayload(
            fiscalDriveId = kv["fn"] ?: kv["t"] ?: "UNKNOWN_FM",
            fiscalReceiptId = kv["i"] ?: kv["r"] ?: "0",
            fiscalSign = kv["f"] ?: kv["c"] ?: "0",
            timestampRaw = kv["c"] ?: kv["t"] ?: "",
            totalAmountTiyin = totalTiyin,
            rawUrl = trimmed
        )
    }

    fun decodeQrFromLuminance(luminance: ByteArray, width: Int, height: Int): String? {
        if (width <= 0 || height <= 0 || luminance.size < width * height) return null
        val source = PlanarYUVLuminanceSource(
            luminance,
            width,
            height,
            0,
            0,
            width,
            height,
            false
        )
        return decodeQrSource(source)
    }

    fun decodeQrFromArgbPixels(argbPixels: IntArray, width: Int, height: Int): String? {
        if (width <= 0 || height <= 0 || argbPixels.size < width * height) return null
        return decodeQrSource(RGBLuminanceSource(width, height, argbPixels))
    }

    private fun decodeQrSource(source: com.google.zxing.LuminanceSource): String? {
        val reader = MultiFormatReader().apply {
            setHints(
                mapOf(
                    DecodeHintType.POSSIBLE_FORMATS to listOf(BarcodeFormat.QR_CODE),
                    DecodeHintType.TRY_HARDER to true,
                    DecodeHintType.CHARACTER_SET to "UTF-8"
                )
            )
        }
        return try {
            val bitmap = BinaryBitmap(HybridBinarizer(source))
            reader.decodeWithState(bitmap).text?.trim()?.ifEmpty { null }
        } catch (_: Exception) {
            null
        } finally {
            reader.reset()
        }
    }

    private suspend fun decodeQrWithMlKit(bitmap: Bitmap): String? {
        return try {
            val options = BarcodeScannerOptions.Builder()
                .setBarcodeFormats(Barcode.FORMAT_QR_CODE)
                .build()
            val scanner = BarcodeScanning.getClient(options)
            val inputImage = InputImage.fromBitmap(bitmap, 0)
            suspendCancellableCoroutine<String?> { cont ->
                cont.invokeOnCancellation {
                    runCatching { scanner.close() }
                }
                scanner.process(inputImage)
                    .addOnSuccessListener { barcodes ->
                        val first = barcodes.firstOrNull { !it.rawValue.isNullOrBlank() }?.rawValue?.trim()
                        if (cont.isActive) cont.resume(first)
                    }
                    .addOnFailureListener {
                        if (cont.isActive) cont.resume(null)
                    }
                    .addOnCompleteListener {
                        runCatching { scanner.close() }
                    }
            }
        } catch (_: Throwable) {
            null
        }
    }

    private fun extractArgbPixels(bitmap: Bitmap): IntArray {
        val w = bitmap.width
        val h = bitmap.height
        val pixels = IntArray(w * h)
        bitmap.getPixels(pixels, 0, w, 0, 0, w, h)
        return pixels
    }

    suspend fun decodeQrFromBitmap(bitmap: Bitmap): String? {
        val mlKitDecoded = decodeQrWithMlKit(bitmap)
        if (!mlKitDecoded.isNullOrBlank()) return mlKitDecoded

        val w = bitmap.width
        val h = bitmap.height
        if (w <= 0 || h <= 0) return null
        val pixels = extractArgbPixels(bitmap)
        return decodeQrFromArgbPixels(pixels, w, h)
    }

    suspend fun scanBillBitmap(
        context: Context,
        core: ArgonCoreInterface,
        sourceCardId: String,
        bitmap: Bitmap,
        nowTs: Long = System.currentTimeMillis() / 1000L
    ): BillScanOutcome {
        return scanBillBitmapInternal(
            context = context,
            core = core,
            sourceCardId = sourceCardId,
            bitmap = bitmap,
            nowTs = nowTs
        )
    }

    @VisibleForTesting
    internal suspend fun scanBillBitmapInternal(
        context: Context?,
        core: ArgonCoreInterface,
        sourceCardId: String,
        bitmap: Bitmap,
        nowTs: Long = System.currentTimeMillis() / 1000L,
        mlKitDecoder: suspend (Bitmap) -> String? = ::decodeQrWithMlKit,
        pixelExtractor: (Bitmap) -> IntArray = ::extractArgbPixels
    ): BillScanOutcome {
        val w = bitmap.width
        val h = bitmap.height
        if (w <= 0 || h <= 0) {
            return submitExtractedBillTextToCore(
                core = core,
                sourceCardId = sourceCardId,
                rawText = "",
                ocrLines = emptyList(),
                nowTs = nowTs
            )
        }

        val mlKitQr = mlKitDecoder(bitmap)
        if (!mlKitQr.isNullOrBlank() && parseSoliqQrUrl(mlKitQr) != null) {
            return scanBillPixelsInternal(
                context = context,
                core = core,
                sourceCardId = sourceCardId,
                argbPixels = IntArray(0),
                width = w,
                height = h,
                predecodedQr = mlKitQr,
                nowTs = nowTs
            )
        }

        val pixels = pixelExtractor(bitmap)
        val qrText = mlKitQr?.takeIf { it.isNotBlank() } ?: decodeQrFromArgbPixels(pixels, w, h)
        return scanBillPixelsInternal(
            context = context,
            core = core,
            sourceCardId = sourceCardId,
            argbPixels = pixels,
            width = w,
            height = h,
            predecodedQr = qrText,
            nowTs = nowTs
        )
    }

    fun scanBillPixels(
        context: Context?,
        core: ArgonCoreInterface,
        sourceCardId: String,
        argbPixels: IntArray,
        width: Int,
        height: Int,
        nowTs: Long = System.currentTimeMillis() / 1000L
    ): BillScanOutcome {
        val qrText = decodeQrFromArgbPixels(argbPixels, width, height)
        return scanBillPixelsInternal(
            context = context,
            core = core,
            sourceCardId = sourceCardId,
            argbPixels = argbPixels,
            width = width,
            height = height,
            predecodedQr = qrText,
            nowTs = nowTs
        )
    }

    private fun scanBillPixelsInternal(
        context: Context?,
        core: ArgonCoreInterface,
        sourceCardId: String,
        argbPixels: IntArray,
        width: Int,
        height: Int,
        predecodedQr: String?,
        nowTs: Long
    ): BillScanOutcome {
        val soliqQr = predecodedQr?.let(::parseSoliqQrUrl)
        if (soliqQr != null) {
            val merchant = "Фискальный чек Soliq #${soliqQr.fiscalReceiptId}"
            val commandText =
                "Оплати счёт Soliq ${soliqQr.fiscalReceiptId} на ${formatTiyinPlain(soliqQr.totalAmountTiyin)} сум"
            val proposal = runCatching {
                core.analyzeMessageWithLlmRu(
                    sourceCardId = sourceCardId,
                    channel = "SOLIQ_QR",
                    senderLabel = merchant,
                    messageText = commandText,
                    nowTs = nowTs
                )
            }.getOrNull()
            return BillScanOutcome(
                sourceKind = "SOLIQ_QR",
                rawExtractedText = soliqQr.rawUrl,
                maskedText = maskSensitiveReceiptNumbers(soliqQr.rawUrl),
                soliqQr = soliqQr,
                ocrLines = emptyList(),
                amountTiyin = soliqQr.totalAmountTiyin,
                merchant = merchant,
                proposal = proposal
            )
        }

        val lines = ocrSlot.withBackend(
            createIfAbsent = if (context != null) { { createOcrBackend(context) } } else null
        ) { backend ->
            val boxes = runCatching { backend.detectTextBoxes(argbPixels, width, height) }.getOrDefault(emptyList())
            boxes.mapNotNull { box ->
                runCatching { backend.recognizeTextLine(argbPixels, width, height, box) }.getOrNull()
            }
        } ?: emptyList()

        val rawText = lines.joinToString("\n") { it.text }.trim()
        return submitExtractedBillTextToCore(
            core = core,
            sourceCardId = sourceCardId,
            rawText = rawText,
            ocrLines = lines,
            nowTs = nowTs
        )
    }

    fun submitExtractedBillTextToCore(
        core: ArgonCoreInterface,
        sourceCardId: String,
        rawText: String,
        ocrLines: List<OcrLineResult> = emptyList(),
        nowTs: Long = System.currentTimeMillis() / 1000L
    ): BillScanOutcome {
        val maskedText = maskSensitiveReceiptNumbers(rawText)
        val amountTiyin = extractMaxReceiptAmountTiyin(maskedText)
        val merchant = extractReceiptMerchant(maskedText)
        val proposal = if (maskedText.isNotBlank()) {
            runCatching {
                core.analyzeMessageWithLlmRu(
                    sourceCardId = sourceCardId,
                    channel = "RECEIPT_OCR",
                    senderLabel = merchant ?: "Квитанция",
                    messageText = maskedText,
                    nowTs = nowTs
                )
            }.getOrNull()
        } else {
            null
        }
        return BillScanOutcome(
            sourceKind = "OCR_IMAGE",
            rawExtractedText = rawText,
            maskedText = maskedText,
            soliqQr = null,
            ocrLines = ocrLines,
            amountTiyin = amountTiyin,
            merchant = merchant,
            proposal = proposal
        )
    }

    internal fun resolveOcrIntraOpThreads(
        availableCores: Int = Runtime.getRuntime().availableProcessors()
    ): Int = (availableCores / 2).coerceIn(2, 4)

    internal fun createTunedSessionOptions(
        intraOpThreads: Int,
        enableXnnpack: Boolean,
        enableNnapi: Boolean
    ): OrtSession.SessionOptions {
        val threads = intraOpThreads.coerceIn(2, 4)
        return OrtSession.SessionOptions().apply {
            setOptimizationLevel(OrtSession.SessionOptions.OptLevel.ALL_OPT)
            setIntraOpNumThreads(threads)
            setInterOpNumThreads(1)
            if (enableXnnpack) {
                addXnnpack(mapOf("intra_op_num_threads" to threads.toString()))
            }
            if (enableNnapi) {
                addNnapi()
            }
        }
    }

    private fun createOptimizedSession(
        env: OrtEnvironment,
        modelPath: String,
        intraOpThreads: Int
    ): OrtSession {
        val attempts = listOf(
            true to false,
            false to true,
            false to false
        )
        var lastError: Throwable? = null
        for ((useXnnpack, useNnapi) in attempts) {
            try {
                createTunedSessionOptions(intraOpThreads, useXnnpack, useNnapi).use { opts ->
                    return env.createSession(modelPath, opts)
                }
            } catch (t: Throwable) {
                lastError = t
            }
        }
        throw lastError ?: IllegalStateException("Не удалось инициализировать ONNX Runtime сессию")
    }

    /**
     * Маскирует полные 13–19-значные PAN-номера карт перед передачей распознанного текста чека,
     * не затрагивая 20-значные расчётные банковские счета.
     */
    internal fun maskSensitiveReceiptNumbers(raw: String): String {
        return PAN_REGEX.replace(raw) { m ->
            val digits = m.value.filter(Char::isDigit)
            if (digits.length !in 13..19) {
                m.value
            } else {
                "${digits.take(4)} **** **** ${digits.takeLast(4)}"
            }
        }
    }

    internal fun extractMaxReceiptAmountTiyin(maskedText: String): Long? {
        if (maskedText.isBlank()) return null
        var best: Long? = null
        for (match in AMOUNT_REGEX.findAll(maskedText)) {
            val intPart = match.groupValues[1].replace(" ", "").replace("\u00A0", "")
            val fracPart = match.groupValues[2]
            val whole = intPart.toLongOrNull() ?: continue
            if (whole <= 0L || whole > 1_000_000_000L) continue
            val tiyinFrac = when (fracPart.length) {
                0 -> 0L
                1 -> (fracPart.toLongOrNull() ?: 0L) * 10L
                else -> fracPart.substring(0, 2).toLongOrNull() ?: 0L
            }
            val total = whole * 100L + tiyinFrac
            if (best == null || total > best) {
                best = total
            }
        }
        return best
    }

    internal fun extractReceiptMerchant(maskedText: String): String? {
        if (maskedText.isBlank()) return null
        val match = MERCHANT_REGEX.find(maskedText)
        if (match != null) {
            val rawCandidate = match.groupValues[1].split('\n', ',', ':', '.').first()
            val candidate = rawCandidate
                .replace(Regex("""(?iu)(?:\s+карта(?:\s|$).*|\s+\d{4}\s*\*.*|\s+\*\*\*\*.*)$"""), "")
                .trim()
            if (candidate.isNotEmpty()) return candidate
        }
        return maskedText.lineSequence()
            .map { it.trim() }
            .firstOrNull { it.length >= 3 && it.any(Char::isLetter) }
            ?.take(40)
    }

    internal fun preprocessDetectionImage(
        argbPixels: IntArray,
        width: Int,
        height: Int,
        resizeLong: Int = DET_RESIZE_LONG
    ): PreparedImageTensor {
        val longSide = max(width, height).coerceAtLeast(1)
        val scale = if (longSide > resizeLong) resizeLong.toDouble() / longSide.toDouble() else 1.0
        val dstW = (((width * scale) / 32.0).roundToInt().coerceAtLeast(1)) * 32
        val dstH = (((height * scale) / 32.0).roundToInt().coerceAtLeast(1)) * 32

        val planeSize = dstW * dstH
        val chw = FloatArray(3 * planeSize)
        for (y in 0 until dstH) {
            val srcY = ((y.toDouble() + 0.5) * height / dstH).toInt().coerceIn(0, height - 1)
            for (x in 0 until dstW) {
                val srcX = ((x.toDouble() + 0.5) * width / dstW).toInt().coerceIn(0, width - 1)
                val argb = argbPixels[srcY * width + srcX]
                val r = ((argb ushr 16) and 0xFF) / 255.0f
                val g = ((argb ushr 8) and 0xFF) / 255.0f
                val b = (argb and 0xFF) / 255.0f
                val idx = y * dstW + x
                // BGR order matching PP-OCRv5_mobile_det_onnx/inference.yml
                chw[idx] = (b - DET_MEAN[0]) / DET_STD[0]
                chw[planeSize + idx] = (g - DET_MEAN[1]) / DET_STD[1]
                chw[2 * planeSize + idx] = (r - DET_MEAN[2]) / DET_STD[2]
            }
        }
        return PreparedImageTensor(chw, dstW, dstH)
    }

    internal fun extractTextBoxesFromProbMap(
        probMap: FloatArray,
        mapW: Int,
        mapH: Int,
        origW: Int,
        origH: Int,
        thresh: Float = DET_THRESH,
        minBoxPx: Int = 4,
        maxCandidates: Int = 256
    ): List<OcrBox> {
        if (mapW <= 0 || mapH <= 0 || probMap.size < mapW * mapH) return emptyList()
        val visited = BooleanArray(mapW * mapH)
        val queue = IntArray(mapW * mapH)
        val boxes = ArrayList<OcrBox>()
        val scaleX = origW.toFloat() / mapW.toFloat()
        val scaleY = origH.toFloat() / mapH.toFloat()

        for (y in 0 until mapH) {
            for (x in 0 until mapW) {
                val startIdx = y * mapW + x
                if (visited[startIdx] || probMap[startIdx] < thresh) continue

                var head = 0
                var tail = 0
                queue[tail++] = startIdx
                visited[startIdx] = true
                var minX = x
                var maxX = x
                var minY = y
                var maxY = y

                while (head < tail) {
                    val idx = queue[head++]
                    val cy = idx / mapW
                    val cx = idx % mapW
                    if (cx < minX) minX = cx
                    if (cx > maxX) maxX = cx
                    if (cy < minY) minY = cy
                    if (cy > maxY) maxY = cy

                    if (cx > 0) tail = enqueueNeighborIfActive(idx - 1, probMap, thresh, visited, queue, tail)
                    if (cx + 1 < mapW) tail = enqueueNeighborIfActive(idx + 1, probMap, thresh, visited, queue, tail)
                    if (cy > 0) tail = enqueueNeighborIfActive(idx - mapW, probMap, thresh, visited, queue, tail)
                    if (cy + 1 < mapH) tail = enqueueNeighborIfActive(idx + mapW, probMap, thresh, visited, queue, tail)
                }

                val compW = maxX - minX + 1
                val compH = maxY - minY + 1
                if (compW >= minBoxPx && compH >= minBoxPx) {
                    val padX = max(2, (compH * 0.3f).roundToInt())
                    val padY = max(1, (compH * 0.25f).roundToInt())
                    val left = ((minX - padX) * scaleX).roundToInt().coerceIn(0, origW - 1)
                    val top = ((minY - padY) * scaleY).roundToInt().coerceIn(0, origH - 1)
                    val right = ((maxX + 1 + padX) * scaleX).roundToInt().coerceIn(left + 1, origW)
                    val bottom = ((maxY + 1 + padY) * scaleY).roundToInt().coerceIn(top + 1, origH)
                    boxes.add(OcrBox(left, top, right, bottom))
                    if (boxes.size >= maxCandidates) break
                }
            }
            if (boxes.size >= maxCandidates) break
        }

        return boxes.sortedWith(compareBy<OcrBox> { it.top / 16 }.thenBy { it.left })
    }

    private fun enqueueNeighborIfActive(
        nIdx: Int,
        probMap: FloatArray,
        thresh: Float,
        visited: BooleanArray,
        queue: IntArray,
        tail: Int
    ): Int {
        if (!visited[nIdx] && probMap[nIdx] >= thresh) {
            visited[nIdx] = true
            queue[tail] = nIdx
            return tail + 1
        }
        return tail
    }

    internal fun preprocessRecognitionCrop(
        argbPixels: IntArray,
        imgW: Int,
        imgH: Int,
        box: OcrBox,
        targetHeight: Int = REC_HEIGHT,
        maxWidth: Int = REC_MAX_WIDTH
    ): PreparedImageTensor {
        val cropLeft = box.left.coerceIn(0, imgW - 1)
        val cropTop = box.top.coerceIn(0, imgH - 1)
        val cropRight = box.right.coerceIn(cropLeft + 1, imgW)
        val cropBottom = box.bottom.coerceIn(cropTop + 1, imgH)
        val cropW = cropRight - cropLeft
        val cropH = cropBottom - cropTop

        val aspectW = (cropW.toFloat() / cropH.toFloat() * targetHeight.toFloat()).roundToInt()
        val resizedW = aspectW.coerceIn(1, maxWidth)
        val tensorW = maxWidth

        val planeSize = targetHeight * tensorW
        val chw = FloatArray(3 * planeSize)
        for (y in 0 until targetHeight) {
            val srcY = cropTop + ((y.toFloat() + 0.5f) * cropH / targetHeight).toInt().coerceIn(0, cropH - 1)
            for (x in 0 until resizedW) {
                val srcX = cropLeft + ((x.toFloat() + 0.5f) * cropW / resizedW).toInt().coerceIn(0, cropW - 1)
                val argb = argbPixels[srcY * imgW + srcX]
                val r = ((argb ushr 16) and 0xFF) / 255.0f
                val g = ((argb ushr 8) and 0xFF) / 255.0f
                val b = (argb and 0xFF) / 255.0f
                val idx = y * tensorW + x
                chw[idx] = (b - 0.5f) / 0.5f
                chw[planeSize + idx] = (g - 0.5f) / 0.5f
                chw[2 * planeSize + idx] = (r - 0.5f) / 0.5f
            }
        }
        return PreparedImageTensor(chw, tensorW, targetHeight)
    }

    /**
     * Жадное CTC-декодирование выходного тензора `[T, V]` модели `cyrillic_PP-OCRv5_mobile_rec`.
     */
    internal fun decodeCtcLogits(logits: Array<FloatArray>): Pair<String, Float> {
        if (logits.isEmpty()) return "" to 0f
        val dict = PpOcrV5CyrillicDict.CHARACTERS
        val sb = StringBuilder()
        var prevIdx = -1
        var confSum = 0.0
        var confCount = 0

        for (step in logits) {
            if (step.isEmpty()) continue
            var bestIdx = 0
            var bestVal = step[0]
            for (i in 1 until step.size) {
                if (step[i] > bestVal) {
                    bestVal = step[i]
                    bestIdx = i
                }
            }
            if (bestIdx != 0 && bestIdx != prevIdx) {
                val token = when {
                    bestIdx in 1..dict.size -> dict[bestIdx - 1]
                    bestIdx == dict.size + 1 -> " "
                    else -> ""
                }
                if (token.isNotEmpty()) {
                    sb.append(token)
                    val prob = if (bestVal in 0.0f..1.0f) {
                        bestVal.toDouble()
                    } else {
                        softmaxMax(step, bestVal)
                    }
                    confSum += prob
                    confCount++
                }
            }
            prevIdx = bestIdx
        }
        val avgConf = if (confCount > 0) (confSum / confCount).toFloat() else 0f
        return sb.toString().trim() to avgConf
    }

    private fun softmaxMax(logits: FloatArray, maxVal: Float): Double {
        var sumExp = 0.0
        for (v in logits) {
            sumExp += exp((v - maxVal).toDouble().coerceAtLeast(-40.0))
        }
        return if (sumExp > 0.0) 1.0 / sumExp else 0.0
    }

    private fun formatTiyinPlain(tiyin: Long): String {
        val uzs = tiyin / 100L
        val rem = tiyin % 100L
        return if (rem == 0L) uzs.toString() else "$uzs.${"%02d".format(rem)}"
    }
}
