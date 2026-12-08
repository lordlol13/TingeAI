package uz.tingeai.argon

import android.app.Application
import android.app.Notification
import android.content.ClipDescription
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.pm.ActivityInfo
import android.content.pm.ApplicationInfo
import android.content.pm.PackageInfo
import android.content.pm.ResolveInfo
import android.os.UserHandle
import android.service.notification.StatusBarNotification
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import uniffi.argon_core.ArgonCoreInterface
import uniffi.argon_core.IngestOutcome
import uniffi.argon_core.ReconcileResult
import uz.tingeai.argon.notifications.ArgonNotificationListenerService
import uz.tingeai.argon.payments.PaymentHandoffLauncher
import uz.tingeai.argon.payments.SmartHandoffRequest
import uz.tingeai.argon.payments.SmartHandoffResult
import uz.tingeai.argon.payments.UzbekBankId
import uz.tingeai.argon.payments.VerifiedBankRegistry
import java.lang.reflect.Proxy
import java.util.concurrent.atomic.AtomicInteger

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class SmartHandoffRobolectricTests {

    private fun registerInstalledApp(
        app: Application,
        packageName: String,
        deepLinkScheme: String? = null
    ) {
        val shadowPm = shadowOf(app.packageManager)
        val pkgInfo = PackageInfo().apply {
            this.packageName = packageName
            applicationInfo = ApplicationInfo().apply {
                this.packageName = packageName
                enabled = true
            }
        }
        shadowPm.installPackage(pkgInfo)

        val launchIntent = Intent(Intent.ACTION_MAIN).apply {
            addCategory(Intent.CATEGORY_LAUNCHER)
            setPackage(packageName)
        }
        val launchResolve = ResolveInfo().apply {
            activityInfo = ActivityInfo().apply {
                this.packageName = packageName
                name = "$packageName.MainActivity"
                exported = true
            }
        }
        @Suppress("DEPRECATION")
        shadowPm.addResolveInfoForIntent(launchIntent, launchResolve)

        if (!deepLinkScheme.isNullOrBlank()) {
            val deepIntent = Intent(
                Intent.ACTION_VIEW,
                android.net.Uri.parse("$deepLinkScheme://pay?amount=500000")
            ).apply {
                setPackage(packageName)
            }
            val deepResolve = ResolveInfo().apply {
                activityInfo = ActivityInfo().apply {
                    this.packageName = packageName
                    name = "$packageName.PayActivity"
                    exported = true
                }
            }
            shadowPm.addResolveInfoForIntent(deepIntent, deepResolve)
        }
    }

    @Test
    fun verifiedRegistryDeclaresAllSixUzbekBankPackageIds() {
        val expected = mapOf(
            UzbekBankId.UZUM to "uz.kapitalbank.android",
            UzbekBankId.PAYME to "uz.dida.payme",
            UzbekBankId.CLICK to "air.com.ssdsoftwaresolutions.clickuz",
            UzbekBankId.TBC to "ge.space.app.uzbekistan",
            UzbekBankId.AVO to "uz.avo.app",
            UzbekBankId.PAYNET to "uz.paynet.flagship_mobile"
        )
        assertEquals(6, VerifiedBankRegistry.allBanks.size)
        for ((id, pkg) in expected) {
            val found = VerifiedBankRegistry.allBanks.firstOrNull { it.id == id }
            assertNotNull("Missing bank $id in VerifiedBankRegistry", found)
            assertEquals(pkg, found!!.packageName)
        }
    }

    @Test
    fun smartHandoffCopiesCardNumberWithExtraIsSensitiveAndFormatsRussianConfirmation() {
        val app = RuntimeEnvironment.getApplication()
        registerInstalledApp(app, "uz.dida.payme", deepLinkScheme = "payme")

        val request = SmartHandoffRequest(
            pendingTxId = "ptx_clip_1",
            amountUzs = 500_000L,
            amountTiyin = 50_000_000L,
            targetBank = "Payme",
            recipientLabel = "Matteo Ricci",
            recipientCardOrPhone = "8600 4900 1234 5678",
            deepLinkUri = "payme://pay?amount=500000",
            packageName = "uz.dida.payme"
        )

        val result = PaymentHandoffLauncher.executeSmartHandoff(app, request, showToast = false)
        assertTrue("Expected LaunchedBankApp, got $result", result is SmartHandoffResult.LaunchedBankApp)
        val launched = result as SmartHandoffResult.LaunchedBankApp
        assertEquals("Карта скопирована · 500 000 UZS · Открываю Payme", launched.confirmationMessage)
        assertTrue(launched.copiedToClipboard)
        assertTrue(launched.usedDeepLink)

        val clipboard = app.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
        val primaryClip = clipboard.primaryClip
        assertNotNull("Clipboard must contain copied card", primaryClip)
        assertEquals("8600 4900 1234 5678", primaryClip!!.getItemAt(0).text.toString())
        val extras = primaryClip.description.extras
        assertNotNull("ClipDescription extras must be present on Android 13+", extras)
        assertTrue(
            "ClipDescription.EXTRA_IS_SENSITIVE must be true",
            extras!!.getBoolean(ClipDescription.EXTRA_IS_SENSITIVE, false)
        )

        val startedIntent = shadowOf(app).nextStartedActivity
        assertNotNull("Payme activity must be started", startedIntent)
        assertEquals("uz.dida.payme", startedIntent.`package`)
    }

    @Test
    fun packageManagerResolutionFallsBackToLaunchIntentAndOpensBankPickerWhenMissing() {
        val app = RuntimeEnvironment.getApplication()
        // Install AVO Bank (no deep link -> getLaunchIntentForPackage fallback) and TBC UZ, leave Payme uninstalled
        registerInstalledApp(app, "uz.avo.app", deepLinkScheme = null)
        registerInstalledApp(app, "ge.space.app.uzbekistan", deepLinkScheme = null)

        // 1. Installed app without deep-link URI falls back to getLaunchIntentForPackage
        val avoReq = SmartHandoffRequest(
            pendingTxId = "ptx_avo_1",
            amountUzs = 120_000L,
            amountTiyin = 12_000_000L,
            targetBank = "AVO Bank",
            recipientLabel = "Eva Novak",
            recipientCardOrPhone = "+998901234567",
            deepLinkUri = null,
            packageName = "uz.avo.app"
        )
        val avoRes = PaymentHandoffLauncher.executeSmartHandoff(app, avoReq, showToast = false)
        assertTrue(avoRes is SmartHandoffResult.LaunchedBankApp)
        val avoLaunched = avoRes as SmartHandoffResult.LaunchedBankApp
        assertFalse(avoLaunched.usedDeepLink)
        assertEquals("uz.avo.app", avoLaunched.bank.packageName)
        assertEquals("Номер скопирован · 120 000 UZS · Открываю AVO Bank", avoLaunched.confirmationMessage)
        val avoIntent = shadowOf(app).nextStartedActivity
        assertNotNull(avoIntent)
        assertEquals("uz.avo.app", avoIntent.`package`)

        // 2. Uninstalled target bank (Payme) returns NeedsBankPicker listing only installed Uzbek banks
        val missingPaymeReq = SmartHandoffRequest(
            pendingTxId = "ptx_missing_1",
            amountUzs = 500_000L,
            amountTiyin = 50_000_000L,
            targetBank = "Payme",
            recipientLabel = "Matteo Ricci",
            recipientCardOrPhone = "8600 4900 1234 5678",
            deepLinkUri = "payme://pay?amount=500000",
            packageName = "uz.dida.payme"
        )
        val missingRes = PaymentHandoffLauncher.executeSmartHandoff(app, missingPaymeReq, showToast = false)
        assertTrue("Expected NeedsBankPicker when target bank not installed", missingRes is SmartHandoffResult.NeedsBankPicker)
        val picker = missingRes as SmartHandoffResult.NeedsBankPicker
        assertEquals("uz.dida.payme", picker.playStorePackageName)
        assertEquals(
            listOf("ge.space.app.uzbekistan", "uz.avo.app"),
            picker.installedBanks.map { it.packageName }
        )
        assertTrue(picker.copiedToClipboard)
    }

    @Test
    fun outgoingDebitParserExtractsBankAmountAndSha256WithoutBalanceConfusion() {
        val parsed = ArgonNotificationListenerService.extractOutgoingDebit(
            sourcePackage = "uz.dida.payme",
            title = "Payme",
            rawText = "Перевод 500 000 сум выполнен, остаток 2 450 000 сум",
            timestampMs = 1_735_000_123_456L
        )
        assertNotNull(parsed)
        assertEquals("Payme", parsed!!.bank)
        assertEquals(500_000L, parsed.amountUzs)
        assertEquals(64, parsed.rawHash.length)

        val parsedUzum = ArgonNotificationListenerService.extractOutgoingDebit(
            sourcePackage = "uz.kapitalbank.android",
            title = "Uzum Bank",
            rawText = "O'tkazma: 250 000.00 UZS muvaffaqiyatli, qoldiq 1 000 000 UZS",
            timestampMs = 1_735_000_200_000L
        )
        assertNotNull(parsedUzum)
        assertEquals("Uzum Bank", parsedUzum!!.bank)
        assertEquals(250_000L, parsedUzum.amountUzs)

        val incoming = ArgonNotificationListenerService.extractOutgoingDebit(
            sourcePackage = "uz.kapitalbank.android",
            title = "Uzum Bank",
            rawText = "Пополнение карты на 500 000 сум",
            timestampMs = 1_735_000_300_000L
        )
        assertEquals(null, incoming)
    }

    @Test
    fun endToEndNotificationListenerReconcilesViaEngineHolderCoreOnlyWithoutLlmLoad() {
        runBlocking {
        val llmLoadCalls = AtomicInteger(0)
        val ingestCalls = AtomicInteger(0)
        val reconciledCalls = mutableListOf<Triple<String, Long, String>>()
        val reconcileInvoked = CompletableDeferred<Unit>()

        val fakeCore = Proxy.newProxyInstance(
            ArgonCoreInterface::class.java.classLoader,
            arrayOf(ArgonCoreInterface::class.java)
        ) { _, method, args ->
            when (method.name) {
                "llmLoad" -> {
                    llmLoadCalls.incrementAndGet()
                    throw AssertionError("I-06 VIOLATION: llmLoad must never be called from NotificationListenerService")
                }
                "reconcileIncomingNotification" -> {
                    val bank = args[0] as String
                    val amountUzs = args[1] as Long
                    val rawHash = args[3] as String
                    reconciledCalls.add(Triple(bank, amountUzs, rawHash))
                    reconcileInvoked.complete(Unit)
                    ReconcileResult.Confirmed(
                        pendingTxId = "ptx_handoff_e2e_1",
                        transactionId = "tx_confirmed_1",
                        bank = bank,
                        amountUzs = amountUzs,
                        amountTiyin = amountUzs * 100L,
                        newBalanceTiyin = 50_000_000L
                    )
                }
                "ingestNotificationWithTitle" -> {
                    ingestCalls.incrementAndGet()
                    IngestOutcome.UnmatchedNotification
                }
                else -> throw UnsupportedOperationException("Unexpected call: ${method.name}")
            }
        } as ArgonCoreInterface

        ArgonNotificationListenerService.testCoreProviderOverride = { fakeCore }
        try {
            val eventDeferred = CompletableDeferred<ReconcileConfirmedEvent>()
            val collectorJob = launch(start = CoroutineStart.UNDISPATCHED) {
                eventDeferred.complete(EngineHolder.reconcileEvents.first())
            }

            val controller = Robolectric.buildService(ArgonNotificationListenerService::class.java).create()
            val service = controller.get()

            val postTimeMs = 1_735_000_555_000L
            val notification = Notification.Builder(service, "test_channel")
                .setContentTitle("Payme")
                .setContentText("Перевод 500 000 сум выполнен")
                .setSmallIcon(android.R.drawable.ic_dialog_info)
                .build()

            @Suppress("DEPRECATION")
            val sbn = StatusBarNotification(
                "uz.dida.payme",
                "uz.dida.payme",
                101,
                "handoff_tag",
                1000,
                0,
                0,
                notification,
                UserHandle.getUserHandleForUid(1000),
                postTimeMs
            )

            service.onNotificationPosted(sbn)

            withTimeout(5_000L) {
                reconcileInvoked.await()
                val emitted = eventDeferred.await()
                assertEquals("ptx_handoff_e2e_1", emitted.pendingTxId)
                assertEquals("Payme", emitted.bank)
                assertEquals(500_000L, emitted.amountUzs)
            }
            collectorJob.cancel()

            assertEquals(0, llmLoadCalls.get())
            assertEquals("Confirmed handoff must not double-record via ingestNotificationWithTitle", 0, ingestCalls.get())
            assertEquals(1, reconciledCalls.size)
            assertEquals("Payme", reconciledCalls[0].first)
            assertEquals(500_000L, reconciledCalls[0].second)
            assertEquals(64, reconciledCalls[0].third.length)
            controller.destroy()
        } finally {
            ArgonNotificationListenerService.testCoreProviderOverride = null
        }
        }
    }
}
