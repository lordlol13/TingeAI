use crate::chat_templates::{format_bill_due_soon_ru, format_spend_anomaly_ru};
use crate::config::EngineLimitsConfig;
use crate::error::CoreError;
use crate::tx_pipeline::create_pending_tx_direct;
use crate::types::{ChatActionOutcome, ChatCardAction, ChatItem, RecurringBill, TxOrigin};
use chrono::{Datelike, FixedOffset, NaiveDate, TimeZone, Utc};
use rusqlite::{params, Connection};
use std::collections::HashMap;
use uuid::Uuid;

/// Вычисляет timestamp (UTC секунд) следующей даты оплаты по дню месяца (`due_day_of_month` 1..=31).
/// Если день месяца больше числа дней в месяце (например, 31-е в феврале), берётся последний день месяца (28 или 29) (F5.1).
pub fn compute_next_due_at(
    due_day_of_month: i32,
    now_ts: i64,
    tz_offset_secs: i32,
) -> Result<i64, CoreError> {
    if !(1..=31).contains(&due_day_of_month) {
        return Err(CoreError::ConfigError {
            reason: format!("Некорректный день месяца для регулярного платежа: {due_day_of_month}"),
        });
    }
    let tz = FixedOffset::east_opt(tz_offset_secs)
        .unwrap_or_else(|| FixedOffset::east_opt(18_000).unwrap());
    let now_local = Utc
        .timestamp_opt(now_ts, 0)
        .single()
        .unwrap_or_default()
        .with_timezone(&tz);

    let year = now_local.year();
    let month = now_local.month();
    let target_day = due_day_of_month as u32;

    let this_month_date = clamped_date(year, month, target_day);
    let chosen_date = if this_month_date >= now_local.date_naive() {
        this_month_date
    } else if month == 12 {
        clamped_date(year + 1, 1, target_day)
    } else {
        clamped_date(year, month + 1, target_day)
    };

    let local_dt = chosen_date
        .and_hms_opt(12, 0, 0)
        .unwrap()
        .and_local_timezone(tz)
        .single()
        .unwrap();
    Ok(local_dt.timestamp())
}

fn clamped_date(year: i32, month: u32, desired_day: u32) -> NaiveDate {
    for day in (1..=desired_day.min(31)).rev() {
        if let Some(d) = NaiveDate::from_ymd_opt(year, month, day) {
            return d;
        }
    }
    NaiveDate::from_ymd_opt(year, month, 1).unwrap()
}

#[allow(clippy::too_many_arguments)]
pub fn add_recurring_bill(
    conn: &Connection,
    title: &str,
    category: &str,
    recipient_token: &str,
    expected_amount_tiyin: i64,
    due_day_of_month: i32,
    next_due_at: i64,
) -> Result<RecurringBill, CoreError> {
    add_recurring_bill_with_display(
        conn,
        title,
        category,
        title,
        recipient_token,
        expected_amount_tiyin,
        due_day_of_month,
        next_due_at,
    )
}

#[allow(clippy::too_many_arguments)]
pub fn add_recurring_bill_with_display(
    conn: &Connection,
    title: &str,
    category: &str,
    recipient_display: &str,
    recipient_token: &str,
    expected_amount_tiyin: i64,
    due_day_of_month: i32,
    next_due_at: i64,
) -> Result<RecurringBill, CoreError> {
    if expected_amount_tiyin <= 0 {
        return Err(CoreError::InvalidAmount);
    }
    let id = Uuid::new_v4().to_string();
    let display = if recipient_display.trim().is_empty() {
        title.trim()
    } else {
        recipient_display.trim()
    };
    conn.execute(
        "INSERT INTO recurring_bills (
            id, title, category, recipient_display, recipient_token, expected_amount_tiyin, due_day_of_month, next_due_at, last_paid_at
        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, NULL)",
        params![
            id,
            title.trim(),
            category.trim(),
            display,
            recipient_token.trim(),
            expected_amount_tiyin,
            due_day_of_month,
            next_due_at
        ],
    )?;

    Ok(RecurringBill {
        id,
        title: title.trim().to_string(),
        category: category.trim().to_string(),
        recipient_display: display.to_string(),
        recipient_token: recipient_token.trim().to_string(),
        expected_amount_tiyin,
        due_day_of_month,
        next_due_at,
        last_paid_at: None,
    })
}

