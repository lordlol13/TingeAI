package uz.tingeai.argon.ui.components

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricPrompt
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.ContextCompat
import androidx.fragment.app.FragmentActivity
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import uniffi.argon_core.ArgonCore
import uniffi.argon_core.AuthProof
import uniffi.argon_core.Card
import uniffi.argon_core.CategorySpendSummary
import uniffi.argon_core.ChatItem
import uniffi.argon_core.ConfirmTransferOutcome
import uniffi.argon_core.ContactRecord
import uniffi.argon_core.HandoffInstruction
import uniffi.argon_core.PendingTransaction
import uniffi.argon_core.RailMode
import uniffi.argon_core.RecurringBill
import uniffi.argon_core.SpeakerProfileInfo
import uniffi.argon_core.TransactionRecord
import uz.tingeai.argon.payments.PaymentHandoffLauncher
import uz.tingeai.argon.payments.SmartHandoffResult
import uz.tingeai.argon.security.ConfirmationSigner
import uz.tingeai.argon.util.Money
import java.security.Signature
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.temporal.ChronoUnit
import java.util.Locale

internal data class InitialWalletSnapshot(
    val cards: List<Card>,
    val totalBalanceTiyin: Long,
    val contacts: List<ContactRecord>,
    val transactions: List<TransactionRecord>,
    val monthlySpend: List<CategorySpendSummary> = emptyList(),
    val chatFeed: List<ChatItem> = emptyList(),
    val recurringBills: List<RecurringBill> = emptyList(),
    val speakerProfile: SpeakerProfileInfo? = null,
    val railMode: RailMode = RailMode.SMART_HANDOFF
) {
    val totalMonthlySpendTiyin: Long
        get() = monthlySpend.sumOf { it.totalAmountTiyin }
}

internal fun parseUzsToTiyinChecked(rawUzs: String): Long? {
    val digits = rawUzs.replace(" ", "").replace("\u00A0", "").trim()
    if (digits.isEmpty() || !digits.all { it.isDigit() }) return null
    val uzs = digits.toLongOrNull() ?: return null
    if (uzs <= 0L || uzs > Long.MAX_VALUE / 100L) return null
    return uzs * 100L
}

private val TASHKENT_ZONE: ZoneId = ZoneId.of("Asia/Tashkent")
private val DATE_HEADER_FORMATTER: DateTimeFormatter =
    DateTimeFormatter.ofPattern("d MMMM yyyy", Locale.forLanguageTag("ru"))

internal fun formatTashkentDateLabel(epochSec: Long, nowEpochSec: Long): String {
    val txDate = Instant.ofEpochSecond(epochSec).atZone(TASHKENT_ZONE).toLocalDate()
    val today = Instant.ofEpochSecond(nowEpochSec).atZone(TASHKENT_ZONE).toLocalDate()
    return when (ChronoUnit.DAYS.between(txDate, today)) {
        0L -> "Сегодня"
        1L -> "Вчера"
        else -> txDate.format(DATE_HEADER_FORMATTER)
    }
}

internal fun formatTashkentDateTimeShort(epochSec: Long): String {
    val dt = Instant.ofEpochSecond(epochSec).atZone(TASHKENT_ZONE).toLocalDateTime()
    return "%02d.%02d %02d:%02d".format(
        Locale.US,
        dt.dayOfMonth,
        dt.monthValue,
        dt.hour,
        dt.minute
    )
}

internal sealed class BiometricConfirmOutcome {
    data class DemoMessage(val message: String) : BiometricConfirmOutcome()
    data class SmartHandoff(val instruction: HandoffInstruction) : BiometricConfirmOutcome()
}

internal fun executeConfirmedPendingTxImmediateSync(
    core: ArgonCore,
    pending: PendingTransaction,
    targetBank: String? = null
): BiometricConfirmOutcome {
    val nowMs = System.currentTimeMillis()
    ConfirmationSigner.ensureRegisteredWithCore(core)
    val sigHex = ConfirmationSigner.signPayloadHashHex(pending.payloadHash)
    return when (
        val outcome = core.confirmTransfer(
            pendingTxId = pending.id,
            targetBank = targetBank,
            authProof = AuthProof.BiometricOrButtonConfirmed(
                signedPayloadHash = pending.payloadHash,
                keystoreSignatureHex = sigHex
            ),
            nowMs = nowMs
        )
    ) {
        is ConfirmTransferOutcome.DemoExecuted -> BiometricConfirmOutcome.DemoMessage(
            "Выполнено: ${Money.formatTiyinToUzs(outcome.receipt.amountTiyin)} -> ${pending.recipientDisplay}"
        )
        is ConfirmTransferOutcome.SmartHandoff -> BiometricConfirmOutcome.SmartHandoff(outcome.instruction)
    }
}

