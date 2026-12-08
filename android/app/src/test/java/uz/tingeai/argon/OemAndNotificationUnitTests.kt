package uz.tingeai.argon

import android.content.ActivityNotFoundException
import android.content.Intent
import android.provider.Settings
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import uniffi.argon_core.ArgonCoreInterface
import uniffi.argon_core.IngestOutcome
import uniffi.argon_core.ReconcileResult
import uz.tingeai.argon.notifications.ArgonNotificationListenerService
import uz.tingeai.argon.notifications.OemBackgroundHelper
import uz.tingeai.argon.notifications.OemIntentSpec
import uz.tingeai.argon.notifications.OemVendor
import uz.tingeai.argon.notifications.ShareReceiverActivity
import java.lang.reflect.Proxy
import java.util.concurrent.atomic.AtomicInteger

class OemAndNotificationUnitTests {

    private data class RecordedNotifCall(
        val sourcePackage: String,
        val title: String?,
        val rawText: String,
        val timestamp: Long
    )

    @Test
    fun oemVendorDetectionAndFallbackProtectedSpecsCoverAllMajorOems() {
        assertEquals(OemVendor.XIAOMI, OemBackgroundHelper.detectOemVendor("Xiaomi", "Redmi"))
        assertEquals(OemVendor.XIAOMI, OemBackgroundHelper.detectOemVendor("Xiaomi", "POCO"))
        assertEquals(OemVendor.SAMSUNG, OemBackgroundHelper.detectOemVendor("samsung", "samsung"))
        assertEquals(OemVendor.OPPO_REALME, OemBackgroundHelper.detectOemVendor("OPPO", "realme"))
        assertEquals(OemVendor.OPPO_REALME, OemBackgroundHelper.detectOemVendor("OnePlus", "OnePlus"))
        assertEquals(OemVendor.VIVO, OemBackgroundHelper.detectOemVendor("vivo", "iQOO"))
        assertEquals(OemVendor.HUAWEI, OemBackgroundHelper.detectOemVendor("HUAWEI", "HONOR"))
        assertEquals(OemVendor.OTHER, OemBackgroundHelper.detectOemVendor("Google", "Pixel"))

        val pkg = "uz.tingeai.argon"
        val batterySpecs = OemBackgroundHelper.buildBatteryOptimizationSpecs(pkg)
        assertEquals(3, batterySpecs.size)
        assertEquals(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, batterySpecs[0].action)
        assertEquals("package:$pkg", batterySpecs[0].dataUri)
        assertEquals(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS, batterySpecs[1].action)
        assertEquals(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, batterySpecs[2].action)
        assertEquals("package:$pkg", batterySpecs[2].dataUri)

        for (vendor in OemVendor.entries) {
            val specs = OemBackgroundHelper.buildOemAutostartSpecs(vendor, pkg)
            assertTrue("Expected at least 2 fallback specs for $vendor", specs.size >= 2)
            assertEquals(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS, specs[specs.size - 2].action)
            assertEquals(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, specs.last().action)
        }

        // Verify fallback behavior when primary OEM activities are absent or throw SecurityException
        val launched = mutableListOf<OemIntentSpec>()
        val xiaomiSpecs = OemBackgroundHelper.buildOemAutostartSpecs(OemVendor.XIAOMI, pkg)
        val ok = OemBackgroundHelper.launchFirstResolvableSpec(
            candidates = xiaomiSpecs,
            canResolve = { spec ->
                // Simulate MIUI security center first entry present (but throws), second absent, fallback present
                spec.componentClass == "com.miui.permcenter.autostart.AutoStartManagementActivity" ||
                    spec.action == Settings.ACTION_APPLICATION_DETAILS_SETTINGS
            },
            startSpec = { spec ->
                if (spec.componentClass != null) {
                    throw SecurityException("MIUI permission denied")
                }
                launched.add(spec)
            }
        )
        assertTrue(ok)
        assertEquals(1, launched.size)
        assertEquals(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, launched[0].action)

        // When ActivityNotFoundException is thrown for all candidates, returns false cleanly without crashing
        val noneLaunched = OemBackgroundHelper.launchFirstResolvableSpec(
            candidates = batterySpecs,
            canResolve = { true },
            startSpec = { throw ActivityNotFoundException("No activity") }
        )
        assertFalse(noneLaunched)
    }

