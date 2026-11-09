//! Верификация голоса владельца на устройстве (`speaker_profile`, F8.3–F8.7).
//!
//! Важное разграничение (§3 Ф8):
//! - Это фильтр удобства и защиты от случайных/посторонних голосовых команд (ребёнок, коллега рядом, ТВ).
//! - Это НЕ фактор аутентификации платежа: крупные суммы и платежи из чата требуют биометрии/кнопки (§0 п.7).

use crate::error::CoreError;
use crate::types::{SpeakerDecision, SpeakerEnrollmentState, SpeakerProfileInfo};
use rusqlite::{params, Connection};

pub const DEFAULT_ENROLLMENT_SAMPLES_REQUIRED: u32 = 5;
pub const MIN_INTRA_SAMPLE_SIMILARITY: f32 = 0.45;

#[derive(Debug, Default, Clone)]
pub struct SpeakerEnrollmentBuffer {
    pub model_id: Option<String>,
    pub dim: usize,
    pub samples: Vec<Vec<f32>>,
    pub last_decision: Option<SpeakerDecision>,
    pub enforce_owner_for_voice: bool,
}

impl SpeakerEnrollmentBuffer {
    pub fn new() -> Self {
        Self {
            model_id: None,
            dim: 0,
            samples: Vec::new(),
            last_decision: None,
            enforce_owner_for_voice: true,
        }
    }

    pub fn clear_enrollment(&mut self) {
        self.model_id = None;
        self.dim = 0;
        self.samples.clear();
    }
}

pub fn l2_normalize(vec: &[f32]) -> Result<Vec<f32>, CoreError> {
    if vec.is_empty() {
        return Err(CoreError::StorageError {
            reason: "Пустой вектор эмбеддинга голоса".to_string(),
        });
    }
    let norm_sq: f32 = vec.iter().map(|&x| x * x).sum();
    if !norm_sq.is_finite() || norm_sq <= 1e-12 {
        return Err(CoreError::StorageError {
            reason: "Нулевой или некорректный вектор эмбеддинга голоса".to_string(),
        });
    }
    let inv_norm = 1.0 / norm_sq.sqrt();
    Ok(vec.iter().map(|&x| x * inv_norm).collect())
}

pub fn cosine_similarity(a: &[f32], b: &[f32]) -> Result<f32, CoreError> {
    if a.len() != b.len() || a.is_empty() {
        return Err(CoreError::StorageError {
            reason: format!(
                "Несовпадение размерности эмбеддингов голоса: {} vs {}",
                a.len(),
                b.len()
            ),
        });
    }
    let na = l2_normalize(a)?;
    let nb = l2_normalize(b)?;
    let dot: f32 = na.iter().zip(nb.iter()).map(|(x, y)| x * y).sum();
    Ok(dot.clamp(-1.0, 1.0))
}

pub fn enroll_add_sample(
    buf: &mut SpeakerEnrollmentBuffer,
    embedding: Vec<f32>,
    model_id: &str,
) -> Result<SpeakerEnrollmentState, CoreError> {
    let norm = l2_normalize(&embedding)?;
    let model_trimmed = model_id.trim();
    if model_trimmed.is_empty() {
        return Err(CoreError::StorageError {
            reason: "model_id не может быть пустым".to_string(),
        });
    }

    if let Some(existing_model) = &buf.model_id {
        if existing_model != model_trimmed || buf.dim != norm.len() {
            buf.clear_enrollment();
        }
    }

    // Проверяем согласованность нового сэмпла с уже собранными (F8.4)
    for prev in &buf.samples {
        let sim = cosine_similarity(prev, &norm)?;
        if sim < MIN_INTRA_SAMPLE_SIMILARITY {
            return Err(CoreError::StorageError {
                reason: format!(
                    "Образец голоса слишком отличается от предыдущих (сходство {sim:.2} < {MIN_INTRA_SAMPLE_SIMILARITY:.2}). Повторите фразу в тишине."
                ),
            });
        }
    }

    buf.model_id = Some(model_trimmed.to_string());
    buf.dim = norm.len();
    if (buf.samples.len() as u32) < DEFAULT_ENROLLMENT_SAMPLES_REQUIRED {
        buf.samples.push(norm);
    }

    Ok(SpeakerEnrollmentState {
        samples_collected: buf.samples.len() as u32,
        samples_required: DEFAULT_ENROLLMENT_SAMPLES_REQUIRED,
    })
}

