package uz.tingeai.argon.ui.web

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Bundle
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.webkit.JavascriptInterface
import android.webkit.WebView
import android.util.Log
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricPrompt
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import androidx.fragment.app.FragmentActivity
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale
import java.util.UUID
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import uniffi.argon_core.ArgonCore
import uniffi.argon_core.AuthProof
import uniffi.argon_core.Card
import uniffi.argon_core.CardNetwork
import uniffi.argon_core.CommandProposal
import uniffi.argon_core.ConfirmTransferOutcome
import uniffi.argon_core.ContactCandidate
import uniffi.argon_core.ContactRecord
import uniffi.argon_core.CoreException
import uniffi.argon_core.HandoffInstruction
import uniffi.argon_core.LlmStatus
import uniffi.argon_core.PaymentRailKind
import uniffi.argon_core.PendingTransaction
import uniffi.argon_core.RailMode
import uniffi.argon_core.RecurringBill
import uniffi.argon_core.TransactionReceipt
import uniffi.argon_core.TransactionRecord
import uniffi.argon_core.TxOrigin
import uniffi.argon_core.WalletSnapshot
import uz.tingeai.argon.EngineHolder
import uz.tingeai.argon.llm.LocalModelManager
import uz.tingeai.argon.llm.ModelCatalogEntry
import uz.tingeai.argon.llm.ModelDownloadState
import uz.tingeai.argon.payments.PaymentHandoffLauncher
import uz.tingeai.argon.security.ConfirmationSigner
import uz.tingeai.argon.util.Money
import uz.tingeai.argon.voice.AudioCapture
import uz.tingeai.argon.voice.OfflineSpeechRecognizer
import uz.tingeai.argon.voice.SttRecognitionResult

private val TASHKENT_ZONE: ZoneId = ZoneId.of("Asia/Tashkent")
private val SHORT_DAY_FORMATTER: DateTimeFormatter =
    DateTimeFormatter.ofPattern("dd.MM", Locale.US)

internal object TiyinWebAssets {
    /**
     * Resolves a URL path under `assets/web/` and rejects traversal, backslashes,
     * encoded dot segments, and control characters.
     */
    fun resolveWebAssetPath(rawPath: String?): String? {
        val cleaned = (rawPath ?: "").substringBefore('?').substringBefore('#')
        val lower = cleaned.lowercase(Locale.ROOT)
        if (
            cleaned.indexOf('\u0000') >= 0 ||
            cleaned.contains('\\') ||
            lower.contains("%2e") ||
            lower.contains("%2f") ||
            lower.contains("%5c")
        ) {
            return null
        }
        for (ch in cleaned) {
            if (ch.code < 0x20) return null
        }

        val trimmed = cleaned.trimStart('/')
        if (trimmed.isEmpty()) {
            return "index.html"
        }

        val segments = trimmed.split('/')
        for (segment in segments) {
            if (segment.isEmpty() || segment == "." || segment == "..") {
                return null
            }
        }
        return segments.joinToString("/")
    }

    fun mimeTypeForAssetPath(path: String): String {
        val ext = path.substringAfterLast('.', "").lowercase(Locale.ROOT)
        return when (ext) {
            "html" -> "text/html"
            "js", "mjs" -> "application/javascript"
            "css" -> "text/css"
            "json" -> "application/json"
            "svg" -> "image/svg+xml"
            "png" -> "image/png"
            "jpg", "jpeg" -> "image/jpeg"
            "webp" -> "image/webp"
            "woff2" -> "font/woff2"
            "woff" -> "font/woff"
            "ico" -> "image/x-icon"
            else -> "application/octet-stream"
        }
    }

    fun cardNetworkToWire(network: CardNetwork): String =
        when (network) {
            CardNetwork.UZCARD -> "Uzcard"
            CardNetwork.HUMO -> "Humo"
            CardNetwork.VISA -> "Visa"
            CardNetwork.MASTERCARD -> "Mastercard"
            CardNetwork.UNKNOWN -> "Unknown"
        }

    fun maskApiKey(rawKey: String?): String {
        val trimmed = rawKey?.trim().orEmpty()
        if (trimmed.isEmpty()) return ""
        if (trimmed.length <= 8) return "•".repeat(trimmed.length)
        return "${trimmed.take(4)}•••${trimmed.takeLast(4)}"
    }

    fun validateCloudBaseUrl(rawUrl: String?): String {
        val clean = rawUrl?.trim()?.trimEnd('/').orEmpty()
        if (clean.isEmpty()) return "https://coarena.ai/api/v1"
        if (!clean.startsWith("https://")) {
            throw IllegalArgumentException("Cloud Base URL должен начинаться с https://")
        }
        val parsed = URL(clean)
        if (parsed.host.isNullOrBlank()) {
            throw IllegalArgumentException("Некорректный Cloud Base URL")
        }
        return clean
    }

    fun buildOfflineChatReply(
        rawCommand: String,
        totalBalanceUzsFormatted: String,
        cardSummaries: List<String>,
        contactNames: List<String>,
        recentTxSummaries: List<String>,
        billSummaries: List<String>,
        llmLoadedModelId: String?,
    ): String {
        val lower = rawCommand.trim().lowercase(Locale.ROOT)
        val normalized = lower.replace('ё', 'е')
        val words = normalized.split(Regex("[^\\p{L}\\p{N}]+")).filter { it.isNotEmpty() }
        val wordPhrase = words.joinToString(" ")

        val greetingTokens = setOf("привет", "здравствуй", "здравствуйте", "салом", "salom", "assalom", "hi", "hello", "hey")
        val isGreeting =
            words.any { it in greetingTokens } ||
                wordPhrase.startsWith("доброе утро") ||
                wordPhrase.startsWith("добрый день") ||
                wordPhrase.startsWith("добрый вечер")
        if (isGreeting) {
            return buildString {
                append("Привет! Я Тийин — твой приватный финансовый помощник. ")
                append("Сейчас у тебя ")
                append(cardSummaries.size)
                append(" карт на общую сумму ")
                append(totalBalanceUzsFormatted)
                append(".\n\nПопробуй, например:\n")
                append("• «Скинь 50 000 сум папе»\n")
                append("• «Сколько я потратил за месяц?»\n")
                append("• «Напомни платить за интернет 15 числа»")
            }
        }

        if (listOf("баланс", "сколько денег", "сколько на карт", "мои карты", "какие карты", "остаток", "balans")
                .any { normalized.contains(it) }
        ) {
            val cardsLine = if (cardSummaries.isEmpty()) {
                "Карт пока нет — добавьте первую на главном экране."
            } else {
                cardSummaries.joinToString("\n• ", prefix = "• ")
            }
            return "Общий баланс: $totalBalanceUzsFormatted\n\nКарты:\n$cardsLine"
        }

        if (listOf("контакт", "кому перевести", "получател", "кому можно").any { normalized.contains(it) }) {
            return if (contactNames.isEmpty()) {
                "Список получателей пока пуст. Нажмите «Перевести» на главном экране, чтобы добавить контакт."
            } else {
                "Сохранённые получатели: ${contactNames.joinToString(", ")}.\nНапример: «Скинь 50 000 сум ${contactNames.first()}»."
            }
        }

        if (listOf("истор", "последн", "операц", "покупк", "что тратил").any { normalized.contains(it) }) {
            return if (recentTxSummaries.isEmpty()) {
                "Операций пока нет."
            } else {
                "Последние операции:\n• ${recentTxSummaries.take(5).joinToString("\n• ")}"
            }
        }

        if (listOf("счет", "напоминан", "подписк", "коммунал", "регулярн").any { normalized.contains(it) }) {
            return if (billSummaries.isEmpty()) {
                "Регулярных счетов пока нет. Напиши, например: «Напомни платить за интернет 150000 сум 15 числа»."
            } else {
                "Запланированные счета:\n• ${billSummaries.joinToString("\n• ")}"
            }
        }

        if (listOf("что ты умеешь", "помощ", "help", "команд", "как пользоват", "возможност")
                .any { normalized.contains(it) }
        ) {
            return "Я работаю локально в ArgonCore и сразу понимаю команды:\n" +
                "• Переводы: «Скинь 50 000 сум папе»\n" +
                "• Аналитика: «Сколько я потратил за месяц?»\n" +
                "• Напоминания: «Напомни про интернет 15 числа»\n" +
                "• Голос: зажми золотую монету 1 тийин внизу экрана.\n" +
                "Для свободного генеративного чата можно скачать Qwen3.5 или указать API-ключ в Параметрах."
        }

        if (listOf("спасибо", "рахмат", "rahmat", "thanks", "пока", "до свидан").any { normalized.contains(it) }) {
            return "Всегда рад помочь! Если понадобится перевод или отчёт по расходам — просто напиши или зажми монету тийин."
        }

        val engineNote = if (!llmLoadedModelId.isNullOrBlank()) {
            "Локальная модель ($llmLoadedModelId) настроена на безопасные финансовые команды (переводы, аналитика, счета)."
        } else {
            "Офлайн-режим сейчас поддерживает финансовые команды (переводы, баланс, аналитика, напоминания)."
        }
        return "$engineNote\n" +
            "Попробуй: «Скинь 50 000 сум папе», «Какой у меня баланс?» или «Сколько я потратил за месяц?».\n" +
            "Для свободного общения на любые темы добавь API-ключ в Параметры → Облачный ИИ."
    }
}

