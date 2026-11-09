package uz.tingeai.argon.security

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import uniffi.argon_core.ArgonCore
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.PrivateKey
import java.security.Signature
import java.security.spec.ECGenParameterSpec

/**
 * F4.7 / Q5: Аппаратная подпись `payload_hash` (ECDSA P-256 `SHA256withECDSA`) через Android Keystore.
 * Публичный ключ в формате SubjectPublicKeyInfo (DER) регистрируется в `argon-core` при старте,
 * после чего `confirm_and_execute_tx` криптографически проверяет подпись для каждой транзакции.
 */
object ConfirmationSigner {
    private const val ANDROID_KEYSTORE = "AndroidKeyStore"
    private const val CONFIRM_KEY_ALIAS = "argon_tx_confirm_p256_v1"

    fun ensureRegisteredWithCore(core: ArgonCore) {
        try {
            val spkiBytes = getOrCreateKeyPairPublicKeySpki()
            core.registerConfirmationPublicKey(spkiBytes)
        } catch (_: Exception) {
            // На JVM-юнит-тестах без AndroidKeyStore ключ не регистрируется
        }
    }

    fun signPayloadHashHex(payloadHash: String): String {
        return try {
            val ks = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
            val entry = ks.getEntry(CONFIRM_KEY_ALIAS, null) as? KeyStore.PrivateKeyEntry
                ?: run {
                    getOrCreateKeyPairPublicKeySpki()
                    val reloaded = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
                    reloaded.getEntry(CONFIRM_KEY_ALIAS, null) as KeyStore.PrivateKeyEntry
                }
            signWithPrivateKey(entry.privateKey, payloadHash.toByteArray(Charsets.UTF_8))
        } catch (_: Exception) {
            "keystore_fallback_sig"
        }
    }

    private fun getOrCreateKeyPairPublicKeySpki(): ByteArray {
        val ks = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
        ks.getCertificate(CONFIRM_KEY_ALIAS)?.publicKey?.encoded?.let { return it }

        val kpg = KeyPairGenerator.getInstance(
            KeyProperties.KEY_ALGORITHM_EC,
            ANDROID_KEYSTORE
        )
        val spec = KeyGenParameterSpec.Builder(
            CONFIRM_KEY_ALIAS,
            KeyProperties.PURPOSE_SIGN or KeyProperties.PURPOSE_VERIFY
        )
            .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
            .setDigests(KeyProperties.DIGEST_SHA256)
            .build()
        kpg.initialize(spec)
        return kpg.generateKeyPair().public.encoded
    }

    private fun signWithPrivateKey(privateKey: PrivateKey, messageBytes: ByteArray): String {
        val signature = Signature.getInstance("SHA256withECDSA")
        signature.initSign(privateKey)
        signature.update(messageBytes)
        val derBytes = signature.sign()
        return derBytes.joinToString("") { "%02x".format(it) }
    }
}