    @Test
    fun notificationListenerHealthCheckRequestsRebindOnlyWhenEnabled() {
        val pkg = "uz.tingeai.argon"
        val svc = "uz.tingeai.argon.notifications.ArgonNotificationListenerService"
        val shortSvc = ".notifications.ArgonNotificationListenerService"

        assertFalse(OemBackgroundHelper.isListenerEnabledInSetting(null, pkg, svc))
        assertFalse(OemBackgroundHelper.isListenerEnabledInSetting("", pkg, svc))
        assertFalse(OemBackgroundHelper.isListenerEnabledInSetting("com.other/.Listener", pkg, svc))
        assertTrue(OemBackgroundHelper.isListenerEnabledInSetting("com.other/.Listener:$pkg/$svc", pkg, svc))
        assertTrue(OemBackgroundHelper.isListenerEnabledInSetting("$pkg/$shortSvc", pkg, svc))

        val rebinds = AtomicInteger(0)
        val disabled = OemBackgroundHelper.ensureNotificationListenerBoundInternal(
            permissionGranted = false,
            vendor = OemVendor.XIAOMI,
            batteryOptimizationIgnored = false,
            rebindAction = { rebinds.incrementAndGet() }
        )
        assertFalse(disabled.permissionGranted)
        assertFalse(disabled.rebindRequested)
        assertEquals(0, rebinds.get())

        val enabled = OemBackgroundHelper.ensureNotificationListenerBoundInternal(
            permissionGranted = true,
            vendor = OemVendor.SAMSUNG,
            batteryOptimizationIgnored = true,
            rebindAction = { rebinds.incrementAndGet() }
        )
        assertTrue(enabled.permissionGranted)
        assertTrue(enabled.rebindRequested)
        assertEquals(OemVendor.SAMSUNG, enabled.vendor)
        assertTrue(enabled.batteryOptimizationIgnored)
        assertEquals(1, rebinds.get())
    }