pub fn delete_recurring_bill(conn: &Connection, bill_id: &str) -> Result<(), CoreError> {
    conn.execute("DELETE FROM recurring_bills WHERE id = ?1", params![bill_id])?;
    Ok(())
}

pub fn list_recurring_bills(conn: &Connection) -> Result<Vec<RecurringBill>, CoreError> {
    let mut stmt = conn.prepare(
        "SELECT id, title, category, recipient_display, recipient_token, expected_amount_tiyin, due_day_of_month, next_due_at, last_paid_at
         FROM recurring_bills
         WHERE is_active = 1
         ORDER BY next_due_at ASC",
    )?;
    let rows = stmt.query_map([], |r| {
        let title: String = r.get(1)?;
        let recipient_display: Option<String> = r.get(3)?;
        Ok(RecurringBill {
            id: r.get(0)?,
            title: title.clone(),
            category: r.get(2)?,
            recipient_display: recipient_display
                .filter(|s| !s.trim().is_empty())
                .unwrap_or(title),
            recipient_token: r.get(4)?,
            expected_amount_tiyin: r.get(5)?,
            due_day_of_month: r.get(6)?,
            next_due_at: r.get(7)?,
            last_paid_at: r.get(8)?,
        })
    })?;
    rows.collect::<Result<Vec<_>, _>>().map_err(Into::into)
}

pub fn get_active_chat_feed(conn: &Connection, now_ts: i64) -> Result<Vec<ChatItem>, CoreError> {
    let mut stmt = conn.prepare(
        "SELECT id, role, trigger_kind, trigger_ref_id, trigger_scope,
                body_text, status, remind_at, pending_tx_id, created_at
         FROM chat_items
         WHERE status = 'ACTIVE' OR (status = 'SNOOZED' AND remind_at <= ?1)
         ORDER BY created_at DESC",
    )?;
    let rows = stmt.query_map(params![now_ts], |r| {
        Ok(ChatItem {
            id: r.get(0)?,
            role: r.get(1)?,
            trigger_kind: r.get(2)?,
            trigger_ref_id: r.get(3)?,
            trigger_scope: r.get(4)?,
            body_text: r.get(5)?,
            status: r.get(6)?,
            remind_at: r.get(7)?,
            pending_tx_id: r.get(8)?,
            created_at: r.get(9)?,
        })
    })?;
    rows.collect::<Result<Vec<_>, _>>().map_err(Into::into)
}

/// Переводит внутренний код категории в читаемое русское название для карточек чата (п. 4f).
pub fn category_name_ru(category_code: &str) -> &'static str {
    match category_code {
        "TAXI" => "Такси",
        "GROCERIES" => "Продукты и супермаркеты",
        "FOOD_DELIVERY" => "Доставка еды",
        "UTILITIES" => "Коммунальные услуги (ЖКУ)",
        "RENT" => "Аренда жилья",
        "EDUCATION" => "Образование и детский сад",
        "SAVINGS" => "Накопления",
        "INVESTMENT" => "Инвестиции и вклады",
        "TRANSFER" => "Переводы",
        "OTHER" => "Прочие расходы",
        _ => "Другое",
    }
}

