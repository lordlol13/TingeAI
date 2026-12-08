package uz.tingeai.argon

import android.content.ActivityNotFoundException
import android.content.Intent
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import uniffi.argon_core.ArgonCoreInterface
import uniffi.argon_core.AuthProof
import uniffi.argon_core.ExternalPaymentHandoffPayload
import uniffi.argon_core.PaymentRailKind
import uniffi.argon_core.PendingTransaction
import uz.tingeai.argon.payments.HandoffStepKind
import uz.tingeai.argon.payments.PaymentHandoffLaunchResult
import uz.tingeai.argon.payments.PaymentHandoffLauncher
import java.lang.reflect.Proxy
import java.util.concurrent.atomic.AtomicInteger

class PaymentHandoffLauncherTests {

    private fun sampleTx(status: String = "IN_FLIGHT"): PendingTransaction {
        return PendingTransaction(
            id = "ptx_handoff_1",
            sourceOrigin = "MANUAL_PAY",
            sourceCardId = "card_1",
            recipientContactId = "c_1",
            recipientDisplay = "Matteo Ricci",
            recipientToken = "8600 **** **** 0000",
            amountTiyin = 5_000_000L,
            currency = "UZS",
            requiresBiometric = true,
            payloadHash = "deadbeefcafebabe",
            status = status,
            createdAt = 1_735_000_000L,
            expiresAt = 1_735_000_300L
        )
    }

    private fun samplePayload(
        rail: PaymentRailKind,
        tx: PendingTransaction
    ): ExternalPaymentHandoffPayload {
        val pkg = PaymentHandoffLauncher.expectedPackageName(rail).orEmpty()
        val deepLink = when (rail) {
            PaymentRailKind.CLICK -> "clickuz://pay?amount=50000&recipient=8600&tx_id=${tx.id}"
            PaymentRailKind.PAYME -> "payme://pay?amount=5000000&recipient=8600&tx_id=${tx.id}"
            PaymentRailKind.UZUM -> "uzumbank://transfer?amount=5000000&recipient=8600&tx_id=${tx.id}"
            PaymentRailKind.TBC_UZ -> "tbcuz://transfer?amount=50000&recipient=8600&tx_id=${tx.id}"
            PaymentRailKind.AVO_BANK -> "avo://transfer?amount=50000&recipient=8600&tx_id=${tx.id}"
            PaymentRailKind.PAYNET -> "paynet://transfer?amount=50000&recipient=8600&tx_id=${tx.id}"
            PaymentRailKind.MOCK_LEDGER -> ""
        }
        val fallback = when (rail) {
            PaymentRailKind.CLICK -> "https://my.click.uz/services/pay?amount=50000&tx_id=${tx.id}"
            PaymentRailKind.PAYME -> "https://checkout.paycom.uz/?amount=5000000&tx_id=${tx.id}"
            PaymentRailKind.UZUM -> "https://uzumbank.uz/pay?amount=5000000&tx_id=${tx.id}"
            PaymentRailKind.TBC_UZ -> "https://tbcbank.uz"
            PaymentRailKind.AVO_BANK -> "https://avo.uz"
            PaymentRailKind.PAYNET -> "https://paynet.uz"
            PaymentRailKind.MOCK_LEDGER -> ""
        }
        return ExternalPaymentHandoffPayload(
            rail = rail,
            pendingTxId = tx.id,
            amountTiyin = tx.amountTiyin,
            amountUzs = tx.amountTiyin / 100L,
            recipientDisplay = tx.recipientDisplay,
            recipientMasked = tx.recipientToken,
            deepLinkUri = deepLink,
            fallbackUrl = fallback,
            packageName = pkg,
            payloadHash = tx.payloadHash
        )
    }

