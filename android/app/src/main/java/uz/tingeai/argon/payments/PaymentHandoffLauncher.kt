package uz.tingeai.argon.payments

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.ClipDescription
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.PersistableBundle
import android.widget.Toast
import uniffi.argon_core.ArgonCoreInterface
import uniffi.argon_core.AuthProof
import uniffi.argon_core.ExternalPaymentHandoffPayload
import uniffi.argon_core.HandoffInstruction
import uniffi.argon_core.PaymentRailKind
import uniffi.argon_core.PendingTransaction
import uz.tingeai.argon.util.Money

enum class UzbekBankId {
    UZUM,
    PAYME,
    CLICK,
    TBC,
    AVO,
    PAYNET
}

data class VerifiedBankApp(
    val id: UzbekBankId,
    val displayName: String,
    val packageName: String,
    val deepLinkScheme: String? = null,
    val aliases: List<String> = emptyList()
)

/**
 * Проверенный реестр банковских и платёжных приложений Узбекистана (Google Play package IDs).
 */
object VerifiedBankRegistry {
    val UZUM_BANK = VerifiedBankApp(
        id = UzbekBankId.UZUM,
        displayName = "Uzum Bank",
        packageName = "uz.kapitalbank.android",
        deepLinkScheme = "uzumbank",
        aliases = listOf("uzum", "uzum bank", "uzumbank", "kapital", "kapitalbank", "капиталбанк", "узум")
    )
    val PAYME = VerifiedBankApp(
        id = UzbekBankId.PAYME,
        displayName = "Payme",
        packageName = "uz.dida.payme",
        deepLinkScheme = "payme",
        aliases = listOf("payme", "пейми", "пэйми", "paycom")
    )
    val CLICK = VerifiedBankApp(
        id = UzbekBankId.CLICK,
        displayName = "Click SuperApp",
        packageName = "air.com.ssdsoftwaresolutions.clickuz",
        deepLinkScheme = "clickuz",
        aliases = listOf("click", "click superapp", "click evolution", "клик", "clickuz")
    )
    val TBC_UZ = VerifiedBankApp(
        id = UzbekBankId.TBC,
        displayName = "TBC UZ",
        packageName = "ge.space.app.uzbekistan",
        deepLinkScheme = "tbcuz",
        aliases = listOf("tbc", "tbc uz", "tbc bank", "тбс")
    )
    val AVO_BANK = VerifiedBankApp(
        id = UzbekBankId.AVO,
        displayName = "AVO Bank",
        packageName = "uz.avo.app",
        deepLinkScheme = null,
        aliases = listOf("avo", "avo bank", "аво")
    )
    val PAYNET = VerifiedBankApp(
        id = UzbekBankId.PAYNET,
        displayName = "Paynet",
        packageName = "uz.paynet.flagship_mobile",
        deepLinkScheme = null,
        aliases = listOf("paynet", "пайнет", "пэйнет")
    )

    val allBanks: List<VerifiedBankApp> = listOf(
        UZUM_BANK,
        PAYME,
        CLICK,
        TBC_UZ,
        AVO_BANK,
        PAYNET
    )

    fun findByPackage(packageName: String?): VerifiedBankApp? {
        val clean = packageName?.trim()?.lowercase().orEmpty()
        if (clean.isEmpty()) return null
        return allBanks.firstOrNull { it.packageName.equals(clean, ignoreCase = true) }
    }

    fun findByNameOrPackage(query: String?): VerifiedBankApp? {
        val clean = query?.trim()?.lowercase().orEmpty()
        if (clean.isEmpty()) return null
        findByPackage(clean)?.let { return it }
        return allBanks.firstOrNull { bank ->
            bank.id.name.equals(clean, ignoreCase = true) ||
                bank.displayName.equals(clean, ignoreCase = true) ||
                bank.aliases.any { alias -> clean == alias || clean.contains(alias) }
        }
    }