/// Проверяет детерминированные триггеры:
/// 1. Приближение срока оплаты регулярного счёта (`BILL_DUE_SOON`) -> создаёт карточку в чате БЕЗ `PendingTransaction`
///    (`PendingTransaction` создаётся только при нажатии пользователем кнопки «Оплатить», F0.5).
/// 2. Аномалия расходов в категории (`SPEND_ANOMALY`) с проверкой минимума истории и суммы и русским названием категории.
pub fn evaluate_deterministic_triggers(
    conn: &Connection,
    limits: &EngineLimitsConfig,
    _default_card_id: &str,
    now_ts: i64,
) -> Result<Vec<ChatItem>, CoreError> {
    let mut created_items = Vec::new();

    // --- 1. Регулярные платежи (BILL_DUE_SOON) ---
    let horizon_ts = now_ts + limits.bill_due_soon_days * 86_400;
    let mut bill_stmt = conn.prepare(
        "SELECT id, title, recipient_display, recipient_token, expected_amount_tiyin, next_due_at
         FROM recurring_bills
         WHERE is_active = 1 AND next_due_at <= ?1 AND next_due_at >= ?2",
    )?;

    let bills: Vec<(String, String, String, String, i64, i64)> = bill_stmt
        .query_map(params![horizon_ts, now_ts - 86_400], |r| {
            Ok((
                r.get(0)?,
                r.get(1)?,
                r.get::<_, Option<String>>(2)?.unwrap_or_default(),
                r.get(3)?,
                r.get(4)?,
                r.get(5)?,
            ))
        })?
        .collect::<Result<Vec<_>, _>>()?;

    for (bill_id, title, recipient_display, recipient_token, amount_tiyin, next_due_at) in bills {
        if is_suppressed(conn, "BILL_DUE_SOON", &bill_id)?
            || has_active_chat_item(conn, "BILL_DUE_SOON", &bill_id, now_ts)?
        {
            continue;
        }

        let display = if recipient_display.trim().is_empty() {
            title.clone()
        } else {
            recipient_display
        };
        let days_left = ((next_due_at - now_ts).max(0) + 86_399) / 86_400;
        let body_text = format_bill_due_soon_ru(&title, days_left, amount_tiyin);
        let payload_json = serde_json::json!({
            "bill_id": bill_id,
            "title": title,
            "recipient_display": display,
            "recipient_token": recipient_token,
            "amount_tiyin": amount_tiyin
        })
        .to_string();

        let chat_id = Uuid::new_v4().to_string();
        conn.execute(
            "INSERT INTO chat_items (
                id, role, trigger_kind, trigger_ref_id, trigger_scope,
                body_text, structured_payload_json, status, remind_at, pending_tx_id, created_at
            ) VALUES (?1, 'ASSISTANT_SUGGESTION', 'BILL_DUE_SOON', ?2, ?3, ?4, ?5, 'ACTIVE', NULL, NULL, ?6)",
            params![chat_id, bill_id, bill_id, body_text, payload_json, now_ts],
        )?;

        created_items.push(ChatItem {
            id: chat_id,
            role: "ASSISTANT_SUGGESTION".to_string(),
            trigger_kind: Some("BILL_DUE_SOON".to_string()),
            trigger_ref_id: Some(bill_id.clone()),
            trigger_scope: Some(bill_id),
            body_text,
            status: "ACTIVE".to_string(),
            remind_at: None,
            pending_tx_id: None,
            created_at: now_ts,
        });
    }

    // --- 2. Аномалии расходов по категориям (SPEND_ANOMALY) ---
    let now_dt = Utc.timestamp_opt(now_ts, 0).single().unwrap_or_default();
    let current_ym = (now_dt.year(), now_dt.month());

    let mut tx_stmt = conn.prepare(
        "SELECT category, amount_tiyin, occurred_at
         FROM transactions
         WHERE direction = 'OUTFLOW' AND status = 'COMPLETED'",
    )?;

    let mut cat_monthly: HashMap<String, HashMap<(i32, u32), i64>> = HashMap::new();
    let rows = tx_stmt.query_map([], |r| {
        Ok((
            r.get::<_, String>(0)?,
            r.get::<_, i64>(1)?,
            r.get::<_, i64>(2)?,
        ))
    })?;

    for row in rows {
        let (cat, amt, ts) = row?;
        if let Some(dt) = Utc.timestamp_opt(ts, 0).single() {
            let ym = (dt.year(), dt.month());
            *cat_monthly
                .entry(cat)
                .or_default()
                .entry(ym)
                .or_insert(0) += amt;
        }
    }

    for (cat, monthly_map) in cat_monthly {
        let current_spend = monthly_map.get(&current_ym).copied().unwrap_or(0);
        if current_spend < limits.spend_anomaly_min_category_tiyin {
            continue;
        }

        let prior_months: Vec<i64> = monthly_map
            .iter()
            .filter(|(&ym, _)| ym < current_ym)
            .map(|(_, &sum)| sum)
            .collect();

        if prior_months.len() < limits.spend_anomaly_min_history_months {
            continue;
        }

        let avg_prior = prior_months.iter().sum::<i64>() / (prior_months.len() as i64);
        if avg_prior <= 0 {
            continue;
        }

        let diff_percent = ((current_spend - avg_prior) * 100) / avg_prior;
        if diff_percent >= limits.spend_anomaly_threshold_percent {
            let ref_id = format!("{cat}:{}-{}", current_ym.0, current_ym.1);
            if is_suppressed(conn, "SPEND_ANOMALY", &cat)?
                || has_active_chat_item(conn, "SPEND_ANOMALY", &ref_id, now_ts)?
            {
                continue;
            }

            let cat_ru = category_name_ru(&cat);
            let body_text = format_spend_anomaly_ru(cat_ru, current_spend, diff_percent);
            let chat_id = Uuid::new_v4().to_string();
            conn.execute(
                "INSERT INTO chat_items (
                    id, role, trigger_kind, trigger_ref_id, trigger_scope,
                    body_text, structured_payload_json, status, remind_at, pending_tx_id, created_at
                ) VALUES (?1, 'ASSISTANT_SUGGESTION', 'SPEND_ANOMALY', ?2, ?3, ?4, NULL, 'ACTIVE', NULL, NULL, ?5)",
                params![chat_id, ref_id, cat, body_text, now_ts],
            )?;

            created_items.push(ChatItem {
                id: chat_id,
                role: "ASSISTANT_SUGGESTION".to_string(),
                trigger_kind: Some("SPEND_ANOMALY".to_string()),
                trigger_ref_id: Some(ref_id),
                trigger_scope: Some(cat),
                body_text,
                status: "ACTIVE".to_string(),
                remind_at: None,
                pending_tx_id: None,
                created_at: now_ts,
            });
        }
    }

    Ok(created_items)
}

