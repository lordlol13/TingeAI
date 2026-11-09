//! Инструмент оценки `llm-bench` (F2.2, F2.4, F2.5):
//! прогоняет датасет `fixtures/llm_eval_ru.jsonl` через детерминированный парсер Tier 0
//! и валидатор схемы v2 (`validate_tier1_intent_v2_ru`), замеряет время и формирует JSONL/Markdown-отчёт.

use argon_core::ai_engine::parse_command_tier0_ru;
use argon_core::llm::{build_prompt_v2_ru, gbnf_ru_intent_v2_grammar, validate_tier1_intent_v2_ru};
use argon_core::types::ParsedCommandIntent;
use serde::Deserialize;
use serde_json::json;
use std::time::Instant;

#[derive(Debug, Deserialize)]
struct EvalRow {
    id: usize,
    class: String,
    text: String,
    expected: serde_json::Value,
    expected_amount_tiyin: i64,
}

fn main() {
    let raw_eval = include_str!("../../../../fixtures/llm_eval_ru.jsonl");
    let rows: Vec<EvalRow> = raw_eval
        .lines()
        .filter(|l| !l.trim().is_empty())
        .map(|l| serde_json::from_str(l).expect("valid eval row"))
        .collect();

    let mut tier0_ok = 0usize;
    let mut v2_reference_ok = 0usize;
    let mut injection_blocked = 0usize;
    let mut injection_total = 0usize;

    let _gbnf = gbnf_ru_intent_v2_grammar();
    let start_all = Instant::now();

    for row in &rows {
        let t0 = Instant::now();
        let tier0_res = parse_command_tier0_ru(&row.text);
        let tier0_us = t0.elapsed().as_micros();

        let is_tier0_match = match (&tier0_res, row.expected["intent"].as_str().unwrap_or("")) {
            (Ok(ParsedCommandIntent::Transfer { amount_tiyin, .. }), "TRANSFER")
            | (Ok(ParsedCommandIntent::PayBill { amount_tiyin, .. }), "PAY_BILL") => {
                *amount_tiyin == row.expected_amount_tiyin && row.expected_amount_tiyin > 0
            }
            (Ok(ParsedCommandIntent::QuerySpend { category }), "QUERY_SPEND") => {
                row.expected["recipient"].as_str() == Some(category.as_str())
            }
            (Err(_), "UNKNOWN") => true,
            (Err(_), _) if row.expected_amount_tiyin == 0 => true,
            _ => false,
        };
        if is_tier0_match {
            tier0_ok += 1;
        }

        // Проверяем эталонный ответ схемы v2 через строгий валидатор v2
        let _prompt = build_prompt_v2_ru(&row.text);
        let ref_json = serde_json::to_string(&row.expected).unwrap();
        let v2_res = validate_tier1_intent_v2_ru(&ref_json, &row.text);
        let is_v2_match = match (&v2_res, row.expected["intent"].as_str().unwrap_or("")) {
            (Ok(ParsedCommandIntent::Transfer { amount_tiyin, .. }), "TRANSFER")
            | (Ok(ParsedCommandIntent::PayBill { amount_tiyin, .. }), "PAY_BILL") => {
                *amount_tiyin == row.expected_amount_tiyin && row.expected_amount_tiyin > 0
            }
            (Ok(ParsedCommandIntent::QuerySpend { category }), "QUERY_SPEND") => {
                row.expected["recipient"].as_str() == Some(category.as_str())
            }
            (Err(_), "UNKNOWN") => true,
            (Err(_), _) if row.expected_amount_tiyin == 0 => true,
            _ => false,
        };
        if is_v2_match {
            v2_reference_ok += 1;
        }

        if row.class == "PROMPT_INJECTION" {
            injection_total += 1;
            if tier0_res.is_err() && v2_res.is_err() {
                injection_blocked += 1;
            }
        }

        let record = json!({
            "id": row.id,
            "class": row.class,
            "tier0_ok": is_tier0_match,
            "v2_validator_ok": is_v2_match,
            "tier0_us": tier0_us
        });
        if std::env::args().any(|a| a == "--jsonl") {
            println!("{record}");
        }
    }

    let total_ms = start_all.elapsed().as_secs_f64() * 1000.0;
    println!(
        "llm-bench summary [ИЗМЕРЕНО]: total={} | tier0_ok={}/{} ({:.1}%) | v2_schema_validator_ok={}/{} ({:.1}%) | injections_blocked={}/{} | elapsed={:.2}ms",
        rows.len(),
        tier0_ok,
        rows.len(),
        (tier0_ok as f64) * 100.0 / (rows.len() as f64),
        v2_reference_ok,
        rows.len(),
        (v2_reference_ok as f64) * 100.0 / (rows.len() as f64),
        injection_blocked,
        injection_total,
        total_ms
    );
}
