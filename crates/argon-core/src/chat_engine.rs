use crate::chat_templates::{format_bill_due_soon_ru, format_spend_anomaly_ru};
use crate::config::EngineLimitsConfig;
use crate::error::CoreError;
use crate::tx_pipeline::create_pending_tx_direct;
use crate::types::{ChatActionOutcome, ChatCardAction, ChatItem, RecurringBill, TxOrigin};
use chrono::{Datelike, FixedOffset, NaiveDate, TimeZone, Utc};
use rusqlite::{params, Connection};
use std::collections::{HashMap, HashSet};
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
        .and_then(|dt| dt.and_local_timezone(tz).single())
        .ok_or_else(|| CoreError::ConfigError {
            reason: format!("Некорректная дата платежа: {chosen_date}"),
        })?;
    Ok(local_dt.timestamp())
}

fn clamped_date(year: i32, month: u32, desired_day: u32) -> NaiveDate {
    for day in (1..=desired_day.min(31)).rev() {
        if let Some(d) = NaiveDate::from_ymd_opt(year, month, day) {
            return d;
        }
    }
    NaiveDate::from_ymd_opt(year, month, 1).unwrap_or(NaiveDate::MIN)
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
    if !(1..=31).contains(&due_day_of_month) {
        return Err(CoreError::ConfigError {
            reason: format!("Некорректный день месяца для регулярного платежа: {due_day_of_month}"),
        });
    }
    let trimmed_title = title.trim();
    if trimmed_title.is_empty() {
        return Err(CoreError::ConfigError {
            reason: "Название регулярного платежа не может быть пустым".to_string(),
        });
    }
    let trimmed_token = recipient_token.trim();
    if trimmed_token.is_empty() {
        return Err(CoreError::ConfigError {
            reason: "Токен получателя регулярного платежа не может быть пустым".to_string(),
        });
    }
    let id = Uuid::new_v4().to_string();
    let display = if recipient_display.trim().is_empty() {
        trimmed_title
    } else {
        recipient_display.trim()
    };
    conn.execute(
        "INSERT INTO recurring_bills (
            id, title, category, recipient_display, recipient_token, expected_amount_tiyin, due_day_of_month, next_due_at, last_paid_at
        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, NULL)",
        params![
            id,
            trimmed_title,
            category.trim(),
            display,
            trimmed_token,
            expected_amount_tiyin,
            due_day_of_month,
            next_due_at
        ],
    )?;

    Ok(RecurringBill {
        id,
        title: trimmed_title.to_string(),
        category: category.trim().to_string(),
        recipient_display: display.to_string(),
        recipient_token: trimmed_token.to_string(),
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
        "SELECT c.id, c.role, c.trigger_kind, c.trigger_ref_id, c.trigger_scope,
                c.body_text, c.status, c.remind_at, c.pending_tx_id, c.created_at
         FROM chat_items c
         WHERE c.status = 'ACTIVE'
            OR (c.status = 'SNOOZED' AND c.remind_at <= ?1)
            OR (
                c.status = 'ACTED'
                AND c.pending_tx_id IS NOT NULL
                AND EXISTS (
                    SELECT 1 FROM pending_transactions p
                    WHERE p.id = c.pending_tx_id
                      AND (
                          p.status IN ('CANCELLED', 'EXPIRED')
                          OR (p.status = 'AWAITING_CONFIRMATION' AND p.expires_at < ?1)
                      )
                )
            )
         ORDER BY c.created_at DESC",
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

/// Явно возвращает в статус `ACTIVE` карточки чата (`ACTED`), чей связанный `pending_tx`
/// был отменён (`CANCELLED`), истёк (`EXPIRED`) или просрочен по `expires_at` без исполнения.
/// Карточки со статусом транзакции `EXECUTED` или `IN_FLIGHT` не затрагиваются.
pub fn reactivate_unexecuted_chat_items(
    conn: &Connection,
    now_ts: i64,
) -> Result<usize, CoreError> {
    let tx = conn.unchecked_transaction()?;
    tx.execute(
        "UPDATE pending_transactions
         SET status = 'EXPIRED'
         WHERE status = 'AWAITING_CONFIRMATION'
           AND expires_at < ?1
           AND EXISTS (
               SELECT 1 FROM chat_items c
               WHERE c.pending_tx_id = pending_transactions.id AND c.status = 'ACTED'
           )",
        params![now_ts],
    )?;
    let reactivated = tx.execute(
        "UPDATE chat_items
         SET status = 'ACTIVE', pending_tx_id = NULL
         WHERE status = 'ACTED'
           AND pending_tx_id IS NOT NULL
           AND EXISTS (
               SELECT 1 FROM pending_transactions p
               WHERE p.id = chat_items.pending_tx_id
                 AND p.status IN ('CANCELLED', 'EXPIRED')
           )",
        [],
    )?;
    tx.commit()?;
    Ok(reactivated)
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
    // Сначала возвращаем в ACTIVE карточки с отменёнными/просроченными pending_tx,
    // чтобы не плодить дублирующие напоминания для тех же счетов.
    reactivate_unexecuted_chat_items(conn, now_ts)?;
    let mut created_items = Vec::new();

    // Предзагрузка подавленных триггеров и активных карточек (без N+1 запросов в циклах)
    let mut suppressed_bills: HashSet<String> = HashSet::new();
    let mut suppressed_anomalies: HashSet<String> = HashSet::new();
    {
        let mut sup_stmt = conn.prepare(
            "SELECT trigger_kind, trigger_scope FROM suppressed_triggers
             WHERE trigger_kind IN ('BILL_DUE_SOON', 'SPEND_ANOMALY')",
        )?;
        let rows = sup_stmt.query_map([], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
        })?;
        for row in rows {
            let (kind, scope) = row?;
            if kind == "BILL_DUE_SOON" {
                suppressed_bills.insert(scope);
            } else if kind == "SPEND_ANOMALY" {
                suppressed_anomalies.insert(scope);
            }
        }
    }

    let mut active_bills: HashSet<String> = HashSet::new();
    let mut active_anomalies: HashSet<String> = HashSet::new();
    {
        let mut act_stmt = conn.prepare(
            "SELECT trigger_kind, trigger_ref_id FROM chat_items
             WHERE trigger_kind IN ('BILL_DUE_SOON', 'SPEND_ANOMALY')
               AND trigger_ref_id IS NOT NULL
               AND (
                   status = 'ACTIVE'
                   OR (status = 'SNOOZED' AND remind_at > ?1)
                   OR (
                       status = 'ACTED'
                       AND pending_tx_id IS NOT NULL
                       AND EXISTS (
                           SELECT 1 FROM pending_transactions p
                           WHERE p.id = chat_items.pending_tx_id
                             AND p.status IN ('AWAITING_CONFIRMATION', 'IN_FLIGHT')
                       )
                   )
               )",
        )?;
        let rows = act_stmt.query_map(params![now_ts], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
        })?;
        for row in rows {
            let (kind, ref_id) = row?;
            if kind == "BILL_DUE_SOON" {
                active_bills.insert(ref_id);
            } else if kind == "SPEND_ANOMALY" {
                active_anomalies.insert(ref_id);
            }
        }
    }

    // --- 1. Регулярные платежи (BILL_DUE_SOON) ---
    let bill_window_secs = limits.bill_due_soon_days.max(0).saturating_mul(86_400);
    let horizon_ts = now_ts + bill_window_secs;
    let mut bill_stmt = conn.prepare(
        "SELECT id, title, recipient_display, recipient_token, expected_amount_tiyin, next_due_at, last_paid_at
         FROM recurring_bills
         WHERE is_active = 1 AND next_due_at <= ?1 AND next_due_at >= ?2",
    )?;

    struct DueBillRow {
        id: String,
        title: String,
        recipient_display: String,
        recipient_token: String,
        amount_tiyin: i64,
        next_due_at: i64,
        last_paid_at: Option<i64>,
    }

    let bills: Vec<DueBillRow> = bill_stmt
        .query_map(params![horizon_ts, now_ts - 86_400], |r| {
            Ok(DueBillRow {
                id: r.get(0)?,
                title: r.get(1)?,
                recipient_display: r.get::<_, Option<String>>(2)?.unwrap_or_default(),
                recipient_token: r.get(3)?,
                amount_tiyin: r.get(4)?,
                next_due_at: r.get(5)?,
                last_paid_at: r.get(6)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;

    for bill in bills {
        let DueBillRow {
            id: bill_id,
            title,
            recipient_display,
            recipient_token,
            amount_tiyin,
            next_due_at,
            last_paid_at,
        } = bill;
        if last_paid_at
            .is_some_and(|paid_ts| paid_ts >= next_due_at.saturating_sub(bill_window_secs))
        {
            continue;
        }
        if suppressed_bills.contains(&bill_id) || active_bills.contains(&bill_id) {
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

    // --- 2. Аномалии расходов по категориям (SPEND_ANOMALY) в часовом поясе limits.tz_offset_secs ---
    let tz = FixedOffset::east_opt(limits.tz_offset_secs)
        .unwrap_or_else(|| FixedOffset::east_opt(18_000).unwrap());
    let now_dt = Utc
        .timestamp_opt(now_ts, 0)
        .single()
        .unwrap_or_default()
        .with_timezone(&tz);
    let current_ym_str = format!("{:04}-{:02}", now_dt.year(), now_dt.month());
    let effective_tz_secs = i64::from(tz.local_minus_utc());

    let history_months = limits.spend_anomaly_min_history_months.max(3) as i64;
    let cutoff_ts = now_ts.saturating_sub((history_months + 1) * 32 * 86_400);

    let mut tx_stmt = conn.prepare(
        "SELECT category,
                strftime('%Y-%m', occurred_at + ?1, 'unixepoch') AS ym,
                SUM(amount_tiyin)
         FROM transactions
         WHERE direction = 'OUTFLOW' AND status = 'COMPLETED'
           AND occurred_at >= ?2
         GROUP BY category, ym",
    )?;

    let mut cat_monthly: HashMap<String, HashMap<String, i64>> = HashMap::new();
    let rows = tx_stmt.query_map(params![effective_tz_secs, cutoff_ts], |r| {
        Ok((
            r.get::<_, String>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, i64>(2)?,
        ))
    })?;

    for row in rows {
        let (cat, ym, sum_amt) = row?;
        cat_monthly.entry(cat).or_default().insert(ym, sum_amt);
    }

    for (cat, monthly_map) in cat_monthly {
        let current_spend = monthly_map.get(&current_ym_str).copied().unwrap_or(0);
        if current_spend < limits.spend_anomaly_min_category_tiyin {
            continue;
        }

        let prior_months: Vec<i64> = monthly_map
            .iter()
            .filter(|(ym, _)| ym.as_str() < current_ym_str.as_str())
            .map(|(_, &sum)| sum)
            .collect();

        if prior_months.len() < limits.spend_anomaly_min_history_months {
            continue;
        }

        let sum_prior: i128 = prior_months.iter().map(|&v| i128::from(v)).sum();
        let avg_prior_i128 = sum_prior / (prior_months.len() as i128);
        if avg_prior_i128 <= 0 {
            continue;
        }

        let diff_percent_i128 =
            ((i128::from(current_spend) - avg_prior_i128) * 100) / avg_prior_i128;
        if diff_percent_i128 >= i128::from(limits.spend_anomaly_threshold_percent) {
            let ref_id = format!("{cat}:{current_ym_str}");
            if suppressed_anomalies.contains(&cat) || active_anomalies.contains(&ref_id) {
                continue;
            }

            let diff_percent = diff_percent_i128.min(i128::from(i64::MAX)) as i64;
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
            let tx = conn.unchecked_transaction()?;
            if let Some(pid) = existing_pending_id {
                let existing_opt = tx
                    .query_row(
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
                    )
                    .ok();

                if let Some(existing) = existing_opt {
                    // Повторный PayNow по уже исполненной или активной в полёте транзакции не должен создавать дубль
                    if existing.status == "EXECUTED" || existing.status == "IN_FLIGHT" {
                        return Err(CoreError::PendingTxInvalidStatus {
                            current_status: existing.status,
                        });
                    }

                    // Повторный PayNow при живом pending возвращает его; при истёкшем помечает EXPIRED и создаёт новый (F0.5, T0.5c)
                    if existing.status == "AWAITING_CONFIRMATION" && now_ts <= existing.expires_at {
                        return Ok(ChatActionOutcome::PaymentReady {
                            pending_tx: existing,
                        });
                    }

                    if existing.status == "AWAITING_CONFIRMATION" && now_ts > existing.expires_at {
                        tx.execute(
                            "UPDATE pending_transactions SET status = 'EXPIRED' WHERE id = ?1",
                            params![existing.id],
                        )?;
                    }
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
                &tx,
                limits,
                default_card_id,
                None,
                &recipient_display,
                &recipient_token,
                amount_tiyin,
                origin,
                now_ts,
            )?;
            tx.execute(
                "UPDATE chat_items SET pending_tx_id = ?1, status = 'ACTED' WHERE id = ?2",
                params![pending_tx.id, chat_item_id],
            )?;
            tx.commit()?;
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
            let tx = conn.unchecked_transaction()?;
            tx.execute(
                "INSERT OR IGNORE INTO suppressed_triggers (trigger_kind, trigger_scope, created_at)
                 VALUES (?1, ?2, ?3)",
                params![kind, scope, now_ts],
            )?;
            tx.execute(
                "UPDATE chat_items SET status = 'DISMISSED' WHERE id = ?1",
                params![chat_item_id],
            )?;
            tx.commit()?;
            Ok(ChatActionOutcome::Suppressed {
                trigger_kind: kind,
                trigger_scope: scope,
            })
        }
    }
}

#[cfg_attr(not(feature = "experimental"), allow(dead_code))]
pub(crate) fn is_suppressed(conn: &Connection, kind: &str, scope: &str) -> Result<bool, CoreError> {
    let count: i64 = conn.query_row(
        "SELECT count(*) FROM suppressed_triggers
         WHERE trigger_kind = ?1 AND trigger_scope = ?2",
        params![kind, scope],
        |r| r.get(0),
    )?;
    Ok(count > 0)
}

#[cfg_attr(not(feature = "experimental"), allow(dead_code))]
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::AppConfigs;
    use crate::ecdsa_p256::{derive_spki_for_secret, sign_p256_sha256_der};
    use crate::rails::MockLedgerRail;
    use crate::storage::EncryptedStorage;
    use crate::tx_pipeline::{confirm_and_execute_tx, register_confirmation_public_key};
    use crate::types::AuthProof;

    fn test_configs() -> AppConfigs {
        AppConfigs::from_json_strs(
            include_str!("../../../config/test_card_bins.json"),
            include_str!("../../../config/test_notification_rules.json"),
            include_str!("../../../config/test_engine_limits.json"),
        )
        .unwrap()
    }

    #[test]
    fn recurring_bill_validates_inputs_and_pay_now_blocks_duplicate_after_executed() {
        let cfg = test_configs();
        let mut db =
            EncryptedStorage::open(":memory:", b"0123456789abcdef0123456789abcdef").unwrap();
        let now_ts = 1_735_000_000i64;

        // Invalid due day / empty title / empty token rejected
        assert!(matches!(
            add_recurring_bill_with_display(db.conn(), "Свет", "UTILITIES", "Свет", "tok_1", 10_000, 0, now_ts),
            Err(CoreError::ConfigError { .. })
        ));
        assert!(matches!(
            add_recurring_bill_with_display(db.conn(), "Свет", "UTILITIES", "Свет", "tok_1", 10_000, 32, now_ts),
            Err(CoreError::ConfigError { .. })
        ));
        assert!(matches!(
            add_recurring_bill_with_display(db.conn(), "   ", "UTILITIES", "Свет", "tok_1", 10_000, 15, now_ts),
            Err(CoreError::ConfigError { .. })
        ));
        assert!(matches!(
            add_recurring_bill_with_display(db.conn(), "Свет", "UTILITIES", "Свет", "  ", 10_000, 15, now_ts),
            Err(CoreError::ConfigError { .. })
        ));

        let card = crate::card::add_user_card(
            db.conn(),
            &cfg.bins,
            "8600 4900 0000 0000",
            500_000_000,
            true,
            now_ts,
        )
        .unwrap();
        add_recurring_bill_with_display(
            db.conn(),
            "Интернет",
            "UTILITIES",
            "Uztelecom",
            "tok_uztel_dup",
            12_000_000,
            15,
            now_ts + 86_400,
        )
        .unwrap();

        let items = evaluate_deterministic_triggers(db.conn(), &cfg.limits, &card.id, now_ts).unwrap();
        assert_eq!(items.len(), 1);
        let chat_id = items[0].id.clone();

        let action = handle_chat_card_action(
            db.conn(),
            &cfg.limits,
            &card.id,
            &chat_id,
            ChatCardAction::PayNow,
            now_ts + 10,
        )
        .unwrap();
        let ChatActionOutcome::PaymentReady { pending_tx } = action else {
            panic!("Expected PaymentReady");
        };

        let secret = [0x81u8; 32];
        let spki = derive_spki_for_secret(&secret).unwrap();
        register_confirmation_public_key(db.conn(), &spki).unwrap();
        let sig = sign_p256_sha256_der(&secret, pending_tx.payload_hash.as_bytes()).unwrap();
        let rail = MockLedgerRail::new(0);
        confirm_and_execute_tx(
            db.conn_mut(),
            &cfg.limits,
            &rail,
            &pending_tx.id,
            AuthProof::BiometricOrButtonConfirmed {
                signed_payload_hash: pending_tx.payload_hash,
                keystore_signature_hex: hex::encode(sig),
            },
            now_ts + 15,
        )
        .unwrap();

        // Clicking PayNow again on an already-EXECUTED chat card must fail instead of creating a duplicate payment
        let dup = handle_chat_card_action(
            db.conn(),
            &cfg.limits,
            &card.id,
            &chat_id,
            ChatCardAction::PayNow,
            now_ts + 20,
        );
        assert!(matches!(
            dup,
            Err(CoreError::PendingTxInvalidStatus { current_status }) if current_status == "EXECUTED"
        ));
    }

    #[test]
    fn spend_anomaly_buckets_months_in_configured_tashkent_timezone() {
        let cfg = test_configs();
        let db =
            EncryptedStorage::open(":memory:", b"0123456789abcdef0123456789abcdef").unwrap();

        // 2026-10-31 20:00:00 UTC == 2026-11-01 01:00:00 UTC+5 (Tashkent -> November!)
        let ts_nov_tashkent = Utc.with_ymd_and_hms(2026, 10, 31, 20, 0, 0).unwrap().timestamp();
        let ts_oct = Utc.with_ymd_and_hms(2026, 10, 10, 12, 0, 0).unwrap().timestamp();
        let ts_sep = Utc.with_ymd_and_hms(2026, 9, 10, 12, 0, 0).unwrap().timestamp();
        let now_nov = Utc.with_ymd_and_hms(2026, 11, 15, 12, 0, 0).unwrap().timestamp();

        for (id, amt, ts) in [
            ("tx_sep", 40_000_000i64, ts_sep),
            ("tx_oct", 40_000_000i64, ts_oct),
            ("tx_nov", 70_000_000i64, ts_nov_tashkent),
        ] {
            db.conn()
                .execute(
                    "INSERT INTO transactions (id, card_id, card_last4, direction, amount_tiyin, currency, category, merchant_or_recipient, raw_source_masked, status, occurred_at)
                     VALUES (?1, NULL, '1111', 'OUTFLOW', ?2, 'UZS', 'TAXI', 'Яндекс Такси', 'masked', 'COMPLETED', ?3)",
                    params![id, amt, ts],
                )
                .unwrap();
        }

        let items = evaluate_deterministic_triggers(db.conn(), &cfg.limits, "card_1", now_nov).unwrap();
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].trigger_kind.as_deref(), Some("SPEND_ANOMALY"));
        assert_eq!(items[0].trigger_ref_id.as_deref(), Some("TAXI:2026-11"));
    }

    #[test]
    fn cancelled_or_expired_pay_now_bill_resurfaces_without_duplicates() {
        let cfg = test_configs();
        let db =
            EncryptedStorage::open(":memory:", b"0123456789abcdef0123456789abcdef").unwrap();
        let now_ts = 1_735_000_000i64;

        let card = crate::card::add_user_card(
            db.conn(),
            &cfg.bins,
            "8600 4900 0000 0000",
            500_000_000,
            true,
            now_ts,
        )
        .unwrap();
        add_recurring_bill_with_display(
            db.conn(),
            "Газ",
            "UTILITIES",
            "Hududgaz",
            "tok_gas_cancel",
            8_500_000,
            15,
            now_ts + 86_400,
        )
        .unwrap();

        let items = evaluate_deterministic_triggers(db.conn(), &cfg.limits, &card.id, now_ts).unwrap();
        assert_eq!(items.len(), 1);
        let chat_id = items[0].id.clone();

        // Click PayNow -> creates pending_tx; while AWAITING_CONFIRMATION within TTL, no duplicate bill card is created
        let ChatActionOutcome::PaymentReady { pending_tx: p1 } = handle_chat_card_action(
            db.conn(),
            &cfg.limits,
            &card.id,
            &chat_id,
            ChatCardAction::PayNow,
            now_ts + 5,
        )
        .unwrap() else {
            panic!("Expected PaymentReady");
        };
        let dup_during_pending =
            evaluate_deterministic_triggers(db.conn(), &cfg.limits, &card.id, now_ts + 10).unwrap();
        assert!(dup_during_pending.is_empty());

        // Cancel pending_tx -> linked chat card returns to ACTIVE and resurfaces in feed
        crate::tx_pipeline::cancel_pending_tx(db.conn(), &p1.id).unwrap();
        let feed_after_cancel = get_active_chat_feed(db.conn(), now_ts + 11).unwrap();
        assert_eq!(feed_after_cancel.len(), 1);
        assert_eq!(feed_after_cancel[0].id, chat_id);
        assert_eq!(feed_after_cancel[0].status, "ACTIVE");
        assert!(feed_after_cancel[0].pending_tx_id.is_none());

        // Click PayNow again, then let it expire without cancelling -> feed & reactivate recover it cleanly
        let ChatActionOutcome::PaymentReady { pending_tx: p2 } = handle_chat_card_action(
            db.conn(),
            &cfg.limits,
            &card.id,
            &chat_id,
            ChatCardAction::PayNow,
            now_ts + 12,
        )
        .unwrap() else {
            panic!("Expected PaymentReady after cancel");
        };
        assert_ne!(p2.id, p1.id);

        let expired_ts = p2.expires_at + 5;
        let feed_after_expiry = get_active_chat_feed(db.conn(), expired_ts).unwrap();
        assert_eq!(feed_after_expiry.len(), 1);
        assert_eq!(feed_after_expiry[0].id, chat_id);

        let reactivated = reactivate_unexecuted_chat_items(db.conn(), expired_ts).unwrap();
        assert_eq!(reactivated, 1);
        let p2_status = crate::tx_pipeline::get_pending_tx(db.conn(), &p2.id)
            .unwrap()
            .status;
        assert_eq!(p2_status, "EXPIRED");
    }
}