internal fun executeConfirmedPendingTxWithBiometricSignatureSync(
    core: ArgonCore,
    pending: PendingTransaction,
    unlockedSignature: Signature,
    targetBank: String? = null
): BiometricConfirmOutcome {
    val nowMs = System.currentTimeMillis()
    val sigHex = ConfirmationSigner.completeBiometricSignatureHex(unlockedSignature, pending.payloadHash)
    ConfirmationSigner.ensureBiometricKeyRegisteredWithCore(core)
    return when (
        val outcome = core.confirmTransfer(
            pendingTxId = pending.id,
            targetBank = targetBank,
            authProof = AuthProof.BiometricOrButtonConfirmed(
                signedPayloadHash = pending.payloadHash,
                keystoreSignatureHex = sigHex
            ),
            nowMs = nowMs
        )
    ) {
        is ConfirmTransferOutcome.DemoExecuted -> BiometricConfirmOutcome.DemoMessage(
            "Выполнено: ${Money.formatTiyinToUzs(outcome.receipt.amountTiyin)} -> ${pending.recipientDisplay}"
        )
        is ConfirmTransferOutcome.SmartHandoff -> BiometricConfirmOutcome.SmartHandoff(outcome.instruction)
    }
}

private fun dispatchConfirmOutcome(
    activity: FragmentActivity?,
    outcome: BiometricConfirmOutcome,
    onSuccess: (String) -> Unit,
    onSmartHandoff: ((HandoffInstruction) -> Unit)?,
    onError: (String) -> Unit
) {
    when (outcome) {
        is BiometricConfirmOutcome.DemoMessage -> onSuccess(outcome.message)
        is BiometricConfirmOutcome.SmartHandoff -> {
            if (onSmartHandoff != null) {
                onSmartHandoff(outcome.instruction)
            } else if (activity != null) {
                when (val res = PaymentHandoffLauncher.executeSmartHandoffFromInstruction(activity, outcome.instruction)) {
                    is SmartHandoffResult.LaunchedBankApp -> onSuccess(res.confirmationMessage)
                    is SmartHandoffResult.NeedsBankPicker -> onSuccess(res.confirmationMessage)
                    is SmartHandoffResult.Failed -> onError(res.reason)
                }
            } else {
                onSuccess("Перевод подготовлен для ${outcome.instruction.targetBank.ifBlank { "банка" }}")
            }
        }
    }
}

