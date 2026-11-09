package uz.tingeai.argon.notifications

import android.app.Notification
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import uniffi.argon_core.CoreException
import uz.tingeai.argon.EngineHolder

class ArgonNotificationListenerService : NotificationListenerService() {
    private val serviceScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    override fun onNotificationPosted(sbn: StatusBarNotification?) {
        val notification = sbn ?: return
        val pkg = notification.packageName ?: return
        val extras = notification.notification.extras ?: return

        val title = extras.getCharSequence(Notification.EXTRA_TITLE)?.toString()?.trim()
        val bigText = extras.getCharSequence(Notification.EXTRA_BIG_TEXT)?.toString()
        val text = (bigText ?: extras.getCharSequence(Notification.EXTRA_TEXT)?.toString().orEmpty()).trim()

        if (text.isEmpty() && title.isNullOrEmpty()) return

        val bodyText = if (text.isNotEmpty()) text else title.orEmpty()
        val postedEpochSec = notification.postTime / 1000L
        val appContext = applicationContext

        serviceScope.launch {
            try {
                // F3.3 / F3.7 / I-06: передаём заголовок (title) отдельно для фильтрации SMS-отправителей,
                // и никогда не вызываем загрузку LLM из фонового сервиса уведомлений.
                EngineHolder.get(appContext).ingestNotificationWithTitle(
                    sourcePackage = pkg,
                    title = title?.takeIf { it.isNotEmpty() },
                    rawText = bodyText,
                    timestamp = postedEpochSec
                )
            } catch (_: CoreException.UntrustedNotificationSource) {
                // Пакет вне белого списка — штатно игнорируем
            } catch (_: Exception) {
                // Игнорируем сбои без логирования банковского текста в Logcat
            }
        }
    }

    override fun onDestroy() {
        serviceScope.cancel()
        super.onDestroy()
    }
}
