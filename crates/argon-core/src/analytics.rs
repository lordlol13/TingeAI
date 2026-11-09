//! Аналитика расходов за текущий месяц с учётом часового пояса Узбекистана (UTC+5, `tz_offset_secs = 18000`, F3.9).

use crate::error::CoreError;
use crate::types::{CategorySpendSummary, TransactionRecord};
use chrono::{Datelike, FixedOffset, TimeZone, Utc};
use rusqlite::{params, Connection};
use std::collections::HashMap;

pub const DEFAULT_UZ_TZ_OFFSET_SECS: i32 = 18_000; // UTC+5

/// Возвращает сводку расходов по категориям за текущий календарный месяц по часовому поясу Ташкента (`tz_offset_secs = 18000`).
pub fn get_monthly_spend_by_category(
    conn: &Connection,
    now_ts: i64,
) -> Result<Vec<CategorySpendSummary>, CoreError> {
    get_monthly_spend_by_category_with_tz(conn, now_ts, DEFAULT_UZ_TZ_OFFSET_SECS)
}

/// Возвращает сводку расходов по категориям за текущий календарный месяц с заданным `tz_offset_secs` (F3.9).
pub fn get_monthly_spend_by_category_with_tz(
    conn: &Connection,
    now_ts: i64,
    tz_offset_secs: i32,
) -> Result<Vec<CategorySpendSummary>, CoreError> {
    let tz = FixedOffset::east_opt(tz_offset_secs)
        .unwrap_or_else(|| FixedOffset::east_opt(DEFAULT_UZ_TZ_OFFSET_SECS).unwrap());
    let now_dt = Utc
        .timestamp_opt(now_ts, 0)
        .single()
        .unwrap_or_default()
        .with_timezone(&tz);
    let current_ym = (now_dt.year(), now_dt.month());

    let mut stmt = conn.prepare(
        "SELECT category, amount_tiyin, occurred_at
         FROM transactions
         WHERE direction = 'OUTFLOW' AND status = 'COMPLETED'",
    )?;

    let mut totals: HashMap<String, (i64, i64)> = HashMap::new();
    let rows = stmt.query_map([], |r| {
        Ok((
            r.get::<_, String>(0)?,
            r.get::<_, i64>(1)?,
            r.get::<_, i64>(2)?,
        ))
    })?;

    for row in rows {
        let (cat, amt, ts) = row?;
        if let Some(dt_utc) = Utc.timestamp_opt(ts, 0).single() {
            let dt = dt_utc.with_timezone(&tz);
            if (dt.year(), dt.month()) == current_ym {
                let entry = totals.entry(cat).or_insert((0, 0));
                entry.0 += amt;
                entry.1 += 1;
            }
        }
    }

    let mut summaries: Vec<CategorySpendSummary> = totals
        .into_iter()
        .map(|(category, (total_amount_tiyin, tx_count))| CategorySpendSummary {
            category,
            total_amount_tiyin,
            tx_count,
        })
        .collect();
    summaries.sort_by_key(|a| std::cmp::Reverse(a.total_amount_tiyin));
    Ok(summaries)
}

/// Возвращает сумму трат в тийинах по конкретной категории (или `ALL` для всех категорий) за текущий месяц.
pub fn get_category_spend_for_month_tiyin(
    conn: &Connection,
    category: &str,
    now_ts: i64,
) -> Result<i64, CoreError> {
    let summaries = get_monthly_spend_by_category(conn, now_ts)?;
    let cat_upper = category.trim().to_uppercase();
    if cat_upper == "ALL" {
        Ok(summaries.iter().map(|s| s.total_amount_tiyin).sum())
    } else {
        Ok(summaries
            .into_iter()
            .find(|s| s.category.eq_ignore_ascii_case(&cat_upper))
            .map(|s| s.total_amount_tiyin)
            .unwrap_or(0))
    }
}

pub fn list_recent_transactions(
    conn: &Connection,
    limit: u32,
) -> Result<Vec<TransactionRecord>, CoreError> {
    let mut stmt = conn.prepare(
        "SELECT id, card_last4, direction, amount_tiyin, currency, category, merchant_or_recipient, status, occurred_at
         FROM transactions
         ORDER BY occurred_at DESC
         LIMIT ?1",
    )?;
    let rows = stmt.query_map(params![limit], |r| {
        Ok(TransactionRecord {
            id: r.get(0)?,
            card_last4: r.get(1)?,
            direction: r.get(2)?,
            amount_tiyin: r.get(3)?,
            currency: r.get(4)?,
            category: r.get(5)?,
            merchant_or_recipient: r.get(6)?,
            status: r.get(7)?,
            occurred_at: r.get(8)?,
        })
    })?;
    rows.collect::<Result<Vec<_>, _>>().map_err(Into::into)
}

/// Возвращает список транзакций по конкретной карте (`card_id` или совпадение по `card_last4`).
pub fn list_card_transactions(
    conn: &Connection,
    card_id: &str,
    limit: u32,
) -> Result<Vec<TransactionRecord>, CoreError> {
    let card_last4: Option<String> = conn
        .query_row(
            "SELECT card_last4 FROM cards WHERE id = ?1",
            params![card_id],
            |r| r.get(0),
        )
        .ok();

    let mut stmt = conn.prepare(
        "SELECT id, card_last4, direction, amount_tiyin, currency, category, merchant_or_recipient, status, occurred_at
         FROM transactions
         WHERE card_id = ?1 OR (?2 IS NOT NULL AND card_last4 = ?2)
         ORDER BY occurred_at DESC
         LIMIT ?3",
    )?;
    let rows = stmt.query_map(params![card_id, card_last4, limit], |r| {
        Ok(TransactionRecord {
            id: r.get(0)?,
            card_last4: r.get(1)?,
            direction: r.get(2)?,
            amount_tiyin: r.get(3)?,
            currency: r.get(4)?,
            category: r.get(5)?,
            merchant_or_recipient: r.get(6)?,
            status: r.get(7)?,
            occurred_at: r.get(8)?,
        })
    })?;
    rows.collect::<Result<Vec<_>, _>>().map_err(Into::into)
}