internal fun launchBiometricConfirmAndExecute(
    activity: FragmentActivity?,
    scope: CoroutineScope,
    core: ArgonCore,
    pending: PendingTransaction,
    targetBank: String? = null,
    onSmartHandoff: ((HandoffInstruction) -> Unit)? = null,
    onSuccess: (String) -> Unit,
    onError: (String) -> Unit
) {
    val runImmediate = {
        scope.launch {
            try {
                val outcome = withContext(Dispatchers.IO) {
                    executeConfirmedPendingTxImmediateSync(
                        core = core,
                        pending = pending,
                        targetBank = targetBank
                    )
                }
                dispatchConfirmOutcome(activity, outcome, onSuccess, onSmartHandoff, onError)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                onError(e.message ?: "Ошибка подтверждения")
            }
        }
        Unit
    }

    if (pending.requiresBiometric) {
        if (activity == null) {
            onError("Требуется биометрическое подтверждение на активном экране")
            return
        }

        val bioManager = BiometricManager.from(activity)
        val executor = ContextCompat.getMainExecutor(activity)
        val subtitle = "${pending.recipientDisplay} — ${Money.formatTiyinToUzs(pending.amountTiyin)}"

        // Приоритетный путь: аппаратная привязка BiometricPrompt.CryptoObject к ключу P-256 (BIOMETRIC_STRONG)
        val canStrongBio = bioManager.canAuthenticate(BiometricManager.Authenticators.BIOMETRIC_STRONG) ==
            BiometricManager.BIOMETRIC_SUCCESS
        val bioSignature = if (canStrongBio) ConfirmationSigner.prepareBiometricSignature() else null

        if (canStrongBio && bioSignature != null) {
            val prompt = BiometricPrompt(
                activity,
                executor,
                object : BiometricPrompt.AuthenticationCallback() {
                    override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
                        val unlockedSig = result.cryptoObject?.signature
                        if (unlockedSig == null) {
                            onError("Аппаратная биометрическая подпись недоступна")
                            return
                        }
                        scope.launch {
                            try {
                                val outcome = withContext(Dispatchers.IO) {
                                    executeConfirmedPendingTxWithBiometricSignatureSync(
                                        core = core,
                                        pending = pending,
                                        unlockedSignature = unlockedSig,
                                        targetBank = targetBank
                                    )
                                }
                                dispatchConfirmOutcome(activity, outcome, onSuccess, onSmartHandoff, onError)
                            } catch (e: CancellationException) {
                                throw e
                            } catch (e: Exception) {
                                onError(e.message ?: "Ошибка подтверждения")
                            }
                        }
                    }

                    override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
                        onError("Подтверждение отменено: $errString")
                    }
                }
            )
            val promptInfo = BiometricPrompt.PromptInfo.Builder()
                .setTitle("Подтвердите платёж в Tiyin")
                .setSubtitle(subtitle)
                .setAllowedAuthenticators(BiometricManager.Authenticators.BIOMETRIC_STRONG)
                .setNegativeButtonText("Отмена")
                .build()
            prompt.authenticate(promptInfo, BiometricPrompt.CryptoObject(bioSignature))
            return
        }

        // Фолбэк на DEVICE_CREDENTIAL (PIN/графический ключ устройства), когда BIOMETRIC_STRONG недоступна
        val canDeviceCredential = bioManager.canAuthenticate(
            BiometricManager.Authenticators.BIOMETRIC_STRONG or
                BiometricManager.Authenticators.DEVICE_CREDENTIAL
        ) == BiometricManager.BIOMETRIC_SUCCESS

        if (!canDeviceCredential) {
            onError("Настройте биометрию или PIN устройства для подтверждения платежа")
            return
        }

        val fallbackPrompt = BiometricPrompt(
            activity,
            executor,
            object : BiometricPrompt.AuthenticationCallback() {
                override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
                    runImmediate()
                }

                override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
                    onError("Подтверждение отменено: $errString")
                }
            }
        )
        val fallbackPromptInfo = BiometricPrompt.PromptInfo.Builder()
            .setTitle("Подтвердите платёж в Tiyin")
            .setSubtitle(subtitle)
            .setAllowedAuthenticators(
                BiometricManager.Authenticators.BIOMETRIC_STRONG or
                    BiometricManager.Authenticators.DEVICE_CREDENTIAL
            )
            .build()
        fallbackPrompt.authenticate(fallbackPromptInfo)
        return
    }
    runImmediate()
}

