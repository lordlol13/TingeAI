package uz.tingeai.argon.notifications

import android.app.Notification
import android.content.Context
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import androidx.annotation.VisibleForTesting
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import uniffi.argon_core.ArgonCoreInterface
import uniffi.argon_core.CoreException
import uniffi.argon_core.IngestOutcome
import uniffi.argon_core.ReconcileResult
import uz.tingeai.argon.EngineHolder
import uz.tingeai.argon.payments.VerifiedBankRegistry
import java.security.MessageDigest
import java.util.Collections
import java.util.Locale

internal data class ParsedOutgoingDebit(
    val bank: String,
    val amountUzs: Long,
    val rawHash: String
)

data class CapturedNotificationRecord(
    val id: String,
    val sourcePackage: String,
    val title: String,
    val maskedText: String,
    val outcome: String,
    val amountTiyin: Long?,
    val timestampSec: Long
)

object NotificationCaptureStore {
    private const val PREFS_NOTIF = "argon_notification_prefs"
    private const val KEY_CAPTURE_ALL_APPS = "capture_all_apps_enabled"
    private const val MAX_RECORDS = 25

    private val records = Collections.synchronizedList(ArrayList<CapturedNotificationRecord>())
    private val recentCreditHashes = Collections.synchronizedSet(LinkedHashSet<String>())

    fun isCaptureAllAppsEnabled(context: Context): Boolean {
        val prefs = context.applicationContext.getSharedPreferences(PREFS_NOTIF, Context.MODE_PRIVATE)
        return prefs.getBoolean(KEY_CAPTURE_ALL_APPS, true)
    }

    fun setCaptureAllAppsEnabled(context: Context, enabled: Boolean) {
        val prefs = context.applicationContext.getSharedPreferences(PREFS_NOTIF, Context.MODE_PRIVATE)
        prefs.edit().putBoolean(KEY_CAPTURE_ALL_APPS, enabled).apply()
    }

    fun recordEvent(item: CapturedNotificationRecord) {
        synchronized(records) {
            records.add(0, item)
            while (records.size > MAX_RECORDS) {
                records.removeAt(records.lastIndex)
            }
        }
    }

    fun recentEvents(): List<CapturedNotificationRecord> {
        synchronized(records) {
            return records.toList()
        }
    }

    internal fun markCreditSeenIfNew(rawHash: String): Boolean {
        synchronized(recentCreditHashes) {
            if (!recentCreditHashes.add(rawHash)) return false
            while (recentCreditHashes.size > 100) {
                val it = recentCreditHashes.iterator()
                if (it.hasNext()) {
                    it.next()
                    it.remove()
                }
            }
            return true
        }
    }

    @VisibleForTesting
    internal fun clearForTest() {
        synchronized(records) { records.clear() }
        synchronized(recentCreditHashes) { recentCreditHashes.clear() }
    }
}

