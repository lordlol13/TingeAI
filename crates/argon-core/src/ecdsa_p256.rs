//! Проверка цифровых подписей ECDSA P-256 (secp256r1 / prime256v1, SHA-256)
//! для аппаратного подтверждения транзакций Android Keystore (`SHA256withECDSA`, Q5 / F4.8).
//! Поддерживает публичные ключи в форматах X.509 SubjectPublicKeyInfo (DER) и SEC1 (0x04 || X || Y),
//! а также подписи в форматах ASN.1 DER и IEEE P1363 (64 байта R || S).

use crate::error::CoreError;
use sha2::{Digest, Sha256};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct U256(pub [u64; 4]); // little-endian limbs: [0] is least significant

// P-256 field prime p = 2^256 - 2^224 + 2^192 + 2^96 - 1
const P: U256 = U256([
    0xFFFF_FFFF_FFFF_FFFF,
    0x0000_0000_FFFF_FFFF,
    0x0000_0000_0000_0000,
    0xFFFF_FFFF_0000_0001,
]);

// P-256 curve order n
const N: U256 = U256([
    0xF3B9_CAC2_FC63_2551,
    0xBCE6_FAAD_A717_9E84,
    0xFFFF_FFFF_FFFF_FFFF,
    0xFFFF_FFFF_0000_0000,
]);

// P-256 parameter b
const B: U256 = U256([
    0x3BCE_3C3E_27D2_604B,
    0x651D_06B0_CC53_B0F6,
    0xB3EB_BD55_7698_86BC,
    0x5AC6_35D8_AA3A_93E7,
]);

// Base point G = (GX, GY)
const GX: U256 = U256([
    0xF4A1_3945_D898_C296,
    0x7703_7D81_2DEB_33A0,
    0xF8BC_E6E5_63A4_40F2,
    0x6B17_D1F2_E12C_4247,
]);

const GY: U256 = U256([
    0xCBB6_4068_37BF_51F5,
    0x2BCE_3357_6B31_5ECE,
    0x8EE7_EB4A_7C0F_9E16,
    0x4FE3_42E2_FE1A_7F9B,
]);

impl U256 {
    pub const ZERO: Self = Self([0, 0, 0, 0]);
    pub const ONE: Self = Self([1, 0, 0, 0]);

    pub fn is_zero(&self) -> bool {
        self.0 == [0, 0, 0, 0]
    }

    pub fn from_be_bytes(bytes: &[u8; 32]) -> Self {
        let mut limbs = [0u64; 4];
        for (i, limb) in limbs.iter_mut().enumerate() {
            let offset = (3 - i) * 8;
            *limb = u64::from_be_bytes(bytes[offset..offset + 8].try_into().unwrap());
        }
        Self(limbs)
    }

    pub fn to_be_bytes(self) -> [u8; 32] {
        let mut out = [0u8; 32];
        for i in 0..4 {
            let offset = (3 - i) * 8;
            out[offset..offset + 8].copy_from_slice(&self.0[i].to_be_bytes());
        }
        out
    }

    #[allow(clippy::should_implement_trait)]
    pub fn cmp(&self, other: &Self) -> std::cmp::Ordering {
        for i in (0..4).rev() {
            match self.0[i].cmp(&other.0[i]) {
                std::cmp::Ordering::Equal => continue,
                ord => return ord,
            }
        }
        std::cmp::Ordering::Equal
    }

    pub fn bit(&self, idx: usize) -> bool {
        let limb = idx / 64;
        let bit = idx % 64;
        if limb >= 4 {
            false
        } else {
            ((self.0[limb] >> bit) & 1) != 0
        }
    }

    fn add_raw(&self, other: &Self) -> (Self, bool) {
        let mut res = [0u64; 4];
        let mut carry = 0u64;
        for (i, out_limb) in res.iter_mut().enumerate() {
            let (s1, c1) = self.0[i].overflowing_add(other.0[i]);
            let (s2, c2) = s1.overflowing_add(carry);
            *out_limb = s2;
            carry = u64::from(c1 || c2);
        }
        (Self(res), carry != 0)
    }

