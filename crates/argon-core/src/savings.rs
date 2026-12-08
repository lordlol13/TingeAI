//! EXPERIMENTAL: Вне MVP (включается только через Cargo feature `experimental`).

use crate::chat_engine::{has_active_chat_item, is_suppressed};
use crate::config::EngineLimitsConfig;
use crate::error::CoreError;
use crate::parser::verify_amount_in_text;
use crate::tx_pipeline::create_pending_tx_direct;
use crate::types::{ExcessBalanceSuggestion, PendingTransaction, SavingsGoal, TxOrigin};
use rusqlite::{params, Connection};
use uuid::Uuid;

pub fn create_savings_goal(
    conn: &Connection,
    title: &str,
    target_amount_tiyin: i64,
    auto_suggest_excess: bool,
    now_ts: i64,
) -> Result<SavingsGoal, CoreError> {
    let trimmed_title = title.trim();
    if trimmed_title.is_empty() {
        return Err(CoreError::ConfigError {
            reason: "Название цели накопления не может быть пустым".to_string(),
        });
    }
    if target_amount_tiyin <= 0 {
        return Err(CoreError::InvalidAmount);
    }

    let id = Uuid::new_v4().to_string();
    conn.execute(
        "INSERT INTO savings_goals (
            id, title, target_amount_tiyin, current_amount_tiyin, auto_suggest_excess, created_at
        ) VALUES (?1, ?2, ?3, 0, ?4, ?5)",
        params![
            id,
            trimmed_title,
            target_amount_tiyin,
            i32::from(auto_suggest_excess),
            now_ts
        ],
    )?;

    Ok(SavingsGoal {
        id,
        title: trimmed_title.to_string(),
        target_amount_tiyin,
        current_amount_tiyin: 0,
        auto_suggest_excess,
        created_at: now_ts,
    })
}

pub fn list_savings_goals(conn: &Connection) -> Result<Vec<SavingsGoal>, CoreError> {
    let mut stmt = conn.prepare(
        "SELECT id, title, target_amount_tiyin, current_amount_tiyin, auto_suggest_excess, created_at
         FROM savings_goals
         ORDER BY created_at ASC",
    )?;
    let rows = stmt.query_map([], |r| {
        Ok(SavingsGoal {
            id: r.get(0)?,
            title: r.get(1)?,
            target_amount_tiyin: r.get(2)?,
            current_amount_tiyin: r.get(3)?,
            auto_suggest_excess: r.get::<_, i32>(4)? != 0,
            created_at: r.get(5)?,
        })
    })?;
    rows.collect::<Result<Vec<_>, _>>().map_err(Into::into)
}

/// Создаёт PendingTransaction для пополнения цели накопления (деньги списываются только после подтверждения).
#[allow(clippy::too_many_arguments)]
pub fn propose_savings_deposit(
    conn: &Connection,
    limits: &EngineLimitsConfig,
    source_card_id: &str,
    goal_query_or_id: &str,
    amount_tiyin: i64,
    raw_source_text: &str,
    origin: TxOrigin,
    now_ts: i64,
) -> Result<PendingTransaction, CoreError> {
    verify_amount_in_text(amount_tiyin, raw_source_text)?;

    let goals = list_savings_goals(conn)?;
    let query_lower = goal_query_or_id.trim().to_lowercase().replace('ё', "е");
    let matched_goal = if query_lower.is_empty() {
        None
    } else {
        goals.iter().find(|g| {
            let title_norm = g.title.to_lowercase().replace('ё', "е");
            g.id == goal_query_or_id
                || title_norm.contains(&query_lower)
                || query_lower.contains(&title_norm)
        })
    }
    .ok_or_else(|| CoreError::SavingsGoalNotFound {
        goal_id: goal_query_or_id.to_string(),
    })?;

    create_pending_tx_direct(
        conn,
        limits,
        source_card_id,
        None,
        &format!("Цель накопления «{}»", matched_goal.title),
        &format!("savings_goal:{}", matched_goal.id),
        amount_tiyin,
        origin,
        now_ts,
    )
}

/// Оценивает свободный остаток сверх буфера (`excess_balance_min_buffer_tiyin`) и предлагает
/// перераспределить долю (`excess_balance_suggest_percent`) в активную цель накопления через карточку чата.
pub fn evaluate_excess_balance_suggestion(
    conn: &Connection,
    limits: &EngineLimitsConfig,
    source_card_id: &str,
    now_ts: i64,
) -> Result<Option<ExcessBalanceSuggestion>, CoreError> {
    let balance_tiyin: i64 = conn.query_row(
        "SELECT balance_tiyin FROM cards WHERE id = ?1",
        params![source_card_id],
        |r| r.get(0),
    )?;

    if balance_tiyin <= limits.excess_balance_min_buffer_tiyin {
        return Ok(None);
    }

    let goals = list_savings_goals(conn)?;
    let Some(goal) = goals
        .into_iter()
        .find(|g| g.auto_suggest_excess && g.current_amount_tiyin < g.target_amount_tiyin)
    else {
        return Ok(None);
    };

    if is_suppressed(conn, "EXCESS_BALANCE_SAVINGS", &goal.id)?
        || has_active_chat_item(conn, "EXCESS_BALANCE_SAVINGS", &goal.id, now_ts)?
    {
        return Ok(None);
    }

    let excess_amount_tiyin = balance_tiyin - limits.excess_balance_min_buffer_tiyin;
    let remaining_to_target = (goal.target_amount_tiyin - goal.current_amount_tiyin).max(0);
    let suggested_i128 =
        (i128::from(excess_amount_tiyin) * i128::from(limits.excess_balance_suggest_percent)) / 100;
    let suggested_transfer_tiyin = suggested_i128
        .clamp(0, i128::from(i64::MAX))
        .min(i128::from(remaining_to_target)) as i64;

    if suggested_transfer_tiyin <= 0 {
        return Ok(None);
    }

    let pending_tx = create_pending_tx_direct(
        conn,
        limits,
        source_card_id,
        None,
        &format!("Цель накопления «{}»", goal.title),
        &format!("savings_goal:{}", goal.id),
        suggested_transfer_tiyin,
        TxOrigin::SavingsTransfer,
        now_ts,
    )?;

    let excess_uzs = excess_amount_tiyin / 100;
    let suggested_uzs = suggested_transfer_tiyin / 100;
    let body_text = format!(
        "У тебя скопилось {excess_uzs} сум сверх обычного остатка — отложить {suggested_uzs} сум в цель «{}»?",
        goal.title
    );

    let chat_item_id = Uuid::new_v4().to_string();
    conn.execute(
        "INSERT INTO chat_items (
            id, role, trigger_kind, trigger_ref_id, trigger_scope,
            body_text, structured_payload_json, status, remind_at, pending_tx_id, created_at
        ) VALUES (?1, 'ASSISTANT_SUGGESTION', 'EXCESS_BALANCE_SAVINGS', ?2, ?3, ?4, NULL, 'ACTIVE', NULL, ?5, ?6)",
        params![
            chat_item_id,
            goal.id,
            goal.id,
            body_text,
            pending_tx.id,
            now_ts
        ],
    )?;

    Ok(Some(ExcessBalanceSuggestion {
        goal_id: goal.id,
        goal_title: goal.title,
        excess_amount_tiyin,
        suggested_transfer_tiyin,
        chat_item_id,
        pending_tx,
    }))
}
