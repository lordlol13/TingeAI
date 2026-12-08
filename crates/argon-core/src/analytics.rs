//! Аналитика расходов за текущий месяц с учётом часового пояса Узбекистана (UTC+5, `tz_offset_secs = 18000`, F3.9).

use crate::error::CoreError;
use crate::types::{CategorySpendSummary, TransactionRecord};
use chrono::{Datelike, FixedOffset, TimeZone, Utc};
use rusqlite::{params, Connection};

pub const DEFAULT_UZ_TZ_OFFSET_SECS: i32 = 18_000; // UTC+5

/// Возвращает сводку расходов по категориям за текущий календарный месяц по часовому поясу Ташкента (`tz_offset_secs = 18000`).
pub fn get_monthly_spend_by_category(
    conn: &Connection,
    now_ts: i64,
) -> Result<Vec<CategorySpendSummary>, CoreError> {
    get_monthly_spend_by_category_with_tz(conn, now_ts, DEFAULT_UZ_TZ_OFFSET_SECS)
}

fn month_bounds_utc(now_ts: i64, tz_offset_secs: i32) -> Result<(i64, i64), CoreError> {
    let tz = FixedOffset::east_opt(tz_offset_secs)
        .unwrap_or_else(|| FixedOffset::east_opt(DEFAULT_UZ_TZ_OFFSET_SECS).unwrap());
    let now_dt = Utc
        .timestamp_opt(now_ts, 0)
        .single()
        .unwrap_or_default()
        .with_timezone(&tz);

    let start_dt = tz
        .with_ymd_and_hms(now_dt.year(), now_dt.month(), 1, 0, 0, 0)
        .single()
        .ok_or_else(|| CoreError::StorageError {
            reason: "Некорректная дата начала месяца".to_string(),
        })?;
    let (next_y, next_m) = if now_dt.month() == 12 {
        (now_dt.year() + 1, 1)
    } else {
        (now_dt.year(), now_dt.month() + 1)
    };
    let end_dt = tz
        .with_ymd_and_hms(next_y, next_m, 1, 0, 0, 0)
        .single()
        .ok_or_else(|| CoreError::StorageError {
            reason: "Некорректная дата окончания месяца".to_string(),
        })?;
    Ok((start_dt.timestamp(), end_dt.timestamp()))
}

/// Возвращает сводку расходов по категориям за текущий календарный месяц с заданным `tz_offset_secs` (F3.9).
pub fn get_monthly_spend_by_category_with_tz(
    conn: &Connection,
    now_ts: i64,
    tz_offset_secs: i32,
) -> Result<Vec<CategorySpendSummary>, CoreError> {
    let (start_ts, end_ts) = month_bounds_utc(now_ts, tz_offset_secs)?;

    let mut stmt = conn.prepare(
        "SELECT category, COALESCE(SUM(amount_tiyin), 0), COUNT(1)
         FROM transactions
         WHERE direction = 'OUTFLOW' AND status = 'COMPLETED'
           AND occurred_at >= ?1 AND occurred_at < ?2
         GROUP BY category",
    )?;

    let rows = stmt.query_map(params![start_ts, end_ts], |r| {
        Ok(CategorySpendSummary {
            category: r.get(0)?,
            total_amount_tiyin: r.get(1)?,
            tx_count: r.get(2)?,
        })
    })?;

    let mut summaries: Vec<CategorySpendSummary> = rows.collect::<Result<Vec<_>, _>>()?;
    summaries.sort_by_key(|a| std::cmp::Reverse(a.total_amount_tiyin));
    Ok(summaries)
}

/// Возвращает сумму трат в тийинах по конкретной категории (или `ALL` для всех категорий) за текущий месяц.
pub fn get_category_spend_for_month_tiyin(
    conn: &Connection,
    category: &str,
    now_ts: i64,
) -> Result<i64, CoreError> {
    get_category_spend_for_month_tiyin_with_tz(
        conn,
        category,
        now_ts,
        DEFAULT_UZ_TZ_OFFSET_SECS,
    )
}