    fn sub_raw(&self, other: &Self) -> (Self, bool) {
        let mut res = [0u64; 4];
        let mut borrow = 0u64;
        for (i, out_limb) in res.iter_mut().enumerate() {
            let (d1, b1) = self.0[i].overflowing_sub(other.0[i]);
            let (d2, b2) = d1.overflowing_sub(borrow);
            *out_limb = d2;
            borrow = u64::from(b1 || b2);
        }
        (Self(res), borrow != 0)
    }
}

fn mod_add(a: &U256, b: &U256, m: &U256) -> U256 {
    let (sum, carry) = a.add_raw(b);
    if carry || sum.cmp(m) != std::cmp::Ordering::Less {
        sum.sub_raw(m).0
    } else {
        sum
    }
}

fn mod_sub(a: &U256, b: &U256, m: &U256) -> U256 {
    let (diff, borrow) = a.sub_raw(b);
    if borrow {
        diff.add_raw(m).0
    } else {
        diff
    }
}

fn mod_mul(a: &U256, b: &U256, m: &U256) -> U256 {
    let mut acc = U256::ZERO;
    for i in (0..256).rev() {
        acc = mod_add(&acc, &acc, m);
        if b.bit(i) {
            acc = mod_add(&acc, a, m);
        }
    }
    acc
}

fn mod_pow(base: &U256, exp: &U256, m: &U256) -> U256 {
    let mut res = U256::ONE;
    let mut cur = *base;
    for i in 0..256 {
        if exp.bit(i) {
            res = mod_mul(&res, &cur, m);
        }
        cur = mod_mul(&cur, &cur, m);
    }
    res
}