pub fn handle_chat_card_action(
    conn: &Connection,
    limits: &EngineLimitsConfig,
    default_card_id: &str,
    chat_item_id: &str,
    action: ChatCardAction,
    now_ts: i64,
) -> Result<ChatActionOutcome, CoreError> {
    let (trigger_kind, trigger_scope, payload_json, existing_pending_id): (
        Option<String>,
        Option<String>,
        Option<String>,
        Option<String>,
    ) = conn.query_row(
        "SELECT trigger_kind, trigger_scope, structured_payload_json, pending_tx_id
         FROM chat_items WHERE id = ?1",
        params![chat_item_id],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
    )?;

    match action {
        ChatCardAction::PayNow => {
            if let Some(pid) = existing_pending_id {
                let existing = conn.query_row(
                    "SELECT id, source_origin, source_card_id, recipient_contact_id,
                            recipient_display, recipient_token, amount_tiyin, currency,
                            requires_biometric, payload_hash, status, created_at, expires_at
                     FROM pending_transactions WHERE id = ?1",
                    params![pid],
                    |r| {
                        Ok(crate::types::PendingTransaction {
                            id: r.get(0)?,
                            source_origin: r.get(1)?,
                            source_card_id: r.get(2)?,
                            recipient_contact_id: r.get(3)?,
                            recipient_display: r.get(4)?,
                            recipient_token: r.get(5)?,
                            amount_tiyin: r.get(6)?,
                            currency: r.get(7)?,
                            requires_biometric: r.get::<_, i32>(8)? != 0,
                            payload_hash: r.get(9)?,
                            status: r.get(10)?,
                            created_at: r.get(11)?,
                            expires_at: r.get(12)?,
                        })
                    },
                )?;

                // Повторный PayNow при живом pending возвращает его; при истёкшем помечает EXPIRED и создаёт новый (F0.5, T0.5c)
                if existing.status == "AWAITING_CONFIRMATION" && now_ts <= existing.expires_at {
                    return Ok(ChatActionOutcome::PaymentReady {
                        pending_tx: existing,
                    });
                }

                if existing.status == "AWAITING_CONFIRMATION" && now_ts > existing.expires_at {
                    conn.execute(
                        "UPDATE pending_transactions SET status = 'EXPIRED' WHERE id = ?1",
                        params![existing.id],
                    )?;
                }
            }

            let raw_json = payload_json.unwrap_or_else(|| "{}".to_string());
            let parsed: serde_json::Value =
                serde_json::from_str(&raw_json).unwrap_or_default();

            let (recipient_display, recipient_token, amount_tiyin, origin) =
                if trigger_kind.as_deref() == Some("BILL_DUE_SOON") {
                    let display = parsed["recipient_display"]
                        .as_str()
                        .filter(|s| !s.is_empty())
                        .or_else(|| parsed["title"].as_str())
                        .unwrap_or("Регулярный платёж");
                    let token = parsed["recipient_token"]
                        .as_str()
                        .unwrap_or("recurring_token:unknown");
                    let amt = parsed["amount_tiyin"].as_i64().unwrap_or(0);
                    (
                        display.to_string(),
                        token.to_string(),
                        amt,
                        TxOrigin::RecurringReminder,
                    )
                } else {
                    let merchant = parsed["merchant"].as_str().unwrap_or("Услуга");
                    let amt = parsed["amount_tiyin"].as_i64().unwrap_or(0);
                    (
                        merchant.to_string(),
                        format!("utility_token:{merchant}"),
                        amt,
                        TxOrigin::ChatSuggestion,
                    )
                };

            let pending_tx = create_pending_tx_direct(
                conn,
                limits,
                default_card_id,
                None,
                &recipient_display,
                &recipient_token,
                amount_tiyin,
                origin,
                now_ts,
            )?;
            conn.execute(
                "UPDATE chat_items SET pending_tx_id = ?1, status = 'ACTED' WHERE id = ?2",
                params![pending_tx.id, chat_item_id],
            )?;
            Ok(ChatActionOutcome::PaymentReady { pending_tx })
        }
        ChatCardAction::RemindLater => {
            let remind_at = now_ts + limits.default_snooze_secs;
            conn.execute(
                "UPDATE chat_items SET status = 'SNOOZED', remind_at = ?1 WHERE id = ?2",
                params![remind_at, chat_item_id],
            )?;
            Ok(ChatActionOutcome::Snoozed { remind_at })
        }
        ChatCardAction::SuppressSimilar => {
            let kind = trigger_kind.unwrap_or_else(|| "GENERIC".to_string());
            let scope = trigger_scope.unwrap_or_else(|| "ALL".to_string());
            conn.execute(
                "INSERT OR IGNORE INTO suppressed_triggers (trigger_kind, trigger_scope, created_at)
                 VALUES (?1, ?2, ?3)",
                params![kind, scope, now_ts],
            )?;
            conn.execute(
                "UPDATE chat_items SET status = 'DISMISSED' WHERE id = ?1",
                params![chat_item_id],
            )?;
            Ok(ChatActionOutcome::Suppressed {
                trigger_kind: kind,
                trigger_scope: scope,
            })
        }
    }
}

pub(crate) fn is_suppressed(conn: &Connection, kind: &str, scope: &str) -> Result<bool, CoreError> {
    let count: i64 = conn.query_row(
        "SELECT count(*) FROM suppressed_triggers
         WHERE trigger_kind = ?1 AND trigger_scope = ?2",
        params![kind, scope],
        |r| r.get(0),
    )?;
    Ok(count > 0)
}

pub(crate) fn has_active_chat_item(
    conn: &Connection,
    kind: &str,
    ref_id: &str,
    now_ts: i64,
) -> Result<bool, CoreError> {
    let count: i64 = conn.query_row(
        "SELECT count(*) FROM chat_items
         WHERE trigger_kind = ?1
           AND trigger_ref_id = ?2
           AND (status = 'ACTIVE' OR (status = 'SNOOZED' AND remind_at > ?3))",
        params![kind, ref_id, now_ts],
        |r| r.get(0),
    )?;
    Ok(count > 0)
}