class ArgonNotificationListenerService : NotificationListenerService() {
    companion object {
        @Volatile
        internal var testCoreProviderOverride: ((android.content.Context) -> ArgonCoreInterface)? = null

        private val OUTGOING_DEBIT_KEYWORDS = listOf(
            "перевод", "переведено", "списание", "списано", "оплата", "оплачено",
            "покупка", "отправлено", "perevod", "spisanie", "oplata", "pokupka",
            "o'tkazma", "otkazma", "yechildi", "to'lov", "tolov", "chiqim",
            "transfer", "debit", "sent", "payment"
        )

        private val INCOMING_OR_BILL_EXCLUSIONS = listOf(
            "пополнение", "зачисление", "получен перевод", "поступило", "входящий перевод",
            "kirim", "to'ldirildi", "toldirildi", "keldi", "счёт за", "счет за", "счёт к оплате", "счет к оплате"
        )

        private val BALANCE_TAIL_MARKERS = listOf(
            "остаток", "ostatok", "баланс", "balans", "qoldiq", "доступно", "balance"
        )

        private val UZS_AMOUNT_REGEX = Regex(
            pattern = """([0-9][0-9\s.,\u00A0]{0,20}[0-9]|[0-9]+)\s*(?:сум|sum|so'm|som|uzs)(?=\s|$|[.,;:!?)])""",
            option = RegexOption.IGNORE_CASE
        )

        private val UZS_DECIMAL_TAIL_REGEX = Regex("""^([0-9.,]+)[.,]([0-9]{1,2})$""")

        private val BANK_AND_SMS_SOURCE_PACKAGES: Set<String> = (
            VerifiedBankRegistry.allBanks.map { it.packageName.lowercase(Locale.US) } +
                listOf(
                    "uz.uzumbank.mobile",
                    "uz.uzum.app",
                    "uz.tbcbank.mobile",
                    "uz.avo.app",
                    "ge.space.app.uzbekistan",
                    "uz.paynet.flagship_mobile",
                    "uz.ipakyulibank.mobile",
                    "uz.ipotekabank.mobile",
                    "uz.nbu.milliy",
                    "uz.sqb.mobile",
                    "uz.anorbank.app",
                    "uz.hamkorbank.mobile",
                    "uz.aloqabank.zoomrad",
                    "uz.agrobank.mobile",
                    "uz.xazna.app",
                    "uz.asakabank.mobile",
                    "uz.ofb.mobile",
                    "uz.tengebank.mobile",
                    "uz.infinbank.mobile",
                    "uz.humans.app",
                    "uz.oson.app",
                    "uz.beepul.app",
                    "com.google.android.apps.messaging",
                    "com.samsung.android.messaging",
                    "com.android.mms",
                    "com.miui.mms",
                    "com.oneplus.mms",
                    "com.huawei.message",
                    "com.vivo.message",
                    "com.oppo.mms",
                    "com.coloros.mms",
                    "com.realme.mms",
                    "com.motorola.messaging",
                    "com.sonyericsson.conversations",
                    "com.textra",
                    "com.simplemobiletools.smsmessenger",
                    "org.fossify.messages"
                )
            ).toSet()

        private val MESSENGER_BANK_BOT_PACKAGES: Set<String> = setOf(
            "org.telegram.messenger",
            "org.telegram.messenger.web",
            "org.telegram.plus",
            "org.thunderdog.challegram",
            "tw.nekomimi.nekogram",
            "com.whatsapp",
            "com.whatsapp.w4b"
        )

        private val INCOMING_CREDIT_KEYWORDS = listOf(
            "пополнение", "зачисление", "зачислено", "получен перевод", "поступило", "входящий перевод",
            "kirim", "to'ldirildi", "toldirildi", "keldi", "popolnenie", "zachislenie"
        )

        private val FINANCIAL_TEXT_KEYWORDS: List<String> = (
            OUTGOING_DEBIT_KEYWORDS +
                INCOMING_OR_BILL_EXCLUSIONS +
                INCOMING_CREDIT_KEYWORDS +
                listOf("счёт", "счет", "квитанц", "карта", "kart", "card", "humo", "uzcard", "payme", "click", "uzum")
            ).distinct()

        internal fun maskSensitiveNotificationText(raw: String): String {
            val maskedPan = raw.replace(Regex("""\b([0-9]{4})[\s-]?[0-9]{4}[\s-]?[0-9]{4}[\s-]?([0-9]{4})\b"""), "$1 **** **** $2")
            return maskedPan.replace(
                Regex("""(?i)(остаток|ostatok|баланс|balans|qoldiq|доступно|balance)([^\n\r]{0,36})"""),
                "$1 [СКРЫТО]"
            )
        }

        internal fun extractIncomingCreditAmountUzs(rawText: String): Long? {
            val lower = rawText.lowercase(Locale.US)
            if (INCOMING_CREDIT_KEYWORDS.none { lower.contains(it) }) return null
            var cutIdx = rawText.length
            for (marker in BALANCE_TAIL_MARKERS) {
                val idx = lower.indexOf(marker)
                if (idx in 1 until cutIdx) {
                    cutIdx = idx
                }
            }
            val headText = rawText.substring(0, cutIdx)
            val match = UZS_AMOUNT_REGEX.find(headText) ?: return null
            return parseUzsWholeAmount(match.groupValues[1])
        }

        internal fun extractCardLast4Hint(rawText: String): String? {
            val m = Regex("""(?i)(?:карт[аы]?|karta|card|\*{2,4}|•{2,4})[\s:*.-]*([0-9]{4})\b""").find(rawText)
            return m?.groupValues?.getOrNull(1)
        }

        internal fun isAllowedSourcePackageCandidate(
            sourcePackage: String,
            title: String?,
            bodyTexts: List<String>
        ): Boolean {
            val pkgLower = sourcePackage.trim().lowercase(Locale.US)
            if (pkgLower.isEmpty()) return false
            if (pkgLower in BANK_AND_SMS_SOURCE_PACKAGES) {
                return true
            }
            if (pkgLower in MESSENGER_BANK_BOT_PACKAGES) {
                if (VerifiedBankRegistry.findByNameOrPackage(title) != null) {
                    return true
                }
                return bodyTexts.any { line ->
                    val lower = line.lowercase(Locale.US)
                    VerifiedBankRegistry.allBanks.any { bank ->
                        bank.aliases.any { alias -> lower.contains(alias) }
                    }
                }
            }
            return false
        }

        internal fun hasCandidateFinancialText(bodyText: String): Boolean {
            if (!UZS_AMOUNT_REGEX.containsMatchIn(bodyText)) return false
            val lower = bodyText.lowercase(Locale.US)
            return FINANCIAL_TEXT_KEYWORDS.any { lower.contains(it) }
        }

        internal fun isCandidateFinancialNotification(
            sourcePackage: String?,
            title: String?,
            bodyTexts: List<String>
        ): Boolean {
            val pkg = sourcePackage?.trim()
            if (pkg.isNullOrEmpty() || bodyTexts.isEmpty()) return false
            if (!isAllowedSourcePackageCandidate(pkg, title, bodyTexts)) return false
            return bodyTexts.any(::hasCandidateFinancialText)
        }

        /**
         * Извлекает непустые тексты из уведомления с поддержкой BigTextStyle,
         * сгруппированных InboxStyle (`EXTRA_TEXT_LINES`), обычного `EXTRA_TEXT` и заголовка.
         */
        internal fun extractNotificationTexts(
            title: CharSequence?,
            bigText: CharSequence?,
            text: CharSequence?,
            textLines: Array<out CharSequence?>?
        ): List<String> {
            val cleanBig = bigText?.toString()?.trim()?.takeIf { it.isNotEmpty() }
            if (cleanBig != null) {
                return listOf(cleanBig)
            }

            val cleanLines = textLines
                ?.mapNotNull { it?.toString()?.trim()?.takeIf(String::isNotEmpty) }
                .orEmpty()
            if (cleanLines.isNotEmpty()) {
                return cleanLines
            }

            val cleanText = text?.toString()?.trim()?.takeIf { it.isNotEmpty() }
            if (cleanText != null) {
                return listOf(cleanText)
            }

            val cleanTitle = title?.toString()?.trim()?.takeIf { it.isNotEmpty() }
            return if (cleanTitle != null) listOf(cleanTitle) else emptyList()
        }

        internal fun computeRawHashSha256(
            sourcePackage: String,
            title: String?,
            rawText: String,
            timestampMs: Long
        ): String {
            val canonical = "$sourcePackage|${title.orEmpty()}|$rawText|$timestampMs"
            val digest = MessageDigest.getInstance("SHA-256").digest(canonical.toByteArray(Charsets.UTF_8))
            return digest.joinToString("") { "%02x".format(it) }
        }

        internal fun resolveBankName(
            sourcePackage: String,
            title: String?,
            rawText: String
        ): String {
            VerifiedBankRegistry.findByPackage(sourcePackage)?.let { return it.displayName }
            when (sourcePackage.lowercase(Locale.US)) {
                "uz.uzumbank.mobile", "uz.uzum.app" -> return "Uzum Bank"
                "uz.tbcbank.mobile" -> return "TBC UZ"
            }
            val titleMatch = VerifiedBankRegistry.findByNameOrPackage(title)
            if (titleMatch != null) return titleMatch.displayName

            val textLower = rawText.lowercase(Locale.US)
            for (bank in VerifiedBankRegistry.allBanks) {
                if (bank.aliases.any { textLower.contains(it) }) {
                    return bank.displayName
                }
            }
            val cleanTitle = title?.trim()?.takeIf { it.isNotEmpty() }
            return cleanTitle ?: sourcePackage
        }

        internal fun parseUzsWholeAmount(rawNumber: String): Long? {
            var cleaned = rawNumber
                .replace("\u00A0", "")
                .replace(" ", "")
                .trim()
            if (cleaned.isEmpty()) return null

            // Отбрасываем дробные тийины вида ".00" / ",00", но сохраняем разделители тысяч "500.000" / "500,000"
            val decimalMatch = UZS_DECIMAL_TAIL_REGEX.matchEntire(cleaned)
            if (decimalMatch != null) {
                cleaned = decimalMatch.groupValues[1]
            }
            val digitsOnly = cleaned.replace(".", "").replace(",", "")
            if (digitsOnly.isEmpty() || !digitsOnly.all(Char::isDigit)) return null
            return digitsOnly.toLongOrNull()?.takeIf { it > 0L }
        }

        internal fun extractOutgoingDebit(
            sourcePackage: String,
            title: String?,
            rawText: String,
            timestampMs: Long
        ): ParsedOutgoingDebit? {
            val lower = rawText.lowercase(Locale.US)
            if (INCOMING_OR_BILL_EXCLUSIONS.any { lower.contains(it) }) {
                return null
            }
            if (OUTGOING_DEBIT_KEYWORDS.none { lower.contains(it) }) {
                return null
            }

            // Ищем сумму до маркера остатка баланса, чтобы не спутать сумму перевода с остатком
            var cutIdx = rawText.length
            for (marker in BALANCE_TAIL_MARKERS) {
                val idx = lower.indexOf(marker)
                if (idx in 1 until cutIdx) {
                    cutIdx = idx
                }
            }
            val headText = rawText.substring(0, cutIdx)
            val match = UZS_AMOUNT_REGEX.find(headText) ?: return null
            val amountUzs = parseUzsWholeAmount(match.groupValues[1]) ?: return null
            val bank = resolveBankName(sourcePackage, title, rawText)
            val rawHash = computeRawHashSha256(sourcePackage, title, rawText, timestampMs)
            return ParsedOutgoingDebit(bank = bank, amountUzs = amountUzs, rawHash = rawHash)
        }
    }

