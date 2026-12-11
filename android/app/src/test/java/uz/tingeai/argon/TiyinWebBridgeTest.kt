package uz.tingeai.argon

import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import uniffi.argon_core.ArgonCoreInterface
import uniffi.argon_core.Card
import uniffi.argon_core.CardNetwork
import uniffi.argon_core.IngestOutcome
import uniffi.argon_core.ReconcileResult
import uniffi.argon_core.TransactionReceipt
import uz.tingeai.argon.notifications.ArgonNotificationListenerService
import uz.tingeai.argon.notifications.NotificationCaptureStore
import uz.tingeai.argon.ui.web.TiyinWebAssets
import uz.tingeai.argon.vision.BillOcrEngine
import java.lang.reflect.Proxy

class TiyinWebBridgeTest {
    @Test
    fun resolveWebAssetPath_normalizesValidPaths() {
        assertEquals("index.html", TiyinWebAssets.resolveWebAssetPath(null))
        assertEquals("index.html", TiyinWebAssets.resolveWebAssetPath(""))
        assertEquals("index.html", TiyinWebAssets.resolveWebAssetPath("/"))
        assertEquals("index.html", TiyinWebAssets.resolveWebAssetPath("/index.html"))
        assertEquals(
            "assets/tiyin-coin-obverse.webp",
            TiyinWebAssets.resolveWebAssetPath("/assets/tiyin-coin-obverse.webp?v=1"),
        )
    }

    @Test
    fun resolveWebAssetPath_rejectsTraversalAndControlChars() {
        assertNull(TiyinWebAssets.resolveWebAssetPath("/../secret.txt"))
        assertNull(TiyinWebAssets.resolveWebAssetPath("../Cargo.toml"))
        assertNull(TiyinWebAssets.resolveWebAssetPath("/%2e%2e/secret"))
        assertNull(TiyinWebAssets.resolveWebAssetPath("/assets/%2Fsecret"))
        assertNull(TiyinWebAssets.resolveWebAssetPath("/assets\\win.js"))
        assertNull(TiyinWebAssets.resolveWebAssetPath("/assets/bad\u0000.js"))
        assertNull(TiyinWebAssets.resolveWebAssetPath("/assets//double.js"))
    }

    @Test
    fun mimeTypeForAssetPath_mapsExpectedTypes() {
        assertEquals("text/html", TiyinWebAssets.mimeTypeForAssetPath("index.html"))
        assertEquals("application/javascript", TiyinWebAssets.mimeTypeForAssetPath("assets/app.js"))
        assertEquals("application/javascript", TiyinWebAssets.mimeTypeForAssetPath("assets/chunk.mjs"))
        assertEquals("text/css", TiyinWebAssets.mimeTypeForAssetPath("assets/index.css"))
        assertEquals("image/png", TiyinWebAssets.mimeTypeForAssetPath("assets/tiyin-coin-obverse.png"))
        assertEquals("image/webp", TiyinWebAssets.mimeTypeForAssetPath("assets/tiyin-coin-obverse.webp"))
        assertEquals("image/jpeg", TiyinWebAssets.mimeTypeForAssetPath("assets/tiyin-coin-reverse.jpg"))
        assertEquals("image/svg+xml", TiyinWebAssets.mimeTypeForAssetPath("assets/icon.svg"))
        assertEquals("application/octet-stream", TiyinWebAssets.mimeTypeForAssetPath("assets/raw.bin"))
    }

    @Test
    fun cardNetworkToWire_matchesFrontendUnion() {
        assertEquals("Uzcard", TiyinWebAssets.cardNetworkToWire(CardNetwork.UZCARD))
        assertEquals("Humo", TiyinWebAssets.cardNetworkToWire(CardNetwork.HUMO))
        assertEquals("Visa", TiyinWebAssets.cardNetworkToWire(CardNetwork.VISA))
        assertEquals("Mastercard", TiyinWebAssets.cardNetworkToWire(CardNetwork.MASTERCARD))
        assertEquals("Unknown", TiyinWebAssets.cardNetworkToWire(CardNetwork.UNKNOWN))
    }

    @Test
    fun cloudHelpers_maskKeyAndEnforceHttps() {
        assertEquals("", TiyinWebAssets.maskApiKey("   "))
        assertEquals("••••", TiyinWebAssets.maskApiKey("1234"))
        assertEquals("sk-1•••7890", TiyinWebAssets.maskApiKey("sk-1234567890"))
        assertEquals("https://coarena.ai/api/v1", TiyinWebAssets.validateCloudBaseUrl("https://coarena.ai/api/v1/"))
        assertEquals("https://coarena.ai/api/v1", TiyinWebAssets.validateCloudBaseUrl(""))
        var rejected = false
        try {
            TiyinWebAssets.validateCloudBaseUrl("http://insecure.local/v1")
        } catch (_: IllegalArgumentException) {
            rejected = true
        }
        assertEquals(true, rejected)
    }