    @Test
    fun notificationListenerParsesUzbekBankSmsTelegramClickPaymeUzumAndNeverCallsLlmLoad() = runBlocking {
        val service = ArgonNotificationListenerService()
        val recorded = mutableListOf<RecordedNotifCall>()
        val llmLoadCalls = AtomicInteger(0)
        val vaultUpdates = AtomicInteger(0)

        val fakeCore = Proxy.newProxyInstance(
            ArgonCoreInterface::class.java.classLoader,
            arrayOf(ArgonCoreInterface::class.java)
        ) { _, method, args ->
            when (method.name) {
                "llmLoad" -> {
                    llmLoadCalls.incrementAndGet()
                    throw AssertionError("I-06 VIOLATION: llmLoad must NEVER be called from NotificationListenerService")
                }
                "reconcileIncomingNotification" -> ReconcileResult.NoMatch
                "ingestNotificationWithTitle" -> {
                    val pkg = args[0] as String
                    val title = args[1] as String?
                    val raw = args[2] as String
                    val ts = args[3] as Long
                    recorded.add(RecordedNotifCall(pkg, title, raw, ts))
                    if (raw.contains("Счёт", ignoreCase = true)) {
                        IngestOutcome.DetectedIncomingBill(
                            chatItemId = "chat_bill_1",
                            merchant = title ?: "Bill",
                            amountTiyin = 31_000_000L
                        )
                    } else {
                        IngestOutcome.RecordedExpense(
                            transactionId = "tx_${recorded.size}",
                            amountTiyin = 8_500_000L,
                            category = "GROCERIES"
                        )
                    }
                }
                else -> throw UnsupportedOperationException("Unexpected call: ${method.name}")
            }
        } as ArgonCoreInterface

        // 1. Uzbek bank SMS (UZCARD / Kapitalbank)
        assertTrue(
            service.processNotificationFields(
                sourcePackage = "com.google.android.apps.messaging",
                title = "UZCARD",
                bigText = null,
                text = "Pokupka: Karta *4911, 85 000.00 UZS, KORZINKA TASHKENT, ostatok 1 200 000 UZS",
                textLines = null,
                postedEpochSec = 1_735_000_000L,
                coreProvider = { fakeCore },
                onVaultUpdated = { vaultUpdates.incrementAndGet() }
            )
        )

        // 2. Telegram BigTextStyle message (@PaymeBot)
        assertTrue(
            service.processNotificationFields(
                sourcePackage = "org.telegram.messenger",
                title = "Payme",
                bigText = "Payme: Оплата 120 000 сум, Yandex Go, карта 8600****7890, успешно",
                text = "Новое сообщение",
                textLines = null,
                postedEpochSec = 1_735_000_010L,
                coreProvider = { fakeCore },
                onVaultUpdated = { vaultUpdates.incrementAndGet() }
            )
        )

        // 3. Click notification
        assertTrue(
            service.processNotificationFields(
                sourcePackage = "air.com.ssdsoftwaresolutions.clickuz",
                title = "CLICK Evolution",
                bigText = null,
                text = "Oplata 65 000 sum, Beeline UZ, karta 9860****0009",
                textLines = null,
                postedEpochSec = 1_735_000_020L,
                coreProvider = { fakeCore },
                onVaultUpdated = { vaultUpdates.incrementAndGet() }
            )
        )

        // 4. Uzum Bank grouped InboxStyle (EXTRA_TEXT_LINES) with 2 lines
        assertTrue(
            service.processNotificationFields(
                sourcePackage = "uz.uzum.app",
                title = "Uzum Bank",
                bigText = null,
                text = "2 новых уведомления",
                textLines = arrayOf(
                    "Uzum Bank: Списание 45 000 сум, Makro Supermarket",
                    "Uzum Nasiya: Счёт к оплате 310 000 сум до 15.12"
                ),
                postedEpochSec = 1_735_000_030L,
                coreProvider = { fakeCore },
                onVaultUpdated = { vaultUpdates.incrementAndGet() }
            )
        )

        // 5. Payme native app notification
        assertTrue(
            service.processNotificationFields(
                sourcePackage = "uz.dida.payme",
                title = "Payme",
                bigText = null,
                text = "Перевод 250 000 сум получателю Matteo Ricci выполнен",
                textLines = null,
                postedEpochSec = 1_735_000_040L,
                coreProvider = { fakeCore },
                onVaultUpdated = { vaultUpdates.incrementAndGet() }
            )
        )

        assertEquals(0, llmLoadCalls.get())
        assertEquals(6, recorded.size)
        assertEquals("UZCARD", recorded[0].title)
        assertEquals("com.google.android.apps.messaging", recorded[0].sourcePackage)
        assertTrue(recorded[1].rawText.contains("Yandex Go"))
        assertEquals("air.com.ssdsoftwaresolutions.clickuz", recorded[2].sourcePackage)
        assertTrue(recorded[3].rawText.contains("Makro Supermarket"))
        assertTrue(recorded[4].rawText.contains("Uzum Nasiya"))
        assertEquals("uz.dida.payme", recorded[5].sourcePackage)
        assertEquals(5, vaultUpdates.get())
    }