    private val serviceScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    override fun onNotificationPosted(sbn: StatusBarNotification?) {
        val notification = sbn ?: return
        val appContext = applicationContext
        if (notification.packageName == appContext.packageName) return
        val captureAllApps = NotificationCaptureStore.isCaptureAllAppsEnabled(appContext)
        serviceScope.launch {
            processNotification(
                notification = notification,
                coreProvider = {
                    testCoreProviderOverride?.invoke(appContext)
                        ?: EngineHolder.getCoreOnly(appContext)
                },
                onVaultUpdated = { EngineHolder.notifyVaultUpdated() },
                onReconcileConfirmed = { res ->
                    EngineHolder.notifyReconcileConfirmed(
                        pendingTxId = res.pendingTxId,
                        bank = res.bank,
                        amountUzs = res.amountUzs
                    )
                },
                captureAllApps = captureAllApps
            )
        }
    }

    internal suspend fun processNotification(
        notification: StatusBarNotification,
        coreProvider: () -> ArgonCoreInterface,
        onVaultUpdated: () -> Unit,
        onReconcileConfirmed: (ReconcileResult.Confirmed) -> Unit = {},
        captureAllApps: Boolean = false
    ): Boolean {
        val pkg = notification.packageName ?: return false
        val extras = notification.notification.extras ?: return false

        val title = extras.getCharSequence(Notification.EXTRA_TITLE)?.toString()?.trim()
        val bigText = extras.getCharSequence(Notification.EXTRA_BIG_TEXT)
        val text = extras.getCharSequence(Notification.EXTRA_TEXT)
        val textLines = extras.getCharSequenceArray(Notification.EXTRA_TEXT_LINES)

        return processNotificationFields(
            sourcePackage = pkg,
            title = title,
            bigText = bigText,
            text = text,
            textLines = textLines,
            postedEpochSec = notification.postTime / 1000L,
            coreProvider = coreProvider,
            onVaultUpdated = onVaultUpdated,
            postedTimeMs = notification.postTime,
            onReconcileConfirmed = onReconcileConfirmed,
            captureAllApps = captureAllApps
        )
    }

