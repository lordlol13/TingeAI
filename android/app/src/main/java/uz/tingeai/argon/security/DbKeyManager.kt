package uz.tingeai.argon.security

import android.content.Context
import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.security.keystore.StrongBoxUnavailableException
import android.util.Base64
import androidx.annotation.RequiresApi
import java.security.KeyStore
import java.security.ProviderException
import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

object DbKeyManager {
    private const val ANDROID_KEYSTORE = "AndroidKeyStore"
    private const val MASTER_KEY_ALIAS = "argon_sqlcipher_wrap_key_v1"
    private const val PREFS_NAME = "argon_secure_prefs"
    private const val KEY_CIPHERTEXT = "wrapped_db_key_ct"
    private const val KEY_IV = "wrapped_db_key_iv"

    private const val DB_KEY_BYTES = 32

    /**
     * Возвращает ровно 32 байта (256 бит) для SQLCipher.
     * Вызывающий код ОБЯЗАН вызвать `key.fill(0)` в блоке `finally` сразу после `ArgonCore(...)`.
     */
    @Synchronized
    fun getOrCreateSqlCipherKey(context: Context): ByteArray {
        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val masterKey = getOrCreateHardwareKey()

        val ctB64 = prefs.getString(KEY_CIPHERTEXT, null)
        val ivB64 = prefs.getString(KEY_IV, null)

        if (ctB64 != null || ivB64 != null) {
            if (ctB64 == null || ivB64 == null) {
                throw IllegalStateException("Повреждены метаданные обёрнутого ключа БД SQLCipher")
            }
            val iv = Base64.decode(ivB64, Base64.NO_WRAP)
            val ct = Base64.decode(ctB64, Base64.NO_WRAP)
            if (iv.isEmpty() || ct.isEmpty()) {
                throw IllegalStateException("Пустой буфер обёрнутого ключа БД SQLCipher")
            }
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.DECRYPT_MODE, masterKey, GCMParameterSpec(128, iv))
            val unwrapped = cipher.doFinal(ct)
            if (unwrapped.size != DB_KEY_BYTES) {
                unwrapped.fill(0)
                throw IllegalStateException("Некорректная длина ключа БД SQLCipher: ${unwrapped.size}")
            }
            return unwrapped
        }

        val rawKey = ByteArray(DB_KEY_BYTES)
        SecureRandom().nextBytes(rawKey)

        try {
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.ENCRYPT_MODE, masterKey)
            val ct = cipher.doFinal(rawKey)

            val committed = prefs.edit()
                .putString(KEY_CIPHERTEXT, Base64.encodeToString(ct, Base64.NO_WRAP))
                .putString(KEY_IV, Base64.encodeToString(cipher.iv, Base64.NO_WRAP))
                .commit()

            if (!committed) {
                throw IllegalStateException("Не удалось синхронно сохранить обёрнутый ключ БД SQLCipher")
            }

            return rawKey
        } catch (e: Exception) {
            rawKey.fill(0)
            throw e
        }
    }

    private fun getOrCreateHardwareKey(): SecretKey {
        val ks = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
        ks.getKey(MASTER_KEY_ALIAS, null)?.let { return it as SecretKey }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            try {
                return generateStrongBoxKey()
            } catch (_: StrongBoxUnavailableException) {
                // Фолбэк на стандартный TEE / AndroidKeyStore, если StrongBox отсутствует на устройстве
            } catch (_: ProviderException) {
                // Некоторые OEM-реализации бросают ProviderException при недоступном StrongBox
            }
        }

        return generateTeeHardwareKey()
    }

    @RequiresApi(Build.VERSION_CODES.P)
    private fun generateStrongBoxKey(): SecretKey {
        val keyGen = KeyGenerator.getInstance(
            KeyProperties.KEY_ALGORITHM_AES,
            ANDROID_KEYSTORE
        )
        keyGen.init(
            KeyGenParameterSpec.Builder(
                MASTER_KEY_ALIAS,
                KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
            )
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .setIsStrongBoxBacked(true)
                .build()
        )
        return keyGen.generateKey()
    }

    private fun generateTeeHardwareKey(): SecretKey {
        val keyGen = KeyGenerator.getInstance(
            KeyProperties.KEY_ALGORITHM_AES,
            ANDROID_KEYSTORE
        )
        keyGen.init(
            KeyGenParameterSpec.Builder(
                MASTER_KEY_ALIAS,
                KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
            )
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build()
        )
        return keyGen.generateKey()
    }
}
