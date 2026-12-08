use crate::config::CardBinsConfig;
use crate::error::CoreError;
use crate::types::{Card, CardInspectionResult, CardNetwork};
use regex::Regex;
use rusqlite::{params, Connection};
use std::sync::OnceLock;
use uuid::Uuid;

/// Проверка контрольной суммы по алгоритму Луна (модуль 10) [ИЗ ДОКУМЕНТАЦИИ: ISO/IEC 7812-1]
pub fn validate_luhn(digits_only: &str) -> bool {
    if !(13..=19).contains(&digits_only.len()) {
        return false;
    }
    if !digits_only.bytes().all(|b| b.is_ascii_digit()) {
        return false;
    }

    let mut sum = 0u32;
    let mut double_digit = false;

    for b in digits_only.bytes().rev() {
        let mut d = (b - b'0') as u32;
        if double_digit {
            d *= 2;
            if d > 9 {
                d -= 9;
            }
        }
        sum += d;
        double_digit = !double_digit;
    }

    sum.is_multiple_of(10)
}

pub fn inspect_card_input(raw_input: &str, config: &CardBinsConfig) -> CardInspectionResult {
    let digits: String = raw_input.chars().filter(|c| c.is_ascii_digit()).collect();

    let mut detected_network = CardNetwork::Unknown;
    let mut best_prefix_len = 0usize;

    for rule in &config.network_rules {
        for prefix in &rule.prefixes {
            if digits.starts_with(prefix) && prefix.len() > best_prefix_len {
                detected_network = rule.parsed_network();
                best_prefix_len = prefix.len();
            }
        }
    }

    let mut issuer_name = None;
    let mut best_bin_len = 0usize;
    for bin_rule in &config.issuer_bins {
        if digits.starts_with(&bin_rule.bin_prefix) && bin_rule.bin_prefix.len() > best_bin_len {
            issuer_name = Some(bin_rule.issuer_name.clone());
            best_bin_len = bin_rule.bin_prefix.len();
        }
    }

    let is_length_complete = (13..=19).contains(&digits.len());
    let is_luhn_valid = is_length_complete && validate_luhn(&digits);

    let (pan_masked_preview, card_last4) = if digits.len() >= 12 {
        let first4 = &digits[..4];
        let last4 = &digits[digits.len() - 4..];
        (
            format!("{first4} **** **** {last4}"),
            Some(last4.to_string()),
        )
    } else if digits.len() >= 4 {
        let first4 = &digits[..4];
        (format!("{first4} **** **** ****"), None)
    } else {
        ("**** **** **** ****".to_string(), None)
    };

    CardInspectionResult {
        network: detected_network,
        issuer_name,
        is_length_complete,
        is_luhn_valid,
        pan_masked_preview,
        card_last4,
    }
}

/// Онбординг новой карты пользователя. Полный PAN проверяется по Луну и немедленно отбрасывается;
/// в БД сохраняется только маска `XXXX **** **** YYYY` и последние 4 цифры (п. 6).
pub fn add_user_card(
    conn: &Connection,
    bins_cfg: &CardBinsConfig,
    raw_pan_input: &str,
    initial_balance_tiyin: i64,
    is_default: bool,
    now_ts: i64,
) -> Result<Card, CoreError> {
    if initial_balance_tiyin < 0 {
        return Err(CoreError::InvalidAmount);
    }

    let inspection = inspect_card_input(raw_pan_input, bins_cfg);
    if !inspection.is_luhn_valid {
        return Err(CoreError::InvalidCardNumber);
    }

    let card_last4 = inspection.card_last4.ok_or(CoreError::InvalidCardNumber)?;
    let card_id = Uuid::new_v4().to_string();

    let tx = conn.unchecked_transaction()?;
    let effective_default = if is_default {
        tx.execute("UPDATE cards SET is_default = 0", [])?;
        true
    } else {
        let existing_count: i64 =
            tx.query_row("SELECT COUNT(1) FROM cards", [], |r| r.get(0))?;
        existing_count == 0
    };

    tx.execute(
        "INSERT INTO cards (id, pan_masked, card_last4, network, issuer_name, balance_tiyin, is_default, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        params![
            card_id,
            inspection.pan_masked_preview,
            card_last4,
            inspection.network.as_str(),
            inspection.issuer_name,
            initial_balance_tiyin,
            i32::from(effective_default),
            now_ts
        ],
    )?;
    tx.commit()?;

    Ok(Card {
        id: card_id,
        pan_masked: inspection.pan_masked_preview,
        card_last4,
        network: inspection.network,
        issuer_name: inspection.issuer_name,
        balance_tiyin: initial_balance_tiyin,
        is_default: effective_default,
    })
}

pub fn list_user_cards(conn: &Connection) -> Result<Vec<Card>, CoreError> {
    let mut stmt = conn.prepare(
        "SELECT id, pan_masked, card_last4, network, issuer_name, balance_tiyin, is_default
         FROM cards
         ORDER BY created_at ASC, id ASC",
    )?;
    let rows = stmt.query_map([], |r| {
        Ok(Card {
            id: r.get(0)?,
            pan_masked: r.get(1)?,
            card_last4: r.get(2)?,
            network: CardNetwork::from_db(&r.get::<_, String>(3)?),
            issuer_name: r.get(4)?,
            balance_tiyin: r.get(5)?,
            is_default: r.get::<_, i32>(6)? != 0,
        })
    })?;
    rows.collect::<Result<Vec<_>, _>>().map_err(Into::into)
}