    internal suspend fun processNotificationFields(
        sourcePackage: String?,
        title: String?,
        bigText: CharSequence?,
        text: CharSequence?,
        textLines: Array<out CharSequence?>?,
        postedEpochSec: Long,
        coreProvider: () -> ArgonCoreInterface,
        onVaultUpdated: () -> Unit,
        postedTimeMs: Long = postedEpochSec * 1000L,
        onReconcileConfirmed: (ReconcileResult.Confirmed) -> Unit = {},
        captureAllApps: Boolean = false
    ): Boolean {
        val pkg = sourcePackage ?: return false
        val bodyTexts = extractNotificationTexts(
            title = title,
            bigText = bigText,
            text = text,
            textLines = textLines
        )
        if (bodyTexts.isEmpty()) return false
        val cleanTitle = title?.trim()?.takeIf { it.isNotEmpty() }
        // Предварительная фильтрация пакета и финансового содержимого ДО открытия SQLCipher (EngineHolder.getCoreOnly).
        val passesPackageGate = isAllowedSourcePackageCandidate(pkg, cleanTitle, bodyTexts) || captureAllApps
        if (!passesPackageGate || bodyTexts.none(::hasCandidateFinancialText)) {
            return false
        }

        return try {
            // F3.3 / F3.7 / I-06: передаём заголовок (title) отдельно для фильтрации SMS-отправителей,
            // и никогда не инициализируем языковую модель из фонового сервиса уведомлений.
            val core = coreProvider()
            var anyAccepted = false
            for (bodyText in bodyTexts) {
                if (!hasCandidateFinancialText(bodyText)) continue
                val outgoingDebit = extractOutgoingDebit(
                    sourcePackage = pkg,
                    title = cleanTitle,
                    rawText = bodyText,
                    timestampMs = postedTimeMs
                )
                if (outgoingDebit != null) {
                    val reconcileOutcome = runCatching {
                        core.reconcileIncomingNotification(
                            bank = outgoingDebit.bank,
                            amountUzs = outgoingDebit.amountUzs,
                            timestampMs = postedTimeMs,
                            rawHash = outgoingDebit.rawHash
                        )
                    }.getOrNull()
                    when (reconcileOutcome) {
                        is ReconcileResult.Confirmed -> {
                            anyAccepted = true
                            NotificationCaptureStore.recordEvent(
                                CapturedNotificationRecord(
                                    id = "rec_${outgoingDebit.rawHash.take(10)}",
                                    sourcePackage = pkg,
                                    title = cleanTitle ?: outgoingDebit.bank,
                                    maskedText = maskSensitiveNotificationText(bodyText),
                                    outcome = "RECONCILED",
                                    amountTiyin = outgoingDebit.amountUzs * 100L,
                                    timestampSec = postedEpochSec
                                )
                            )
                            onReconcileConfirmed(reconcileOutcome)
                            continue
                        }
                        is ReconcileResult.DuplicateIgnored -> {
                            continue
                        }
                        is ReconcileResult.NoMatch, null -> Unit
                    }
                }

                var outcome: IngestOutcome = try {
                    core.ingestNotificationWithTitle(
                        sourcePackage = pkg,
                        title = cleanTitle,
                        rawText = bodyText,
                        timestamp = postedEpochSec
                    )
                } catch (_: CoreException.UntrustedNotificationSource) {
                    if (!captureAllApps) {
                        continue
                    }
                    IngestOutcome.IgnoredNotAllowed
                }

                if (outcome is IngestOutcome.IgnoredNotAllowed && captureAllApps) {
                    outcome = runCatching {
                        core.ingestSharedText(rawText = bodyText, timestamp = postedEpochSec)
                    }.getOrDefault(IngestOutcome.IgnoredNotAllowed)
                }

                when (outcome) {
                    is IngestOutcome.RecordedExpense -> {
                        anyAccepted = true
                        NotificationCaptureStore.recordEvent(
                            CapturedNotificationRecord(
                                id = outcome.transactionId,
                                sourcePackage = pkg,
                                title = cleanTitle ?: resolveBankName(pkg, cleanTitle, bodyText),
                                maskedText = maskSensitiveNotificationText(bodyText),
                                outcome = "EXPENSE",
                                amountTiyin = outcome.amountTiyin,
                                timestampSec = postedEpochSec
                            )
                        )
                    }
                    is IngestOutcome.DetectedIncomingBill -> {
                        anyAccepted = true
                        NotificationCaptureStore.recordEvent(
                            CapturedNotificationRecord(
                                id = outcome.chatItemId,
                                sourcePackage = pkg,
                                title = cleanTitle ?: outcome.merchant,
                                maskedText = maskSensitiveNotificationText(bodyText),
                                outcome = "INCOMING_BILL",
                                amountTiyin = outcome.amountTiyin,
                                timestampSec = postedEpochSec
                            )
                        )
                    }
                    is IngestOutcome.UnmatchedNotification, is IngestOutcome.IgnoredNotAllowed -> {
                        if (captureAllApps) {
                            val creditUzs = extractIncomingCreditAmountUzs(bodyText)
                            if (creditUzs != null) {
                                val dedupHash = computeRawHashSha256(pkg, cleanTitle, bodyText, postedEpochSec / 60L)
                                if (NotificationCaptureStore.markCreditSeenIfNew(dedupHash)) {
                                    val cards = runCatching { core.listUserCards() }.getOrDefault(emptyList())
                                    val hintLast4 = extractCardLast4Hint(bodyText)
                                    val targetCard = (if (hintLast4 != null) cards.firstOrNull { it.cardLast4 == hintLast4 } else null)
                                        ?: cards.firstOrNull { it.isDefault }
                                        ?: cards.firstOrNull()
                                    if (targetCard != null) {
                                        val senderLabel = resolveBankName(pkg, cleanTitle, bodyText)
                                        val receipt = runCatching {
                                            core.recordIncomingTransfer(
                                                cardId = targetCard.id,
                                                senderDisplay = senderLabel,
                                                amountTiyin = creditUzs * 100L,
                                                nowTs = postedEpochSec
                                            )
                                        }.getOrNull()
                                        if (receipt != null) {
                                            anyAccepted = true
                                            NotificationCaptureStore.recordEvent(
                                                CapturedNotificationRecord(
                                                    id = receipt.transactionId,
                                                    sourcePackage = pkg,
                                                    title = senderLabel,
                                                    maskedText = maskSensitiveNotificationText(bodyText),
                                                    outcome = "INFLOW",
                                                    amountTiyin = creditUzs * 100L,
                                                    timestampSec = postedEpochSec
                                                )
                                            )
                                        }
                                    }
                                }
                            }
                        }
                    }
                    is IngestOutcome.DuplicateIgnored -> Unit
                }
            }
            if (anyAccepted) {
                onVaultUpdated()
            }
            anyAccepted
        } catch (_: CoreException.UntrustedNotificationSource) {
            // Пакет вне белого списка — штатно игнорируем
            false
        } catch (_: Exception) {
            // Игнорируем сбои без логирования банковского текста в Logcat
            false
        }
    }

    override fun onDestroy() {
        serviceScope.cancel()
        super.onDestroy()
    }
}
