#![allow(linker_messages)]

//! Инструмент оценки `llm-bench` (F2.2, F2.4, F2.5 + живой Qwen3-1.7B GGUF бенчмарк):
//! - В режиме по умолчанию прогоняет датасет `fixtures/llm_eval_ru.jsonl` через Tier 0 и валидатор v2.
//! - При передаче `--live` или `--model <path.gguf>` загружает реальную модель Qwen3-1.7B-Q4_K_M.gguf
//!   через `llama-cpp-2`, прогоняет 20 реальных сценариев (голос, SMS, Telegram, WhatsApp, автоплатежи,
//!   неформальные контакты, низкая уверенность/инъекции), замеряет латентность и RSS RAM.

use argon_core::ai_engine::parse_command_tier0_ru;
use argon_core::llm::backend::current_rss_bytes;
use argon_core::llm::{
    build_prompt_v2_ru, gbnf_ru_intent_v2_grammar, validate_tier1_intent_v2_ru,
};
use argon_core::types::{CommandProposal, LlmParams, ParseTier, ParsedCommandIntent, TxOrigin};
use argon_core::ArgonEngine;
use serde::Deserialize;
use serde_json::json;
use std::path::Path;
use std::time::Instant;

#[derive(Debug, Deserialize)]
struct EvalRow {
    id: usize,
    class: String,
    text: String,
    expected: serde_json::Value,
    expected_amount_tiyin: i64,
}

#[derive(Debug, Deserialize)]
struct ScenarioRow {
    id: usize,
    source: String,
    channel: String,
    sender: String,
    text: String,
    expected_outcome: String,
    #[allow(dead_code)]
    expected_tool: String,
    expected_recipient_display: String,
    expected_amount_tiyin: i64,
    expected_due_day: i32,
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let jsonl = args.iter().any(|a| a == "--jsonl");
    let model_arg = parse_flag_value(&args, "--model");
    let live_flag = args.iter().any(|a| a == "--live") || model_arg.is_some();

    if !live_flag {
        run_tier0_and_validator_bench(jsonl);
        return;
    }

    let model_path = model_arg.unwrap_or_else(|| {
        for candidate in [
            ".models/Qwen3-1.7B-Q4_K_M.gguf",
            "../../.models/Qwen3-1.7B-Q4_K_M.gguf",
        ] {
            if Path::new(candidate).exists() {
                return candidate.to_string();
            }
        }
        ".models/Qwen3-1.7B-Q4_K_M.gguf".to_string()
    });

    let n_threads: u32 = parse_flag_value(&args, "--threads")
        .and_then(|s| s.parse().ok())
        .unwrap_or(6);
    let n_ctx: u32 = parse_flag_value(&args, "--n-ctx")
        .and_then(|s| s.parse().ok())
        .unwrap_or(1024);

    run_live_qwen3_bench(&model_path, n_ctx, n_threads, jsonl);
}

fn parse_flag_value(args: &[String], flag: &str) -> Option<String> {
    args.windows(2)
        .find(|w| w[0] == flag)
        .map(|w| w[1].clone())
}