internal class AvatarCacheStore<T : Any>(
    private val maxCroppedBudget: Int,
    private val maxFullBudget: Int,
    private val sizeOf: (T) -> Int
) {
    private val lock = Any()
    private var croppedSize = 0
    private var fullSize = 0
    private val cropped = LinkedHashMap<String, T>(32, 0.75f, true)
    private val fullSheets = LinkedHashMap<String, T>(16, 0.75f, true)
    private val missingAssets = HashSet<String>()

    private fun trimToBudget(map: LinkedHashMap<String, T>, currentTotal: Int, maxBudget: Int): Int {
        var total = currentTotal
        val iter = map.entries.iterator()
        while (total > maxBudget && iter.hasNext()) {
            val eldest = iter.next()
            total -= sizeOf(eldest.value).coerceAtLeast(1)
            iter.remove()
        }
        return total
    }

    fun clear() = synchronized(lock) {
        cropped.clear()
        fullSheets.clear()
        missingAssets.clear()
        croppedSize = 0
        fullSize = 0
    }

    fun isMissingCached(assetPath: String): Boolean = synchronized(lock) {
        missingAssets.contains(assetPath)
    }

    fun getCached(cacheKey: String, assetPath: String): T? = synchronized(lock) {
        if (missingAssets.contains(assetPath)) return null
        cropped[cacheKey]
    }

    fun getOrLoad(
        cacheKey: String,
        assetPath: String,
        loadFull: () -> T?,
        crop: (T) -> T?
    ): T? {
        synchronized(lock) {
            if (missingAssets.contains(assetPath)) return null
            cropped[cacheKey]?.let { return it }
        }

        val full = synchronized(lock) { fullSheets[assetPath] } ?: run {
            val loaded = try {
                loadFull()
            } catch (_: Exception) {
                null
            }
            if (loaded == null) {
                synchronized(lock) { missingAssets.add(assetPath) }
                return null
            }
            synchronized(lock) {
                fullSheets[assetPath]?.let { it } ?: run {
                    fullSheets[assetPath] = loaded
                    fullSize += sizeOf(loaded).coerceAtLeast(1)
                    fullSize = trimToBudget(fullSheets, fullSize, maxFullBudget)
                    loaded
                }
            }
        }

        val result = crop(full) ?: return null
        synchronized(lock) {
            if (!cropped.containsKey(cacheKey)) {
                cropped[cacheKey] = result
                croppedSize += sizeOf(result).coerceAtLeast(1)
                croppedSize = trimToBudget(cropped, croppedSize, maxCroppedBudget)
            }
        }
        return result
    }
}

object AvatarBitmapCache {
    private val store = AvatarCacheStore<Bitmap>(
        maxCroppedBudget = 1024 * 16,
        maxFullBudget = 1024 * 12,
        sizeOf = { bmp -> (bmp.byteCount / 1024).coerceAtLeast(1) }
    )

    internal fun clearForTests() = store.clear()

    internal fun isMissingCached(assetPath: String): Boolean = store.isMissingCached(assetPath)

    internal fun getCachedOnly(
        assetPath: String,
        cropFractionX: Float,
        cropFractionY: Float,
        cropWidthFraction: Float,
        cropHeightFraction: Float
    ): Bitmap? {
        val cacheKey = "$assetPath:$cropFractionX:$cropFractionY:$cropWidthFraction:$cropHeightFraction"
        return store.getCached(cacheKey, assetPath)
    }

    fun getOrDecode(
        context: Context,
        assetPath: String,
        cropFractionX: Float,
        cropFractionY: Float,
        cropWidthFraction: Float,
        cropHeightFraction: Float
    ): Bitmap? {
        val cacheKey = "$assetPath:$cropFractionX:$cropFractionY:$cropWidthFraction:$cropHeightFraction"
        return store.getOrLoad(
            cacheKey = cacheKey,
            assetPath = assetPath,
            loadFull = {
                context.assets.open(assetPath).use { stream ->
                    BitmapFactory.decodeStream(stream)
                }
            },
            crop = { full ->
                if (full.width <= 0 || full.height <= 0) {
                    null
                } else if (cropWidthFraction < 0.99f || cropHeightFraction < 0.99f) {
                    val x = (full.width * cropFractionX).toInt().coerceIn(0, full.width - 1)
                    val y = (full.height * cropFractionY).toInt().coerceIn(0, full.height - 1)
                    val w = (full.width * cropWidthFraction).toInt().coerceIn(1, full.width - x)
                    val h = (full.height * cropHeightFraction).toInt().coerceIn(1, full.height - y)
                    Bitmap.createBitmap(full, x, y, w, h)
                } else {
                    full
                }
            }
        )
    }
}

