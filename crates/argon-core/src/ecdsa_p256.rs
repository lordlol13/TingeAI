//! Проверка цифровых подписей ECDSA P-256 (secp256r1 / prime256v1, SHA-256)
//! для аппаратного подтверждения транзакций Android Keystore (`SHA256withECDSA`, Q5 / F4.8).
//! Использует аудитированную реализацию `p256` (RustCrypto).
//! Поддерживает публичные ключи в форматах X.509 SubjectPublicKeyInfo (91 байт DER) и SEC1 (65 байт `0x04 || X || Y`),
//! а также подписи в форматах строгого ASN.1 DER и IEEE P1363 (64 байта `R || S`).

use crate::error::CoreError;
use p256::ecdsa::signature::{Signer, Verifier};
use p256::ecdsa::{Signature, SigningKey, VerifyingKey};
use p256::pkcs8::{DecodePublicKey, EncodePublicKey};
use p256::PublicKey;
use subtle::ConstantTimeEq;

/// Стандартный 27-байтный префикс X.509 SubjectPublicKeyInfo (DER) для несжатого ключа P-256
/// (`id-ecPublicKey` 1.2.840.10045.2.1 + `prime256v1` 1.2.840.10045.3.1.7 + `BIT STRING` 0x03 0x42 0x00 0x04).
pub const P256_SPKI_PREFIX: [u8; 27] = [
    0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2A, 0x86, 0x48, 0xCE, 0x3D, 0x02, 0x01, 0x06, 0x08,
    0x2A, 0x86, 0x48, 0xCE, 0x3D, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00, 0x04,
];

/// Извлекает публичный ключ P-256 из строгого X.509 SubjectPublicKeyInfo (91 байт DER)
/// или несжатого SEC1 (65 байт `0x04 || X || Y`).
pub fn parse_p256_public_key_der(der_or_sec1: &[u8]) -> Result<VerifyingKey, CoreError> {
    if der_or_sec1.len() == 65 && der_or_sec1[0] == 0x04 {
        VerifyingKey::from_sec1_bytes(der_or_sec1).map_err(|_| CoreError::AuthProofInvalid)
    } else if der_or_sec1.len() == 91
        && bool::from(der_or_sec1[..P256_SPKI_PREFIX.len()].ct_eq(&P256_SPKI_PREFIX))
    {
        VerifyingKey::from_public_key_der(der_or_sec1).map_err(|_| CoreError::AuthProofInvalid)
    } else {
        Err(CoreError::AuthProofInvalid)
    }
}

/// Разбирает подпись ECDSA P-256 в формате строгого ASN.1 DER (минимальное кодирование целых, без лишних ведущих нулей)
/// или raw IEEE P1363 64 байта (`R || S`). Гарантирует `1 <= r < N` и `1 <= s < N`.
pub fn parse_p256_signature(sig_bytes: &[u8]) -> Result<Signature, CoreError> {
    if sig_bytes.len() == 64 {
        Signature::from_slice(sig_bytes).map_err(|_| CoreError::AuthProofInvalid)
    } else {
        Signature::from_der(sig_bytes).map_err(|_| CoreError::AuthProofInvalid)
    }
}

/// Проверяет подпись `SHA256withECDSA` над сообщением `message` с использованием публичного ключа `pubkey_der`.
///
/// Примечание о совместимости с Android Keystore:
/// аппаратный `SHA256withECDSA` на Android генерирует high-S подписи примерно в 50% случаев,
/// поэтому после строгой проверки ASN.1 DER и диапазонов `1 <= r, s < N` допускаются как low-S, так и high-S подписи.
pub fn verify_p256_sha256(
    pubkey_der: &[u8],
    message: &[u8],
    signature_bytes: &[u8],
) -> Result<(), CoreError> {
    let verifying_key = parse_p256_public_key_der(pubkey_der)?;
    let signature = parse_p256_signature(signature_bytes)?;
    let normalized = signature.normalize_s().unwrap_or(signature);
    verifying_key
        .verify(message, &normalized)
        .map_err(|_| CoreError::AuthProofInvalid)
}

/// Вычисляет 91-байтный публичный ключ X.509 SPKI DER для 32-байтного секретного скаляра P-256.
/// Предназначено для тестов и локального демо-сервера.
pub fn derive_spki_for_secret(secret_scalar_be: &[u8; 32]) -> Result<Vec<u8>, CoreError> {
    let signing_key =
        SigningKey::from_slice(secret_scalar_be).map_err(|_| CoreError::AuthProofInvalid)?;
    let spki = PublicKey::from(signing_key.verifying_key())
        .to_public_key_der()
        .map_err(|_| CoreError::AuthProofInvalid)?;
    Ok(spki.as_bytes().to_vec())
}