    @Test
    fun offlineChatReply_answersGreetingsBalanceContactsAndFallback() {
        val greet = TiyinWebAssets.buildOfflineChatReply(
            rawCommand = "Привет!",
            totalBalanceUzsFormatted = "20 350 000 сум",
            cardSummaries = listOf("Uzum ••4911: 8 450 000 сум"),
            contactNames = listOf("Папа", "Мама"),
            recentTxSummaries = listOf("Korzinka: −120 000 сум"),
            billSummaries = emptyList(),
            llmLoadedModelId = null,
        )
        assertEquals(true, greet.contains("Привет") && greet.contains("20 350 000 сум"))
        assertEquals(false, greet.contains("ModelNotLoaded"))

        val bal = TiyinWebAssets.buildOfflineChatReply(
            rawCommand = "Какой у меня баланс?",
            totalBalanceUzsFormatted = "20 350 000 сум",
            cardSummaries = listOf("Uzum ••4911: 8 450 000 сум"),
            contactNames = listOf("Папа"),
            recentTxSummaries = emptyList(),
            billSummaries = emptyList(),
            llmLoadedModelId = null,
        )
        assertEquals(true, bal.contains("Uzum ••4911"))

        val fallback = TiyinWebAssets.buildOfflineChatReply(
            rawCommand = "Расскажи что-нибудь интересное",
            totalBalanceUzsFormatted = "20 350 000 сум",
            cardSummaries = listOf("Uzum ••4911: 8 450 000 сум"),
            contactNames = listOf("Папа"),
            recentTxSummaries = emptyList(),
            billSummaries = emptyList(),
            llmLoadedModelId = null,
        )
        assertEquals(false, fallback.contains("ModelNotLoaded"))
        assertEquals(true, fallback.contains("Параметры → Облачный ИИ"))
    }

    @Test
    fun parsePaymentQrPayload_classifiesSoliqPaymeEmvAndCardPan() {
        val soliq = BillOcrEngine.parsePaymentQrPayload("https://ofd.soliq.uz/check?t=LG123&s=85500.50&r=998&f=4455")
        assertEquals("SOLIQ_FISCAL", soliq.qrType)
        assertEquals(8_550_050L, soliq.amountTiyin)
        assertEquals("Soliq.uz", soliq.providerHint)

        val payme = BillOcrEngine.parsePaymentQrPayload("https://payme.uz/checkout?merchant=Korzinka&amount=12000000")
        assertEquals("UZBEK_PAYMENT_QR", payme.qrType)
        assertEquals("Payme", payme.providerHint)
        assertEquals("Korzinka", payme.merchant)
        assertEquals(12_000_000L, payme.amountTiyin)

        val emv = BillOcrEngine.parsePaymentQrPayload("00020101021154075000.005909Evos Cafe6304ABCD")
        assertEquals("UZBEK_PAYMENT_QR", emv.qrType)
        assertEquals("Evos Cafe", emv.merchant)
        assertEquals(500_000L, emv.amountTiyin)

        val pan = BillOcrEngine.parsePaymentQrPayload("8600 4912 3456 7890")
        assertEquals("CARD_PAN", pan.qrType)
        assertEquals("8600491234567890", pan.cardPan)
    }

    @Test
    fun notificationListener_captureAllApps_ingestsIncomingCreditAndMasksSensitiveStore() = runBlocking {
        NotificationCaptureStore.clearForTest()
        val service = ArgonNotificationListenerService()
        var recordedInflowAmount = 0L
        var vaultUpdates = 0

        val fakeCore = Proxy.newProxyInstance(
            ArgonCoreInterface::class.java.classLoader,
            arrayOf(ArgonCoreInterface::class.java)
        ) { _, method, args ->
            when (method.name) {
                "reconcileIncomingNotification" -> ReconcileResult.NoMatch
                "ingestNotificationWithTitle" -> IngestOutcome.IgnoredNotAllowed
                "ingestSharedText" -> IngestOutcome.UnmatchedNotification
                "listUserCards" -> listOf(
                    Card(
                        id = "c1",
                        panMasked = "8600 49** **** 4911",
                        cardLast4 = "4911",
                        network = CardNetwork.UZCARD,
                        issuerName = "Kapitalbank",
                        balanceTiyin = 1_000_000L,
                        isDefault = true,
                    )
                )
                "recordIncomingTransfer" -> {
                    recordedInflowAmount = args[2] as Long
                    TransactionReceipt(
                        transactionId = "tx_inflow_1",
                        pendingTxId = "",
                        amountTiyin = recordedInflowAmount,
                        newBalanceTiyin = 1_000_000L + recordedInflowAmount,
                        executedAt = 1_735_000_500L,
                    )
                }
                else -> throw UnsupportedOperationException("Unexpected call: ${method.name}")
            }
        } as ArgonCoreInterface

        val acceptedCredit = service.processNotificationFields(
            sourcePackage = "com.whatsapp",
            title = "Agrobank",
            bigText = null,
            text = "Popolnenie karty 8600123456784911: 350 000 sum, ostatok 4 500 000 sum",
            textLines = null,
            postedEpochSec = 1_735_000_500L,
            coreProvider = { fakeCore },
            onVaultUpdated = { vaultUpdates++ },
            captureAllApps = true,
        )
        assertTrue(acceptedCredit)
        assertEquals(35_000_000L, recordedInflowAmount)
        assertEquals(1, vaultUpdates)
        val stored = NotificationCaptureStore.recentEvents()
        assertEquals(1, stored.size)
        assertEquals("INFLOW", stored[0].outcome)
        assertFalse(stored[0].maskedText.contains("12345678"))
        assertTrue(stored[0].maskedText.contains("[СКРЫТО]"))

        val rejectedChat = service.processNotificationFields(
            sourcePackage = "com.whatsapp",
            title = "Друг",
            bigText = null,
            text = "Привет, как дела?",
            textLines = null,
            postedEpochSec = 1_735_000_510L,
            coreProvider = { fakeCore },
            onVaultUpdated = { vaultUpdates++ },
            captureAllApps = true,
        )
        assertFalse(rejectedChat)
    }
}
