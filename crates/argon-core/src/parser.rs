use crate::card::{mask_balance_in_text, mask_pan_in_text};
use crate::chat_templates::format_new_bill_detected_ru;
use crate::config::NotificationRulesConfig;
use crate::error::CoreError;
use crate::types::IngestOutcome;
use regex::Regex;
use rusqlite::{params, Connection};
use sha2::{Digest, Sha256};
use std::borrow::Cow;
use std::sync::OnceLock;
use uuid::Uuid;

/// Проверяет, что сумма в тийинах (1 сум = 100 тийинов) действительно присутствует в исходном тексте.
/// Поддерживает цифры («50 000», «1.2 млн») и русские числительные словами («пятьдесят тысяч», «полтора миллиона») (п. 8).
pub fn verify_amount_in_text(amount_tiyin: i64, raw_text: &str) -> Result<(), CoreError> {
    if amount_tiyin <= 0 {
        return Err(CoreError::InvalidAmount);
    }

    let extracted_uzs_amounts = extract_all_uzs_amounts_as_tiyin(raw_text);
    if extracted_uzs_amounts.contains(&amount_tiyin)
        || crate::llm::extract_monetary_candidates_ru(raw_text).contains(&amount_tiyin)
    {
        Ok(())
    } else {
        Err(CoreError::AmountVerificationFailed { amount_tiyin })
    }
}

pub fn extract_all_uzs_amounts_as_tiyin(raw_text: &str) -> Vec<i64> {
    static NUM_RE: OnceLock<Regex> = OnceLock::new();
    let num_re = NUM_RE.get_or_init(|| {
        Regex::new(
            r"(?i)(\d+(?:[ \u{00a0}]\d{3})*(?:[.,]\d+)?)\s*(тыс(?:яч[аиу]?)?|тыщ[аиу]?|ming\b|минг\b|[кk]\b|млн|миллион(?:а|ов)?|million\b|mln\b|лям(?:а|ов)?|[мm]\b)?",
        )
        .expect("valid numeric amount regex")
    });

    let mut results = Vec::new();
    let mut lower = raw_text.to_lowercase();
    if lower.contains('ё') {
        lower = lower.replace('ё', "е");
    }

    // 1. Числовые записи с возможными множителями (тыс / тыщ / к / k / ming / млн / миллион / лям / м / m / mln)
    for cap in num_re.captures_iter(&lower) {
        let raw_num = cap[1].replace([' ', '\u{00a0}'], "").replace(',', ".");
        if let Ok(val) = raw_num.parse::<f64>() {
            let mult = match cap.get(2).map(|m| m.as_str()) {
                Some(m)
                    if m.starts_with("тыс")
                        || m.starts_with("тыщ")
                        || m == "к"
                        || m == "k"
                        || m == "ming"
                        || m == "минг" =>
                {
                    1_000.0
                }
                Some(m)
                    if m.starts_with("млн")
                        || m.starts_with("миллион")
                        || m.starts_with("лям")
                        || m == "м"
                        || m == "m"
                        || m == "mln"
                        || m == "million" =>
                {
                    1_000_000.0
                }
                _ => 1.0,
            };
            let tiyin_f = (val * mult * 100.0).round();
            if tiyin_f.is_finite() && tiyin_f > 0.0 && tiyin_f <= 1_000_000_000_000_000.0 {
                results.push(tiyin_f as i64);
            }
        }
    }

    // 2. Словесные русские и узбекские числительные («пятьдесят тысяч», «полтора миллиона», «yarim million»)
    results.extend(parse_russian_word_amounts_to_tiyin(&lower));
    results.sort_unstable();
    results.dedup();
    results
}