/// Устанавливает выбранную карту как активную (по умолчанию) в кошельке и возвращает обновлённую запись карты.
pub fn set_default_card(conn: &Connection, card_id: &str) -> Result<Card, CoreError> {
    let tx = conn.unchecked_transaction()?;
    let exists: i64 = tx.query_row(
        "SELECT count(*) FROM cards WHERE id = ?1",
        params![card_id],
        |r| r.get(0),
    )?;
    if exists == 0 {
        return Err(CoreError::StorageError {
            reason: format!("Карта не найдена: {card_id}"),
        });
    }

    tx.execute("UPDATE cards SET is_default = 0", [])?;
    tx.execute(
        "UPDATE cards SET is_default = 1 WHERE id = ?1",
        params![card_id],
    )?;

    let updated = tx.query_row(
        "SELECT id, pan_masked, card_last4, network, issuer_name, balance_tiyin, is_default
         FROM cards WHERE id = ?1",
        params![card_id],
        |r| {
            Ok(Card {
                id: r.get(0)?,
                pan_masked: r.get(1)?,
                card_last4: r.get(2)?,
                network: CardNetwork::from_db(&r.get::<_, String>(3)?),
                issuer_name: r.get(4)?,
                balance_tiyin: r.get(5)?,
                is_default: r.get::<_, i32>(6)? != 0,
            })
        },
    )?;
    tx.commit()?;
    Ok(updated)
}

/// Возвращает суммарный баланс по всем картам пользователя в тийинах (`i64`).
pub fn get_total_balance_tiyin(conn: &Connection) -> Result<i64, CoreError> {
    let total: i64 = conn.query_row(
        "SELECT COALESCE(SUM(balance_tiyin), 0) FROM cards",
        [],
        |r| r.get(0),
    )?;
    Ok(total)
}

/// Удаляет карту пользователя по `card_id` (§2.5), отвязывая связанные ссылки
/// (`chat_items.pending_tx_id`, `transactions.card_id`, `pending_transactions`),
/// сохраняя журнал исполненных `transactions` и инвариант карты по умолчанию.
pub fn delete_user_card(conn: &Connection, card_id: &str) -> Result<(), CoreError> {
    let tx = conn.unchecked_transaction()?;
    tx.execute(
        "UPDATE chat_items
         SET pending_tx_id = NULL
         WHERE pending_tx_id IN (
             SELECT id FROM pending_transactions WHERE source_card_id = ?1
         )",
        params![card_id],
    )?;
    #[cfg(feature = "experimental")]
    tx.execute(
        "UPDATE scanned_bills
         SET pending_tx_id = NULL
         WHERE pending_tx_id IN (
             SELECT id FROM pending_transactions WHERE source_card_id = ?1
         )",
        params![card_id],
    )?;
    tx.execute(
        "UPDATE transactions SET card_id = NULL WHERE card_id = ?1",
        params![card_id],
    )?;
    tx.execute(
        "DELETE FROM pending_transactions WHERE source_card_id = ?1",
        params![card_id],
    )?;
    tx.execute("DELETE FROM cards WHERE id = ?1", params![card_id])?;

    let remaining: i64 = tx.query_row("SELECT COUNT(1) FROM cards", [], |r| r.get(0))?;
    if remaining > 0 {
        let default_count: i64 = tx.query_row(
            "SELECT COUNT(1) FROM cards WHERE is_default = 1",
            [],
            |r| r.get(0),
        )?;
        if default_count == 0 {
            tx.execute(
                "UPDATE cards SET is_default = 1 WHERE id = (SELECT id FROM cards ORDER BY created_at ASC, id ASC LIMIT 1)",
                [],
            )?;
        }
    }
    tx.commit()?;
    Ok(())
}

/// Маскирует любые потенциальные номера банковских карт (13..=19 цифр подряд или через пробелы/дефисы)
/// до записи текста в БД или лог (п. 6).
pub fn mask_pan_in_text(raw: &str) -> String {
    static PAN_RE: OnceLock<Regex> = OnceLock::new();
    let re = PAN_RE.get_or_init(|| {
        Regex::new(r"\d(?:[ -]*\d){12,}").expect("Valid static PAN regex")
    });

    re.replace_all(raw, |caps: &regex::Captures| {
        let matched = &caps[0];
        let digits: String = matched.chars().filter(|c| c.is_ascii_digit()).collect();
        if (13..=19).contains(&digits.len()) {
            let first4 = &digits[..4];
            let last4 = &digits[digits.len() - 4..];
            format!("{first4} **** **** {last4}")
        } else {
            matched.to_string()
        }
    })
    .into_owned()
}

/// Маскирует остаток / баланс счёта в тексте банковского SMS или Push-уведомления
/// до записи в `raw_source_masked` (п. 4g).
pub fn mask_balance_in_text(raw: &str) -> String {
    static BAL_RE: OnceLock<Regex> = OnceLock::new();
    let re = BAL_RE.get_or_init(|| {
        Regex::new(
            r"(?i)((?:баланс|остаток(?:\s+на\s+сч[её]те|\s+на\s+карте)?|доступно|balans|qoldiq)\s*[:=-]?\s*)[0-9][0-9\s.,]*(?:\s*(?:сум|uzs|so'm|тийин|tiyin))?",
        )
        .expect("Valid static balance regex")
    });

    re.replace_all(raw, "${1}[БАЛАНС СКРЫТ]").into_owned()
}