    private fun createHandoffCore(
        calls: AtomicInteger,
        payloadOverride: ((PaymentRailKind, PendingTransaction) -> ExternalPaymentHandoffPayload)? = null
    ): ArgonCoreInterface {
        return Proxy.newProxyInstance(
            ArgonCoreInterface::class.java.classLoader,
            arrayOf(ArgonCoreInterface::class.java)
        ) { _, method, args ->
            when (method.name) {
                "buildExternalPaymentHandoff" -> {
                    calls.incrementAndGet()
                    val rail = args[0] as PaymentRailKind
                    val tx = args[1] as PendingTransaction
                    payloadOverride?.invoke(rail, tx) ?: samplePayload(rail, tx)
                }
                "prepareExternalHandoff" -> {
                    calls.incrementAndGet()
                    val txId = args[0] as String
                    val rail = args[1] as PaymentRailKind
                    val tx = sampleTx("IN_FLIGHT").copy(id = txId)
                    payloadOverride?.invoke(rail, tx) ?: samplePayload(rail, tx)
                }
                else -> throw UnsupportedOperationException("Unexpected call: ${method.name}")
            }
        } as ArgonCoreInterface
    }

    @Test
    fun enforcesConfirmedStatusAndRejectsUnconfirmedOrMockRail() {
        val coreCalls = AtomicInteger(0)
        val core = createHandoffCore(coreCalls)

        for (badStatus in listOf("AWAITING_CONFIRMATION", "CANCELLED", "EXPIRED", "FAILED")) {
            val res = PaymentHandoffLauncher.prepareAndBuildPayload(
                core = core,
                rail = PaymentRailKind.PAYME,
                confirmedTx = sampleTx(status = badStatus)
            )
            assertTrue("Status $badStatus must be rejected before handoff", res.isFailure)
        }
        assertEquals("Unconfirmed tx must never reach buildExternalPaymentHandoff", 0, coreCalls.get())

        val mockRes = PaymentHandoffLauncher.prepareAndBuildPayload(
            core = core,
            rail = PaymentRailKind.MOCK_LEDGER,
            confirmedTx = sampleTx("IN_FLIGHT")
        )
        assertTrue(mockRes.isFailure)
        assertEquals(0, coreCalls.get())

        for (rail in listOf(PaymentRailKind.CLICK, PaymentRailKind.PAYME, PaymentRailKind.UZUM)) {
            val ok = PaymentHandoffLauncher.prepareAndBuildPayload(
                core = core,
                rail = rail,
                confirmedTx = sampleTx("IN_FLIGHT")
            )
            assertTrue("Rail $rail must succeed for IN_FLIGHT: ${ok.exceptionOrNull()}", ok.isSuccess)
        }
        assertEquals(3, coreCalls.get())
    }

    @Test
    fun routesClickPaymeUzumWithNativeThenHttpsFallbackThenPlayStore() {
        val tx = sampleTx("EXECUTED")

        for (rail in listOf(PaymentRailKind.CLICK, PaymentRailKind.PAYME, PaymentRailKind.UZUM)) {
            val payload = samplePayload(rail, tx)
            val steps = PaymentHandoffLauncher.buildLaunchSteps(payload)
            assertEquals(4, steps.size)
            assertEquals(HandoffStepKind.NATIVE_APP, steps[0].kind)
            assertEquals(Intent.ACTION_VIEW, steps[0].action)
            assertEquals(PaymentHandoffLauncher.expectedPackageName(rail), steps[0].targetPackage)
            assertEquals(HandoffStepKind.WEB_FALLBACK, steps[1].kind)
            assertTrue(steps[1].uri.startsWith("https://"))
            assertEquals(HandoffStepKind.PLAY_STORE, steps[2].kind)
            assertTrue(steps[2].uri.startsWith("market://details?id="))
            assertEquals(HandoffStepKind.PLAY_STORE, steps[3].kind)
            assertTrue(steps[3].uri.startsWith("https://play.google.com/store/apps/details?id="))

            // 1. Native app installed -> launches native app
            val nativeRes = PaymentHandoffLauncher.executeLaunchSteps(
                rail = rail,
                steps = steps,
                canResolve = { it.kind == HandoffStepKind.NATIVE_APP },
                startStep = {}
            )
            assertTrue(nativeRes is PaymentHandoffLaunchResult.LaunchedNativeApp)
            assertEquals(
                PaymentHandoffLauncher.expectedPackageName(rail),
                (nativeRes as PaymentHandoffLaunchResult.LaunchedNativeApp).packageName
            )

            // 2. Native app missing (or throws ActivityNotFoundException) -> falls back to HTTPS checkout
            val webRes = PaymentHandoffLauncher.executeLaunchSteps(
                rail = rail,
                steps = steps,
                canResolve = { true },
                startStep = { step ->
                    if (step.kind == HandoffStepKind.NATIVE_APP) {
                        throw ActivityNotFoundException("App removed")
                    }
                }
            )
            assertTrue(webRes is PaymentHandoffLaunchResult.LaunchedWebFallback)
            assertEquals(payload.fallbackUrl, (webRes as PaymentHandoffLaunchResult.LaunchedWebFallback).url)

            // 3. Native app and browser unavailable -> falls back to Play Store
            val storeRes = PaymentHandoffLauncher.executeLaunchSteps(
                rail = rail,
                steps = steps,
                canResolve = { it.kind == HandoffStepKind.PLAY_STORE },
                startStep = {}
            )
            assertTrue(storeRes is PaymentHandoffLaunchResult.LaunchedPlayStore)

            // 4. Nothing resolvable -> graceful Failed result
            val failRes = PaymentHandoffLauncher.executeLaunchSteps(
                rail = rail,
                steps = steps,
                canResolve = { false },
                startStep = {}
            )
            assertTrue(failRes is PaymentHandoffLaunchResult.Failed)
        }
    }

