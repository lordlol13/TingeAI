//! EXPERIMENTAL: Вне MVP (включается только через Cargo feature `experimental`).
//! Содержит текстовый парсер параметров URL Soliq.uz и регулярных выражений по готовой строке текста.
//! Нативный OCR-движок в данный модуль НЕ подключён.

use crate::card::mask_pan_in_text;
use crate::config::{EngineLimitsConfig, NotificationRulesConfig};
use crate::error::CoreError;
use crate::parser::{
    classify_merchant_ru, extract_all_uzs_amounts_as_tiyin, verify_amount_in_text,
};
use crate::tx_pipeline::create_pending_tx_direct;
use crate::types::{ScannedBillResult, SoliqQrReceipt, TxOrigin};
use regex::Regex;
use rusqlite::{params, Connection};
use std::collections::HashMap;
use std::sync::OnceLock;
use uuid::Uuid;

/// Разбирает фискальный QR-код Soliq.uz (URL `https://ofd.soliq.uz/check?...` или строку параметров `t=...&s=...&fn=...`).
pub fn parse_soliq_qr_url(raw_qr: &str) -> Result<SoliqQrReceipt, CoreError> {
    let trimmed = raw_qr.trim();
    let query_part = match trimmed.split_once('?') {
        Some((_, q)) => q,
        None => trimmed,
    };

    let mut kv: HashMap<String, String> = HashMap::new();
    for pair in query_part.split('&') {
        if let Some((k, v)) = pair.split_once('=') {
            kv.insert(k.trim().to_lowercase(), v.trim().to_string());
        }
    }

    let raw_sum = kv.get("s").ok_or_else(|| CoreError::BillParseError {
        reason: "В QR-коде отсутствует параметр суммы 's'".to_string(),
    })?;

    // В QR-кодах сумма `s` передаётся в сумах с копейками/тийинами через точку («85000.00») или в сумах («85000»)
    let clean_sum = raw_sum.replace(',', ".");
    let sum_uzs: f64 = clean_sum.parse().map_err(|_| CoreError::BillParseError {
        reason: format!("Некорректный формат суммы в QR: {raw_sum}"),
    })?;
    let total_amount_tiyin = (sum_uzs * 100.0).round() as i64;
    if total_amount_tiyin <= 0 {
        return Err(CoreError::InvalidAmount);
    }

    let fiscal_drive_id = kv
        .get("fn")
        .or_else(|| kv.get("t"))
        .cloned()
        .unwrap_or_else(|| "UNKNOWN_FM".to_string());
    let fiscal_receipt_id = kv
        .get("i")
        .or_else(|| kv.get("r"))
        .cloned()
        .unwrap_or_else(|| "0".to_string());
    let fiscal_sign = kv
        .get("f")
        .or_else(|| kv.get("c"))
        .cloned()
        .unwrap_or_else(|| "0".to_string());
    let timestamp_raw = kv
        .get("c")
        .or_else(|| kv.get("t"))
        .cloned()
        .unwrap_or_default();

    Ok(SoliqQrReceipt {
        fiscal_drive_id,
        fiscal_receipt_id,
        fiscal_sign,
        timestamp_raw,
        total_amount_tiyin,
    })
}

