package uz.tingeai.argon

import android.content.Context
import androidx.annotation.VisibleForTesting
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.channels.BufferOverflow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.withContext
import uniffi.argon_core.ArgonCore
import uniffi.argon_core.ArgonCoreInterface
import uniffi.argon_core.RailMode
import uz.tingeai.argon.security.ConfirmationSigner
import uz.tingeai.argon.security.DbKeyManager
import uz.tingeai.argon.vision.BillOcrEngine
import uz.tingeai.argon.voice.AudioCapture
import uz.tingeai.argon.voice.OfflineSpeechRecognizer
import uz.tingeai.argon.voice.SpeakerEmbedder
import java.io.File

internal class ManagedBackendSlot<T : Any>(
    private val onRelease: (T) -> Unit
) {
    @PublishedApi
    internal class Entry<T : Any>(val backend: T) {
        var activeCalls: Int = 0
        var releaseRequested: Boolean = false
    }

    @Volatile
    private var current: Entry<T>? = null
    private val lock = Any()

    fun isReady(): Boolean = current != null

    fun currentOrNull(): T? = current?.backend

    fun setForTest(backend: T?) {
        val toRelease = synchronized(lock) {
            val prev = current
            current = backend?.let { Entry(it) }
            if (prev != null) {
                prev.releaseRequested = true
                if (prev.activeCalls == 0) prev.backend else null
            } else {
                null
            }
        }
        toRelease?.let { runCatching { onRelease(it) } }
    }

    fun ensureInitialized(create: () -> T?): Boolean {
        if (current != null) return true
        synchronized(lock) {
            if (current != null) return true
            val created = try {
                create()
            } catch (_: Throwable) {
                null
            } ?: return false
            current = Entry(created)
            return true
        }
    }

    @PublishedApi
    internal fun acquire(createIfAbsent: (() -> T?)?): Entry<T>? {
        synchronized(lock) {
            if (current == null && createIfAbsent != null) {
                val created = try {
                    createIfAbsent()
                } catch (_: Throwable) {
                    null
                }
                if (created != null) {
                    current = Entry(created)
                }
            }
            val entry = current ?: return null
            entry.activeCalls++
            return entry
        }
    }

    @PublishedApi
    internal fun releaseLease(entry: Entry<T>) {
        val toRelease = synchronized(lock) {
            entry.activeCalls = (entry.activeCalls - 1).coerceAtLeast(0)
            if (entry.releaseRequested && entry.activeCalls == 0) {
                entry.backend
            } else {
                null
            }
        }
        toRelease?.let { runCatching { onRelease(it) } }
    }

    inline fun <R> withBackend(
        noinline createIfAbsent: (() -> T?)? = null,
        block: (T) -> R
    ): R? {
        val entry = acquire(createIfAbsent) ?: return null
        return try {
            block(entry.backend)
        } finally {
            releaseLease(entry)
        }
    }

    fun release() {
        val toRelease = synchronized(lock) {
            val prev = current ?: return
            current = null
            prev.releaseRequested = true
            if (prev.activeCalls == 0) prev.backend else null
        }
        toRelease?.let { runCatching { onRelease(it) } }
    }
}

internal class CoreBootstrapCoordinator<T : Any> {
    @Volatile
    private var core: T? = null

    @Volatile
    private var fullInitialized: Boolean = false

    fun getCoreOnly(openCore: () -> T): T {
        core?.let { return it }
        synchronized(this) {
            core?.let { return it }
            val opened = openCore()
            core = opened
            return opened
        }
    }

    fun getFull(
        openCore: () -> T,
        onFullBootstrap: (T) -> Unit
    ): T {
        val existing = core
        if (existing != null && fullInitialized) {
            return existing
        }
        synchronized(this) {
            val opened = core ?: openCore().also { core = it }
            if (!fullInitialized) {
                onFullBootstrap(opened)
                fullInitialized = true
            }
            return opened
        }
    }

    fun currentOrNull(): T? = core

    fun isInitialized(): Boolean = core != null

    fun isFullInitialized(): Boolean = fullInitialized
}

data class ReconcileConfirmedEvent(
    val pendingTxId: String,
    val bank: String,
    val amountUzs: Long
)

object EngineHolder {
    private val bootstrap = CoreBootstrapCoordinator<ArgonCore>()

