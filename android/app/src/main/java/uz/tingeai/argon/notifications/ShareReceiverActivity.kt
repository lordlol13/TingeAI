package uz.tingeai.argon.notifications

import android.app.Activity
import android.content.Intent
import android.os.Bundle
import android.widget.Toast
import uniffi.argon_core.IngestOutcome
import uz.tingeai.argon.EngineHolder
import uz.tingeai.argon.MainActivity

/**
 * F3.8 / I-06: Канал «Поделиться текстом SMS / Telegram / WhatsApp / чека в TingeAI» (`ACTION_SEND text/plain`).
 * Не требует `READ_SMS` и никогда не вызывает загрузку/инференс LLM в фоновом компоненте уведомлений:
 * если сообщение не является готовым чеком банка, передаёт текст в открываемый UI ассистента.
 */
class ShareReceiverActivity : Activity() {
    companion object {
        const val EXTRA_SHARED_MESSAGE_TEXT = "uz.tingeai.argon.EXTRA_SHARED_MESSAGE_TEXT"
        const val EXTRA_SHARED_SOURCE_CHANNEL = "uz.tingeai.argon.EXTRA_SHARED_SOURCE_CHANNEL"
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        var forwardText: String? = null
        var forwardChannel = "SMS"

        if (intent?.action == Intent.ACTION_SEND && intent.type == "text/plain") {
            val sharedText = intent.getStringExtra(Intent.EXTRA_TEXT)?.trim().orEmpty()
            if (sharedText.isNotEmpty()) {
                val callerPkg = referrer?.host?.lowercase().orEmpty()
                forwardChannel = when {
                    callerPkg.contains("telegram") -> "Telegram"
                    callerPkg.contains("whatsapp") -> "WhatsApp"
                    else -> "SMS"
                }

                val nowSec = System.currentTimeMillis() / 1000L
                try {
                    val outcome = EngineHolder.get(applicationContext).ingestSharedText(
                        rawText = sharedText,
                        timestamp = nowSec
                    )
                    when (outcome) {
                        is IngestOutcome.RecordedExpense -> {
                            Toast.makeText(
                                applicationContext,
                                "Операция добавлена в финансовый дневник",
                                Toast.LENGTH_SHORT
                            ).show()
                        }
                        is IngestOutcome.DetectedIncomingBill -> {
                            forwardText = sharedText
                            Toast.makeText(
                                applicationContext,
                                "Обнаружен счёт на оплату",
                                Toast.LENGTH_SHORT
                            ).show()
                        }
                        is IngestOutcome.DuplicateIgnored -> {
                            Toast.makeText(
                                applicationContext,
                                "Эта операция уже учтена",
                                Toast.LENGTH_SHORT
                            ).show()
                        }
                        is IngestOutcome.UnmatchedNotification,
                        is IngestOutcome.IgnoredNotAllowed -> {
                            // Передаём сообщение (например из Telegram/WhatsApp/SMS) как источник данных в ассистента
                            forwardText = sharedText
                        }
                    }
                } catch (_: Exception) {
                    forwardText = sharedText
                }
            }
        }

        val launchIntent = Intent(this, MainActivity::class.java).apply {
            addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
            if (!forwardText.isNullOrEmpty()) {
                putExtra(EXTRA_SHARED_MESSAGE_TEXT, forwardText)
                putExtra(EXTRA_SHARED_SOURCE_CHANNEL, forwardChannel)
            }
        }
        startActivity(launchIntent)
        finish()
    }
}
