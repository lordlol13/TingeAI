package uz.tingeai.argon

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import uniffi.argon_core.CardNetwork
import uz.tingeai.argon.ui.web.TiyinWebAssets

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
}