/**
 * Native `@JavascriptInterface` bridge routing `/api/...` requests from the
 * Vite/React UI directly to [ArgonCore] and [ConfirmationSigner]/[BiometricPrompt].
 */
internal class TiyinWebBridge(
    private val core: ArgonCore,
    private val activity: FragmentActivity,
    private val webView: WebView,
    private val scope: CoroutineScope,
    private val onUiReadyCallback: (() -> Unit)? = null,
    private val onUiErrorCallback: ((String) -> Unit)? = null,
) {
    private val voiceListeningFlag = AtomicBoolean(false)
    @Volatile
    private var voiceCaptureJob: Job? = null
    @Volatile
    private var platformSpeechRecognizer: SpeechRecognizer? = null
    @Volatile
    private var lastVoiceTranscript: String = ""

    @Volatile
    private var modelDownloadJob: Job? = null
    @Volatile
    private var downloadStateWire: String = "idle"
    @Volatile
    private var downloadModelId: String? = null
    @Volatile
    private var downloadedBytes: Long = 0L
    @Volatile
    private var downloadTotalBytes: Long = 0L
    @Volatile
    private var downloadErrorMsg: String? = null
    @Volatile
    private var lastDownloadEmitMs: Long = 0L

    private val cloudPrefs by lazy {
        activity.applicationContext.getSharedPreferences("argon_ai_cloud_prefs", Context.MODE_PRIVATE)
    }

    init {
        scope.launch(Dispatchers.IO) {
            if (LocalModelManager.resolveLocalModelFile(activity) != null && core.llmStatus() is LlmStatus.NotLoaded) {
                runCatching { LocalModelManager.loadModelIfPresent(activity, core) }
            }
        }
    }

    @JavascriptInterface
    fun request(reqId: String, method: String, path: String, bodyJson: String) {
        scope.launch {
            val (status, responseJson) = dispatchSafely(method, path, bodyJson)
            deliverResponse(reqId, status, responseJson)
        }
    }

    @JavascriptInterface
    fun onUiReady() {
        webView.post {
            onUiReadyCallback?.invoke()
        }
    }

    @JavascriptInterface
    fun reportUiError(message: String) {
        val clean = message.trim().ifEmpty { "Неизвестная ошибка Web UI" }
        Log.e("TiyinWebBridge", "WebUI error: $clean")
        webView.post {
            onUiErrorCallback?.invoke(clean)
        }
    }

    fun release() {
        stopVoiceCaptureInternal()
        modelDownloadJob?.cancel()
        modelDownloadJob = null
    }

    private fun deliverResponse(reqId: String, status: Int, bodyJson: String) {
        val js =
            "window.__tiyinNativeResolve && " +
                "window.__tiyinNativeResolve(${JSONObject.quote(reqId)}, $status, ${JSONObject.quote(bodyJson)});"
        webView.post {
            webView.evaluateJavascript(js, null)
        }
    }

    private fun emitAiStatusEvent() {
        val statusJson = buildAiStatusJson().toString()
        val js =
            "window.__tiyinNativeAiEvent && " +
                "window.__tiyinNativeAiEvent(${JSONObject.quote(statusJson)});"
        webView.post {
            webView.evaluateJavascript(js, null)
        }
    }

    private fun emitVoiceEvent(eventType: String, text: String) {
        val js =
            "window.__tiyinNativeVoiceEvent && " +
                "window.__tiyinNativeVoiceEvent(${JSONObject.quote(eventType)}, ${JSONObject.quote(text)});"
        webView.post {
            webView.evaluateJavascript(js, null)
        }
    }

    private suspend fun dispatchSafely(
        method: String,
        rawPath: String,
        bodyJson: String,
    ): Pair<Int, String> {
        val upperMethod = method.trim().uppercase(Locale.ROOT)
        val path = rawPath.substringBefore('?').trim()
        return try {
            routeRequest(upperMethod, path, bodyJson)
        } catch (e: CancellationException) {
            throw e
        } catch (e: HttpMethodException) {
            405 to errorJson(e.message ?: "Method not allowed")
        } catch (e: HttpNotFoundException) {
            404 to errorJson(e.message ?: "Unknown endpoint: $path")
        } catch (e: CoreException) {
            400 to errorJson(formatCoreException(e))
        } catch (e: Exception) {
            400 to errorJson(e.message?.takeIf { it.isNotBlank() } ?: "Ошибка обработки запроса")
        }
    }

    private suspend fun routeRequest(
        method: String,
        path: String,
        bodyJson: String,
    ): Pair<Int, String> {
        val body = parseBodyObject(bodyJson)
        val nowSec = System.currentTimeMillis() / 1000L

        return when (path) {
            "/api/state" -> {
                requireMethod(method, "GET")
                val stateObj = withContext(Dispatchers.IO) { buildWalletStateJson() }
                200 to stateObj.toString()
            }

            "/api/select-card" -> {
                requireMethod(method, "POST")
                val cardId = body.optString("card_id", "").trim()
                if (cardId.isEmpty()) throw IllegalArgumentException("card_id обязателен")
                val result = withContext(Dispatchers.IO) {
                    val active = core.setDefaultCard(cardId)
                    EngineHolder.notifyVaultUpdated()
                    JSONObject()
                        .put("active_card", cardToJson(active))
                        .put("state", buildWalletStateJson())
                }
                200 to result.toString()
            }

            "/api/cards" -> {
                requireMethod(method, "POST")
                val rawPan = body.optString("raw_pan", "").trim()
                if (rawPan.isEmpty()) throw IllegalArgumentException("Номер карты обязателен")
                val initialBalance = body.optLong("initial_balance_tiyin", 0L).coerceAtLeast(0L)
                val isDefault = body.optBoolean("is_default", false)
                val result = withContext(Dispatchers.IO) {
                    val created = core.addUserCard(rawPan, initialBalance, isDefault, nowSec)
                    EngineHolder.notifyVaultUpdated()
                    JSONObject()
                        .put("card", cardToJson(created))
                        .put("state", buildWalletStateJson())
                }
                200 to result.toString()
            }

            "/api/cards/delete" -> {
                requireMethod(method, "POST")
                val cardId = body.optString("card_id", "").trim()
                if (cardId.isEmpty()) throw IllegalArgumentException("card_id обязателен")
                val result = withContext(Dispatchers.IO) {
                    core.deleteUserCard(cardId)
                    EngineHolder.notifyVaultUpdated()
                    JSONObject()
                        .put("ok", true)
                        .put("state", buildWalletStateJson())
                }
                200 to result.toString()
            }

            "/api/topup" -> {
                requireMethod(method, "POST")
                val cardId = body.optString("card_id", "").trim()
                val amountTiyin = body.optLong("amount_tiyin", 0L)
                val senderDisplay = body.optString("sender_display", "Пополнение карты").trim()
                    .ifEmpty { "Пополнение карты" }
                if (cardId.isEmpty()) throw IllegalArgumentException("card_id обязателен")
                if (amountTiyin <= 0L) throw IllegalArgumentException("Сумма пополнения должна быть > 0")
                val result = withContext(Dispatchers.IO) {
                    val receipt = core.recordIncomingTransfer(cardId, senderDisplay, amountTiyin, nowSec)
                    EngineHolder.notifyVaultUpdated()
                    JSONObject()
                        .put("receipt", receiptToJson(receipt))
                        .put("state", buildWalletStateJson())
                }
                200 to result.toString()
            }

            "/api/contacts" -> {
                requireMethod(method, "POST")
                val displayName = body.optString("display_name", "").trim()
                val rawCardPan = body.optString("raw_card_pan", "").trim()
                val cardToken = body.optString("card_token", "").trim()
                    .ifEmpty { "tok_contact_${UUID.randomUUID().toString().take(8)}" }
                if (displayName.isEmpty() || rawCardPan.isEmpty()) {
                    throw IllegalArgumentException("Имя и номер карты контакта обязательны")
                }
                val aliasesArr = body.optJSONArray("aliases_ru")
                val aliases = buildList {
                    if (aliasesArr != null) {
                        for (i in 0 until aliasesArr.length()) {
                            val alias = aliasesArr.optString(i, "").trim()
                            if (alias.isNotEmpty()) add(alias)
                        }
                    }
                    if (isEmpty()) add(displayName.lowercase(Locale.ROOT))
                }
                val result = withContext(Dispatchers.IO) {
                    val contact = core.addContactWithAliases(
                        displayName = displayName,
                        rawCardPan = rawCardPan,
                        cardToken = cardToken,
                        aliasesRu = aliases,
                        nowTs = nowSec,
                    )
                    EngineHolder.notifyVaultUpdated()
                    JSONObject()
                        .put("contact", contactToJson(contact))
                        .put("state", buildWalletStateJson())
                }
                200 to result.toString()
            }

            "/api/bills" -> {
                requireMethod(method, "POST")
                val title = body.optString("title", "").trim()
                val category = body.optString("category", "Коммунальные").trim().ifEmpty { "Коммунальные" }
                val recipientDisplay = body.optString("recipient_display", title).trim().ifEmpty { title }
                val recipientToken = body.optString("recipient_token", "").trim()
                    .ifEmpty { "bill_${UUID.randomUUID().toString().take(8)}" }
                val amountTiyin = body.optLong("amount_tiyin", 0L)
                val dueDay = body.optInt("due_day_of_month", 15).coerceIn(1, 28)
                if (title.isEmpty() || amountTiyin <= 0L) {
                    throw IllegalArgumentException("Название счёта и сумма (> 0) обязательны")
                }
                val result = withContext(Dispatchers.IO) {
                    val nextDueAt = core.computeNextDueAt(dueDay, nowSec)
                    val bill = core.confirmScheduleBillProposal(
                        title = title,
                        category = category,
                        recipientDisplay = recipientDisplay,
                        recipientToken = recipientToken,
                        expectedAmountTiyin = amountTiyin,
                        dueDayOfMonth = dueDay,
                        nextDueAt = nextDueAt,
                    )
                    EngineHolder.notifyVaultUpdated()
                    JSONObject()
                        .put("bill", billToJson(bill))
                        .put("state", buildWalletStateJson())
                }
                200 to result.toString()
            }

            "/api/analytics" -> {
                requireMethod(method, "GET")
                val result = withContext(Dispatchers.IO) { buildAnalyticsJson(nowSec) }
                200 to result.toString()
            }

            "/api/transfer" -> {
                requireMethod(method, "POST")
                val sourceCardId = body.optString("source_card_id", "").trim()
                val contactId = body.optString("contact_id", "").trim()
                val amountTiyin = body.optLong("amount_tiyin", 0L)
                val note = body.optString("note", "").trim().ifEmpty { "Перевод" }
                if (sourceCardId.isEmpty() || contactId.isEmpty() || amountTiyin <= 0L) {
                    throw IllegalArgumentException("Карта списания, получатель и сумма обязательны")
                }
                val pending = withContext(Dispatchers.IO) {
                    core.createTransferProposalByContactId(
                        sourceCardId = sourceCardId,
                        contactId = contactId,
                        amountTiyin = amountTiyin,
                        rawSourceText = note,
                        origin = TxOrigin.TEXT,
                        nowTs = nowSec,
                    )
                }
                val (receipt, handoff) = confirmPendingTx(pending, targetBank = null)
                EngineHolder.notifyVaultUpdated()
                val stateJson = withContext(Dispatchers.IO) { buildWalletStateJson() }
                val payload = JSONObject().put("state", stateJson)
                if (receipt != null) {
                    payload.put("receipt", receiptToJson(receipt))
                } else if (handoff != null) {
                    payload.put("receipt", syntheticHandoffReceipt(pending, nowSec))
                    payload.put("handoff_bank", handoff.targetBank)
                }
                200 to payload.toString()
            }

            "/api/command" -> {
                requireMethod(method, "POST")
                val sourceCardId = body.optString("source_card_id", "").trim()
                val commandRu = body.optString("command_ru", "").trim()
                if (sourceCardId.isEmpty() || commandRu.isEmpty()) {
                    throw IllegalArgumentException("Карта и текст команды обязательны")
                }
                val proposal = withContext(Dispatchers.IO) {
                    core.proposeCommandRu(sourceCardId, commandRu, TxOrigin.TEXT, nowSec)
                }
                if (proposal is CommandProposal.NeedsClarification) {
                    if (proposal.questionRu.contains("правилами безопасности", ignoreCase = true)) {
                        return 200 to commandProposalToJson(proposal).toString()
                    }
                    val cloudReply = withContext(Dispatchers.IO) { tryCloudConversationReply(commandRu) }
                    if (cloudReply != null) {
                        val (replyText, modelName) = cloudReply
                        val replyObj = JSONObject()
                            .put("kind", "AI_REPLY")
                            .put("summary_ru", replyText)
                            .put("model", modelName)
                        return 200 to replyObj.toString()
                    }
                    val offlineReply = withContext(Dispatchers.IO) { buildOfflineChatResponseJson(commandRu) }
                    return 200 to offlineReply.toString()
                }
                200 to commandProposalToJson(proposal).toString()
            }

            "/api/rail-mode" -> {
                requireMethod(method, "POST")
                val modeStr = body.optString("mode", "").trim().uppercase(Locale.ROOT)
                val targetMode = when (modeStr) {
                    "DEMO" -> RailMode.DEMO
                    "SMART_HANDOFF" -> RailMode.SMART_HANDOFF
                    else -> throw IllegalArgumentException("Неизвестный режим: $modeStr")
                }
                val result = withContext(Dispatchers.IO) {
                    core.setRailMode(targetMode)
                    EngineHolder.notifyVaultUpdated()
                    JSONObject()
                        .put("ok", true)
                        .put("rail_mode", if (targetMode == RailMode.DEMO) "DEMO" else "SMART_HANDOFF")
                        .put("demo_mode", targetMode == RailMode.DEMO)
                        .put("state", buildWalletStateJson())
                }
                200 to result.toString()
            }

            "/api/ai/status" -> {
                requireMethod(method, "GET")
                val result = withContext(Dispatchers.IO) { buildAiStatusJson() }
                200 to result.toString()
            }

            "/api/ai/download" -> {
                requireMethod(method, "POST")
                val requestedId = body.optString("model_id", "").trim().ifEmpty { null }
                val allowMetered = body.optBoolean("allow_metered", false)
                startNativeModelDownload(requestedId, allowMetered)
                val result = withContext(Dispatchers.IO) { buildAiStatusJson() }
                200 to result.toString()
            }

            "/api/ai/download/cancel" -> {
                requireMethod(method, "POST")
                modelDownloadJob?.cancel()
                modelDownloadJob = null
                downloadStateWire = "idle"
                downloadErrorMsg = null
                val result = withContext(Dispatchers.IO) { buildAiStatusJson() }
                emitAiStatusEvent()
                200 to result.toString()
            }

            "/api/ai/load" -> {
                requireMethod(method, "POST")
                val loadRes = withContext(Dispatchers.IO) { LocalModelManager.loadModelIfPresent(activity, core) }
                if (loadRes.isFailure) {
                    throw IllegalStateException(
                        loadRes.exceptionOrNull()?.message ?: "Не удалось загрузить локальную модель",
                    )
                }
                val result = withContext(Dispatchers.IO) { buildAiStatusJson() }
                200 to result.toString()
            }

            "/api/ai/unload" -> {
                requireMethod(method, "POST")
                withContext(Dispatchers.IO) { core.llmUnload() }
                val result = withContext(Dispatchers.IO) { buildAiStatusJson() }
                200 to result.toString()
            }

            "/api/ai/cloud-config" -> {
                requireMethod(method, "POST")
                val hasKey = body.has("api_key")
                val rawKey = body.optString("api_key", "").trim()
                val rawBase = body.optString("base_url", "").trim()
                val rawModel = body.optString("model", "").trim()

                val editor = cloudPrefs.edit()
                if (hasKey) {
                    if (rawKey.isEmpty()) {
                        editor.remove("cloud_api_key")
                    } else {
                        editor.putString("cloud_api_key", rawKey)
                    }
                }
                if (body.has("base_url")) {
                    if (rawBase.isEmpty()) {
                        editor.remove("cloud_base_url")
                    } else {
                        editor.putString("cloud_base_url", TiyinWebAssets.validateCloudBaseUrl(rawBase))
                    }
                }
                if (body.has("model")) {
                    if (rawModel.isEmpty()) {
                        editor.remove("cloud_model")
                    } else {
                        editor.putString("cloud_model", rawModel)
                    }
                }
                editor.apply()
                val result = withContext(Dispatchers.IO) { buildAiStatusJson() }
                200 to result.toString()
            }

            "/api/a2ui/action" -> {
                requireMethod(method, "POST")
                val userAction = body.optJSONObject("userAction") ?: body
                val actionName = userAction.optString("name", "").trim()
                val context = userAction.optJSONObject("context") ?: JSONObject()
                200 to handleA2UiAction(actionName, context, nowSec).toString()
            }

            "/api/voice/start" -> {
                requireMethod(method, "POST")
                200 to startNativeVoiceCapture().toString()
            }

            "/api/voice/stop" -> {
                requireMethod(method, "POST")
                val finalText = stopVoiceCaptureInternal()
                200 to JSONObject()
                    .put("ok", true)
                    .put("transcript", finalText)
                    .toString()
            }

            else -> throw HttpNotFoundException("Unknown endpoint: $path")
        }
    }

    private suspend fun handleA2UiAction(
        actionName: String,
        context: JSONObject,
        nowSec: Long,
    ): JSONObject {
        return when (actionName) {
            "confirm_transfer" -> {
                val pendingTxId = context.optString("pending_tx_id", "").trim()
                if (pendingTxId.isEmpty()) throw IllegalArgumentException("pending_tx_id обязателен")
                val targetBank = context.optString("target_bank", "").trim().ifEmpty { null }
                val pending = withContext(Dispatchers.IO) { core.getPendingTx(pendingTxId) }
                val (receipt, handoff) = confirmPendingTx(pending, targetBank = targetBank)
                EngineHolder.notifyVaultUpdated()
                val stateJson = withContext(Dispatchers.IO) { buildWalletStateJson() }
                val summary = if (receipt != null) {
                    "Перевод выполнен: ${Money.formatTiyinToUzs(receipt.amountTiyin)} → ${pending.recipientDisplay}"
                } else {
                    "Подготовлен переход в ${handoff?.targetBank ?: "банк"}"
                }
                JSONObject()
                    .put("ok", true)
                    .put("kind", "TRANSFER_EXECUTED")
                    .put("summary_ru", summary)
                    .put("receipt", receipt?.let(::receiptToJson) ?: syntheticHandoffReceipt(pending, nowSec))
                    .put("state", stateJson)
            }

            "cancel_transfer" -> {
                val pendingTxId = context.optString("pending_tx_id", "").trim()
                if (pendingTxId.isEmpty()) throw IllegalArgumentException("pending_tx_id обязателен")
                withContext(Dispatchers.IO) { core.cancelPendingTx(pendingTxId) }
                EngineHolder.notifyVaultUpdated()
                val stateJson = withContext(Dispatchers.IO) { buildWalletStateJson() }
                JSONObject()
                    .put("ok", true)
                    .put("kind", "TRANSFER_CANCELLED")
                    .put("summary_ru", "Перевод отменён")
                    .put("state", stateJson)
            }

            "select_disambiguation_contact" -> {
                val contactId = context.optString("contact_id", "").trim()
                val amountTiyin = context.optLong("amount_tiyin", 0L)
                var sourceCardId = context.optString("source_card_id", "").trim()
                val note = context.optString("note", "").trim()
                    .ifEmpty { "Перевод по уточнённому контакту" }
                if (contactId.isEmpty() || amountTiyin <= 0L) {
                    throw IllegalArgumentException("contact_id и amount_tiyin обязательны")
                }
                val pending = withContext(Dispatchers.IO) {
                    if (sourceCardId.isEmpty()) {
                        sourceCardId = core.getWalletSnapshot().cards.firstOrNull()?.id.orEmpty()
                    }
                    core.createTransferProposalByContactId(
                        sourceCardId = sourceCardId,
                        contactId = contactId,
                        amountTiyin = amountTiyin,
                        rawSourceText = note,
                        origin = TxOrigin.TEXT,
                        nowTs = nowSec,
                    )
                }
                val summary = "Подтвердите перевод ${Money.formatTiyinToUzs(pending.amountTiyin)} → ${pending.recipientDisplay}"
                JSONObject()
                    .put("ok", true)
                    .put("kind", "PENDING_PAYMENT")
                    .put("summary_ru", summary)
                    .put("pending_tx", pendingTxToJson(pending))
            }

            "confirm_schedule_bill" -> {
                val title = context.optString("title", "").trim()
                val category = context.optString("category", "Счета").trim().ifEmpty { "Счета" }
                val recipientDisplay = context.optString("recipient_display", title).trim().ifEmpty { title }
                val recipientToken = context.optString("recipient_token", "").trim()
                    .ifEmpty { "bill_${UUID.randomUUID().toString().take(8)}" }
                val amountTiyin = context.optLong("amount_tiyin", 0L)
                val dueDay = context.optInt("due_day_of_month", 15).coerceIn(1, 28)
                val bill = withContext(Dispatchers.IO) {
                    val nextDueAt = core.computeNextDueAt(dueDay, nowSec)
                    core.confirmScheduleBillProposal(
                        title = title,
                        category = category,
                        recipientDisplay = recipientDisplay,
                        recipientToken = recipientToken,
                        expectedAmountTiyin = amountTiyin,
                        dueDayOfMonth = dueDay,
                        nextDueAt = nextDueAt,
                    )
                }
                EngineHolder.notifyVaultUpdated()
                val stateJson = withContext(Dispatchers.IO) { buildWalletStateJson() }
                JSONObject()
                    .put("ok", true)
                    .put("kind", "BILL_SCHEDULED")
                    .put("summary_ru", "Напоминание «${bill.title}» сохранено на ${bill.dueDayOfMonth}-е число")
                    .put("bill", billToJson(bill))
                    .put("state", stateJson)
            }

            else -> throw IllegalArgumentException("Неизвестное действие A2UI: $actionName")
        }
    }

    private suspend fun confirmPendingTx(
        pending: PendingTransaction,
        targetBank: String?,
    ): Pair<TransactionReceipt?, HandoffInstruction?> {
        val sigHex: String = if (pending.requiresBiometric) {
            promptBiometricSignatureHex(pending)
        } else {
            withContext(Dispatchers.IO) {
                ConfirmationSigner.ensureRegisteredWithCore(core)
                ConfirmationSigner.signPayloadHashHex(pending.payloadHash)
            }
        }

        val outcome = withContext(Dispatchers.IO) {
            core.confirmTransfer(
                pendingTxId = pending.id,
                targetBank = targetBank,
                authProof = AuthProof.BiometricOrButtonConfirmed(
                    signedPayloadHash = pending.payloadHash,
                    keystoreSignatureHex = sigHex,
                ),
                nowMs = System.currentTimeMillis(),
            )
        }

        return when (outcome) {
            is ConfirmTransferOutcome.DemoExecuted -> outcome.receipt to null
            is ConfirmTransferOutcome.SmartHandoff -> {
                activity.runOnUiThread {
                    PaymentHandoffLauncher.executeSmartHandoffFromInstruction(activity, outcome.instruction)
                }
                null to outcome.instruction
            }
        }
    }

    private suspend fun promptBiometricSignatureHex(pending: PendingTransaction): String {
        val bioManager = BiometricManager.from(activity)
        val canStrongBio =
            bioManager.canAuthenticate(BiometricManager.Authenticators.BIOMETRIC_STRONG) ==
                BiometricManager.BIOMETRIC_SUCCESS
        val preparedSig = if (canStrongBio) {
            withContext(Dispatchers.IO) { ConfirmationSigner.prepareBiometricSignature() }
        } else {
            null
        }

        if (canStrongBio && preparedSig != null) {
            return suspendCancellableCoroutine { cont ->
                activity.runOnUiThread {
                    val executor = ContextCompat.getMainExecutor(activity)
                    val prompt = BiometricPrompt(
                        activity,
                        executor,
                        object : BiometricPrompt.AuthenticationCallback() {
                            override fun onAuthenticationSucceeded(
                                result: BiometricPrompt.AuthenticationResult,
                            ) {
                                val unlocked = result.cryptoObject?.signature
                                if (unlocked == null) {
                                    if (cont.isActive) {
                                        cont.resumeWithException(
                                            IllegalStateException("Аппаратная биометрическая подпись недоступна"),
                                        )
                                    }
                                    return
                                }
                                scope.launch(Dispatchers.IO) {
                                    try {
                                        val hex = ConfirmationSigner.completeBiometricSignatureHex(
                                            unlocked,
                                            pending.payloadHash,
                                        )
                                        ConfirmationSigner.ensureBiometricKeyRegisteredWithCore(core)
                                        if (cont.isActive) cont.resume(hex)
                                    } catch (e: Exception) {
                                        if (cont.isActive) cont.resumeWithException(e)
                                    }
                                }
                            }

                            override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
                                if (cont.isActive) {
                                    cont.resumeWithException(
                                        IllegalStateException("Подтверждение отменено: $errString"),
                                    )
                                }
                            }
                        },
                    )
                    val promptInfo = BiometricPrompt.PromptInfo.Builder()
                        .setTitle("Подтвердите платёж в Tiyin")
                        .setSubtitle(
                            "${pending.recipientDisplay} — ${Money.formatTiyinToUzs(pending.amountTiyin)}",
                        )
                        .setAllowedAuthenticators(BiometricManager.Authenticators.BIOMETRIC_STRONG)
                        .setNegativeButtonText("Отмена")
                        .build()
                    prompt.authenticate(promptInfo, BiometricPrompt.CryptoObject(preparedSig))
                }
            }
        }

        val canDeviceCredential = bioManager.canAuthenticate(
            BiometricManager.Authenticators.BIOMETRIC_STRONG or
                BiometricManager.Authenticators.DEVICE_CREDENTIAL,
        ) == BiometricManager.BIOMETRIC_SUCCESS

        if (!canDeviceCredential) {
            return withContext(Dispatchers.IO) {
                ConfirmationSigner.ensureRegisteredWithCore(core)
                ConfirmationSigner.signPayloadHashHex(pending.payloadHash)
            }
        }

        return suspendCancellableCoroutine { cont ->
            activity.runOnUiThread {
                val executor = ContextCompat.getMainExecutor(activity)
                val prompt = BiometricPrompt(
                    activity,
                    executor,
                    object : BiometricPrompt.AuthenticationCallback() {
                        override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
                            scope.launch(Dispatchers.IO) {
                                try {
                                    ConfirmationSigner.ensureRegisteredWithCore(core)
                                    val hex = ConfirmationSigner.signPayloadHashHex(pending.payloadHash)
                                    if (cont.isActive) cont.resume(hex)
                                } catch (e: Exception) {
                                    if (cont.isActive) cont.resumeWithException(e)
                                }
                            }
                        }

                        override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
                            if (cont.isActive) {
                                cont.resumeWithException(
                                    IllegalStateException("Подтверждение отменено: $errString"),
                                )
                            }
                        }
                    },
                )
                val info = BiometricPrompt.PromptInfo.Builder()
                    .setTitle("Подтвердите платёж в Tiyin")
                    .setSubtitle(
                        "${pending.recipientDisplay} — ${Money.formatTiyinToUzs(pending.amountTiyin)}",
                    )
                    .setAllowedAuthenticators(
                        BiometricManager.Authenticators.BIOMETRIC_STRONG or
                            BiometricManager.Authenticators.DEVICE_CREDENTIAL,
                    )
                    .build()
                prompt.authenticate(info)
            }
        }
    }

    private fun buildWalletStateJson(): JSONObject {
        val snap: WalletSnapshot = core.getWalletSnapshot()
        val railMode = runCatching { core.getRailMode() }.getOrElse { RailMode.DEMO }
        val demoMode = railMode == RailMode.DEMO

        val cardsArr = JSONArray()
        snap.cards.forEach { cardsArr.put(cardToJson(it)) }

        val contactsArr = JSONArray()
        snap.contacts.forEach { contactsArr.put(contactToJson(it)) }

        val txArr = JSONArray()
        snap.transactions.forEach { txArr.put(transactionToJson(it)) }

        val billsArr = JSONArray()
        snap.recurringBills.forEach { billsArr.put(billToJson(it)) }

        return JSONObject()
            .put("demo_mode", demoMode)
            .put("rail_mode", if (demoMode) "DEMO" else "SMART_HANDOFF")
            .put("privacy_context_shared", false)
            .put("total_balance_tiyin", snap.totalBalanceTiyin)
            .put("cards", cardsArr)
            .put("contacts", contactsArr)
            .put("transactions", txArr)
            .put("recurring_bills", billsArr)
    }

    private fun startNativeModelDownload(requestedModelId: String?, allowMetered: Boolean) {
        if (modelDownloadJob?.isActive == true) return
        val chosenEntry: ModelCatalogEntry = if (!requestedModelId.isNullOrEmpty()) {
            LocalModelManager.findCatalogEntryById(activity, requestedModelId)
        } else {
            LocalModelManager.readCatalogFromAssets(activity)
        } ?: throw IllegalStateException("Каталог models.json не найден")

        downloadModelId = chosenEntry.id
        downloadStateWire = "downloading"
        downloadedBytes = 0L
        downloadTotalBytes = chosenEntry.sizeBytes
        downloadErrorMsg = null
        emitAiStatusEvent()

        modelDownloadJob = scope.launch(Dispatchers.IO) {
            val res = LocalModelManager.downloadAndVerifyLlm(
                context = activity,
                core = core,
                modelId = chosenEntry.id,
                allowMetered = allowMetered,
            ) { state ->
                val now = System.currentTimeMillis()
                when (state) {
                    is ModelDownloadState.Idle -> {
                        downloadStateWire = "idle"
                    }
                    is ModelDownloadState.Downloading -> {
                        downloadStateWire = "downloading"
                        downloadedBytes = state.downloadedBytes
                        downloadTotalBytes = state.totalBytes
                        if (now - lastDownloadEmitMs >= 200L) {
                            lastDownloadEmitMs = now
                            emitAiStatusEvent()
                        }
                    }
                    is ModelDownloadState.Verifying -> {
                        downloadStateWire = "verifying"
                        emitAiStatusEvent()
                    }
                    is ModelDownloadState.Ready -> {
                        downloadStateWire = "ready"
                        downloadedBytes = chosenEntry.sizeBytes
                        downloadErrorMsg = null
                        emitAiStatusEvent()
                    }
                    is ModelDownloadState.Error -> {
                        downloadStateWire = "error"
                        downloadErrorMsg = state.message
                        emitAiStatusEvent()
                    }
                }
            }
            if (res.isSuccess) {
                runCatching { LocalModelManager.loadModelIfPresent(activity, core) }
                downloadStateWire = "ready"
                downloadErrorMsg = null
                emitAiStatusEvent()
            } else {
                downloadStateWire = "error"
                downloadErrorMsg = res.exceptionOrNull()?.message ?: "Ошибка загрузки модели"
                emitAiStatusEvent()
            }
        }
    }

    private fun buildAiStatusJson(): JSONObject {
        val recommended = LocalModelManager.readCatalogFromAssets(activity)
        val llmEntries = LocalModelManager.findCatalogEntriesByKind(activity, "LLM")
        val modelsArr = JSONArray()
        for (entry in llmEntries) {
            val installedFile = LocalModelManager.resolveLocalModelFile(activity, entry)
            modelsArr.put(
                JSONObject()
                    .put("id", entry.id)
                    .put("filename", LocalModelManager.resolveModelFilename(entry))
                    .put("size_bytes", entry.sizeBytes)
                    .put("downloaded", installedFile != null),
            )
        }

        val modelsDir = File(activity.filesDir, "models")
        val targetEntry = recommended ?: llmEntries.firstOrNull()
        val availBytes = LocalModelManager.queryAvailableStorageBytes(modelsDir)
        val preflight = LocalModelManager.evaluateStoragePreflight(
            requiredModelBytes = targetEntry?.sizeBytes ?: 0L,
            existingPartialBytes = 0L,
            availableBytes = availBytes,
        )
        val networkState = LocalModelManager.detectNetworkMeteredState(activity).name

        val llmStatusObj = core.llmStatus()
        var llmStateWire = "not_loaded"
        var loadedModelId: String? = null
        var llmError: String? = null
        when (llmStatusObj) {
            is LlmStatus.NotLoaded -> llmStateWire = "not_loaded"
            is LlmStatus.Loading -> llmStateWire = "loading"
            is LlmStatus.Ready -> {
                llmStateWire = "ready"
                loadedModelId = llmStatusObj.modelId
            }
            is LlmStatus.Failed -> {
                llmStateWire = "failed"
                llmError = llmStatusObj.reason
            }
        }

        val cloudKey = cloudPrefs.getString("cloud_api_key", "")?.trim().orEmpty()
        val cloudBaseUrl = cloudPrefs.getString("cloud_base_url", "https://coarena.ai/api/v1")
            ?.trim().orEmpty().ifEmpty { "https://coarena.ai/api/v1" }
        val cloudModel = cloudPrefs.getString("cloud_model", "gemini-3-8-flash")
            ?.trim().orEmpty().ifEmpty { "gemini-3-8-flash" }

        return JSONObject()
            .put("is_native_android", true)
            .put("llm_status", llmStateWire)
            .put("loaded_model_id", loadedModelId ?: JSONObject.NULL)
            .put("llm_error", llmError ?: JSONObject.NULL)
            .put("recommended_model_id", targetEntry?.id ?: JSONObject.NULL)
            .put("available_models", modelsArr)
            .put("download_state", downloadStateWire)
            .put("download_model_id", downloadModelId ?: JSONObject.NULL)
            .put("downloaded_bytes", downloadedBytes)
            .put("total_bytes", downloadTotalBytes)
            .put("download_error", downloadErrorMsg ?: JSONObject.NULL)
            .put("network_state", networkState)
            .put("storage_available_bytes", preflight.availableBytes)
            .put("storage_required_bytes", preflight.requiredBytes)
            .put("storage_sufficient", preflight.sufficient)
            .put("cloud_configured", cloudKey.isNotEmpty())
            .put("cloud_base_url", cloudBaseUrl)
            .put("cloud_model", cloudModel)
            .put("cloud_key_masked", TiyinWebAssets.maskApiKey(cloudKey))
    }

    private fun buildOfflineChatResponseJson(commandRu: String): JSONObject {
        val snap = core.getWalletSnapshot()
        val loadedModelId = (core.llmStatus() as? LlmStatus.Ready)?.modelId
        val cardSummaries = snap.cards.map { c ->
            val label = c.issuerName?.replace("(TEST_DATA)", "", ignoreCase = true)?.trim()
                ?.ifEmpty { null } ?: TiyinWebAssets.cardNetworkToWire(c.network)
            "$label ••${c.cardLast4}: ${Money.formatTiyinToUzs(c.balanceTiyin)}"
        }
        val contactNames = snap.contacts.map { it.displayName }
        val recentTxs = snap.transactions.take(5).map { tx ->
            val sign = if (tx.direction.uppercase(Locale.ROOT) == "INFLOW") "+" else "−"
            "${tx.merchantOrRecipient}: $sign${Money.formatTiyinToUzs(tx.amountTiyin)}"
        }
        val bills = snap.recurringBills.map { b ->
            "${b.title}: ${Money.formatTiyinToUzs(b.expectedAmountTiyin)} (${b.dueDayOfMonth}-е число)"
        }
        val replyText = TiyinWebAssets.buildOfflineChatReply(
            rawCommand = commandRu,
            totalBalanceUzsFormatted = Money.formatTiyinToUzs(snap.totalBalanceTiyin),
            cardSummaries = cardSummaries,
            contactNames = contactNames,
            recentTxSummaries = recentTxs,
            billSummaries = bills,
            llmLoadedModelId = loadedModelId,
        )
        return JSONObject()
            .put("kind", "AI_REPLY")
            .put("summary_ru", replyText)
            .put("model", loadedModelId ?: "tiyin-offline")
    }

    private fun tryCloudConversationReply(commandRu: String): Pair<String, String>? {
        val apiKey = cloudPrefs.getString("cloud_api_key", "")?.trim().orEmpty()
        if (apiKey.isEmpty()) return null
        val baseUrl = cloudPrefs.getString("cloud_base_url", "https://coarena.ai/api/v1")
            ?.trim()?.trimEnd('/').orEmpty().ifEmpty { "https://coarena.ai/api/v1" }
        val model = cloudPrefs.getString("cloud_model", "gemini-3-8-flash")
            ?.trim().orEmpty().ifEmpty { "gemini-3-8-flash" }
        if (!baseUrl.startsWith("https://")) return null

        return runCatching {
            val endpoint = URL("$baseUrl/chat/completions")
            val conn = (endpoint.openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                connectTimeout = 10_000
                readTimeout = 25_000
                doOutput = true
                setRequestProperty("Content-Type", "application/json")
                setRequestProperty("Authorization", "Bearer $apiKey")
            }
            val payload = JSONObject()
                .put("model", model)
                .put("temperature", 0.3)
                .put("max_tokens", 360)
                .put(
                    "messages",
                    JSONArray()
                        .put(
                            JSONObject()
                                .put("role", "system")
                                .put(
                                    "content",
                                    "Ты Тийин (Tiyin) — вежливый приватный финансовый ассистент для Узбекистана. Отвечай кратко и по делу на русском языке. Никогда не проси номера карт, CVV или пароли.",
                                ),
                        )
                        .put(
                            JSONObject()
                                .put("role", "user")
                                .put("content", commandRu),
                        ),
                )
                .toString()

            conn.outputStream.use { os ->
                os.write(payload.toByteArray(Charsets.UTF_8))
            }
            val code = conn.responseCode
            val stream = if (code in 200..299) conn.inputStream else conn.errorStream
            val bodyStr = stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() }.orEmpty()
            conn.disconnect()
            if (code !in 200..299) return@runCatching null

            val root = JSONObject(bodyStr)
            val content = root
                .optJSONArray("choices")
                ?.optJSONObject(0)
                ?.optJSONObject("message")
                ?.optString("content", "")
                ?.trim()
                .orEmpty()
            if (content.isEmpty()) null else (content to model)
        }.getOrNull()
    }

    private fun buildAnalyticsJson(nowSec: Long): JSONObject {
        val categories = core.getMonthlySpendByCategory(nowSec)
        val snap = core.getWalletSnapshot()

        val catArr = JSONArray()
        categories.forEach { item ->
            catArr.put(
                JSONObject()
                    .put("category", item.category)
                    .put("total_amount_tiyin", item.totalAmountTiyin)
                    .put("tx_count", item.txCount),
            )
        }

        var totalIncomeTiyin = 0L
        var totalSpendTiyin = 0L
        snap.transactions.forEach { tx ->
            if (tx.direction.uppercase(Locale.ROOT) == "INFLOW") {
                totalIncomeTiyin += tx.amountTiyin
            } else {
                totalSpendTiyin += tx.amountTiyin
            }
        }

        val today = Instant.ofEpochSecond(nowSec).atZone(TASHKENT_ZONE).toLocalDate()
        val bucketSums = LinkedHashMap<String, Long>()
        val bucketLabels = ArrayList<Pair<String, String>>()
        for (offset in 6 downTo 0) {
            val day = today.minusDays(offset.toLong())
            val key = day.toString()
            bucketSums[key] = 0L
            bucketLabels.add(key to day.format(SHORT_DAY_FORMATTER))
        }
        snap.transactions.forEach { tx ->
            if (tx.direction.uppercase(Locale.ROOT) != "INFLOW") {
                val txDayKey = Instant.ofEpochSecond(tx.occurredAt)
                    .atZone(TASHKENT_ZONE)
                    .toLocalDate()
                    .toString()
                if (bucketSums.containsKey(txDayKey)) {
                    bucketSums[txDayKey] = (bucketSums[txDayKey] ?: 0L) + tx.amountTiyin
                }
            }
        }
        val weeklyArr = JSONArray()
        bucketLabels.forEach { (key, label) ->
            weeklyArr.put(
                JSONObject()
                    .put("id", key)
                    .put("label", label)
                    .put("amount_tiyin", bucketSums[key] ?: 0L),
            )
        }

        return JSONObject()
            .put("categories", catArr)
            .put("total_income_tiyin", totalIncomeTiyin)
            .put("total_spend_tiyin", totalSpendTiyin)
            .put("weekly_spend", weeklyArr)
    }

    private fun commandProposalToJson(proposal: CommandProposal): JSONObject =
        when (proposal) {
            is CommandProposal.PaymentProposed -> JSONObject()
                .put("kind", "PENDING_PAYMENT")
                .put("summary_ru", proposal.summaryRu)
                .put("pending_tx", pendingTxToJson(proposal.pendingTx))

            is CommandProposal.SpendSummary -> JSONObject()
                .put("kind", "SPEND_REPORT")
                .put("summary_ru", proposal.summaryRu)
                .put("category", proposal.category)
                .put("total_amount_tiyin", proposal.totalAmountTiyin)

            is CommandProposal.Disambiguation -> {
                val cands = JSONArray()
                proposal.candidates.forEach { cands.put(candidateToJson(it)) }
                JSONObject()
                    .put("kind", "DISAMBIGUATION")
                    .put(
                        "summary_ru",
                        "Найдено несколько получателей по запросу «${proposal.alias}». Выберите нужного:",
                    )
                    .put("alias", proposal.alias)
                    .put("candidates", cands)
                    .put("amount_tiyin", proposal.amountTiyin)
            }

            is CommandProposal.BillScheduleProposed -> JSONObject()
                .put("kind", "BILL_SCHEDULE")
                .put("summary_ru", proposal.summaryRu)
                .put("amount_tiyin", proposal.amountTiyin)

            is CommandProposal.NeedsClarification -> JSONObject()
                .put("kind", "NEEDS_CLARIFICATION")
                .put("summary_ru", proposal.questionRu)
        }

    private fun cardToJson(card: Card): JSONObject =
        JSONObject()
            .put("id", card.id)
            .put("pan_masked", card.panMasked)
            .put("card_last4", card.cardLast4)
            .put("network", TiyinWebAssets.cardNetworkToWire(card.network))
            .put("issuer_name", card.issuerName ?: JSONObject.NULL)
            .put("balance_tiyin", card.balanceTiyin)
            .put("is_default", card.isDefault)

    private fun contactToJson(contact: ContactRecord): JSONObject =
        JSONObject()
            .put("id", contact.id)
            .put("display_name", contact.displayName)
            .put("card_pan_masked", contact.cardPanMasked)
            .put("card_token", contact.cardToken)
            .put("network", TiyinWebAssets.cardNetworkToWire(contact.network))
            .put("aliases_ru", JSONArray(contact.aliasesRu))

    private fun candidateToJson(c: ContactCandidate): JSONObject =
        JSONObject()
            .put("contact_id", c.contactId)
            .put("display_name", c.displayName)
            .put("card_pan_masked", c.cardPanMasked)
            .put("network", TiyinWebAssets.cardNetworkToWire(c.network))

    private fun transactionToJson(tx: TransactionRecord): JSONObject =
        JSONObject()
            .put("id", tx.id)
            .put("card_last4", tx.cardLast4)
            .put("direction", tx.direction)
            .put("amount_tiyin", tx.amountTiyin)
            .put("currency", tx.currency)
            .put("category", tx.category)
            .put("merchant_or_recipient", tx.merchantOrRecipient)
            .put("status", tx.status)
            .put("occurred_at", tx.occurredAt)

    private fun billToJson(bill: RecurringBill): JSONObject =
        JSONObject()
            .put("id", bill.id)
            .put("title", bill.title)
            .put("category", bill.category)
            .put("recipient_display", bill.recipientDisplay)
            .put("recipient_token", bill.recipientToken)
            .put("expected_amount_tiyin", bill.expectedAmountTiyin)
            .put("due_day_of_month", bill.dueDayOfMonth)
            .put("next_due_at", bill.nextDueAt)
            .put("last_paid_at", bill.lastPaidAt ?: JSONObject.NULL)

    private fun pendingTxToJson(p: PendingTransaction): JSONObject =
        JSONObject()
            .put("id", p.id)
            .put("source_origin", p.sourceOrigin)
            .put("source_card_id", p.sourceCardId)
            .put("recipient_contact_id", p.recipientContactId ?: JSONObject.NULL)
            .put("recipient_display", p.recipientDisplay)
            .put("recipient_token", p.recipientToken)
            .put("amount_tiyin", p.amountTiyin)
            .put("currency", p.currency)
            .put("requires_biometric", p.requiresBiometric)
            .put("payload_hash", p.payloadHash)
            .put("status", p.status)
            .put("created_at", p.createdAt)
            .put("expires_at", p.expiresAt)

    private fun receiptToJson(r: TransactionReceipt): JSONObject =
        JSONObject()
            .put("transaction_id", r.transactionId)
            .put("pending_tx_id", r.pendingTxId)
            .put("amount_tiyin", r.amountTiyin)
            .put("new_balance_tiyin", r.newBalanceTiyin)
            .put("executed_at", r.executedAt)

    private fun syntheticHandoffReceipt(pending: PendingTransaction, nowSec: Long): JSONObject =
        JSONObject()
            .put("transaction_id", "handoff_${pending.id}")
            .put("pending_tx_id", pending.id)
            .put("amount_tiyin", pending.amountTiyin)
            .put("new_balance_tiyin", 0L)
            .put("executed_at", nowSec)

    private fun parseBodyObject(bodyJson: String): JSONObject {
        val trimmed = bodyJson.trim()
        if (trimmed.isEmpty()) return JSONObject()
        return JSONObject(trimmed)
    }

    private fun requireMethod(actual: String, expected: String) {
        if (actual != expected) {
            throw HttpMethodException("Expected $expected, got $actual")
        }
    }

    private fun formatCoreException(e: CoreException): String {
        val msg = e.message?.trim().orEmpty()
        return if (msg.isNotEmpty()) msg else e.javaClass.simpleName
    }

    private fun errorJson(message: String): String =
        JSONObject().put("error", message).toString()

    private fun startNativeVoiceCapture(): JSONObject {
        val hasAudioPermission = ContextCompat.checkSelfPermission(
            activity,
            Manifest.permission.RECORD_AUDIO,
        ) == PackageManager.PERMISSION_GRANTED
        if (!hasAudioPermission) {
            activity.runOnUiThread {
                ActivityCompat.requestPermissions(
                    activity,
                    arrayOf(Manifest.permission.RECORD_AUDIO),
                    4102,
                )
            }
            return JSONObject()
                .put("ok", false)
                .put("mode", "permission_requested")
                .put("error", "Разрешите доступ к микрофону и повторите")
        }

        stopVoiceCaptureInternal()
        lastVoiceTranscript = ""
        voiceListeningFlag.set(true)

        val hasOfflineStt = OfflineSpeechRecognizer.isReady() ||
            LocalModelManager.resolveExtractedSttModelDir(activity) != null
        if (hasOfflineStt) {
            voiceCaptureJob = scope.launch(Dispatchers.IO) {
                try {
                    AudioCapture(maxDurationSeconds = 8).capturePushToTalkInMemory(
                        shouldContinueRecording = { voiceListeningFlag.get() },
                        onAudioReady = { pcm ->
                            when (val res = OfflineSpeechRecognizer.transcribeInMemory(pcm, 16_000, activity)) {
                                is SttRecognitionResult.Success -> {
                                    lastVoiceTranscript = res.text
                                    emitVoiceEvent("final", res.text)
                                }
                                SttRecognitionResult.Empty -> {
                                    emitVoiceEvent("error", "Речь не распознана")
                                }
                                is SttRecognitionResult.Unavailable -> {
                                    emitVoiceEvent("error", res.reason)
                                }
                            }
                        },
                    )
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    emitVoiceEvent("error", e.message ?: "Ошибка записи микрофона")
                }
            }
            return JSONObject().put("ok", true).put("mode", "sherpa_offline")
        }

        activity.runOnUiThread {
            if (!SpeechRecognizer.isRecognitionAvailable(activity)) {
                emitVoiceEvent("error", "Распознавание речи недоступно на устройстве")
                return@runOnUiThread
            }
            val recognizer = SpeechRecognizer.createSpeechRecognizer(activity)
            platformSpeechRecognizer = recognizer
            recognizer.setRecognitionListener(
                object : RecognitionListener {
                    override fun onReadyForSpeech(params: Bundle?) {}
                    override fun onBeginningOfSpeech() {}
                    override fun onRmsChanged(rmsdB: Float) {}
                    override fun onBufferReceived(buffer: ByteArray?) {}
                    override fun onEndOfSpeech() {}
                    override fun onError(error: Int) {
                        if (voiceListeningFlag.get()) {
                            emitVoiceEvent("error", "Не удалось распознать речь ($error)")
                        }
                    }

                    override fun onResults(results: Bundle?) {
                        val best = results
                            ?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                            ?.firstOrNull()
                            ?.trim()
                            .orEmpty()
                        if (best.isNotEmpty()) {
                            lastVoiceTranscript = best
                            emitVoiceEvent("final", best)
                        }
                    }

                    override fun onPartialResults(partialResults: Bundle?) {
                        val partial = partialResults
                            ?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                            ?.firstOrNull()
                            ?.trim()
                            .orEmpty()
                        if (partial.isNotEmpty()) {
                            lastVoiceTranscript = partial
                            emitVoiceEvent("partial", partial)
                        }
                    }

                    override fun onEvent(eventType: Int, params: Bundle?) {}
                },
            )
            val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
                putExtra(
                    RecognizerIntent.EXTRA_LANGUAGE_MODEL,
                    RecognizerIntent.LANGUAGE_MODEL_FREE_FORM,
                )
                putExtra(RecognizerIntent.EXTRA_LANGUAGE, "ru-RU")
                putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
                putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
            }
            recognizer.startListening(intent)
        }
        return JSONObject().put("ok", true).put("mode", "android_speech_recognizer")
    }

    private fun stopVoiceCaptureInternal(): String {
        voiceListeningFlag.set(false)
        voiceCaptureJob?.cancel()
        voiceCaptureJob = null
        val recognizer = platformSpeechRecognizer
        platformSpeechRecognizer = null
        if (recognizer != null) {
            activity.runOnUiThread {
                runCatching { recognizer.stopListening() }
                runCatching { recognizer.destroy() }
            }
        }
        return lastVoiceTranscript
    }

    private class HttpMethodException(message: String) : IllegalStateException(message)
    private class HttpNotFoundException(message: String) : IllegalStateException(message)
}