@Composable
fun FigmaAssetAvatar(
    assetPath: String,
    size: Dp,
    fallbackEmoji: String,
    cropFractionX: Float = 0f,
    cropFractionY: Float = 0f,
    cropWidthFraction: Float = 1f,
    cropHeightFraction: Float = 1f,
    contentDescription: String? = null
) {
    val context = LocalContext.current
    val cached = remember(assetPath, cropFractionX, cropFractionY, cropWidthFraction, cropHeightFraction) {
        AvatarBitmapCache.getCachedOnly(
            assetPath = assetPath,
            cropFractionX = cropFractionX,
            cropFractionY = cropFractionY,
            cropWidthFraction = cropWidthFraction,
            cropHeightFraction = cropHeightFraction
        )
    }
    val bitmap: Bitmap? by produceState(
        initialValue = cached,
        assetPath,
        cropFractionX,
        cropFractionY,
        cropWidthFraction,
        cropHeightFraction
    ) {
        if (value == null && !AvatarBitmapCache.isMissingCached(assetPath)) {
            value = withContext(Dispatchers.IO) {
                AvatarBitmapCache.getOrDecode(
                    context = context,
                    assetPath = assetPath,
                    cropFractionX = cropFractionX,
                    cropFractionY = cropFractionY,
                    cropWidthFraction = cropWidthFraction,
                    cropHeightFraction = cropHeightFraction
                )
            }
        }
    }

    val resolvedBitmap = bitmap
    if (resolvedBitmap != null) {
        Image(
            bitmap = resolvedBitmap.asImageBitmap(),
            contentDescription = contentDescription,
            contentScale = ContentScale.Crop,
            modifier = Modifier
                .size(size)
                .clip(CircleShape)
        )
    } else {
        Box(
            modifier = Modifier
                .size(size)
                .clip(CircleShape)
                .background(Color.White.copy(alpha = 0.25f)),
            contentAlignment = Alignment.Center
        ) {
            Text(fallbackEmoji, fontSize = (size.value * 0.45f).sp)
        }
    }
}

@Composable
fun FigmaRecentTxRow(
    iconBg: Color,
    iconEmoji: String,
    title: String,
    subtitle: String,
    amount: String,
    isInflow: Boolean
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .height(55.dp),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically
    ) {
        Row(
            horizontalArrangement = Arrangement.spacedBy(9.dp),
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier.weight(1f)
        ) {
            Box(
                modifier = Modifier
                    .size(38.dp)
                    .clip(CircleShape)
                    .background(iconBg),
                contentAlignment = Alignment.Center
            ) {
                Text(iconEmoji, fontSize = 18.sp)
            }

            Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
                Text(
                    text = title,
                    color = Color(0xFF222A2A),
                    fontSize = 16.sp,
                    fontWeight = FontWeight.Normal,
                    letterSpacing = (-0.4).sp,
                    maxLines = 1
                )
                Text(
                    text = subtitle,
                    color = Color(0xFF222A2A).copy(alpha = 0.7f),
                    fontSize = 12.sp,
                    fontWeight = FontWeight.Normal,
                    maxLines = 1
                )
            }
        }

        Text(
            text = amount,
            color = if (isInflow) Color(0xFF1B5E20) else Color(0xFF222A2A),
            fontSize = 15.sp,
            fontWeight = FontWeight.Medium
        )
    }
}

@Composable
fun FigmaTxHistoryCard(
    avatarEmoji: String,
    title: String,
    status: String,
    amount: String,
    isInflow: Boolean,
    spriteX: Float = 0f,
    spriteY: Float = 0f
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .height(74.dp)
            .clip(RoundedCornerShape(17.dp))
            .background(Color.White)
            .padding(horizontal = 16.dp),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically
    ) {
        Row(
            horizontalArrangement = Arrangement.spacedBy(12.dp),
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier.weight(1f)
        ) {
            FigmaAssetAvatar(
                assetPath = "figma/portrait_merchant_sprite.png",
                size = 42.dp,
                fallbackEmoji = avatarEmoji,
                cropFractionX = spriteX,
                cropFractionY = spriteY,
                cropWidthFraction = 0.28f,
                cropHeightFraction = 0.30f
            )
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Text(
                    text = title,
                    fontSize = 15.sp,
                    color = Color(0xFF101010),
                    fontWeight = FontWeight.Normal,
                    maxLines = 1
                )
                Text(status, fontSize = 12.sp, color = Color(0xFF858187), maxLines = 1)
            }
        }
        Text(
            text = amount,
            fontSize = 16.sp,
            fontWeight = FontWeight.Medium,
            color = if (isInflow) Color(0xFF1B5E20) else Color(0xFFA40E20)
        )
    }
}