fn normalize_uzbek_apostrophes(text_lower: &str) -> Cow<'_, str> {
    if !text_lower.contains(['\'', '‘', '’', '`']) {
        return Cow::Borrowed(text_lower);
    }
    let mut out = String::with_capacity(text_lower.len());
    let mut rest = text_lower;
    while !rest.is_empty() {
        if let Some(after) = rest
            .strip_prefix("o'n")
            .or_else(|| rest.strip_prefix("o‘n"))
            .or_else(|| rest.strip_prefix("o’n"))
        {
            out.push_str("uz_ten");
            rest = after;
        } else {
            let mut chars = rest.chars();
            if let Some(ch) = chars.next() {
                if !matches!(ch, '\'' | '‘' | '’' | '`') {
                    out.push(ch);
                }
                rest = chars.as_str();
            }
        }
    }
    Cow::Owned(out)
}

fn parse_russian_word_amounts_to_tiyin(text_lower: &str) -> Vec<i64> {
    let normalized = normalize_uzbek_apostrophes(text_lower);
    let tokens = normalized
        .split(|c: char| !c.is_alphanumeric() && c != '_')
        .filter(|s| !s.is_empty());

    let mut found = Vec::new();
    let mut current_group: f64 = 0.0;
    let mut total_uzs: f64 = 0.0;
    let mut in_number = false;
    let mut pending_half = false;

    let flush = |total: &mut f64,
                 group: &mut f64,
                 in_num: &mut bool,
                 half: &mut bool,
                 out: &mut Vec<i64>| {
        if *in_num {
            let sum_uzs = *total + *group;
            let tiyin_f = (sum_uzs * 100.0).round();
            if tiyin_f.is_finite() && tiyin_f > 0.0 && tiyin_f <= 1_000_000_000_000_000.0 {
                out.push(tiyin_f as i64);
            }
            *total = 0.0;
            *group = 0.0;
            *in_num = false;
        }
        *half = false;
    };

    for token in tokens {
        match token {
            "пол" => {
                pending_half = true;
            }
            "полтора" | "полторы" => {
                pending_half = false;
                current_group += 1.5;
                in_number = true;
            }
            "yarim" | "ярим" => {
                pending_half = false;
                current_group += 0.5;
                in_number = true;
            }
            "полмиллиона" | "полляма" => {
                pending_half = false;
                total_uzs += 500_000.0;
                in_number = true;
            }
            "полтысячи" => {
                pending_half = false;
                total_uzs += 500.0;
                in_number = true;
            }
            "тысяча" | "тысячу" | "тыща" | "тыщу" => {
                let base = if pending_half {
                    0.5
                } else if current_group == 0.0 {
                    1.0
                } else {
                    current_group
                };
                pending_half = false;
                total_uzs += base * 1_000.0;
                current_group = 0.0;
                in_number = true;
            }
            "тысячи" | "тысяч" | "тыс" | "тыщ" | "тыщи" | "ming" | "минг" => {
                if pending_half {
                    pending_half = false;
                    total_uzs += 500.0;
                    current_group = 0.0;
                    in_number = true;
                } else if current_group > 0.0 {
                    total_uzs += current_group * 1_000.0;
                    current_group = 0.0;
                    in_number = true;
                }
            }
            "миллион" | "лям" | "million" | "mln" => {
                let base = if pending_half {
                    0.5
                } else if current_group == 0.0 {
                    1.0
                } else {
                    current_group
                };
                pending_half = false;
                total_uzs += base * 1_000_000.0;
                current_group = 0.0;
                in_number = true;
            }
            "миллиона" | "миллионов" | "млн" | "ляма" | "лямов" => {
                if pending_half {
                    pending_half = false;
                    total_uzs += 500_000.0;
                    current_group = 0.0;
                    in_number = true;
                } else if current_group > 0.0 {
                    total_uzs += current_group * 1_000_000.0;
                    current_group = 0.0;
                    in_number = true;
                }
            }
            w => {
                pending_half = false;
                if let Some(val) = russian_word_to_number(w) {
                    current_group += val as f64;
                    in_number = true;
                } else {
                    flush(
                        &mut total_uzs,
                        &mut current_group,
                        &mut in_number,
                        &mut pending_half,
                        &mut found,
                    );
                }
            }
        }
    }
    flush(
        &mut total_uzs,
        &mut current_group,
        &mut in_number,
        &mut pending_half,
        &mut found,
    );
    found
}

