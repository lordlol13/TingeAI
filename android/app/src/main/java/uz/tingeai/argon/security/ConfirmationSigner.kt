package uz.tingeai.argon.security

import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import androidx.annotation.VisibleForTesting
import uniffi.argon_core.ArgonCore
import uniffi.argon_core.ArgonCoreInterface
import uz.tingeai.argon.EngineHolder
import java.lang.ref.WeakReference
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.PrivateKey
import java.security.Signature
import java.security.spec.ECGenParameterSpec

/**
 * F4.7 / Q5: Аппаратная подпись `payload_hash` (ECDSA P-256 `SHA256withECDSA`) через Android Keystore.
 *
 * Поддерживает два аппаратных ключа P-256:
 * - [BIO_CONFIRM_KEY_ALIAS]: биометрически связанный ключ (`setUserAuthenticationRequired(true)`),
 *   разблокируемый на одну подпись через `BiometricPrompt.CryptoObject(Signature)`.
 * - [CONFIRM_KEY_ALIAS]: базовый аппаратный ключ AndroidKeyStore для подтверждений кнопкой
 *   (малые суммы без обязательной биометрии) или фолбэка `DEVICE_CREDENTIAL`, когда `BIOMETRIC_STRONG`
 *   отсутствует на устройстве.
 *
 * Публичные ключи в формате SubjectPublicKeyInfo (DER) регистрируются в `argon-core`
 * в двух независимых слотах: стандартный (`registerConfirmationPublicKey`) и биометрический
 * (`registerBiometricConfirmationPubkeyHex`), после чего `confirm_and_execute_tx` fail-closed
 * проверяет криптографическую подпись каждой транзакции против обоих активных ключей.
 */
object ConfirmationSigner {
    private const val ANDROID_KEYSTORE = "AndroidKeyStore"
    const val CONFIRM_KEY_ALIAS = "argon_tx_confirm_p256_v1"
    const val BIO_CONFIRM_KEY_ALIAS = "argon_tx_confirm_bio_p256_v1"

    private val keystoreLock = Any()

    internal interface KeyProvider {
        fun getStandardPublicKeySpki(): ByteArray
        fun signWithStandardKey(payloadHash: String): String
        fun getBiometricPublicKeySpki(): ByteArray
        fun prepareBiometricSignature(): Signature?
        fun regenerateBiometricKeySpki(): ByteArray = getBiometricPublicKeySpki()
    }

    @Volatile
    private var testKeyProvider: KeyProvider? = null

    private var lastRegisteredStdCore: WeakReference<ArgonCoreInterface>? = null
    private var lastRegisteredStdSpki: ByteArray? = null
    private var lastRegisteredBioCore: WeakReference<ArgonCoreInterface>? = null
    private var lastRegisteredBioSpki: ByteArray? = null

    @VisibleForTesting
    internal fun setTestKeyProvider(provider: KeyProvider?) {
        synchronized(keystoreLock) {
            testKeyProvider = provider
            clearRegistrationCachesLocked()
        }
    }

    @VisibleForTesting
    internal fun resetRegistrationCacheForTest() {
        synchronized(keystoreLock) {
            clearRegistrationCachesLocked()
        }
    }

    private fun clearRegistrationCachesLocked() {
        lastRegisteredStdCore = null
        lastRegisteredStdSpki = null
        lastRegisteredBioCore = null
        lastRegisteredBioSpki = null
    }

    /**
     * Регистрирует публичный ключ ECDSA P-256 (DER SPKI) в `argon-core`.
     * В продакшене НЕ глотает ошибки AndroidKeyStore — бросает [IllegalStateException].
     */
    fun ensureRegisteredWithCore(core: ArgonCore) {
        ensureRegisteredWithCoreInternal(core)
    }

    @VisibleForTesting
    internal fun ensureRegisteredWithCoreInternal(core: ArgonCoreInterface) {
        try {
            synchronized(keystoreLock) {
                val spkiBytes = testKeyProvider?.getStandardPublicKeySpki()
                    ?: getOrCreateStandardKeyPairPublicKeySpkiLocked()
                registerStandardIfNeededLocked(core, spkiBytes)
            }
        } catch (e: Exception) {
            throw IllegalStateException(
                "Не удалось зарегистрировать аппаратный ключ подтверждения AndroidKeyStore",
                e
            )
        }
    }

