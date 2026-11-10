package uz.tingeai.argon

import android.content.Context
import uniffi.argon_core.ArgonCore
import uniffi.argon_core.AuthProof
import uniffi.argon_core.TxOrigin
import uz.tingeai.argon.security.ConfirmationSigner
import uz.tingeai.argon.security.DbKeyManager
import java.io.File

object EngineHolder {
    @Volatile
    private var instance: ArgonCore? = null

    fun get(context: Context): ArgonCore {
        instance?.let { return it }
        synchronized(this) {
            instance?.let { return it }

            val appCtx = context.applicationContext
            val dbFile = File(appCtx.filesDir, "argon_vault.db")
            val keyBytes = DbKeyManager.getOrCreateSqlCipherKey(appCtx)

            val binsJson = readAssetText(appCtx, "config/test_card_bins.json")
            val notifJson = readAssetText(appCtx, "config/test_notification_rules.json")
            val limitsJson = readAssetText(appCtx, "config/test_engine_limits.json")

            try {
                val core = ArgonCore(
                    dbPath = dbFile.absolutePath,
                    encryptionKey = keyBytes,
                    binsJson = binsJson,
                    notificationsJson = notifJson,
                    limitsJson = limitsJson
                )
                seedFigmaDemoDataIfEmpty(core)
                ConfirmationSigner.ensureRegisteredWithCore(core)
                instance = core
                return core
            } finally {
                keyBytes.fill(0)
            }
        }
    }

    fun currentOrNull(): ArgonCore? = instance

    fun unloadLlmIfLoaded() {
        try {
            instance?.llmUnload()
        } catch (_: Exception) {
            // Безопасно игнорируем при выгрузке памяти
        }
    }

    private fun readAssetText(context: Context, assetPath: String): String {
        return context.assets.open(assetPath).bufferedReader(Charsets.UTF_8).use { it.readText() }
    }

    /**
     * При первом запуске заполняет зашифрованную БД 5 картами из дизайна Figma
     * (Uzum Bank, Kapitalbank, Monix, TBC Bank, Tez Bank) с общим балансом 20 350 000 сум,
     * контактами (Matteo Ricci, Eva Novak, Henrik Jansen, Папа, Брат Рустам) и историей операций.
     */
    private fun seedFigmaDemoDataIfEmpty(core: ArgonCore) {
        if (core.listUserCards().isNotEmpty()) return

        val nowTs = System.currentTimeMillis() / 1000L

        // 5 карт из Figma (после стартовых операций итоговый общий баланс = 20 350 000 сум):
        // 1. Uzum Bank Visa: стартовый 795_000_000 (+750k -250k => 845_000_000 = 8 450 000 сум)
        val cUzum = core.addUserCard("4187 8000 0000 4911", 795_000_000L, true, nowTs - 86400 * 10)
        // 2. Kapitalbank Visa Gold: 520_000_000 (5 200 000 сум)
        val cKapital = core.addUserCard("4062 2800 0000 1201", 520_000_000L, false, nowTs - 86400 * 9)
        // 3. Monix Visa Mint: 315_000_000 (3 150 000 сум)
        val cMonix = core.addUserCard("4242 4242 4242 4242", 315_000_000L, false, nowTs - 86400 * 8)
        // 4. TBC Bank Visa: 230_000_000 (2 300 000 сум)
        val cTbc = core.addUserCard("4790 1200 0000 8856", 230_000_000L, false, nowTs - 86400 * 7)
        // 5. Tez Bank Visa Black: 125_000_000 (1 250 000 сум)
        val cTez = core.addUserCard("4400 7700 0000 3315", 125_000_000L, false, nowTs - 86400 * 6)

        // Контакты из Figma экранов Pay / Transactions + русские алиасы для голосового ассистента
        core.addContactWithAliases(
            displayName = "Matteo Ricci",
            rawCardPan = "8600 4900 0000 0000",
            cardToken = "tok_matteo_1720",
            aliasesRu = listOf("маттео", "matteo", "рикки"),
            nowTs = nowTs - 86400 * 5
        )
        val eva = core.addContactWithAliases(
            displayName = "Eva Novak",
            rawCardPan = "9860 3500 0000 0009",
            cardToken = "tok_eva_novak",
            aliasesRu = listOf("ева", "еме", "еве", "eva"),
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

        // Стартовые транзакции из Figma:
        // 1. Today: Matteo Ricci (+ 750 000 сум, Received) и Eva Novak (- 250 000 сум, Paid)
        core.recordIncomingTransfer(cUzum.id, "Matteo Ricci", 75_000_000L, nowTs - 1800)
        val propEva = core.createTransferProposalByContactId(
            sourceCardId = cUzum.id,
            contactId = eva.id,
            amountTiyin = 25_000_000L,
            rawSourceText = "Перевод 250000 сум",
            origin = TxOrigin.TEXT,
            nowTs = nowTs - 3600
        )
        core.confirmAndExecuteTx(
            pendingTxId = propEva.id,
            authProof = AuthProof.BiometricOrButtonConfirmed(
                signedPayloadHash = propEva.payloadHash,
                keystoreSignatureHex = "seed_eva_tx"
            ),
            nowTs = nowTs - 3590
        )

        // Дополнительные записи для других карт (Kapitalbank, Monix, TBC, Tez)
        core.recordIncomingTransfer(cKapital.id, "Henrik Jansen", 500_000_000L, nowTs - 86400 - 1200)
        val propKap = core.createTransferProposalByContactId(
            sourceCardId = cKapital.id,
            contactId = eva.id,
            amountTiyin = 500_000_000L,
            rawSourceText = "Оплата 5000000 сум",
            origin = TxOrigin.TEXT,
            nowTs = nowTs - 86400 - 600
        )
        core.confirmAndExecuteTx(
            pendingTxId = propKap.id,
            authProof = AuthProof.BiometricOrButtonConfirmed(
                signedPayloadHash = propKap.payloadHash,
                keystoreSignatureHex = "seed_kap_tx"
            ),
            nowTs = nowTs - 86400 - 590
        )
        letUnusedCardsStayTracked(cMonix.id, cTbc.id, cTez.id)
    }

    private fun letUnusedCardsStayTracked(vararg ids: String) {
        ids.size
    }
}