fn russian_word_to_number(word: &str) -> Option<i64> {
    match word {
        "один" | "одна" | "одно" | "одной" | "одну" | "bir" | "бир" => Some(1),
        "два" | "две" | "двух" | "ikki" | "икки" => Some(2),
        "три" | "трех" | "uch" | "уч" => Some(3),
        "четыре" | "четырех" | "tort" | "турт" => Some(4),
        "пять" | "пяти" | "besh" | "беш" => Some(5),
        "шесть" | "шести" | "olti" | "олти" => Some(6),
        "семь" | "семи" | "yetti" | "етти" => Some(7),
        "восемь" | "восьми" | "sakkiz" | "саккиз" => Some(8),
        "девять" | "девяти" | "toqqiz" | "туккиз" => Some(9),
        "десять" | "десяти" | "uz_ten" | "ун" => Some(10),
        "одиннадцать" => Some(11),
        "двенадцать" => Some(12),
        "тринадцать" => Some(13),
        "четырнадцать" => Some(14),
        "пятнадцать" => Some(15),
        "шестнадцать" => Some(16),
        "семнадцать" => Some(17),
        "восемнадцать" => Some(18),
        "девятнадцать" => Some(19),
        "двадцать" | "двадцати" | "yigirma" | "йигирма" => Some(20),
        "тридцать" | "тридцати" | "ottiz" | "уттиз" => Some(30),
        "сорок" | "сорока" | "qirq" | "кирк" => Some(40),
        "пятьдесят" | "пятидесяти" | "ellik" | "эллик" => Some(50),
        "шестьдесят" | "шестидесяти" | "oltmish" | "олтмиш" => Some(60),
        "семьдесят" | "семидесяти" | "yetmish" | "етмиш" => Some(70),
        "восемьдесят" | "восьмидесяти" | "sakson" | "саксон" => Some(80),
        "девяносто" | "девяноста" | "toqson" | "туксон" => Some(90),
        "сто" | "ста" | "yuz" | "юз" => Some(100),
        "двести" | "двухсот" => Some(200),
        "триста" | "трехсот" => Some(300),
        "четыреста" | "четырехсот" => Some(400),
        "пятьсот" | "пятисот" => Some(500),
        "шестьсот" | "шестисот" => Some(600),
        "семьсот" | "семисот" => Some(700),
        "восемьсот" | "восьмисот" => Some(800),
        "девятьсот" | "девятисот" => Some(900),
        _ => None,
    }
}

pub fn classify_merchant_ru(merchant: &str, rules: &NotificationRulesConfig) -> String {
    let lower = merchant.to_lowercase().replace('ё', "е");
    for kw in &rules.merchant_category_keywords {
        let kw_norm = kw.keyword_ru.to_lowercase().replace('ё', "е");
        if lower.contains(&kw_norm) {
            return kw.category.clone();
        }
    }
    "OTHER".to_string()
}

/// Обрабатывает входящее уведомление (Tier 0):
/// 1. Проверяет allowlist пакетов (п. 5).
/// 2. Маскирует полные номера карт до записи (п. 6).
/// 3. Дедуплицирует операции по (amount_tiyin, card_last4, dedup_window_secs, source_channel) (п. 7, F3.4).
pub fn ingest_notification(
    conn: &Connection,
    rules: &NotificationRulesConfig,
    dedup_window_secs: i64,
    source_package: &str,
    raw_text: &str,
    timestamp: i64,
) -> Result<IngestOutcome, CoreError> {
    ingest_notification_with_title(
        conn,
        rules,
        dedup_window_secs,
        source_package,
        None,
        raw_text,
        timestamp,
    )
}