    /**
     * Регистрирует публичный ключ биометрически связанного ключа [BIO_CONFIRM_KEY_ALIAS] в `argon-core`.
     */
    fun ensureBiometricKeyRegisteredWithCore(core: ArgonCore) {
        ensureBiometricKeyRegisteredWithCoreInternal(core)
    }

    @VisibleForTesting
    internal fun ensureBiometricKeyRegisteredWithCoreInternal(core: ArgonCoreInterface) {
        try {
            synchronized(keystoreLock) {
                val spkiBytes = testKeyProvider?.getBiometricPublicKeySpki()
                    ?: getOrCreateBiometricKeyPairPublicKeySpkiLocked()
                registerBiometricIfNeededLocked(core, spkiBytes)
            }
        } catch (e: Exception) {
            throw IllegalStateException(
                "Не удалось зарегистрировать биометрический ключ подтверждения AndroidKeyStore",
                e
            )
        }
    }

    /**
     * Инициализирует [Signature] (`SHA256withECDSA`) на биометрически связанном ключе P-256
     * для передачи в `BiometricPrompt.CryptoObject(signature)`.
     *
     * При [KeyPermanentlyInvalidatedException] (например, после добавления нового отпечатка в системе)
     * автоматически пересоздаёт биометрический ключ, перерегистрирует публичный ключ в ядре
     * и повторяет инициализацию один раз.
     * Возвращает `null`, если устройство не поддерживает или не имеет настроенной `BIOMETRIC_STRONG`.
     */
    fun prepareBiometricSignature(): Signature? {
        return prepareBiometricSignatureInternal(EngineHolder.currentOrNull())
    }

    fun prepareBiometricSignature(core: ArgonCore?): Signature? {
        return prepareBiometricSignatureInternal(core ?: EngineHolder.currentOrNull())
    }

    @VisibleForTesting
    internal fun prepareBiometricSignatureInternal(core: ArgonCoreInterface?): Signature? {
        return try {
            initBiometricSignatureOnce()
        } catch (_: KeyPermanentlyInvalidatedException) {
            try {
                val newSpki = synchronized(keystoreLock) {
                    lastRegisteredBioCore = null
                    lastRegisteredBioSpki = null
                    val provider = testKeyProvider
                    if (provider != null) {
                        provider.regenerateBiometricKeySpki()
                    } else {
                        deleteKeyAliasQuietlyLocked(BIO_CONFIRM_KEY_ALIAS)
                        getOrCreateBiometricKeyPairPublicKeySpkiLocked()
                    }
                }
                val targetCore = core ?: EngineHolder.currentOrNull()
                if (targetCore != null) {
                    synchronized(keystoreLock) {
                        registerBiometricIfNeededLocked(targetCore, newSpki)
                    }
                }
                initBiometricSignatureOnce()
            } catch (_: Exception) {
                null
            }
        } catch (_: Exception) {
            null
        }
    }

    /**
     * Завершает подпись `payloadHash` с использованием разблокированного биометрией объекта [Signature]
     * из `BiometricPrompt.AuthenticationResult.cryptoObject?.signature`.
     */
    fun completeBiometricSignatureHex(signature: Signature, payloadHash: String): String {
        require(payloadHash.isNotEmpty()) { "payloadHash не может быть пустым" }
        try {
            signature.update(payloadHash.toByteArray(Charsets.UTF_8))
            val derBytes = signature.sign()
            return bytesToHex(derBytes)
        } catch (e: Exception) {
            throw IllegalStateException("Не удалось подписать payloadHash биометрическим ключом", e)
        }
    }

    /**
     * Подписывает `payloadHash` стандартным аппаратным ключом [CONFIRM_KEY_ALIAS].
     * Используется для подтверждений кнопкой (когда биометрия не требуется) или фолбэка `DEVICE_CREDENTIAL`.
     */
    fun signPayloadHashHex(payloadHash: String): String {
        require(payloadHash.isNotEmpty()) { "payloadHash не может быть пустым" }
        return synchronized(keystoreLock) {
            testKeyProvider?.let { return@synchronized it.signWithStandardKey(payloadHash) }

            try {
                val ks = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
                val entry = ks.getEntry(CONFIRM_KEY_ALIAS, null) as? KeyStore.PrivateKeyEntry
                    ?: run {
                        getOrCreateStandardKeyPairPublicKeySpkiLocked()
                        val reloaded = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
                        reloaded.getEntry(CONFIRM_KEY_ALIAS, null) as KeyStore.PrivateKeyEntry
                    }
                signWithPrivateKey(entry.privateKey, payloadHash.toByteArray(Charsets.UTF_8))
            } catch (e: Exception) {
                throw IllegalStateException("Аппаратный ключ подтверждения недоступен", e)
            }
        }
    }

