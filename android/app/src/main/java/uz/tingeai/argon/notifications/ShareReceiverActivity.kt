package uz.tingeai.argon.notifications

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.widget.Toast
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import uniffi.argon_core.ArgonCoreInterface
import uniffi.argon_core.IngestOutcome
import uz.tingeai.argon.EngineHolder
import uz.tingeai.argon.MainActivity
import java.lang.ref.WeakReference
import java.util.Locale

/**
 * F3.8 / I-06: Канал «Поделиться текстом SMS / Telegram / WhatsApp / чека в Tiyin» (`ACTION_SEND text/plain`).
 * Не требует `READ_SMS` и никогда не вызывает загрузку/инференс LLM в фоновом компоненте уведомлений:
 * если сообщение не является готовым чеком банка, передаёт текст в открываемый UI ассистента.
 */
class ShareReceiverActivity : Activity() {
    companion object {
        const val EXTRA_SHARED_MESSAGE_TEXT = "uz.tingeai.argon.EXTRA_SHARED_MESSAGE_TEXT"
        const val EXTRA_SHARED_SOURCE_CHANNEL = "uz.tingeai.argon.EXTRA_SHARED_SOURCE_CHANNEL"
        private const val SHARE_HANDOFF_TIMEOUT_MS = 15_000L

        private val appShareScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

        @Volatile
        internal var testCoreProviderOverride: ((Context) -> ArgonCoreInterface)? = null

        internal fun isPlainTextMimeType(mimeType: String?): Boolean {
            val normalized = mimeType?.trim()?.lowercase(Locale.US) ?: return false
            return normalized == "text/plain" ||
                normalized.startsWith("text/plain;") ||
                normalized.startsWith("text/plain ")
        }

        internal fun resolveSourceChannel(referrerHost: String?): String {
            val callerPkg = referrerHost?.lowercase(Locale.US).orEmpty()
            return when {
                callerPkg.contains("telegram") -> "Telegram"
                callerPkg.contains("whatsapp") -> "WhatsApp"
                else -> "SMS"
            }
        }

        internal fun handleShareIntent(
            intent: Intent?,
            referrerHost: String?,
            nowSec: Long,
            coreProvider: () -> ArgonCoreInterface,
            onVaultUpdated: () -> Unit
        ): ShareIngestDecision {
            val sharedText = (intent?.getStringExtra(Intent.EXTRA_TEXT)
                ?: intent?.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString())
            return handleShareFields(
                action = intent?.action,
                mimeType = intent?.type,
                sharedTextRaw = sharedText,
                referrerHost = referrerHost,
                nowSec = nowSec,
                coreProvider = coreProvider,
                onVaultUpdated = onVaultUpdated
            )
        }

        internal fun handleShareFields(
            action: String?,
            mimeType: String?,
            sharedTextRaw: String?,
            referrerHost: String?,
            nowSec: Long,
            coreProvider: () -> ArgonCoreInterface,
            onVaultUpdated: () -> Unit
        ): ShareIngestDecision {
            val channel = resolveSourceChannel(referrerHost)
            if (action != Intent.ACTION_SEND || !isPlainTextMimeType(mimeType)) {
                return ShareIngestDecision(forwardText = null, toastMsg = null, channel = channel)
            }
            val sharedText = sharedTextRaw?.trim().orEmpty()
            if (sharedText.isEmpty()) {
                return ShareIngestDecision(forwardText = null, toastMsg = null, channel = channel)
            }

            var forwardText: String? = null
            var toastMsg: String? = null
            try {
                val outcome = coreProvider().ingestSharedText(
                    rawText = sharedText,
                    timestamp = nowSec
                )
                onVaultUpdated()
                when (outcome) {
                    is IngestOutcome.RecordedExpense -> {
                        toastMsg = "Операция добавлена в финансовый дневник"
                    }
                    is IngestOutcome.DetectedIncomingBill -> {
                        forwardText = sharedText
                        toastMsg = "Обнаружен счёт на оплату"
                    }
                    is IngestOutcome.DuplicateIgnored -> {
                        toastMsg = "Эта операция уже учтена"
                    }
                    is IngestOutcome.UnmatchedNotification,
                    is IngestOutcome.IgnoredNotAllowed -> {
                        forwardText = sharedText
                    }
                }
            } catch (_: Exception) {
                forwardText = sharedText
            }
            return ShareIngestDecision(forwardText = forwardText, toastMsg = toastMsg, channel = channel)
        }
    }

    internal data class ShareIngestDecision(
        val forwardText: String?,
        val toastMsg: String?,
        val channel: String
    )

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        val incomingAction = intent?.action
        val incomingMimeType = intent?.type
        if (incomingAction != Intent.ACTION_SEND || !isPlainTextMimeType(incomingMimeType)) {
            launchMainAndFinish(null, "SMS")
            return
        }

        val sharedTextRaw = (intent.getStringExtra(Intent.EXTRA_TEXT)
            ?: intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString())
        val sharedText = sharedTextRaw?.trim().orEmpty()
        if (sharedText.isEmpty()) {
            launchMainAndFinish(null, "SMS")
            return
        }

        val appCtx = applicationContext
        val refHost = referrer?.host
        val activityRef = WeakReference(this)

        appShareScope.launch {
            val decision = withTimeoutOrNull(SHARE_HANDOFF_TIMEOUT_MS) {
                handleShareFields(
                    action = incomingAction,
                    mimeType = incomingMimeType,
                    sharedTextRaw = sharedTextRaw,
                    referrerHost = refHost,
                    nowSec = System.currentTimeMillis() / 1000L,
                    coreProvider = {
                        testCoreProviderOverride?.invoke(appCtx)
                            ?: EngineHolder.getCoreOnly(appCtx)
                    },
                    onVaultUpdated = { EngineHolder.notifyVaultUpdated() }
                )
            } ?: ShareIngestDecision(
                forwardText = sharedText,
                toastMsg = null,
                channel = resolveSourceChannel(refHost)
            )

            withContext(Dispatchers.Main) {
                if (!decision.toastMsg.isNullOrEmpty()) {
                    Toast.makeText(appCtx, decision.toastMsg, Toast.LENGTH_SHORT).show()
                }
                val activity = activityRef.get()
                if (activity != null && !activity.isFinishing && !activity.isDestroyed) {
                    activity.launchMainAndFinish(decision.forwardText, decision.channel)
                } else if (!decision.forwardText.isNullOrEmpty()) {
                    val fallbackIntent = buildMainLaunchIntent(
                        context = appCtx,
                        forwardText = decision.forwardText,
                        forwardChannel = decision.channel
                    ).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    appCtx.startActivity(fallbackIntent)
                }
            }
        }
    }

    private fun buildMainLaunchIntent(
        context: Context,
        forwardText: String?,
        forwardChannel: String
    ): Intent {
        return Intent(context, MainActivity::class.java).apply {
            addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
            if (!forwardText.isNullOrEmpty()) {
                putExtra(EXTRA_SHARED_MESSAGE_TEXT, forwardText)
                putExtra(EXTRA_SHARED_SOURCE_CHANNEL, forwardChannel)
            }
        }
    }

    private fun launchMainAndFinish(forwardText: String?, forwardChannel: String) {
        startActivity(buildMainLaunchIntent(this, forwardText, forwardChannel))
        finish()
    }
}