/// Возвращает сумму трат в тийинах по категории за текущий месяц с заданным смещением часового пояса `tz_offset_secs`.
pub fn get_category_spend_for_month_tiyin_with_tz(
    conn: &Connection,
    category: &str,
    now_ts: i64,
    tz_offset_secs: i32,
) -> Result<i64, CoreError> {
    let (start_ts, end_ts) = month_bounds_utc(now_ts, tz_offset_secs)?;
    let cat_upper = category.trim().to_uppercase();
    let total: i64 = if cat_upper == "ALL" {
        conn.query_row(
            "SELECT COALESCE(SUM(amount_tiyin), 0)
             FROM transactions
             WHERE direction = 'OUTFLOW' AND status = 'COMPLETED'
               AND occurred_at >= ?1 AND occurred_at < ?2",
            params![start_ts, end_ts],
            |r| r.get(0),
        )?
    } else {
        conn.query_row(
            "SELECT COALESCE(SUM(amount_tiyin), 0)
             FROM transactions
             WHERE direction = 'OUTFLOW' AND status = 'COMPLETED'
               AND occurred_at >= ?1 AND occurred_at < ?2
               AND UPPER(category) = ?3",
            params![start_ts, end_ts, cat_upper],
            |r| r.get(0),
        )?
    };
    Ok(total)
}

fn map_tx_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<TransactionRecord> {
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
    let rows = stmt.query_map(params![limit], map_tx_row)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(Into::into)
}

/// Возвращает список транзакций по конкретной карте (`card_id` или не привязанные по `card_last4`).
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
         WHERE card_id = ?1 OR (card_id IS NULL AND ?2 IS NOT NULL AND card_last4 = ?2)
         ORDER BY occurred_at DESC
         LIMIT ?3",
    )?;
    let rows = stmt.query_map(params![card_id, card_last4, limit], map_tx_row)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(Into::into)
}

fn fold_search_text_ru(raw: &str) -> String {
    raw.trim().to_lowercase().replace('ё', "е")
}

/// Регистрирует легковесную детерминированную скалярную функцию SQLite `argon_contains_ru(haystack, folded_needle)`
/// для фильтрации транзакций прямо на стороне SQLite с сохранением UTF-8 кириллицы (`ё` -> `е`) и без wildcard-уязвимостей LIKE.
pub fn register_search_functions(conn: &Connection) -> Result<(), CoreError> {
    use rusqlite::functions::FunctionFlags;
    conn.create_scalar_function(
        "argon_contains_ru",
        2,
        FunctionFlags::SQLITE_UTF8 | FunctionFlags::SQLITE_DETERMINISTIC,
        |ctx| {
            let haystack = ctx.get_raw(0).as_str_or_null()?.unwrap_or("");
            let folded_needle = ctx.get_raw(1).as_str_or_null()?.unwrap_or("");
            if folded_needle.is_empty() {
                return Ok(true);
            }
            Ok(fold_search_text_ru(haystack).contains(folded_needle))
        },
    )?;
    Ok(())
}

/// Поиск транзакций по получателю, категории или последним 4 цифрам карты с полной поддержкой кириллицы (UTF-8)
/// и фильтрацией на уровне SQLite с `LIMIT` (без загрузки всей таблицы в память).
pub fn search_transactions(
    conn: &Connection,
    query: &str,
    card_id: Option<&str>,
    limit: u32,
) -> Result<Vec<TransactionRecord>, CoreError> {
    let needle = fold_search_text_ru(query);
    if needle.is_empty() {
        return match card_id {
            Some(cid) => list_card_transactions(conn, cid, limit),
            None => list_recent_transactions(conn, limit),
        };
    }

    register_search_functions(conn)?;

    if let Some(cid) = card_id {
        let card_last4: Option<String> = conn
            .query_row(
                "SELECT card_last4 FROM cards WHERE id = ?1",
                params![cid],
                |r| r.get(0),
            )
            .ok();
        let mut stmt = conn.prepare(
            "SELECT id, card_last4, direction, amount_tiyin, currency, category, merchant_or_recipient, status, occurred_at
             FROM transactions
             WHERE (card_id = ?1 OR (card_id IS NULL AND ?2 IS NOT NULL AND card_last4 = ?2))
               AND (
                   argon_contains_ru(merchant_or_recipient, ?3)
                   OR argon_contains_ru(category, ?3)
                   OR argon_contains_ru(card_last4, ?3)
               )
             ORDER BY occurred_at DESC
             LIMIT ?4",
        )?;
        let rows = stmt.query_map(params![cid, card_last4, needle, limit], map_tx_row)?;
        rows.collect::<Result<Vec<_>, _>>().map_err(Into::into)
    } else {
        let mut stmt = conn.prepare(
            "SELECT id, card_last4, direction, amount_tiyin, currency, category, merchant_or_recipient, status, occurred_at
             FROM transactions
             WHERE argon_contains_ru(merchant_or_recipient, ?1)
                OR argon_contains_ru(category, ?1)
                OR argon_contains_ru(card_last4, ?1)
             ORDER BY occurred_at DESC
             LIMIT ?2",
        )?;
        let rows = stmt.query_map(params![needle, limit], map_tx_row)?;
        rows.collect::<Result<Vec<_>, _>>().map_err(Into::into)
    }
}