/// Обрабатывает распознанный QR-код Soliq или русский текст счёта/квитанции со скриншота/фото (PaddleOCR).
/// Маскирует возможные номера карт, сверяет сумму и формирует карточку в чате + PendingTransaction.
pub fn scan_bill_from_qr_or_ocr_ru(
    conn: &Connection,
    limits: &EngineLimitsConfig,
    notify_rules: &NotificationRulesConfig,
    source_card_id: &str,
    raw_input: &str,
    now_ts: i64,
) -> Result<ScannedBillResult, CoreError> {
    let masked_input = mask_pan_in_text(raw_input);

    // 1. Проверяем, не является ли вход фискальным QR-кодом Soliq
    if raw_input.contains("soliq.uz") || (raw_input.contains("s=") && raw_input.contains('&')) {
        let qr = parse_soliq_qr_url(raw_input)?;
        let merchant = format!("Фискальный чек Soliq #{}", qr.fiscal_receipt_id);
        let category = "RECEIPT_QR".to_string();

        let pending_tx = create_pending_tx_direct(
            conn,
            limits,
            source_card_id,
            None,
            &merchant,
            &format!("soliq_qr:{}:{}", qr.fiscal_drive_id, qr.fiscal_receipt_id),
            qr.total_amount_tiyin,
            TxOrigin::QrOrOcrBill,
            now_ts,
        )?;

        let scanned_id = Uuid::new_v4().to_string();
        conn.execute(
            "INSERT INTO scanned_bills (
                id, source_kind, merchant, category, amount_tiyin, fiscal_sign, raw_text_masked, pending_tx_id, created_at
            ) VALUES (?1, 'SOLIQ_QR', ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![
                scanned_id,
                merchant,
                category,
                qr.total_amount_tiyin,
                qr.fiscal_sign,
                masked_input,
                pending_tx.id,
                now_ts
            ],
        )?;

        let chat_item_id = Uuid::new_v4().to_string();
        let amount_uzs = qr.total_amount_tiyin / 100;
        let body_text =
            format!("Распознан QR-чек «{merchant}» на {amount_uzs} сум — оплатить сейчас?");
        conn.execute(
            "INSERT INTO chat_items (
                id, role, trigger_kind, trigger_ref_id, trigger_scope,
                body_text, structured_payload_json, status, remind_at, pending_tx_id, created_at
            ) VALUES (?1, 'ASSISTANT_SUGGESTION', 'SCANNED_BILL_QR', ?2, ?3, ?4, NULL, 'ACTIVE', NULL, ?5, ?6)",
            params![
                chat_item_id,
                scanned_id,
                merchant.to_lowercase(),
                body_text,
                pending_tx.id,
                now_ts
            ],
        )?;

        return Ok(ScannedBillResult {
            scanned_bill_id: scanned_id,
            source_kind: "SOLIQ_QR".to_string(),
            merchant,
            category,
            amount_tiyin: qr.total_amount_tiyin,
            chat_item_id,
            pending_tx,
        });
    }

    // 2. Разбор русского текста квитанции / скриншота счёта (после PaddleOCR)
    // Извлекаем сумму из уже замаскированного текста (masked_input), чтобы 16-значный PAN карты
    // никогда не воспринимался как сумма платежа.
    let amounts = extract_all_uzs_amounts_as_tiyin(&masked_input);
    let amount_tiyin =
        amounts
            .into_iter()
            .max()
            .ok_or_else(|| CoreError::BillParseError {
                reason: "Не удалось найти сумму к оплате в тексте счёта".to_string(),
            })?;
    verify_amount_in_text(amount_tiyin, &masked_input)?;

    let merchant = extract_ocr_merchant_ru(&masked_input);
    let category = classify_merchant_ru(&merchant, notify_rules);

    let pending_tx = create_pending_tx_direct(
        conn,
        limits,
        source_card_id,
        None,
        &merchant,
        &format!("ocr_bill_token:{}", merchant.to_lowercase()),
        amount_tiyin,
        TxOrigin::QrOrOcrBill,
        now_ts,
    )?;

    let scanned_id = Uuid::new_v4().to_string();
    conn.execute(
        "INSERT INTO scanned_bills (
            id, source_kind, merchant, category, amount_tiyin, fiscal_sign, raw_text_masked, pending_tx_id, created_at
        ) VALUES (?1, 'OCR_IMAGE', ?2, ?3, ?4, NULL, ?5, ?6, ?7)",
        params![
            scanned_id,
            merchant,
            category,
            amount_tiyin,
            masked_input,
            pending_tx.id,
            now_ts
        ],
    )?;

    let chat_item_id = Uuid::new_v4().to_string();
    let amount_uzs = amount_tiyin / 100;
    let body_text =
        format!("Распознан счёт по фото «{merchant}» на {amount_uzs} сум — оплатить сейчас?");
    conn.execute(
        "INSERT INTO chat_items (
            id, role, trigger_kind, trigger_ref_id, trigger_scope,
            body_text, structured_payload_json, status, remind_at, pending_tx_id, created_at
        ) VALUES (?1, 'ASSISTANT_SUGGESTION', 'SCANNED_BILL_OCR', ?2, ?3, ?4, NULL, 'ACTIVE', NULL, ?5, ?6)",
        params![
            chat_item_id,
            scanned_id,
            merchant.to_lowercase(),
            body_text,
            pending_tx.id,
            now_ts
        ],
    )?;

    Ok(ScannedBillResult {
        scanned_bill_id: scanned_id,
        source_kind: "OCR_IMAGE".to_string(),
        merchant,
        category,
        amount_tiyin,
        chat_item_id,
        pending_tx,
    })
}

fn extract_ocr_merchant_ru(masked_text: &str) -> String {
    static SERVICE_RE: OnceLock<Regex> = OnceLock::new();
    let re = SERVICE_RE.get_or_init(|| {
        Regex::new(
            r"(?i)(?:сч[её]т\s+за|квитанция|поставщик|услуга)\s*:?\s*([а-яёa-z0-9 «»\x22'-]{2,40})",
        )
        .expect("Valid OCR merchant regex")
    });

    if let Some(caps) = re.captures(masked_text) {
        if let Some(m) = caps.get(1) {
            let candidate = m
                .as_str()
                .split([':', '\n', ','])
                .next()
                .unwrap_or("")
                .trim();
            if !candidate.is_empty() {
                return candidate.to_string();
            }
        }
    }

    "Коммунальный счёт".to_string()
}