    @Test
    fun rejectsTamperedSchemeOrHashFromCorePayload() {
        val tx = sampleTx("IN_FLIGHT")
        val badSchemeCore = createHandoffCore(AtomicInteger(0)) { rail, t ->
            samplePayload(rail, t).copy(deepLinkUri = "javascript:alert(1)")
        }
        val resScheme = PaymentHandoffLauncher.prepareAndBuildPayload(badSchemeCore, PaymentRailKind.PAYME, tx)
        assertTrue(resScheme.isFailure)

        val badHttpCore = createHandoffCore(AtomicInteger(0)) { rail, t ->
            samplePayload(rail, t).copy(fallbackUrl = "http://insecure.example.com")
        }
        val resHttp = PaymentHandoffLauncher.prepareAndBuildPayload(badHttpCore, PaymentRailKind.CLICK, tx)
        assertTrue(resHttp.isFailure)

        val badHashCore = createHandoffCore(AtomicInteger(0)) { rail, t ->
            samplePayload(rail, t).copy(payloadHash = "tampered")
        }
        val resHash = PaymentHandoffLauncher.prepareAndBuildPayload(badHashCore, PaymentRailKind.UZUM, tx)
        assertTrue(resHash.isFailure)
    }

    @Test
    fun signedHandoffEnforcesSignatureAndRoutesViaPrepareExternalHandoff() {
        val calls = AtomicInteger(0)
        val core = createHandoffCore(calls)

        // Blank ECDSA signature rejected before hitting ArgonCore
        val blankSig = PaymentHandoffLauncher.prepareSignedHandoffPayload(
            core = core,
            pendingTxId = "ptx_signed_1",
            rail = PaymentRailKind.PAYME,
            authProof = AuthProof.BiometricOrButtonConfirmed("deadbeef", ""),
            nowTs = 1_735_000_050L
        )
        assertTrue(blankSig.isFailure)
        assertEquals(0, calls.get())

        val validSig = PaymentHandoffLauncher.prepareSignedHandoffPayload(
            core = core,
            pendingTxId = "ptx_signed_1",
            rail = PaymentRailKind.UZUM,
            authProof = AuthProof.BiometricOrButtonConfirmed("deadbeef", "3045022100abcd"),
            nowTs = 1_735_000_050L
        )
        assertTrue("Signed handoff must succeed: ${validSig.exceptionOrNull()}", validSig.isSuccess)
        assertEquals(1, calls.get())
        assertEquals("uz.kapitalbank.android", validSig.getOrThrow().packageName)
        assertTrue(validSig.getOrThrow().deepLinkUri.startsWith("uzumbank://transfer"))
    }
}
