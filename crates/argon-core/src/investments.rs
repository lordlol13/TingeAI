//! EXPERIMENTAL: Вне MVP (включается только через Cargo feature `experimental`).

use crate::config::{EngineLimitsConfig, InvestmentProductsConfig};
use crate::error::CoreError;
use crate::parser::verify_amount_in_text;
use crate::tx_pipeline::create_pending_tx_direct;
use crate::types::{
    InvestmentPosition, InvestmentProduct, PendingTransaction, PortfolioSummary, TxOrigin,
};
use rusqlite::Connection;

pub fn list_investment_products(cfg: &InvestmentProductsConfig) -> Vec<InvestmentProduct> {
    cfg.products.clone()
}

pub fn resolve_investment_product<'a>(
    cfg: &'a InvestmentProductsConfig,
    query_or_id: &str,
) -> Result<&'a InvestmentProduct, CoreError> {
    let q = query_or_id.trim().to_lowercase().replace('ё', "е");
    if let Some(exact) = cfg.products.iter().find(|p| p.id.eq_ignore_ascii_case(&q)) {
        return Ok(exact);
    }

    for prod in &cfg.products {
        let title_lower = prod.title_ru.to_lowercase().replace('ё', "е");
        if title_lower.contains(&q)
            || (q.contains("сейф") && prod.id.contains("flex"))
            || (q.contains("срочн") && prod.id.contains("term"))
            || (q.contains("облигац") && prod.id.contains("bonds"))
        {
            return Ok(prod);
        }
    }

    Err(CoreError::InvestmentValidationError {
        reason: format!("Продукт «{query_or_id}» не найден в каталоге TEST_DATA"),
    })
}

/// Создаёт PendingTransaction для инвестиционного взноса / пополнения вклада (требует подтверждения биометрией/кнопкой).
#[allow(clippy::too_many_arguments)]
pub fn propose_investment_deposit(
    conn: &Connection,
    limits: &EngineLimitsConfig,
    inv_cfg: &InvestmentProductsConfig,
    source_card_id: &str,
    product_query_or_id: &str,
    amount_tiyin: i64,
    raw_source_text: &str,
    now_ts: i64,
) -> Result<PendingTransaction, CoreError> {
    verify_amount_in_text(amount_tiyin, raw_source_text)?;

    let product = resolve_investment_product(inv_cfg, product_query_or_id)?;
    if amount_tiyin < product.min_amount_tiyin || amount_tiyin > product.max_amount_tiyin {
        return Err(CoreError::InvestmentValidationError {
            reason: format!(
                "Сумма {} тийинов вне допустимого диапазона [{} .. {}] для «{}»",
                amount_tiyin, product.min_amount_tiyin, product.max_amount_tiyin, product.title_ru
            ),
        });
    }

    let recipient_token = format!(
        "investment_product:{}:{}",
        product.id, product.annual_yield_bps_test
    );

    create_pending_tx_direct(
        conn,
        limits,
        source_card_id,
        None,
        &product.title_ru,
        &recipient_token,
        amount_tiyin,
        TxOrigin::InvestmentDeposit,
        now_ts,
    )
}

pub fn get_portfolio_summary(conn: &Connection) -> Result<PortfolioSummary, CoreError> {
    let mut stmt = conn.prepare(
        "SELECT id, product_id, title_ru, principal_tiyin, annual_yield_bps_test, status, opened_at
         FROM investment_positions
         WHERE status = 'ACTIVE'
         ORDER BY opened_at DESC",
    )?;
    let positions: Vec<InvestmentPosition> = stmt
        .query_map([], |r| {
            Ok(InvestmentPosition {
                id: r.get(0)?,
                product_id: r.get(1)?,
                title_ru: r.get(2)?,
                principal_tiyin: r.get(3)?,
                annual_yield_bps_test: r.get(4)?,
                status: r.get(5)?,
                opened_at: r.get(6)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;

    let total_principal_tiyin: i64 = positions
        .iter()
        .fold(0i64, |acc, p| acc.saturating_add(p.principal_tiyin));
    let estimated_annual_income_tiyin: i64 = positions.iter().fold(0i64, |acc, p| {
        let income_i128 =
            (i128::from(p.principal_tiyin) * i128::from(p.annual_yield_bps_test)) / 10_000;
        let clamped = income_i128.clamp(i128::from(i64::MIN), i128::from(i64::MAX)) as i64;
        acc.saturating_add(clamped)
    });

    Ok(PortfolioSummary {
        total_principal_tiyin,
        estimated_annual_income_tiyin,
        positions,
    })
}