/// Формирует детерминированную (RFC 6979) ASN.1 DER подпись `SHA256withECDSA` для 32-байтного секретного скаляра P-256.
/// Предназначено для тестов и локального демо-сервера.
pub fn sign_p256_sha256_der(
    secret_scalar_be: &[u8; 32],
    message: &[u8],
) -> Result<Vec<u8>, CoreError> {
    let signing_key =
        SigningKey::from_slice(secret_scalar_be).map_err(|_| CoreError::AuthProofInvalid)?;
    let sig: Signature = signing_key.sign(message);
    Ok(sig.to_der().as_bytes().to_vec())
}

/// Утилита для генерации SPKI DER публичного ключа и ASN.1 DER подписи `SHA256withECDSA`
/// в тестах и локальном демо-сервере.
pub fn derive_spki_and_sign_for_test(
    secret_scalar_be: &[u8; 32],
    message: &[u8],
) -> (Vec<u8>, Vec<u8>) {
    let spki = derive_spki_for_secret(secret_scalar_be).expect("valid P-256 test secret scalar");
    let der_sig =
        sign_p256_sha256_der(secret_scalar_be, message).expect("valid P-256 test signing");
    (spki, der_sig)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_spki_and_sec1_and_raw_signature_verification() {
        let secret = [0x42u8; 32];
        let msg = b"argon-tx-payload-hash-test";
        let (spki_der, sig_der) = derive_spki_and_sign_for_test(&secret, msg);

        assert_eq!(spki_der.len(), 91);
        assert!(spki_der.starts_with(&P256_SPKI_PREFIX));
        assert!(verify_p256_sha256(&spki_der, msg, &sig_der).is_ok());

        // 65-byte uncompressed SEC1 public key + 64-byte raw IEEE P1363 signature
        let sec1_pub = &spki_der[26..91];
        assert_eq!(sec1_pub.len(), 65);
        assert_eq!(sec1_pub[0], 0x04);
        let parsed_sig = parse_p256_signature(&sig_der).unwrap();
        let raw_sig = parsed_sig.to_bytes();
        assert_eq!(raw_sig.len(), 64);
        assert!(verify_p256_sha256(sec1_pub, msg, raw_sig.as_slice()).is_ok());

        // Tampered message must fail
        assert!(verify_p256_sha256(&spki_der, b"tampered", &sig_der).is_err());
    }

    #[test]
    fn test_accepts_android_keystore_high_s_signature() {
        let secret = [0x24u8; 32];
        let msg = b"android-keystore-high-s-compat";
        let (spki_der, sig_der) = derive_spki_and_sign_for_test(&secret, msg);

        let sig = parse_p256_signature(&sig_der).unwrap();
        let (r, s) = sig.split_scalars();
        // Flip s -> -s (mod N) to guarantee testing the complementary high-S / low-S twin
        let neg_s = -(*s);
        let twin_sig = Signature::from_scalars(*r, neg_s).unwrap();
        let twin_der = twin_sig.to_der();

        assert!(verify_p256_sha256(&spki_der, msg, &sig_der).is_ok());
        assert!(verify_p256_sha256(&spki_der, msg, twin_der.as_bytes()).is_ok());
    }

    #[test]
    fn test_rejects_non_canonical_der_leading_zeros_and_trailing_garbage() {
        let secret = [0x11u8; 32];
        let msg = b"strict-der-check";
        let (spki_der, sig_der) = derive_spki_and_sign_for_test(&secret, msg);

        // Trailing garbage byte must be rejected
        let mut with_trailing = sig_der.clone();
        with_trailing.push(0x00);
        assert!(verify_p256_sha256(&spki_der, msg, &with_trailing).is_err());

        // Non-minimal leading zero on first INTEGER (r) must be rejected
        assert_eq!(sig_der[0], 0x30);
        assert_eq!(sig_der[2], 0x02);
        let r_len = sig_der[3] as usize;
        let mut bad_der = Vec::with_capacity(sig_der.len() + 1);
        bad_der.push(0x30);
        bad_der.push(sig_der[1] + 1);
        bad_der.push(0x02);
        bad_der.push((r_len + 1) as u8);
        bad_der.push(0x00); // redundant leading zero
        bad_der.extend_from_slice(&sig_der[4..]);
        assert!(parse_p256_signature(&bad_der).is_err());
        assert!(verify_p256_sha256(&spki_der, msg, &bad_der).is_err());
    }
}