fn mod_inv(a: &U256, prime_m: &U256) -> U256 {
    let two = U256([2, 0, 0, 0]);
    let exp = prime_m.sub_raw(&two).0;
    mod_pow(a, &exp, prime_m)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct AffinePoint {
    pub x: U256,
    pub y: U256,
    pub infinity: bool,
}

impl AffinePoint {
    pub const INFINITY: Self = Self {
        x: U256::ZERO,
        y: U256::ZERO,
        infinity: true,
    };

    pub fn generator() -> Self {
        Self {
            x: GX,
            y: GY,
            infinity: false,
        }
    }

    pub fn is_on_curve(&self) -> bool {
        if self.infinity {
            return false;
        }
        if self.x.cmp(&P) != std::cmp::Ordering::Less || self.y.cmp(&P) != std::cmp::Ordering::Less
        {
            return false;
        }
        let y2 = mod_mul(&self.y, &self.y, &P);
        let x2 = mod_mul(&self.x, &self.x, &P);
        let x3 = mod_mul(&x2, &self.x, &P);
        let three_x = mod_add(&mod_add(&self.x, &self.x, &P), &self.x, &P);
        let rhs = mod_add(&mod_sub(&x3, &three_x, &P), &B, &P);
        y2 == rhs
    }
}

#[derive(Clone, Copy, Debug)]
struct JacobianPoint {
    x: U256,
    y: U256,
    z: U256,
}

impl JacobianPoint {
    const INFINITY: Self = Self {
        x: U256::ONE,
        y: U256::ONE,
        z: U256::ZERO,
    };

    fn from_affine(pt: &AffinePoint) -> Self {
        if pt.infinity {
            Self::INFINITY
        } else {
            Self {
                x: pt.x,
                y: pt.y,
                z: U256::ONE,
            }
        }
    }

    fn to_affine(self) -> AffinePoint {
        if self.z.is_zero() {
            return AffinePoint::INFINITY;
        }
        let z_inv = mod_inv(&self.z, &P);
        let z_inv2 = mod_mul(&z_inv, &z_inv, &P);
        let z_inv3 = mod_mul(&z_inv2, &z_inv, &P);
        AffinePoint {
            x: mod_mul(&self.x, &z_inv2, &P),
            y: mod_mul(&self.y, &z_inv3, &P),
            infinity: false,
        }
    }
}

fn jacobian_double(p: &JacobianPoint) -> JacobianPoint {
    if p.z.is_zero() || p.y.is_zero() {
        return JacobianPoint::INFINITY;
    }
    let z2 = mod_mul(&p.z, &p.z, &P);
    let x_minus_z2 = mod_sub(&p.x, &z2, &P);
    let x_plus_z2 = mod_add(&p.x, &z2, &P);
    let m_base = mod_mul(&x_minus_z2, &x_plus_z2, &P);
    // M = 3 * (X - Z^2) * (X + Z^2) since a = -3
    let m = mod_add(&mod_add(&m_base, &m_base, &P), &m_base, &P);

    let y2 = mod_mul(&p.y, &p.y, &P);
    let xy2 = mod_mul(&p.x, &y2, &P);
    let two_xy2 = mod_add(&xy2, &xy2, &P);
    let s = mod_add(&two_xy2, &two_xy2, &P); // S = 4 * X * Y^2

    let x3 = mod_sub(&mod_mul(&m, &m, &P), &mod_add(&s, &s, &P), &P);

    let y4 = mod_mul(&y2, &y2, &P);
    let two_y4 = mod_add(&y4, &y4, &P);
    let four_y4 = mod_add(&two_y4, &two_y4, &P);
    let eight_y4 = mod_add(&four_y4, &four_y4, &P);

    let y3 = mod_sub(&mod_mul(&m, &mod_sub(&s, &x3, &P), &P), &eight_y4, &P);
    let yz = mod_mul(&p.y, &p.z, &P);
    let z3 = mod_add(&yz, &yz, &P);

    JacobianPoint {
        x: x3,
        y: y3,
        z: z3,
    }
}

fn jacobian_add(p1: &JacobianPoint, p2: &JacobianPoint) -> JacobianPoint {
    if p1.z.is_zero() {
        return *p2;
    }
    if p2.z.is_zero() {
        return *p1;
    }
    let z1z1 = mod_mul(&p1.z, &p1.z, &P);
    let z2z2 = mod_mul(&p2.z, &p2.z, &P);
    let u1 = mod_mul(&p1.x, &z2z2, &P);
    let u2 = mod_mul(&p2.x, &z1z1, &P);
    let s1 = mod_mul(&p1.y, &mod_mul(&p2.z, &z2z2, &P), &P);
    let s2 = mod_mul(&p2.y, &mod_mul(&p1.z, &z1z1, &P), &P);

    if u1 == u2 {
        if s1 == s2 {
            return jacobian_double(p1);
        } else {
            return JacobianPoint::INFINITY;
        }
    }

    let h = mod_sub(&u2, &u1, &P);
    let r = mod_sub(&s2, &s1, &P);
    let hh = mod_mul(&h, &h, &P);
    let hhh = mod_mul(&h, &hh, &P);
    let v = mod_mul(&u1, &hh, &P);

    let x3 = mod_sub(
        &mod_sub(&mod_mul(&r, &r, &P), &hhh, &P),
        &mod_add(&v, &v, &P),
        &P,
    );
    let y3 = mod_sub(
        &mod_mul(&r, &mod_sub(&v, &x3, &P), &P),
        &mod_mul(&s1, &hhh, &P),
        &P,
    );
    let z3 = mod_mul(&h, &mod_mul(&p1.z, &p2.z, &P), &P);

    JacobianPoint {
        x: x3,
        y: y3,
        z: z3,
    }
}

pub fn point_add(p1: &AffinePoint, p2: &AffinePoint) -> AffinePoint {
    jacobian_add(&JacobianPoint::from_affine(p1), &JacobianPoint::from_affine(p2)).to_affine()
}

pub fn scalar_mul(pt: &AffinePoint, k: &U256) -> AffinePoint {
    let mut res = JacobianPoint::INFINITY;
    let mut addend = JacobianPoint::from_affine(pt);
    for i in 0..256 {
        if k.bit(i) {
            res = jacobian_add(&res, &addend);
        }
        addend = jacobian_double(&addend);
    }
    res.to_affine()
}

/// Извлекает точку публичного ключа P-256 из SubjectPublicKeyInfo (DER) или SEC1 (65 байт `0x04 || X || Y`).
pub fn parse_p256_public_key_der(der_or_sec1: &[u8]) -> Result<AffinePoint, CoreError> {
    let sec1 = if der_or_sec1.len() == 65 && der_or_sec1[0] == 0x04 {
        der_or_sec1
    } else if der_or_sec1.len() >= 65 && der_or_sec1[der_or_sec1.len() - 65] == 0x04 {
        // Стандартный X.509 SPKI для P-256 заканчивается BIT STRING 0x03 0x42 0x00 0x04 <X:32> <Y:32>
        &der_or_sec1[der_or_sec1.len() - 65..]
    } else {
        return Err(CoreError::AuthProofInvalid);
    };

    let mut x_bytes = [0u8; 32];
    let mut y_bytes = [0u8; 32];
    x_bytes.copy_from_slice(&sec1[1..33]);
    y_bytes.copy_from_slice(&sec1[33..65]);

    let pt = AffinePoint {
        x: U256::from_be_bytes(&x_bytes),
        y: U256::from_be_bytes(&y_bytes),
        infinity: false,
    };
    if !pt.is_on_curve() {
        return Err(CoreError::AuthProofInvalid);
    }
    Ok(pt)
}

/// Разбирает подпись ECDSA P-256 в формате ASN.1 DER (`0x30 len 0x02 r_len r 0x02 s_len s`) или raw 64-byte (`r || s`).
pub fn parse_p256_signature(sig_bytes: &[u8]) -> Result<(U256, U256), CoreError> {
    if sig_bytes.len() == 64 {
        let mut r_b = [0u8; 32];
        let mut s_b = [0u8; 32];
        r_b.copy_from_slice(&sig_bytes[..32]);
        s_b.copy_from_slice(&sig_bytes[32..64]);
        return Ok((U256::from_be_bytes(&r_b), U256::from_be_bytes(&s_b)));
    }

    // ASN.1 DER SEQUENCE
    if sig_bytes.len() < 8 || sig_bytes[0] != 0x30 {
        return Err(CoreError::AuthProofInvalid);
    }
    let mut idx = 1;
    let seq_len = if (sig_bytes[idx] & 0x80) == 0 {
        let l = sig_bytes[idx] as usize;
        idx += 1;
        l
    } else {
        let num_bytes = (sig_bytes[idx] & 0x7F) as usize;
        if num_bytes != 1 || idx + 1 >= sig_bytes.len() {
            return Err(CoreError::AuthProofInvalid);
        }
        let l = sig_bytes[idx + 1] as usize;
        idx += 2;
        l
    };
    if idx + seq_len != sig_bytes.len() {
        return Err(CoreError::AuthProofInvalid);
    }

    let r = read_asn1_uint256(sig_bytes, &mut idx)?;
    let s = read_asn1_uint256(sig_bytes, &mut idx)?;
    if idx != sig_bytes.len() {
        return Err(CoreError::AuthProofInvalid);
    }
    Ok((r, s))
}

fn read_asn1_uint256(buf: &[u8], idx: &mut usize) -> Result<U256, CoreError> {
    if *idx + 2 > buf.len() || buf[*idx] != 0x02 {
        return Err(CoreError::AuthProofInvalid);
    }
    let len = buf[*idx + 1] as usize;
    *idx += 2;
    if len == 0 || *idx + len > buf.len() {
        return Err(CoreError::AuthProofInvalid);
    }
    let mut slice = &buf[*idx..*idx + len];
    *idx += len;
    while slice.len() > 1 && slice[0] == 0x00 {
        slice = &slice[1..];
    }
    if slice.len() > 32 {
        return Err(CoreError::AuthProofInvalid);
    }
    let mut padded = [0u8; 32];
    padded[32 - slice.len()..].copy_from_slice(slice);
    Ok(U256::from_be_bytes(&padded))
}

/// Проверяет подпись `SHA256withECDSA` над сообщением `message` с использованием публичного ключа `pubkey_der`.
pub fn verify_p256_sha256(
    pubkey_der: &[u8],
    message: &[u8],
    signature_bytes: &[u8],
) -> Result<(), CoreError> {
    let q = parse_p256_public_key_der(pubkey_der)?;
    let (r, s) = parse_p256_signature(signature_bytes)?;

    if r.is_zero()
        || s.is_zero()
        || r.cmp(&N) != std::cmp::Ordering::Less
        || s.cmp(&N) != std::cmp::Ordering::Less
    {
        return Err(CoreError::AuthProofInvalid);
    }

    let digest: [u8; 32] = Sha256::digest(message).into();
    let mut z = U256::from_be_bytes(&digest);
    if z.cmp(&N) != std::cmp::Ordering::Less {
        z = z.sub_raw(&N).0;
    }

    let w = mod_inv(&s, &N);
    let u1 = mod_mul(&z, &w, &N);
    let u2 = mod_mul(&r, &w, &N);

    let p1 = scalar_mul(&AffinePoint::generator(), &u1);
    let p2 = scalar_mul(&q, &u2);
    let pt = point_add(&p1, &p2);
    if pt.infinity {
        return Err(CoreError::AuthProofInvalid);
    }

    let mut v = pt.x;
    if v.cmp(&N) != std::cmp::Ordering::Less {
        v = v.sub_raw(&N).0;
    }

    if v == r {
        Ok(())
    } else {
        Err(CoreError::AuthProofInvalid)
    }
}

/// Утилита для генерации SPKI DER публичного ключа и ASN.1 DER подписи `SHA256withECDSA` в тестах.
pub fn derive_spki_and_sign_for_test(secret_scalar_be: &[u8; 32], message: &[u8]) -> (Vec<u8>, Vec<u8>) {
    let d = U256::from_be_bytes(secret_scalar_be);
    let q = scalar_mul(&AffinePoint::generator(), &d);

    // Стандартный 26-байтный заголовок SubjectPublicKeyInfo для P-256 + 65 байт 0x04 || X || Y = 91 байт
    let mut spki = vec![
        0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2A, 0x86, 0x48, 0xCE, 0x3D, 0x02, 0x01, 0x06, 0x08,
        0x2A, 0x86, 0x48, 0xCE, 0x3D, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00, 0x04,
    ];
    spki.extend_from_slice(&q.x.to_be_bytes());
    spki.extend_from_slice(&q.y.to_be_bytes());

    let digest: [u8; 32] = Sha256::digest(message).into();
    let mut z = U256::from_be_bytes(&digest);
    if z.cmp(&N) != std::cmp::Ordering::Less {
        z = z.sub_raw(&N).0;
    }

    // Детерминированный nonce k = SHA256(secret || digest)
    let mut k_hasher = Sha256::new();
    k_hasher.update(secret_scalar_be);
    k_hasher.update(digest);
    let k_bytes: [u8; 32] = k_hasher.finalize().into();
    let mut k = U256::from_be_bytes(&k_bytes);
    if k.cmp(&N) != std::cmp::Ordering::Less || k.is_zero() {
        k = U256([0x1234_5678_9ABC_DEF1, 0x2345_6789, 0x3456_789A, 0x0123_4567]);
    }

    let r_pt = scalar_mul(&AffinePoint::generator(), &k);
    let mut r = r_pt.x;
    if r.cmp(&N) != std::cmp::Ordering::Less {
        r = r.sub_raw(&N).0;
    }
    let k_inv = mod_inv(&k, &N);
    let rd = mod_mul(&r, &d, &N);
    let z_plus_rd = mod_add(&z, &rd, &N);
    let s = mod_mul(&k_inv, &z_plus_rd, &N);

    let r_der = encode_asn1_int(&r.to_be_bytes());
    let s_der = encode_asn1_int(&s.to_be_bytes());
    let mut der_sig = Vec::with_capacity(2 + r_der.len() + s_der.len());
    der_sig.push(0x30);
    der_sig.push((r_der.len() + s_der.len()) as u8);
    der_sig.extend_from_slice(&r_der);
    der_sig.extend_from_slice(&s_der);

    (spki, der_sig)
}

fn encode_asn1_int(be: &[u8; 32]) -> Vec<u8> {
    let mut slice = &be[..];
    while slice.len() > 1 && slice[0] == 0 {
        slice = &slice[1..];
    }
    let needs_zero = (slice[0] & 0x80) != 0;
    let len = slice.len() + usize::from(needs_zero);
    let mut out = Vec::with_capacity(2 + len);
    out.push(0x02);
    out.push(len as u8);
    if needs_zero {
        out.push(0x00);
    }
    out.extend_from_slice(slice);
    out
}