pub fn enroll_finish(
    conn: &Connection,
    buf: &mut SpeakerEnrollmentBuffer,
    threshold: f32,
    now_ts: i64,
) -> Result<SpeakerProfileInfo, CoreError> {
    if (buf.samples.len() as u32) < DEFAULT_ENROLLMENT_SAMPLES_REQUIRED {
        return Err(CoreError::StorageError {
            reason: format!(
                "Недостаточно образцов голоса для создания профиля: {}/{}",
                buf.samples.len(),
                DEFAULT_ENROLLMENT_SAMPLES_REQUIRED
            ),
        });
    }
    let model_id = buf.model_id.clone().ok_or_else(|| CoreError::StorageError {
        reason: "Отсутствует model_id при завершении настройки голоса".to_string(),
    })?;
    let dim = buf.dim;
    let mut centroid = vec![0.0f32; dim];
    for s in &buf.samples {
        for (i, &val) in s.iter().enumerate() {
            centroid[i] += val;
        }
    }
    let centroid_norm = l2_normalize(&centroid)?;
    let centroid_bytes = encode_f32_le(&centroid_norm);
    let samples_count = buf.samples.len() as u32;

    conn.execute(
        "INSERT OR REPLACE INTO speaker_profile (id, model_id, dim, centroid, threshold, samples, created_at)
         VALUES (1, ?1, ?2, ?3, ?4, ?5, ?6)",
        params![
            model_id,
            dim as i64,
            centroid_bytes,
            f64::from(threshold),
            samples_count as i64,
            now_ts
        ],
    )?;

    buf.clear_enrollment();
    buf.last_decision = None;

    Ok(SpeakerProfileInfo {
        model_id,
        dim: dim as u32,
        samples: samples_count,
        threshold,
        created_at: now_ts,
    })
}

pub fn verify_speaker(
    conn: &Connection,
    buf: &mut SpeakerEnrollmentBuffer,
    embedding: &[f32],
    model_id: &str,
) -> Result<SpeakerDecision, CoreError> {
    let row_opt: Option<(String, i64, Vec<u8>, f64)> = conn
        .query_row(
            "SELECT model_id, dim, centroid, threshold FROM speaker_profile WHERE id = 1",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .ok();

    let Some((stored_model_id, stored_dim, centroid_blob, threshold_f64)) = row_opt else {
        let dec = SpeakerDecision::NoProfile;
        buf.last_decision = Some(dec.clone());
        return Ok(dec);
    };

    if stored_model_id != model_id.trim() || stored_dim as usize != embedding.len() {
        let dec = SpeakerDecision::ModelMismatch;
        buf.last_decision = Some(dec.clone());
        return Ok(dec);
    }

    let centroid = decode_f32_le(&centroid_blob)?;
    let score = cosine_similarity(&centroid, embedding)?;
    let threshold = threshold_f64 as f32;

    let decision = if score >= threshold {
        SpeakerDecision::Owner { score }
    } else {
        SpeakerDecision::NotOwner { score }
    };
    buf.last_decision = Some(decision.clone());
    Ok(decision)
}

pub fn get_speaker_profile_info(conn: &Connection) -> Option<SpeakerProfileInfo> {
    conn.query_row(
        "SELECT model_id, dim, samples, threshold, created_at FROM speaker_profile WHERE id = 1",
        [],
        |r| {
            Ok(SpeakerProfileInfo {
                model_id: r.get(0)?,
                dim: r.get::<_, i64>(1)? as u32,
                samples: r.get::<_, i64>(2)? as u32,
                threshold: r.get::<_, f64>(3)? as f32,
                created_at: r.get(4)?,
            })
        },
    )
    .ok()
}

pub fn delete_speaker_profile(
    conn: &Connection,
    buf: &mut SpeakerEnrollmentBuffer,
) -> Result<(), CoreError> {
    conn.execute("DELETE FROM speaker_profile WHERE id = 1", [])?;
    buf.clear_enrollment();
    buf.last_decision = Some(SpeakerDecision::NoProfile);
    Ok(())
}

/// Проверяет политику верификации голоса владельца (§3 Ф8) для голосовой команды или голосового «да».
pub fn enforce_speaker_policy_for_voice(
    conn: &Connection,
    buf: &SpeakerEnrollmentBuffer,
) -> Result<(), CoreError> {
    if !buf.enforce_owner_for_voice {
        return Ok(());
    }
    let profile = get_speaker_profile_info(conn);
    if profile.is_none() {
        // Профиль не создан -> работает как в Ф7 (Q11)
        return Ok(());
    }
    match &buf.last_decision {
        Some(SpeakerDecision::Owner { .. }) | Some(SpeakerDecision::NoProfile) => Ok(()),
        Some(SpeakerDecision::NotOwner { .. }) | Some(SpeakerDecision::ModelMismatch) | None => {
            Err(CoreError::SpeakerNotVerified)
        }
    }
}

fn encode_f32_le(slice: &[f32]) -> Vec<u8> {
    let mut out = Vec::with_capacity(slice.len() * 4);
    for &v in slice {
        out.extend_from_slice(&v.to_le_bytes());
    }
    out
}

fn decode_f32_le(bytes: &[u8]) -> Result<Vec<f32>, CoreError> {
    if !bytes.len().is_multiple_of(4) || bytes.is_empty() {
        return Err(CoreError::StorageError {
            reason: "Повреждённый BLOB центроида голоса".to_string(),
        });
    }
    let mut out = Vec::with_capacity(bytes.len() / 4);
    for &chunk in bytes.as_chunks::<4>().0 {
        out.push(f32::from_le_bytes(chunk));
    }
    Ok(out)
}