    fun forRailKind(rail: PaymentRailKind): VerifiedBankApp? {
        return when (rail) {
            PaymentRailKind.UZUM -> UZUM_BANK
            PaymentRailKind.PAYME -> PAYME
            PaymentRailKind.CLICK -> CLICK
            PaymentRailKind.TBC_UZ -> TBC_UZ
            PaymentRailKind.AVO_BANK -> AVO_BANK
            PaymentRailKind.PAYNET -> PAYNET
            PaymentRailKind.MOCK_LEDGER -> null
        }
    }

    fun isPackageInstalled(pm: PackageManager, packageName: String): Boolean {
        return try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                pm.getPackageInfo(packageName, PackageManager.PackageInfoFlags.of(0L))
            } else {
                @Suppress("DEPRECATION")
                pm.getPackageInfo(packageName, 0)
            }
            true
        } catch (_: Throwable) {
            false
        }
    }

    fun installedBanks(context: Context): List<VerifiedBankApp> {
        val pm = context.packageManager
        return allBanks.filter { isPackageInstalled(pm, it.packageName) }
    }
}

data class SmartHandoffRequest(
    val pendingTxId: String,
    val amountUzs: Long,
    val amountTiyin: Long,
    val targetBank: String,
    val recipientLabel: String,
    val recipientCardOrPhone: String,
    val deepLinkUri: String? = null,
    val fallbackUrl: String? = null,
    val packageName: String? = null
)

sealed class SmartHandoffResult {
    data class LaunchedBankApp(
        val bank: VerifiedBankApp,
        val confirmationMessage: String,
        val usedDeepLink: Boolean,
        val copiedToClipboard: Boolean
    ) : SmartHandoffResult()

    data class NeedsBankPicker(
        val request: SmartHandoffRequest,
        val targetBankApp: VerifiedBankApp?,
        val installedBanks: List<VerifiedBankApp>,
        val playStorePackageName: String?,
        val confirmationMessage: String,
        val copiedToClipboard: Boolean
    ) : SmartHandoffResult()

    data class Failed(
        val reason: String,
        val confirmationMessage: String? = null
    ) : SmartHandoffResult()
}

sealed class PaymentHandoffLaunchResult {
    data class LaunchedNativeApp(
        val rail: PaymentRailKind,
        val packageName: String,
        val uri: String
    ) : PaymentHandoffLaunchResult()

    data class LaunchedWebFallback(
        val rail: PaymentRailKind,
        val url: String
    ) : PaymentHandoffLaunchResult()

    data class LaunchedPlayStore(
        val rail: PaymentRailKind,
        val marketUri: String
    ) : PaymentHandoffLaunchResult()

    data class Failed(
        val rail: PaymentRailKind,
        val reason: String
    ) : PaymentHandoffLaunchResult()
}

internal enum class HandoffStepKind {
    NATIVE_APP,
    WEB_FALLBACK,
    PLAY_STORE
}