    private val _vaultEvents = MutableSharedFlow<Long>(
        extraBufferCapacity = 16,
        onBufferOverflow = BufferOverflow.DROP_OLDEST
    )
    val vaultEvents: SharedFlow<Long> = _vaultEvents.asSharedFlow()

    private val _reconcileEvents = MutableSharedFlow<ReconcileConfirmedEvent>(
        extraBufferCapacity = 8,
        onBufferOverflow = BufferOverflow.DROP_OLDEST
    )
    val reconcileEvents: SharedFlow<ReconcileConfirmedEvent> = _reconcileEvents.asSharedFlow()

    fun notifyVaultUpdated() {
        _vaultEvents.tryEmit(System.currentTimeMillis())
    }

    fun notifyReconcileConfirmed(pendingTxId: String, bank: String, amountUzs: Long) {
        _reconcileEvents.tryEmit(ReconcileConfirmedEvent(pendingTxId, bank, amountUzs))
        notifyVaultUpdated()
    }

    /**
     * Асинхронное получение инстанса ArgonCore на пуле Dispatchers.IO.
     * Предотвращает зависания и блокировку главного UI-потока при чтении ключей,
     * миграциях SQLCipher и начальном сидировании данных.
     */
    suspend fun getAsync(context: Context): ArgonCore = withContext(Dispatchers.IO) {
        get(context)
    }

    /**
     * Открывает только `ArgonCore` (SQLCipher БД + конфиги) без регистрации аппаратных ключей
     * и без сидирования демо-данных. Предназначено для фонового холодного старта в сервисе
     * уведомлений (`ArgonNotificationListenerService`).
     */
    fun getCoreOnly(context: Context): ArgonCore = bootstrap.getCoreOnly { openCore(context) }

    fun get(context: Context): ArgonCore = bootstrap.getFull(
        openCore = { openCore(context) },
        onFullBootstrap = { core ->
            // Регистрируем аппаратный ключ ECDSA P-256 до любых пользовательских транзакций (Q5 / fail-closed)
            ConfirmationSigner.ensureRegisteredWithCore(core)
            seedFigmaDemoDataIfEmpty(core)
            val mvpPrefs = context.applicationContext.getSharedPreferences("argon_mvp_prefs", Context.MODE_PRIVATE)
            if (!mvpPrefs.getBoolean("default_demo_rail_v1", false)) {
                runCatching { core.setRailMode(RailMode.DEMO) }
                mvpPrefs.edit().putBoolean("default_demo_rail_v1", true).apply()
            }
        }
    )

    private fun openCore(context: Context): ArgonCore {
        val appCtx = context.applicationContext
        val dbFile = File(appCtx.filesDir, "argon_vault.db")
        // Читаем конфиг-ассеты до получения SQLCipher-ключа, чтобы ошибка чтения не оставила ключ в памяти.
        val binsJson = readAssetText(appCtx, "config/test_card_bins.json")
        val notifJson = readAssetText(appCtx, "config/test_notification_rules.json")
        val limitsJson = readAssetText(appCtx, "config/test_engine_limits.json")
        val keyBytes = DbKeyManager.getOrCreateSqlCipherKey(appCtx)

        return try {
            ArgonCore(
                dbPath = dbFile.absolutePath,
                encryptionKey = keyBytes,
                binsJson = binsJson,
                notificationsJson = notifJson,
                limitsJson = limitsJson
            )
        } finally {
            keyBytes.fill(0)
        }
    }

    fun currentOrNull(): ArgonCore? = bootstrap.currentOrNull()

    fun isInitialized(): Boolean = bootstrap.isInitialized()

    fun unloadLlmIfLoaded() {
        try {
            bootstrap.currentOrNull()?.llmUnload()
        } catch (_: Exception) {
            // Безопасно игнорируем при выгрузке памяти
        }
    }

    /**
     * Централизованное освобождение нативной памяти LLM, ONNX Runtime и Sherpa-ONNX
     * (STT, Speaker Embedding, OCR, Silero VAD) при уходе в фон или нехватке памяти.
     */
    fun releaseNativeMemory() {
        unloadLlmIfLoaded()
        runCatching { OfflineSpeechRecognizer.release() }
        runCatching { SpeakerEmbedder.closeNeuralExtractor() }
        runCatching { BillOcrEngine.release() }
        runCatching { AudioCapture.releaseCachedVad() }
    }