    fun bytesToHex(bytes: ByteArray): String {
        val hexChars = CharArray(bytes.size * 2)
        val digits = "0123456789abcdef"
        for (i in bytes.indices) {
            val v = bytes[i].toInt() and 0xFF
            hexChars[i * 2] = digits[v ushr 4]
            hexChars[i * 2 + 1] = digits[v and 0x0F]
        }
        return String(hexChars)
    }

    private fun registerStandardIfNeededLocked(core: ArgonCoreInterface, spkiBytes: ByteArray) {
        if (lastRegisteredStdCore?.get() === core &&
            lastRegisteredStdSpki != null &&
            lastRegisteredStdSpki!!.contentEquals(spkiBytes)
        ) {
            return
        }
        core.registerConfirmationPublicKey(spkiBytes)
        lastRegisteredStdCore = WeakReference(core)
        lastRegisteredStdSpki = spkiBytes.copyOf()
    }

    private fun registerBiometricIfNeededLocked(core: ArgonCoreInterface, spkiBytes: ByteArray) {
        if (lastRegisteredBioCore?.get() === core &&
            lastRegisteredBioSpki != null &&
            lastRegisteredBioSpki!!.contentEquals(spkiBytes)
        ) {
            return
        }
        core.registerBiometricConfirmationPubkeyHex(bytesToHex(spkiBytes))
        lastRegisteredBioCore = WeakReference(core)
        lastRegisteredBioSpki = spkiBytes.copyOf()
    }

    private fun initBiometricSignatureOnce(): Signature? {
        return synchronized(keystoreLock) {
            testKeyProvider?.let { return@synchronized it.prepareBiometricSignature() }
            val ks = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
            val entry = ks.getEntry(BIO_CONFIRM_KEY_ALIAS, null) as? KeyStore.PrivateKeyEntry
                ?: run {
                    getOrCreateBiometricKeyPairPublicKeySpkiLocked()
                    val reloaded = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
                    reloaded.getEntry(BIO_CONFIRM_KEY_ALIAS, null) as KeyStore.PrivateKeyEntry
                }
            val signature = Signature.getInstance("SHA256withECDSA")
            signature.initSign(entry.privateKey)
            signature
        }
    }

    private fun getOrCreateStandardKeyPairPublicKeySpkiLocked(): ByteArray {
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

    private fun getOrCreateBiometricKeyPairPublicKeySpkiLocked(): ByteArray {
        val ks = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
        ks.getCertificate(BIO_CONFIRM_KEY_ALIAS)?.publicKey?.encoded?.let { return it }

        val kpg = KeyPairGenerator.getInstance(
            KeyProperties.KEY_ALGORITHM_EC,
            ANDROID_KEYSTORE
        )
        val builder = KeyGenParameterSpec.Builder(
            BIO_CONFIRM_KEY_ALIAS,
            KeyProperties.PURPOSE_SIGN or KeyProperties.PURPOSE_VERIFY
        )
            .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
            .setDigests(KeyProperties.DIGEST_SHA256)
            .setUserAuthenticationRequired(true)
            .setInvalidatedByBiometricEnrollment(true)

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            builder.setUserAuthenticationParameters(
                0,
                KeyProperties.AUTH_BIOMETRIC_STRONG
            )
        } else {
            @Suppress("DEPRECATION")
            builder.setUserAuthenticationValidityDurationSeconds(-1)
        }

        kpg.initialize(builder.build())
        return kpg.generateKeyPair().public.encoded
    }

    private fun deleteKeyAliasQuietlyLocked(alias: String) {
        try {
            val ks = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
            if (ks.containsAlias(alias)) {
                ks.deleteEntry(alias)
            }
        } catch (_: Exception) {
            // Игнорируем ошибку очистки устаревшего ключа
        }
    }

    private fun signWithPrivateKey(privateKey: PrivateKey, messageBytes: ByteArray): String {
        val signature = Signature.getInstance("SHA256withECDSA")
        signature.initSign(privateKey)
        signature.update(messageBytes)
        return bytesToHex(signature.sign())
    }
}