/// Обрабатывает входящее уведомление с учётом `title` (отправителя SMS, F3.3–F3.6).
pub fn ingest_notification_with_title(
    conn: &Connection,
    rules: &NotificationRulesConfig,
    dedup_window_secs: i64,
    source_package: &str,
    title: Option<&str>,
    raw_text: &str,
    timestamp: i64,
) -> Result<IngestOutcome, CoreError> {
    if !rules
        .allowed_source_packages
        .iter()
        .any(|pkg| pkg == source_package)
    {
        return Err(CoreError::UntrustedNotificationSource {
            package_name: source_package.to_string(),
        });
    }

    let is_sms_app = rules
        .sms_app_packages
        .iter()
        .any(|pkg| pkg == source_package)
        || source_package == "com.google.android.apps.messaging";

    // F3.3: Sender-фильтр для SMS-приложений — отбрасываем ДО любого хранения в БД
    if is_sms_app {
        if let Some(sender_title) = title {
            let sender_trimmed = sender_title.trim();
            if !rules.allowed_sms_senders.is_empty()
                && !rules
                    .allowed_sms_senders
                    .iter()
                    .any(|allowed| allowed.eq_ignore_ascii_case(sender_trimmed))
            {
                return Ok(IngestOutcome::IgnoredNotAllowed);
            }
        }
    }

    let source_channel = if is_sms_app { "SMS" } else { "PUSH" };
    ingest_text_internal(
        conn,
        rules,
        dedup_window_secs,
        source_channel,
        Some(source_package),
        raw_text,
        timestamp,
    )
}

/// Обрабатывает текст, которым пользователь поделился вручную через системное меню Share (`source_channel = "SHARE"`, F3.8).
pub fn ingest_shared_text(
    conn: &Connection,
    rules: &NotificationRulesConfig,
    dedup_window_secs: i64,
    raw_text: &str,
    timestamp: i64,
) -> Result<IngestOutcome, CoreError> {
    ingest_text_internal(
        conn,
        rules,
        dedup_window_secs,
        "SHARE",
        None,
        raw_text,
        timestamp,
    )
}

fn record_ingest_event(
    conn: &Connection,
    source_channel: &str,
    source_package: Option<&str>,
    raw_hash: &str,
    outcome_str: &str,
    received_at: i64,
) -> Result<(), CoreError> {
    let ev_id = Uuid::new_v4().to_string();
    let pkg = source_package.unwrap_or("android.intent.action.SEND");
    conn.execute(
        "INSERT INTO ingest_events (id, source_channel, source_package, raw_hash, outcome, received_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![ev_id, source_channel, pkg, raw_hash, outcome_str, received_at],
    )?;
    Ok(())
}