    private fun readAssetText(context: Context, assetPath: String): String {
        return context.assets.open(assetPath).bufferedReader(Charsets.UTF_8).use { it.readText() }
    }

    /**
     * При первом запуске заполняет зашифрованную БД 5 картами из дизайна Figma
     * (Uzum Bank, Kapitalbank, Monix, TBC Bank, Tez Bank) с общим балансом 20 350 000 сум,
     * контактами (Matteo Ricci, Eva Novak, Henrik Jansen, Папа, Брат Рустам) и входящей историей операций.
     *
     * ВАЖНО (fail-closed ECDSA): сидирование НЕ вызывает `confirmAndExecuteTx` с фиктивными подписями —
     * итоговые целевые балансы карт формируются честно через начальные остатки и `recordIncomingTransfer`.
     */
    @VisibleForTesting
    internal fun seedFigmaDemoDataIfEmpty(core: ArgonCoreInterface) {
        if (core.listUserCards().isNotEmpty()) return

        val nowTs = System.currentTimeMillis() / 1000L

        // 5 карт из Figma (после стартовых входящих операций итоговый общий баланс = 20 350 000 сум):
        // 1. Uzum Bank Visa: 770_000_000 + 75_000_000 (Matteo Ricci) = 845_000_000 (8 450 000 сум)
        val cUzum = core.addUserCard("4187 8000 0000 4911", 770_000_000L, true, nowTs - 86400 * 10)
        // 2. Kapitalbank Visa Gold: 470_000_000 + 50_000_000 (Henrik Jansen) = 520_000_000 (5 200 000 сум)
        val cKapital = core.addUserCard("4062 2800 0000 1201", 470_000_000L, false, nowTs - 86400 * 9)
        // 3. Monix Visa Mint: 300_000_000 + 15_000_000 (Eva Novak) = 315_000_000 (3 150 000 сум)
        val cMonix = core.addUserCard("4242 4242 4242 4242", 300_000_000L, false, nowTs - 86400 * 8)
        // 4. TBC Bank Visa: 230_000_000 (2 300 000 сум)
        core.addUserCard("4790 1200 0000 8856", 230_000_000L, false, nowTs - 86400 * 7)
        // 5. Tez Bank Visa Black: 125_000_000 (1 250 000 сум)
        core.addUserCard("4400 7700 0000 3315", 125_000_000L, false, nowTs - 86400 * 6)

        // Контакты из Figma экранов Pay / Transactions + русские алиасы для голосового ассистента
        core.addContactWithAliases(
            displayName = "Matteo Ricci",
            rawCardPan = "8600 4900 0000 0000",
            cardToken = "tok_matteo_1720",
            aliasesRu = listOf("маттео", "matteo", "рикки"),
            nowTs = nowTs - 86400 * 5
        )
        core.addContactWithAliases(
            displayName = "Eva Novak",
            rawCardPan = "9860 3500 0000 0009",
            cardToken = "tok_eva_novak",
            aliasesRu = listOf("ева", "еве", "eva", "новак"),
            nowTs = nowTs - 86400 * 5
        )
        core.addContactWithAliases(
            displayName = "Henrik Jansen",
            rawCardPan = "8600 1200 0000 0003",
            cardToken = "tok_henrik_jansen",
            aliasesRu = listOf("хенрик", "генрих", "henrik"),
            nowTs = nowTs - 86400 * 5
        )
        core.addContactWithAliases(
            displayName = "Папа",
            rawCardPan = "8600 4900 0000 0000",
            cardToken = "tok_father",
            aliasesRu = listOf("папа", "папе", "отец", "отцу"),
            nowTs = nowTs - 86400 * 5
        )
        core.addContactWithAliases(
            displayName = "Брат Рустам",
            rawCardPan = "9860 3500 0000 0009",
            cardToken = "tok_brother_rustam",
            aliasesRu = listOf("брат", "брату", "рустам", "рустаму"),
            nowTs = nowTs - 86400 * 5
        )

        // Входящие стартовые операции (без обхода fail-closed подписи исходящих переводов):
        core.recordIncomingTransfer(cUzum.id, "Matteo Ricci", 75_000_000L, nowTs - 1800)
        core.recordIncomingTransfer(cKapital.id, "Henrik Jansen", 50_000_000L, nowTs - 86400 - 1200)
        core.recordIncomingTransfer(cMonix.id, "Eva Novak", 15_000_000L, nowTs - 86400 * 2 - 600)
    }
}