    @Test
    fun shareReceiverActivityRoutesTextPlainFromSmsTelegramClickPaymeUzumWithoutLlmLoad() {
        val llmLoadCalls = AtomicInteger(0)
        val ingestedTexts = mutableListOf<String>()
        val vaultUpdates = AtomicInteger(0)

        fun buildFakeCore(outcomeFactory: (String) -> IngestOutcome): ArgonCoreInterface {
            return Proxy.newProxyInstance(
                ArgonCoreInterface::class.java.classLoader,
                arrayOf(ArgonCoreInterface::class.java)
            ) { _, method, args ->
                when (method.name) {
                    "llmLoad" -> {
                        llmLoadCalls.incrementAndGet()
                        throw AssertionError("llmLoad must not be called by ShareReceiverActivity")
                    }
                    "ingestSharedText" -> {
                        val txt = args[0] as String
                        ingestedTexts.add(txt)
                        outcomeFactory(txt)
                    }
                    else -> throw UnsupportedOperationException("Unexpected call: ${method.name}")
                }
            } as ArgonCoreInterface
        }

        // 1. HUMO SMS shared from Messages
        val smsDecision = ShareReceiverActivity.handleShareFields(
            action = Intent.ACTION_SEND,
            mimeType = "text/plain; charset=utf-8",
            sharedTextRaw = "HUMO *3315: oplata 95 000 UZS, EVOS, 12:30",
            referrerHost = "com.google.android.apps.messaging",
            nowSec = 1_735_000_100L,
            coreProvider = {
                buildFakeCore {
                    IngestOutcome.RecordedExpense("tx_share_1", 9_500_000L, "DINING")
                }
            },
            onVaultUpdated = { vaultUpdates.incrementAndGet() }
        )
        assertNull(smsDecision.forwardText)
        assertEquals("Операция добавлена в финансовый дневник", smsDecision.toastMsg)
        assertEquals("SMS", smsDecision.channel)

        // 2. Payme bill shared from Telegram
        val tgDecision = ShareReceiverActivity.handleShareFields(
            action = Intent.ACTION_SEND,
            mimeType = "text/plain",
            sharedTextRaw = "Payme: Счёт за интернет Uztelecom 120 000 сум",
            referrerHost = "org.telegram.messenger",
            nowSec = 1_735_000_200L,
            coreProvider = {
                buildFakeCore {
                    IngestOutcome.DetectedIncomingBill(
                        chatItemId = "chat_uztelecom",
                        merchant = "Uztelecom",
                        amountTiyin = 12_000_000L
                    )
                }
            },
            onVaultUpdated = { vaultUpdates.incrementAndGet() }
        )
        assertEquals("Payme: Счёт за интернет Uztelecom 120 000 сум", tgDecision.forwardText)
        assertEquals("Обнаружен счёт на оплату", tgDecision.toastMsg)
        assertEquals("Telegram", tgDecision.channel)

        // 3. Click receipt shared from WhatsApp -> DuplicateIgnored
        val waDecision = ShareReceiverActivity.handleShareFields(
            action = Intent.ACTION_SEND,
            mimeType = "text/plain",
            sharedTextRaw = "CLICK: Oplata 50 000 sum, Ucell",
            referrerHost = "com.whatsapp",
            nowSec = 1_735_000_300L,
            coreProvider = { buildFakeCore { IngestOutcome.DuplicateIgnored } },
            onVaultUpdated = { vaultUpdates.incrementAndGet() }
        )
        assertNull(waDecision.forwardText)
        assertEquals("Эта операция уже учтена", waDecision.toastMsg)
        assertEquals("WhatsApp", waDecision.channel)

        // 4. Non-text/plain or empty input ignored safely without hitting core
        val badMimeDecision = ShareReceiverActivity.handleShareFields(
            action = Intent.ACTION_SEND,
            mimeType = "image/png",
            sharedTextRaw = "binary",
            referrerHost = null,
            nowSec = 1_735_000_400L,
            coreProvider = { throw AssertionError("Should not invoke core on non-text/plain") },
            onVaultUpdated = { vaultUpdates.incrementAndGet() }
        )
        assertNull(badMimeDecision.forwardText)
        assertNull(badMimeDecision.toastMsg)

        assertEquals(0, llmLoadCalls.get())
        assertEquals(3, ingestedTexts.size)
        assertEquals(3, vaultUpdates.get())
    }
}