fn ingest_text_internal(
    conn: &Connection,
    rules: &NotificationRulesConfig,
    dedup_window_secs: i64,
    source_channel: &str,
    source_package: Option<&str>,
    raw_text: &str,
    timestamp: i64,
) -> Result<IngestOutcome, CoreError> {
    let raw_hash = hex::encode(Sha256::digest(raw_text.as_bytes()));
    let masked_text = mask_balance_in_text(&mask_pan_in_text(raw_text));

    // 1. Проверяем шаблоны списаний/расходов (скомпилированы при инициализации, F0.8)
    for pat in &rules.expense_patterns {
        let re = pat.regex()?;
        if let Some(caps) = re.captures(raw_text) {
            let amount_str = caps
                .get(pat.amount_group)
                .map(|m| m.as_str())
                .unwrap_or_default();
            let card_last4 = caps
                .get(pat.card_last4_group)
                .map(|m| m.as_str().trim())
                .unwrap_or("0000");
            let merchant = caps
                .get(pat.merchant_group)
                .map(|m| m.as_str().trim())
                .unwrap_or("Неизвестно");

            let amounts = extract_all_uzs_amounts_as_tiyin(amount_str);
            let Some(&amount_tiyin) = amounts.first() else {
                continue;
            };
            verify_amount_in_text(amount_tiyin, raw_text)?;

            // F3.4: Дедупликация:
            // - дубль, если в окне dedup_window_secs есть запись с той же суммой и last4 из ДРУГОГО канала (SMS vs PUSH, T3.4a)
            // - либо повторная отправка того же уведомления с тем же raw_hash и тем же timestamp
            // - две одинаковые покупки через одно приложение с разницей 60 с записываются как 2 операции (T3.4b)
            let min_ts = timestamp - dedup_window_secs;
            let max_ts = timestamp + dedup_window_secs;
            let existing_count: i64 = conn.query_row(
                "SELECT count(*) FROM transactions
                 WHERE amount_tiyin = ?1
                   AND card_last4 = ?2
                   AND occurred_at BETWEEN ?3 AND ?4
                   AND (
                       source_channel != ?5
                       OR (source_channel = ?5 AND raw_hash = ?6 AND occurred_at = ?7)
                   )",
                params![
                    amount_tiyin,
                    card_last4,
                    min_ts,
                    max_ts,
                    source_channel,
                    raw_hash,
                    timestamp
                ],
                |row| row.get(0),
            )?;

            if existing_count > 0 {
                record_ingest_event(
                    conn,
                    source_channel,
                    source_package,
                    &raw_hash,
                    "DUPLICATE_IGNORED",
                    timestamp,
                )?;
                return Ok(IngestOutcome::DuplicateIgnored);
            }

            // F3.6: Привязка transactions.card_id по last4 к карте пользователя
            let matched_card_id: Option<String> = conn
                .query_row(
                    "SELECT id FROM cards WHERE card_last4 = ?1 ORDER BY is_default DESC, created_at ASC LIMIT 1",
                    params![card_last4],
                    |r| r.get(0),
                )
                .ok();

            let category = classify_merchant_ru(merchant, rules);
            let tx_id = Uuid::new_v4().to_string();

            let db_tx = conn.unchecked_transaction()?;
            db_tx.execute(
                "INSERT INTO transactions (
                    id, card_id, card_last4, direction, amount_tiyin, currency,
                    category, merchant_or_recipient, source_channel, raw_hash, raw_source_masked, status, occurred_at
                ) VALUES (?1, ?2, ?3, 'OUTFLOW', ?4, 'UZS', ?5, ?6, ?7, ?8, ?9, 'COMPLETED', ?10)",
                params![
                    tx_id,
                    matched_card_id,
                    card_last4,
                    amount_tiyin,
                    category,
                    mask_pan_in_text(merchant),
                    source_channel,
                    raw_hash,
                    masked_text,
                    timestamp
                ],
            )?;

            record_ingest_event(
                &db_tx,
                source_channel,
                source_package,
                &raw_hash,
                "RECORDED_EXPENSE",
                timestamp,
            )?;
            db_tx.commit()?;

            return Ok(IngestOutcome::RecordedExpense {
                transaction_id: tx_id,
                amount_tiyin,
                category,
            });
        }
    }

    // 2. Проверяем шаблоны входящих счетов (ЖКУ и др.) -> карточка в чате
    for bill_pat in &rules.incoming_bill_patterns {
        let re = bill_pat.regex()?;
        if let Some(caps) = re.captures(raw_text) {
            let merchant = caps
                .get(bill_pat.merchant_group)
                .map(|m| m.as_str().trim())
                .unwrap_or("Услуга");
            let amount_str = caps
                .get(bill_pat.amount_group)
                .map(|m| m.as_str())
                .unwrap_or_default();

            let amounts = extract_all_uzs_amounts_as_tiyin(amount_str);
            let Some(&amount_tiyin) = amounts.first() else {
                continue;
            };
            verify_amount_in_text(amount_tiyin, raw_text)?;

            let merchant_masked = mask_balance_in_text(&mask_pan_in_text(merchant));
            let merchant_scope = merchant_masked.to_lowercase();

            // Проверяем, не подавлен ли триггер пользователем («Не предлагать такое»)
            let suppressed: i64 = conn.query_row(
                "SELECT count(*) FROM suppressed_triggers
                 WHERE trigger_kind = 'NEW_BILL_DETECTED' AND trigger_scope = ?1",
                params![merchant_scope],
                |r| r.get(0),
            )?;
            if suppressed > 0 {
                record_ingest_event(
                    conn,
                    source_channel,
                    source_package,
                    &raw_hash,
                    "UNMATCHED",
                    timestamp,
                )?;
                return Ok(IngestOutcome::UnmatchedNotification);
            }

            let chat_id = Uuid::new_v4().to_string();
            let body_text = format_new_bill_detected_ru(&merchant_masked, amount_tiyin);
            let payload_json = serde_json::json!({
                "merchant": merchant_masked,
                "amount_tiyin": amount_tiyin,
                "category": bill_pat.default_category
            })
            .to_string();

            let db_tx = conn.unchecked_transaction()?;
            db_tx.execute(
                "INSERT INTO chat_items (
                    id, role, trigger_kind, trigger_ref_id, trigger_scope,
                    body_text, structured_payload_json, status, remind_at, pending_tx_id, created_at
                ) VALUES (?1, 'ASSISTANT_SUGGESTION', 'NEW_BILL_DETECTED', NULL, ?2, ?3, ?4, 'ACTIVE', NULL, NULL, ?5)",
                params![
                    chat_id,
                    merchant_scope,
                    body_text,
                    payload_json,
                    timestamp
                ],
            )?;

            record_ingest_event(
                &db_tx,
                source_channel,
                source_package,
                &raw_hash,
                "DETECTED_INCOMING_BILL",
                timestamp,
            )?;
            db_tx.commit()?;

            return Ok(IngestOutcome::DetectedIncomingBill {
                chat_item_id: chat_id,
                merchant: merchant_masked,
                amount_tiyin,
            });
        }
    }

    record_ingest_event(
        conn,
        source_channel,
        source_package,
        &raw_hash,
        "UNMATCHED",
        timestamp,
    )?;
    Ok(IngestOutcome::UnmatchedNotification)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::{AppConfigs, IncomingBillPatternConfig, MerchantCategoryKeyword};
    use crate::storage::EncryptedStorage;

    #[test]
    fn incoming_bill_masks_pan_and_classify_normalizes_yo() {
        let mut cfg = AppConfigs::from_json_strs(
            include_str!("../../../config/test_card_bins.json"),
            include_str!("../../../config/test_notification_rules.json"),
            include_str!("../../../config/test_engine_limits.json"),
        )
        .unwrap();
        cfg.notifications
            .merchant_category_keywords
            .push(MerchantCategoryKeyword {
                keyword_ru: "ёлка".to_string(),
                category: "GROCERIES".to_string(),
            });
        cfg.notifications
            .incoming_bill_patterns
            .push(IncomingBillPatternConfig {
                id: "custom_bill_with_pan".to_string(),
                regex: r"(?i)квитанция\s+(.+?)\s+к\s+оплате\s+([0-9][0-9\s.,]*)\s*сум".to_string(),
                merchant_group: 1,
                amount_group: 2,
                default_category: "UTILITIES".to_string(),
                compiled_regex: None,
            });
        cfg.notifications.compile_regexes().unwrap();

        assert_eq!(
            classify_merchant_ru("Елка Маркет", &cfg.notifications),
            "GROCERIES"
        );

        let db =
            EncryptedStorage::open(":memory:", b"0123456789abcdef0123456789abcdef").unwrap();
        let outcome = ingest_notification(
            db.conn(),
            &cfg.notifications,
            cfg.limits.dedup_window_secs,
            "uz.uzumbank.mobile",
            "Квитанция Газ карта 8600 4912 3456 7890 к оплате 85 000 сум",
            1_735_000_000,
        )
        .unwrap();

        let IngestOutcome::DetectedIncomingBill {
            chat_item_id,
            merchant,
            amount_tiyin,
        } = outcome
        else {
            panic!("Expected DetectedIncomingBill, got {outcome:?}");
        };
        assert_eq!(amount_tiyin, 8_500_000);
        assert!(!merchant.contains("4912 3456"));
        assert!(merchant.contains("8600 **** **** 7890"));

        let stored_body: String = db
            .conn()
            .query_row(
                "SELECT body_text FROM chat_items WHERE id = ?1",
                params![chat_item_id],
                |r| r.get(0),
            )
            .unwrap();
        assert!(!stored_body.contains("4912 3456"));
    }
}