internal data class HandoffLaunchStep(
    val kind: HandoffStepKind,
    val action: String,
    val uri: String,
    val targetPackage: String? = null
) {
    fun toIntent(addNewTask: Boolean): Intent {
        return Intent(action, Uri.parse(uri)).apply {
            if (!targetPackage.isNullOrBlank()) {
                setPackage(targetPackage)
            }
            if (addNewTask) {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
        }
    }
}

/**
 * Лаунчер внешнего платёжного handoff (1-Tap Smart Bank Handoff) для банков Узбекистана:
 * Uzum Bank, Payme, Click SuperApp, TBC UZ, AVO Bank и Paynet.
 *
 * Поток 1-Tap Smart Handoff:
 * 1) Копирует 16-значный номер карты (или телефон) получателя в `ClipboardManager`
 *    с флагом `ClipDescription.EXTRA_IS_SENSITIVE = true` на Android 13+.
 * 2) Формирует и показывает краткое подтверждение на русском языке
 *    (например, `"Карта скопирована · 500 000 UZS · Открываю Payme"`).
 * 3) Пробует deep-link URI банка (если задан), иначе `PackageManager.getLaunchIntentForPackage`.
 * 4) Если целевое приложение не установлено, возвращает `NeedsBankPicker` со списком
 *    установленных банков Узбекистана из реестра и фолбэком в Google Play.
 */
object PaymentHandoffLauncher {

    private val CONFIRMED_STATUSES = setOf("IN_FLIGHT", "EXECUTED", "PENDING_HANDOFF")

    fun expectedPackageName(rail: PaymentRailKind): String? {
        return VerifiedBankRegistry.forRailKind(rail)?.packageName
    }

    fun expectedDeepLinkScheme(rail: PaymentRailKind): String? {
        return when (rail) {
            PaymentRailKind.CLICK -> "clickuz"
            PaymentRailKind.PAYME -> "payme"
            PaymentRailKind.UZUM -> "uzumbank"
            PaymentRailKind.TBC_UZ -> "tbcuz"
            PaymentRailKind.AVO_BANK -> "avo"
            PaymentRailKind.PAYNET -> "paynet"
            PaymentRailKind.MOCK_LEDGER -> null
        }
    }

    internal fun isConfirmedForHandoff(tx: PendingTransaction): Boolean {
        return tx.amountTiyin > 0L && tx.status in CONFIRMED_STATUSES
    }

    /**
     * Копирует номер карты или телефон получателя в системный буфер обмена с пометкой
     * `ClipDescription.EXTRA_IS_SENSITIVE = true` на Android 13+ (API 33+).
     */
    fun copySensitiveRecipientToClipboard(
        context: Context,
        recipientCardOrPhone: String,
        label: String = "Tiyin recipient"
    ): Boolean {
        val cleanValue = recipientCardOrPhone.trim()
        if (cleanValue.isEmpty()) return false
        val clipboard = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
            ?: return false
        val clip = ClipData.newPlainText(label, cleanValue).apply {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                val extras = description.extras ?: PersistableBundle()
                extras.putBoolean(ClipDescription.EXTRA_IS_SENSITIVE, true)
                description.extras = extras
            }
        }
        clipboard.setPrimaryClip(clip)
        return true
    }

    internal fun isPhoneLikeRecipient(recipientCardOrPhone: String): Boolean {
        val trimmed = recipientCardOrPhone.trim()
        if (trimmed.startsWith("+")) return true
        val digitsOnly = trimmed.filter(Char::isDigit)
        return digitsOnly.length in 9..12 && !trimmed.contains("*")
    }

    fun formatConfirmationMessage(
        recipientCardOrPhone: String,
        amountUzs: Long,
        bankDisplayName: String?
    ): String {
        val copiedLabel = if (isPhoneLikeRecipient(recipientCardOrPhone)) {
            "Номер скопирован"
        } else {
            "Карта скопирована"
        }
        val amountPart = "${Money.formatWithSpaces(amountUzs)} UZS"
        return if (!bankDisplayName.isNullOrBlank()) {
            "$copiedLabel · $amountPart · Открываю $bankDisplayName"
        } else {
            "$copiedLabel · $amountPart · Выберите банк"
        }
    }

    private fun showToastQuietly(context: Context, message: String) {
        runCatching {
            Toast.makeText(context.applicationContext ?: context, message, Toast.LENGTH_SHORT).show()
        }
    }

    private fun buildNativeBankIntent(
        context: Context,
        bank: VerifiedBankApp,
        deepLinkUri: String?
    ): Pair<Intent, Boolean>? {
        val pm = context.packageManager
        val addNewTask = context !is Activity

        val cleanDeepLink = deepLinkUri?.trim()?.takeIf { it.isNotEmpty() }
        if (cleanDeepLink != null) {
            val parsedScheme = runCatching { Uri.parse(cleanDeepLink).scheme }.getOrNull()
            val expectedScheme = bank.deepLinkScheme
            if (expectedScheme == null || expectedScheme.equals(parsedScheme, ignoreCase = true)) {
                val deepIntent = Intent(Intent.ACTION_VIEW, Uri.parse(cleanDeepLink)).apply {
                    setPackage(bank.packageName)
                    if (addNewTask) addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                val canResolveDeep = runCatching { pm.resolveActivity(deepIntent, 0) != null }.getOrDefault(false)
                if (canResolveDeep) {
                    return deepIntent to true
                }
            }
        }

        val launchIntent = runCatching { pm.getLaunchIntentForPackage(bank.packageName) }.getOrNull()
            ?: return null
        if (addNewTask) {
            launchIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        return launchIntent to false
    }

    fun executeSmartHandoffFromInstruction(
        context: Context,
        instruction: HandoffInstruction,
        showToast: Boolean = true
    ): SmartHandoffResult {
        val request = SmartHandoffRequest(
            pendingTxId = instruction.pendingTxId,
            amountUzs = instruction.amountUzs,
            amountTiyin = instruction.amountTiyin,
            targetBank = instruction.targetBank,
            recipientLabel = instruction.recipientLabel,
            recipientCardOrPhone = instruction.recipientCardOrPhone,
            deepLinkUri = instruction.deepLinkUri,
            fallbackUrl = instruction.fallbackUrl,
            packageName = instruction.packageName
        )
        return executeSmartHandoff(context = context, request = request, showToast = showToast)
    }

    /**
     * Выполняет 1-Tap Smart Bank Handoff:
     * 1) Безопасно копирует номер карты/телефон в буфер (`EXTRA_IS_SENSITIVE = true` на API 33+).
     * 2) Пытается открыть целевой банк (deep-link -> `getLaunchIntentForPackage`).
     * 3) Если целевое приложение не установлено или не определено, возвращает `NeedsBankPicker`.
     */
    fun executeSmartHandoff(
        context: Context,
        request: SmartHandoffRequest,
        showToast: Boolean = true
    ): SmartHandoffResult {
        val copied = copySensitiveRecipientToClipboard(context, request.recipientCardOrPhone)
        val targetBank = VerifiedBankRegistry.findByNameOrPackage(request.packageName)
            ?: VerifiedBankRegistry.findByNameOrPackage(request.targetBank)
        val pm = context.packageManager

        if (targetBank != null && VerifiedBankRegistry.isPackageInstalled(pm, targetBank.packageName)) {
            val intentPair = buildNativeBankIntent(context, targetBank, request.deepLinkUri)
            if (intentPair != null) {
                val (launchIntent, usedDeepLink) = intentPair
                val message = formatConfirmationMessage(
                    recipientCardOrPhone = request.recipientCardOrPhone,
                    amountUzs = request.amountUzs,
                    bankDisplayName = targetBank.displayName
                )
                val launched = runCatching {
                    context.startActivity(launchIntent)
                }.isSuccess
                if (launched) {
                    if (showToast) showToastQuietly(context, message)
                    return SmartHandoffResult.LaunchedBankApp(
                        bank = targetBank,
                        confirmationMessage = message,
                        usedDeepLink = usedDeepLink,
                        copiedToClipboard = copied
                    )
                }
            }
        }

        val installed = VerifiedBankRegistry.installedBanks(context)
        val pickerMessage = formatConfirmationMessage(
            recipientCardOrPhone = request.recipientCardOrPhone,
            amountUzs = request.amountUzs,
            bankDisplayName = null
        )
        if (showToast) showToastQuietly(context, pickerMessage)
        return SmartHandoffResult.NeedsBankPicker(
            request = request,
            targetBankApp = targetBank,
            installedBanks = installed,
            playStorePackageName = targetBank?.packageName
                ?: request.packageName?.trim()?.takeIf { it.isNotEmpty() }
                ?: VerifiedBankRegistry.PAYME.packageName,
            confirmationMessage = pickerMessage,
            copiedToClipboard = copied
        )
    }

    fun launchSelectedBankFromPicker(
        context: Context,
        bank: VerifiedBankApp,
        request: SmartHandoffRequest? = null,
        showToast: Boolean = true
    ): SmartHandoffResult {
        val copied = if (request != null) {
            copySensitiveRecipientToClipboard(context, request.recipientCardOrPhone)
        } else {
            false
        }
        val intentPair = buildNativeBankIntent(context, bank, request?.deepLinkUri)
            ?: return SmartHandoffResult.Failed(
                reason = "Не удалось запустить ${bank.displayName}"
            )
        val (launchIntent, usedDeepLink) = intentPair
        val message = if (request != null) {
            formatConfirmationMessage(
                recipientCardOrPhone = request.recipientCardOrPhone,
                amountUzs = request.amountUzs,
                bankDisplayName = bank.displayName
            )
        } else {
            "Открываю ${bank.displayName}"
        }
        return try {
            context.startActivity(launchIntent)
            if (showToast) showToastQuietly(context, message)
            SmartHandoffResult.LaunchedBankApp(
                bank = bank,
                confirmationMessage = message,
                usedDeepLink = usedDeepLink,
                copiedToClipboard = copied
            )
        } catch (e: Exception) {
            SmartHandoffResult.Failed(
                reason = e.message ?: "Не удалось открыть ${bank.displayName}",
                confirmationMessage = message
            )
        }
    }

    fun openPlayStoreForBank(context: Context, packageName: String): Boolean {
        val cleanPkg = packageName.trim()
        if (cleanPkg.isEmpty()) return false
        val addNewTask = context !is Activity
        val uris = listOf(
            "market://details?id=$cleanPkg",
            "https://play.google.com/store/apps/details?id=$cleanPkg"
        )
        for (rawUri in uris) {
            val intent = Intent(Intent.ACTION_VIEW, Uri.parse(rawUri)).apply {
                if (addNewTask) addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            val started = runCatching {
                if (context.packageManager.resolveActivity(intent, 0) != null) {
                    context.startActivity(intent)
                    true
                } else {
                    false
                }
            }.getOrDefault(false)
            if (started) return true
        }
        return false
    }

    internal fun validatePayloadSchemesAndIds(
        rail: PaymentRailKind,
        expectedTxId: String,
        expectedAmountTiyin: Long?,
        expectedPayloadHash: String?,
        payload: ExternalPaymentHandoffPayload
    ): String? {
        if (rail == PaymentRailKind.MOCK_LEDGER) {
            return "MockLedger не поддерживает внешний deep-link"
        }
        if (payload.rail != rail) {
            return "Несоответствие платёжной рельсы: ${payload.rail} != $rail"
        }
        if (payload.pendingTxId != expectedTxId) {
            return "Несовпадение идентификатора транзакции для handoff"
        }
        if (expectedPayloadHash != null && payload.payloadHash != expectedPayloadHash) {
            return "Несовпадение хеша транзакции для handoff"
        }
        if (payload.amountTiyin <= 0L || (expectedAmountTiyin != null && payload.amountTiyin != expectedAmountTiyin)) {
            return "Некорректная сумма транзакции для handoff"
        }
        val expectedScheme = expectedDeepLinkScheme(rail)
        if (expectedScheme == null || !payload.deepLinkUri.startsWith("$expectedScheme://", ignoreCase = true)) {
            return "Недопустимая схема deep-link для $rail"
        }
        if (!payload.fallbackUrl.startsWith("https://", ignoreCase = true)) {
            return "Небезопасный URL фолбэка (требуется HTTPS)"
        }
        return null
    }

    internal fun validateHandoffPayload(
        rail: PaymentRailKind,
        tx: PendingTransaction,
        payload: ExternalPaymentHandoffPayload
    ): String? {
        if (!isConfirmedForHandoff(tx)) {
            return "Платёж не подтверждён (${tx.status}); внешний переход запрещён"
        }
        return validatePayloadSchemesAndIds(
            rail = rail,
            expectedTxId = tx.id,
            expectedAmountTiyin = tx.amountTiyin,
            expectedPayloadHash = tx.payloadHash,
            payload = payload
        )
    }

    fun prepareSignedHandoffPayload(
        core: ArgonCoreInterface,
        pendingTxId: String,
        rail: PaymentRailKind,
        authProof: AuthProof,
        nowTs: Long = System.currentTimeMillis() / 1000L
    ): Result<ExternalPaymentHandoffPayload> {
        if (rail == PaymentRailKind.MOCK_LEDGER) {
            return Result.failure(IllegalArgumentException("MockLedger не является внешней платёжной рельсой"))
        }
        if (pendingTxId.isBlank()) {
            return Result.failure(IllegalArgumentException("Идентификатор транзакции пуст"))
        }
        if (authProof is AuthProof.BiometricOrButtonConfirmed && authProof.keystoreSignatureHex.isBlank()) {
            return Result.failure(SecurityException("Отсутствует криптографическая подпись подтверждения"))
        }
        return try {
            val payload = core.prepareExternalHandoff(pendingTxId, rail, authProof, nowTs)
            val err = validatePayloadSchemesAndIds(
                rail = rail,
                expectedTxId = pendingTxId,
                expectedAmountTiyin = null,
                expectedPayloadHash = null,
                payload = payload
            )
            if (err != null) Result.failure(SecurityException(err)) else Result.success(payload)
        } catch (e: Exception) {
            Result.failure(e)
        }
    }

    fun prepareAndBuildPayload(
        core: ArgonCoreInterface,
        rail: PaymentRailKind,
        confirmedTx: PendingTransaction
    ): Result<ExternalPaymentHandoffPayload> {
        if (rail == PaymentRailKind.MOCK_LEDGER) {
            return Result.failure(IllegalArgumentException("MockLedger не является внешней платёжной рельсой"))
        }
        if (!isConfirmedForHandoff(confirmedTx)) {
            return Result.failure(
                SecurityException("Платёж ${confirmedTx.id} не подтверждён (status=${confirmedTx.status})")
            )
        }
        return try {
            val payload = core.buildExternalPaymentHandoff(rail, confirmedTx)
            val validationErr = validateHandoffPayload(rail, confirmedTx, payload)
            if (validationErr != null) {
                Result.failure(SecurityException(validationErr))
            } else {
                Result.success(payload)
            }
        } catch (e: Exception) {
            Result.failure(e)
        }
    }

    internal fun buildLaunchSteps(payload: ExternalPaymentHandoffPayload): List<HandoffLaunchStep> {
        val steps = ArrayList<HandoffLaunchStep>(4)
        val pkg = payload.packageName.trim().ifEmpty { expectedPackageName(payload.rail).orEmpty() }
        if (payload.deepLinkUri.isNotBlank()) {
            steps.add(
                HandoffLaunchStep(
                    kind = HandoffStepKind.NATIVE_APP,
                    action = Intent.ACTION_VIEW,
                    uri = payload.deepLinkUri,
                    targetPackage = pkg.ifEmpty { null }
                )
            )
        }
        if (payload.fallbackUrl.startsWith("https://", ignoreCase = true)) {
            steps.add(
                HandoffLaunchStep(
                    kind = HandoffStepKind.WEB_FALLBACK,
                    action = Intent.ACTION_VIEW,
                    uri = payload.fallbackUrl,
                    targetPackage = null
                )
            )
        }
        if (pkg.isNotEmpty()) {
            steps.add(
                HandoffLaunchStep(
                    kind = HandoffStepKind.PLAY_STORE,
                    action = Intent.ACTION_VIEW,
                    uri = "market://details?id=$pkg",
                    targetPackage = null
                )
            )
            steps.add(
                HandoffLaunchStep(
                    kind = HandoffStepKind.PLAY_STORE,
                    action = Intent.ACTION_VIEW,
                    uri = "https://play.google.com/store/apps/details?id=$pkg",
                    targetPackage = null
                )
            )
        }
        return steps
    }

    fun isRailAppInstalled(context: Context, rail: PaymentRailKind): Boolean {
        val pkg = expectedPackageName(rail) ?: return false
        return VerifiedBankRegistry.isPackageInstalled(context.packageManager, pkg)
    }

    fun launchSignedHandoff(
        context: Context,
        core: ArgonCoreInterface,
        pendingTxId: String,
        rail: PaymentRailKind,
        authProof: AuthProof,
        nowTs: Long = System.currentTimeMillis() / 1000L
    ): PaymentHandoffLaunchResult {
        val payload = prepareSignedHandoffPayload(core, pendingTxId, rail, authProof, nowTs).getOrElse { err ->
            return PaymentHandoffLaunchResult.Failed(
                rail = rail,
                reason = err.message ?: "Ошибка подтверждения внешнего платежа"
            )
        }
        return launchPayload(context, rail, payload)
    }

    fun launchConfirmedHandoff(
        context: Context,
        core: ArgonCoreInterface,
        rail: PaymentRailKind,
        confirmedTx: PendingTransaction
    ): PaymentHandoffLaunchResult {
        val payload = prepareAndBuildPayload(core, rail, confirmedTx).getOrElse { err ->
            return PaymentHandoffLaunchResult.Failed(
                rail = rail,
                reason = err.message ?: "Ошибка подготовки внешнего платежа"
            )
        }
        return launchPayload(context, rail, payload)
    }

    private fun launchPayload(
        context: Context,
        rail: PaymentRailKind,
        payload: ExternalPaymentHandoffPayload
    ): PaymentHandoffLaunchResult {
        val steps = buildLaunchSteps(payload)
        val addNewTask = context !is Activity
        val pm = context.packageManager
        return executeLaunchSteps(
            rail = rail,
            steps = steps,
            canResolve = { step ->
                try {
                    pm.resolveActivity(step.toIntent(addNewTask), 0) != null
                } catch (_: Throwable) {
                    false
                }
            },
            startStep = { step ->
                context.startActivity(step.toIntent(addNewTask))
            }
        )
    }

    internal fun executeLaunchSteps(
        rail: PaymentRailKind,
        steps: List<HandoffLaunchStep>,
        canResolve: (HandoffLaunchStep) -> Boolean,
        startStep: (HandoffLaunchStep) -> Unit
    ): PaymentHandoffLaunchResult {
        for (step in steps) {
            val resolvable = try {
                canResolve(step)
            } catch (_: Throwable) {
                false
            }
            if (!resolvable) continue
            try {
                startStep(step)
                return when (step.kind) {
                    HandoffStepKind.NATIVE_APP -> PaymentHandoffLaunchResult.LaunchedNativeApp(
                        rail = rail,
                        packageName = step.targetPackage.orEmpty(),
                        uri = step.uri
                    )
                    HandoffStepKind.WEB_FALLBACK -> PaymentHandoffLaunchResult.LaunchedWebFallback(
                        rail = rail,
                        url = step.uri
                    )
                    HandoffStepKind.PLAY_STORE -> PaymentHandoffLaunchResult.LaunchedPlayStore(
                        rail = rail,
                        marketUri = step.uri
                    )
                }
            } catch (_: ActivityNotFoundException) {
                continue
            } catch (_: SecurityException) {
                continue
            } catch (_: IllegalStateException) {
                continue
            } catch (_: RuntimeException) {
                continue
            }
        }
        return PaymentHandoffLaunchResult.Failed(
            rail = rail,
            reason = "Не найдено приложение или браузер для запуска платежа ($rail)"
        )
    }
}