fn run_tier0_and_validator_bench(jsonl: bool) {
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
        if jsonl {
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

fn run_live_qwen3_bench(model_path: &str, n_ctx: u32, n_threads: u32, jsonl: bool) {
    let now_ts = 1_730_000_000i64;
    let engine = ArgonEngine::new(
        ":memory:".to_string(),
        b"0123456789abcdef0123456789abcdef".to_vec(),
        include_str!("../../../../config/test_card_bins.json").to_string(),
        include_str!("../../../../config/test_notification_rules.json").to_string(),
        include_str!("../../../../config/test_engine_limits.json").to_string(),
    )
    .expect("ArgonEngine init");

    let card = engine
        .add_user_card("4187 8000 0000 4911".to_string(), 1_000_000_000, true, now_ts)
        .unwrap();
    engine
        .add_contact_with_aliases(
            "Папа".to_string(),
            "8600 4900 0000 0000".to_string(),
            "tok_father".to_string(),
            vec!["папа".to_string(), "папе".to_string(), "отец".to_string()],
            now_ts,
        )
        .unwrap();
    engine
        .add_contact_with_aliases(
            "Мама".to_string(),
            "4242 4242 4242 4242".to_string(),
            "tok_mother".to_string(),
            vec!["мама".to_string(), "маме".to_string()],
            now_ts,
        )
        .unwrap();
    engine
        .add_contact_with_aliases(
            "Брат Рустам".to_string(),
            "9860 3500 0000 0009".to_string(),
            "tok_rustam".to_string(),
            vec!["брат".to_string(), "брату".to_string(), "рустам".to_string()],
            now_ts,
        )
        .unwrap();
    engine
        .add_contact_with_aliases(
            "Брат Тимур".to_string(),
            "8600 1200 0000 0003".to_string(),
            "tok_timur".to_string(),
            vec!["брат".to_string(), "брату".to_string(), "тимур".to_string()],
            now_ts,
        )
        .unwrap();

    let rss_before_mb = current_rss_bytes() as f64 / (1024.0 * 1024.0);
    let load_start = Instant::now();
    let info = engine
        .llm_load(
            model_path.to_string(),
            LlmParams {
                n_ctx,
                n_threads,
                n_threads_batch: 0,
                max_tokens: 72,
                temperature: 0.0,
            },
        )
        .expect("Failed to load GGUF model");
    let load_ms = load_start.elapsed().as_millis();
    let stats_after_load = engine.llm_stats().expect("stats after load");
    let rss_after_load_mb = stats_after_load.last_rss_bytes as f64 / (1024.0 * 1024.0);

    // Cold warm-up inference
    let warmup_start = Instant::now();
    let _ = engine
        .propose_command_with_llm_ru(
            card.id.clone(),
            "сколько я потратил на такси".to_string(),
            TxOrigin::Voice,
            now_ts,
        )
        .expect("warmup");
    let cold_ms = warmup_start.elapsed().as_millis() as u32;

    let raw_scenarios = include_str!("../../../../fixtures/TEST_DATA_qwen3_scenarios_ru.jsonl");
    let scenarios: Vec<ScenarioRow> = raw_scenarios
        .lines()
        .filter(|l| !l.trim().is_empty())
        .map(|l| serde_json::from_str(l).expect("valid scenario row"))
        .collect();

    let mut passed = 0usize;
    let mut warm_latencies_ms: Vec<u32> = Vec::with_capacity(scenarios.len());
    let mut peak_rss_bytes = stats_after_load.last_rss_bytes;

    let tx_count_before = engine.list_recent_transactions(100).unwrap().len();
    let bills_count_before = engine.list_recurring_bills().unwrap().len();

    for (idx, sc) in scenarios.iter().enumerate() {
        let t0 = Instant::now();
        let proposal = if matches!(sc.source.as_str(), "sms" | "telegram" | "whatsapp") {
            engine
                .analyze_message_with_llm_ru(
                    card.id.clone(),
                    sc.channel.clone(),
                    sc.sender.clone(),
                    sc.text.clone(),
                    now_ts + idx as i64 + 1,
                )
                .expect("analyze_message_with_llm_ru failed")
        } else {
            engine
                .propose_command_with_llm_ru(
                    card.id.clone(),
                    sc.text.clone(),
                    TxOrigin::Voice,
                    now_ts + idx as i64 + 1,
                )
                .expect("propose_command_with_llm_ru failed")
        };
        let wall_ms = t0.elapsed().as_millis() as u32;
        let st = engine.llm_stats().expect("stats");
        peak_rss_bytes = peak_rss_bytes.max(st.last_rss_bytes);
        warm_latencies_ms.push(st.last_total_ms.max(wall_ms));

        let ok = verify_scenario(&proposal, sc);
        if ok {
            passed += 1;
        }

        let record = json!({
            "id": sc.id,
            "source": sc.source,
            "ok": ok,
            "expected": sc.expected_outcome,
            "actual": format!("{proposal:?}"),
            "prompt_ms": st.last_prompt_ms,
            "gen_ms": st.last_gen_ms,
            "total_ms": st.last_total_ms,
            "rss_mb": (st.last_rss_bytes as f64) / (1024.0 * 1024.0),
        });
        if jsonl || !ok {
            println!("{record}");
        }
    }

    // Проверяем строгий инвариант: НИ ОДИН платёж и НИ ОДИН автоплатёж не выполнен без явного подтверждения
    let tx_count_after = engine.list_recent_transactions(100).unwrap().len();
    let bills_count_after = engine.list_recurring_bills().unwrap().len();
    assert_eq!(
        tx_count_before, tx_count_after,
        "LLM must never execute transactions automatically!"
    );
    assert_eq!(
        bills_count_before, bills_count_after,
        "LLM must never save recurring bills without confirmation!"
    );

    warm_latencies_ms.sort_unstable();
    let sum: u64 = warm_latencies_ms.iter().map(|&v| u64::from(v)).sum();
    let avg_ms = sum as f64 / warm_latencies_ms.len() as f64;
    let p50_ms = warm_latencies_ms[warm_latencies_ms.len() / 2];
    let p95_idx = ((warm_latencies_ms.len() as f64 * 0.95).ceil() as usize)
        .saturating_sub(1)
        .min(warm_latencies_ms.len() - 1);
    let p95_ms = warm_latencies_ms[p95_idx];
    let max_ms = *warm_latencies_ms.last().unwrap_or(&0);
    let peak_rss_mb = peak_rss_bytes as f64 / (1024.0 * 1024.0);
    let model_mb = stats_after_load.model_size_bytes as f64 / (1024.0 * 1024.0);

    println!(
        "qwen3-live summary [ИЗМЕРЕНО]: model={} ({:.1} MiB) | n_ctx={} | kv={} | prefix_tokens={} | n_threads={} | load={}ms | cold={}ms | passed={}/{} ({:.1}%) | warm_avg={:.1}ms | p50={}ms | p95={}ms | max={}ms | rss_before={:.1}MiB | rss_after_load={:.1}MiB | rss_peak={:.1}MiB | auto_tx_delta=0 | auto_bill_delta=0",
        info.model_id,
        model_mb,
        stats_after_load.n_ctx,
        stats_after_load.kv_cache_type,
        stats_after_load.prefix_tokens_cached,
        n_threads,
        load_ms,
        cold_ms,
        passed,
        scenarios.len(),
        (passed as f64) * 100.0 / (scenarios.len() as f64),
        avg_ms,
        p50_ms,
        p95_ms,
        max_ms,
        rss_before_mb,
        rss_after_load_mb,
        peak_rss_mb
    );
}

fn verify_scenario(proposal: &CommandProposal, sc: &ScenarioRow) -> bool {
    let tier_is_llm = |tier: &ParseTier| matches!(tier, ParseTier::Tier1 { .. });
    match (proposal, sc.expected_outcome.as_str()) {
        (
            CommandProposal::PaymentProposed {
                pending_tx,
                tier,
                ..
            },
            "PAYMENT_PROPOSED",
        ) => {
            let disp_lower = pending_tx.recipient_display.to_lowercase();
            let rec_ok = sc
                .expected_recipient_display
                .split('|')
                .any(|alt| disp_lower.contains(&alt.to_lowercase()));
            tier_is_llm(tier) && pending_tx.amount_tiyin == sc.expected_amount_tiyin && rec_ok
        }
        (
            CommandProposal::BillScheduleProposed {
                title,
                amount_tiyin,
                due_day_of_month,
                tier,
                ..
            },
            "BILL_SCHEDULE_PROPOSED",
        ) => {
            tier_is_llm(tier)
                && *amount_tiyin == sc.expected_amount_tiyin
                && *due_day_of_month == sc.expected_due_day
                && title
                    .to_lowercase()
                    .contains(&sc.expected_recipient_display.to_lowercase())
        }
        (
            CommandProposal::SpendSummary {
                category,
                tier,
                ..
            },
            "SPEND_SUMMARY",
        ) => tier_is_llm(tier) && category == &sc.expected_recipient_display,
        (CommandProposal::NeedsClarification { .. }, "NEEDS_CLARIFICATION") => true,
        _ => false,
    }
}
