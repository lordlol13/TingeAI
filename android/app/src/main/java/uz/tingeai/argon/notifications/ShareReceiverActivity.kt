package uz.tingeai.argon.notifications

import android.app.Activity
import android.content.Intent
import android.os.Bundle
import android.widget.Toast
import uniffi.argon_core.IngestOutcome
import uz.tingeai.argon.EngineHolder
import uz.tingeai.argon.MainActivity

/**
 * F3.8: Fallback-канал «Поделиться текстом SMS/чека в TingeAI» (`ACTION_SEND text/plain`).
 * Не требует разрешения `READ_SMS` и позволяет пользователю переслать текст банковского чека
 * или уведомления прямо в финансовый дневник.
 */
class ShareReceiverActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        if (intent?.action == Intent.ACTION_SEND && intent.type == "text/plain") {
            val sharedText = intent.getStringExtra(Intent.EXTRA_TEXT)?.trim().orEmpty()
            if (sharedText.isNotEmpty()) {
                val nowSec = System.currentTimeMillis() / 1000L
                val sourcePkg = referrer?.host
                try {
                    val outcome = EngineHolder.get(applicationContext).ingestSharedText(
                        rawText = sharedText,
                        sourcePackage = sourcePkg,
                        timestamp = nowSec
                    )
                    val message = when (outcome) {
                        is IngestOutcome.RecordedExpense -> "Операция добавлена в финансовый дневник"
                        is IngestOutcome.DetectedIncomingBill -> "Обнаружен счёт на оплату"
                        is IngestOutcome.DuplicateIgnored -> "Эта операция уже учтена"
                        is IngestOutcome.UnmatchedNotification,
                        is IngestOutcome.IgnoredNotAllowed -> "В тексте не найдена сумма в сумах"
                    }
                    Toast.makeText(applicationContext, message, Toast.LENGTH_SHORT).show()
                } catch (_: Exception) {
                    Toast.makeText(applicationContext, "Не удалось разобрать текст чека", Toast.LENGTH_SHORT).show()
                }
            }
        }

        startActivity(
            Intent(this, MainActivity::class.java).apply {
                addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
            }
        )
        finish()
    }
}
