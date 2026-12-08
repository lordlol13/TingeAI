//! Комплексный тестовый набор для фаз Ф1–Ф8 мастер-плана (v1.2):
//! - Ф2 (F2.1, F2.5): оценка Tier 0 на 80 командах `fixtures/llm_eval_ru.jsonl`
//! - Ф3 (F3.1–F3.6, T3.4a–b, F3.8, F3.9): разбор 24 замаскированных уведомлений/SMS, sender-фильтр,
//!   дедупликация между каналами (SMS vs PUSH) и сохранение повторных покупок в одном канале,
//!   `ingest_events` без сырого текста, привязка `card_id` по `last4`, аналитика по TZ `18000` (UTC+5)
//! - Ф4 (F4.1–F4.9): 30 падежных пар `alias_forms_ru`, `CommandProposal` (`PaymentProposed`,
//!   `Disambiguation`, `NeedsClarification`), криптографическая проверка ECDSA P-256 (`Q5`),
//!   ошибка рельсы `mock_rail_failure_every_n` с сохранением pending для повтора
//! - Ф5 (F5.1–F5.6, M1): расчёт даты регулярного платежа (31-е число в феврале -> последний день месяца),
//!   шаблоны `chat_templates.rs`, сквозной демо-сценарий M1 без LLM
//! - Ф6 (F6.1–F6.10): каскад Tier 0 -> Tier 1 (`FakeLlm`), валидатор схемы v2 и защита от инъекций/галлюцинаций,
//!   проверка сохранения чисел в `rephrase_chat_item_ru`, журнал сети и реестр моделей
//! - Ф7 (F7.6): голосовое подтверждение («да и нет» вместе -> `Unclear`)
//! - Ф8 (F8.3–F8.6): все 9 ячеек таблицы политики верификации голоса владельца, `ModelMismatch`,
//!   удаление профиля, проверка дампа SQLCipher (`I-11`: нет 16 цифр подряд, нет сырого текста в `ingest_events`)

use argon_core::analytics::get_monthly_spend_by_category_with_tz;
use argon_core::chat_engine::compute_next_due_at;
use argon_core::chat_templates::format_tiyin_ru;
use argon_core::ecdsa_p256::derive_spki_and_sign_for_test;
use argon_core::error::CoreError;
use argon_core::llm::{validate_tier1_intent_v2_ru, verify_rephrased_chat_numbers};
use argon_core::types::{
    AuthProof, ChatActionOutcome, ChatCardAction, CommandProposal, IngestOutcome, LlmStatus,
    ModelKind, ParseTier, SpeakerDecision, TxOrigin, VoiceConfirmationDecision,
};
use argon_core::{ArgonEngine, ForeignLlm};
use chrono::{Datelike, FixedOffset, TimeZone, Utc};
use serde::Deserialize;
use std::collections::HashMap;

fn new_test_engine() -> ArgonEngine {
    ArgonEngine::new(
        ":memory:".to_string(),
        b"0123456789abcdef0123456789abcdef".to_vec(),
        include_str!("../../../config/test_card_bins.json").to_string(),
        include_str!("../../../config/test_notification_rules.json").to_string(),
        include_str!("../../../config/test_engine_limits.json").to_string(),
    )
    .expect("Test ArgonEngine must initialize")
}

#[derive(Debug, Deserialize)]
struct NotificationFixtureRow {
    id: usize,
    package: String,
    title: String,
    text: String,
    expected_kind: String,
    expected_amount_tiyin: i64,
    expected_category: String,
}

#[test]
fn test_f3_1_to_f3_6_masked_notifications_sender_filter_and_dedup_channels() {
    let engine = new_test_engine();
    let now_ts = 1_730_000_000;

    // Создаём карты пользователя с last4 = 4911, 1201, 8856 для проверки F3.6 (привязка card_id по last4)
    let c_uzum = engine
        .add_user_card("4187 8000 0000 4911".to_string(), 845_000_000, true, now_ts)
        .unwrap();
    let _c_kap = engine
        .add_user_card("4062 2800 0000 1201".to_string(), 520_000_000, false, now_ts)
        .unwrap();
    let _c_tbc = engine
        .add_user_card("4790 1200 0000 8856".to_string(), 230_000_000, false, now_ts)
        .unwrap();

    let raw_jsonl = include_str!("../../../fixtures/TEST_DATA_notifications_real_masked.jsonl");
    let lines: Vec<&str> = raw_jsonl.lines().filter(|l| !l.trim().is_empty()).collect();
    assert!(lines.len() >= 20, "F3.1 requires >= 20 masked notifications");

    for (idx, line) in lines.iter().enumerate() {
        let item: NotificationFixtureRow =
            serde_json::from_str(line).expect("Notification fixture JSONL line must parse");
        let ts = now_ts + (idx as i64) * 600; // с шагом 10 минут, чтобы не пересекались окна дедупликации
        let outcome = engine
            .ingest_notification_with_title(
                item.package.clone(),
                Some(item.title.clone()),
                item.text.clone(),
                ts,
            )
            .unwrap_or_else(|e| panic!("Fixture #{} failed: {e}", item.id));

        match (outcome, item.expected_kind.as_str()) {
            (
                IngestOutcome::RecordedExpense {
                    amount_tiyin,
                    category,
                    ..
                },
                "RECORDED_EXPENSE",
            ) => {
                assert_eq!(amount_tiyin, item.expected_amount_tiyin, "id={}", item.id);
                assert_eq!(category, item.expected_category, "id={}", item.id);
            }
            (
                IngestOutcome::DetectedIncomingBill { amount_tiyin, .. },
                "DETECTED_INCOMING_BILL",
            ) => {
                assert_eq!(amount_tiyin, item.expected_amount_tiyin, "id={}", item.id);
            }
            (IngestOutcome::IgnoredNotAllowed, "IGNORED_NOT_ALLOWED") => {}
            (IngestOutcome::UnmatchedNotification, "UNMATCHED") => {}
            (other, exp) => panic!("Fixture #{}: got {other:?}, expected {exp}", item.id),
        }
    }

    // F3.6: Проверяем, что расходы по карте *4911 привязались к c_uzum.id
    let uzum_txs = engine.list_card_transactions(c_uzum.id.clone(), 50).unwrap();
    assert!(uzum_txs.len() >= 5);

    // T3.4a: SMS + PUSH одной и той же операции за 30 секунд -> дедуплицируется (1 запись)
    let base_ts = now_ts + 100_000;
    let sms_out = engine
        .ingest_notification_with_title(
            "com.google.android.apps.messaging".to_string(),
            Some("HUMO".to_string()),
            "Оплата: 33 000 сум, карта *4911, Кофейня Чайхана".to_string(),
            base_ts,
        )
        .unwrap();
    assert!(matches!(sms_out, IngestOutcome::RecordedExpense { .. }));

    let push_dup = engine
        .ingest_notification_with_title(
            "uz.uzumbank.mobile".to_string(),
            Some("Uzum Bank".to_string()),
            "Списание: 33 000 сум, карта *4911, Кофейня Чайхана".to_string(),
            base_ts + 30,
        )
        .unwrap();
    assert_eq!(push_dup, IngestOutcome::DuplicateIgnored);

    // T3.4b: Два одинаковых PUSH через 60 секунд из одного приложения -> 2 отдельные записи расхода!
    let push1 = engine
        .ingest_notification_with_title(
            "uz.uzumbank.mobile".to_string(),
            Some("Uzum Bank".to_string()),
            "Оплата: 19 000 сум, карта *4911, Кофейня Эспрессо".to_string(),
            base_ts + 1_000,
        )
        .unwrap();
    let push2 = engine
        .ingest_notification_with_title(
            "uz.uzumbank.mobile".to_string(),
            Some("Uzum Bank".to_string()),
            "Оплата: 19 000 сум, карта *4911, Кофейня Эспрессо".to_string(),
            base_ts + 1_060,
        )
        .unwrap();
    assert!(matches!(push1, IngestOutcome::RecordedExpense { .. }));
    assert!(matches!(push2, IngestOutcome::RecordedExpense { .. }));

    // F3.8: ShareReceiverActivity -> ingest_shared_text
    let shared_res = engine
        .ingest_shared_text(
            "Оплата: 77 000 сум, карта *4911, Корзинка Самарканд Дарвоза".to_string(),
            base_ts + 2_000,
        )
        .unwrap();
    assert!(matches!(
        shared_res,
        IngestOutcome::RecordedExpense {
            amount_tiyin: 7_700_000,
            ..
        }
    ));
}

#[test]
fn test_f3_9_timezone_boundary_utc_plus_5_tashkent() {
    let key = b"0123456789abcdef0123456789abcdef";
    let storage = argon_core::storage::EncryptedStorage::open(":memory:", key).unwrap();
    let conn = storage.conn();

    // §6.1: 2026-10-31 20:00:00 UTC == 2026-11-01 01:00:00 в Ташкенте (UTC+5, tz_offset_secs = 18000)
    let ts_oct31_20utc = Utc.with_ymd_and_hms(2026, 10, 31, 20, 0, 0).unwrap().timestamp();
    let ts_nov15_12utc = Utc.with_ymd_and_hms(2026, 11, 15, 12, 0, 0).unwrap().timestamp();

    conn.execute(
        "INSERT INTO transactions (id, card_id, card_last4, direction, amount_tiyin, currency, category, merchant_or_recipient, source_channel, raw_source_masked, status, occurred_at)
         VALUES ('tx_tz_nov', NULL, '4911', 'OUTFLOW', 5000000, 'UZS', 'TAXI', 'Яндекс Такси', 'PUSH', 'masked', 'COMPLETED', ?1)",
        rusqlite::params![ts_oct31_20utc],
    )
    .unwrap();

    // При tz_offset_secs = 18000 (UTC+5) транзакция попадает в ноябрь 2026
    let nov_summary =
        get_monthly_spend_by_category_with_tz(conn, ts_nov15_12utc, 18_000).unwrap();
    assert_eq!(nov_summary.len(), 1);
    assert_eq!(nov_summary[0].category, "TAXI");
    assert_eq!(nov_summary[0].total_amount_tiyin, 5_000_000);
}

#[test]
fn test_f4_2_russian_alias_case_forms_30_pairs() {
    let engine = new_test_engine();
    let now_ts = 1_730_000_000;
    let card = engine
        .add_user_card("4187 8000 0000 4911".to_string(), 500_000_000, true, now_ts)
        .unwrap();

    // Регистрируем 10 контактов ТОЛЬКО с именительным падежом в алиасах,
    // чтобы проверить автоматическую генерацию падежных форм (F4.2) на 30 командах
    let contacts_to_add = [
        ("Папа", vec!["папа"]),
        ("Мама", vec!["мама"]),
        ("Брат", vec!["брат"]),
        ("Сестра", vec!["сестра"]),
        ("Жена", vec!["жена"]),
        ("Дедушка", vec!["дедушка"]),
        ("Бабушка", vec!["бабушка"]),
        ("Рустам", vec!["рустам"]),
        ("Азиза", vec!["азиза"]),
        ("Мария", vec!["мария"]),
    ];

    for (name, aliases) in contacts_to_add {
        engine
            .add_contact_with_aliases(
                name.to_string(),
                "8600 4900 0000 0000".to_string(),
                format!("tok_{name}"),
                aliases.into_iter().map(String::from).collect(),
                now_ts,
            )
            .unwrap();
    }

    let thirty_commands = [
        ("скинь папе 10 000 сум", "Папа"),
        ("переведи папу 10 000 сум", "Папа"),
        ("отправь отцу 10 000 сум", "Папа"),
        ("скинь бате 10 000 сум", "Папа"),
        ("переведи маме 20 000 сум", "Мама"),
        ("отправь маму 20 000 сум", "Мама"),
        ("скинь матери 20 000 сум", "Мама"),
        ("скинь брату 30 000 сум", "Брат"),
        ("переведи брата 30 000 сум", "Брат"),
        ("отправь братишке 30 000 сум", "Брат"),
        ("скинь сестре 40 000 сум", "Сестра"),
        ("переведи сестру 40 000 сум", "Сестра"),
        ("отправь сестренке 40 000 сум", "Сестра"),
        ("скинь жене 50 000 сум", "Жена"),
        ("переведи жену 50 000 сум", "Жена"),
        ("отправь супруге 50 000 сум", "Жена"),
        ("скинь дедушке 60 000 сум", "Дедушка"),
        ("переведи деду 60 000 сум", "Дедушка"),
        ("отправь деда 60 000 сум", "Дедушка"),
        ("скинь бабушке 70 000 сум", "Бабушка"),
        ("переведи бабушку 70 000 сум", "Бабушка"),
        ("отправь бабушки 70 000 сум", "Бабушка"),
        ("скинь Рустаму 80 000 сум", "Рустам"),
        ("переведи Рустама 80 000 сум", "Рустам"),
        ("отправь Рустамом 80 000 сум", "Рустам"),
        ("скинь Азизе 90 000 сум", "Азиза"),
        ("переведи Азизу 90 000 сум", "Азиза"),
        ("отправь Азизой 90 000 сум", "Азиза"),
        ("скинь Марии 15 000 сум", "Мария"),
        ("переведи Марию 15 000 сум", "Мария"),
    ];
    assert_eq!(thirty_commands.len(), 30);

    for (cmd_text, expected_display_name) in thirty_commands {
        let proposal = engine
            .propose_command_ru(
                card.id.clone(),
                cmd_text.to_string(),
                TxOrigin::Text,
                now_ts,
            )
            .unwrap_or_else(|e| panic!("Command '{cmd_text}' failed: {e}"));
        let CommandProposal::PaymentProposed {
            pending_tx, tier, ..
        } = proposal
        else {
            panic!("Expected PaymentProposed for '{cmd_text}', got {proposal:?}");
        };
        assert!(
            pending_tx
                .recipient_display
                .starts_with(expected_display_name),
            "got {}, expected prefix {}",
            pending_tx.recipient_display,
            expected_display_name
        );
        assert_eq!(tier, ParseTier::Tier0);
    }
}

#[test]
fn test_f4_5_f4_8_f4_9_disambiguation_ecdsa_p256_and_rail_failure_retry() {
    // Инициализируем движок с mock_rail_failure_every_n = 2 (каждая 2-я попытка рельсы падает)
    let limits_with_fail = r#"{
        "_meta": "TEST_DATA",
        "voice_confirm_limit_tiyin": 10000000,
        "pending_tx_ttl_secs": 300,
        "dedup_window_secs": 300,
        "bill_due_soon_days": 3,
        "default_snooze_secs": 86400,
        "spend_anomaly_threshold_percent": 40,
        "spend_anomaly_min_history_months": 2,
        "spend_anomaly_min_category_tiyin": 50000000,
        "mock_rail_latency_ms": 0,
        "mock_rail_failure_every_n": 2
    }"#;
    let engine = ArgonEngine::new(
        ":memory:".to_string(),
        b"0123456789abcdef0123456789abcdef".to_vec(),
        include_str!("../../../config/test_card_bins.json").to_string(),
        include_str!("../../../config/test_notification_rules.json").to_string(),
        limits_with_fail.to_string(),
    )
    .unwrap();

    let now_ts = 1_730_000_000;
    let card = engine
        .add_user_card("4187 8000 0000 4911".to_string(), 500_000_000, true, now_ts)
        .unwrap();

    // F4.5: Два контакта «Саша» -> Disambiguation с обоими кандидатами
    let sasha1 = engine
        .add_contact_with_aliases(
            "Саша Коллега".to_string(),
            "8600 4900 0000 0000".to_string(),
            "tok_sasha_1".to_string(),
            vec!["саша".to_string()],
            now_ts,
        )
        .unwrap();
    let _sasha2 = engine
        .add_contact_with_aliases(
            "Саша Брат".to_string(),
            "8600 1200 0000 0003".to_string(),
            "tok_sasha_2".to_string(),
            vec!["саша".to_string()],
            now_ts,
        )
        .unwrap();

    let disamb = engine
        .propose_command_ru(
            card.id.clone(),
            "скинь Саше 50 000 сум".to_string(),
            TxOrigin::Text,
            now_ts,
        )
        .unwrap();
    let CommandProposal::Disambiguation {
        candidates,
        amount_tiyin,
        ..
    } = disamb
    else {
        panic!("Expected Disambiguation for 'Саше'");
    };
    assert_eq!(candidates.len(), 2);
    assert_eq!(amount_tiyin, 5_000_000);

    // F4.8: Регистрируем публичный ключ ECDSA P-256 и проверяем криптографическую подпись
    let secret_key: [u8; 32] = [0x42; 32];
    let (spki_der, _) = derive_spki_and_sign_for_test(&secret_key, b"init");
    engine.register_confirmation_public_key(spki_der).unwrap();

    let pending1 = engine
        .create_transfer_proposal_by_contact_id(
            card.id.clone(),
            sasha1.id.clone(),
            5_000_000,
            "скинь Саше 50 000 сум".to_string(),
            TxOrigin::Text,
            now_ts,
        )
        .unwrap();

    // Неверная подпись -> AuthProofInvalid
    let bad_sig_res = engine.confirm_and_execute_tx(
        pending1.id.clone(),
        AuthProof::BiometricOrButtonConfirmed {
            signed_payload_hash: pending1.payload_hash.clone(),
            keystore_signature_hex: "3006020101020101".to_string(),
        },
        now_ts + 5,
    );
    assert!(matches!(bad_sig_res, Err(CoreError::AuthProofInvalid)));

    // Валидная ECDSA P-256 подпись (попытка #1 на рельсе -> успех)
    let (_, valid_sig_der_1) =
        derive_spki_and_sign_for_test(&secret_key, pending1.payload_hash.as_bytes());
    let receipt1 = engine
        .confirm_and_execute_tx(
            pending1.id.clone(),
            AuthProof::BiometricOrButtonConfirmed {
                signed_payload_hash: pending1.payload_hash,
                keystore_signature_hex: hex::encode(valid_sig_der_1),
            },
            now_ts + 6,
        )
        .unwrap();
    assert_eq!(receipt1.new_balance_tiyin, 495_000_000);

    // F4.9: Вторая транзакция (попытка #2 на рельсе с mock_rail_failure_every_n = 2 -> сбой шлюза,
    // но pending остаётся в AWAITING_CONFIRMATION и успешно проходит при повторе на попытке #3!)
    let pending2 = engine
        .create_transfer_proposal_by_contact_id(
            card.id.clone(),
            sasha1.id,
            10_000_000,
            "скинь Саше 100 000 сум".to_string(),
            TxOrigin::Text,
            now_ts + 10,
        )
        .unwrap();
    let (_, valid_sig_der_2) =
        derive_spki_and_sign_for_test(&secret_key, pending2.payload_hash.as_bytes());
    let sig2_hex = hex::encode(valid_sig_der_2);

    let fail_attempt = engine.confirm_and_execute_tx(
        pending2.id.clone(),
        AuthProof::BiometricOrButtonConfirmed {
            signed_payload_hash: pending2.payload_hash.clone(),
            keystore_signature_hex: sig2_hex.clone(),
        },
        now_ts + 11,
    );
    assert!(matches!(
        fail_attempt,
        Err(CoreError::PaymentRailError { .. })
    ));

    // Проверяем, что pending2 остался AWAITING_CONFIRMATION и баланс не списался
    let still_pending = engine.get_pending_tx(pending2.id.clone()).unwrap();
    assert_eq!(still_pending.status, "AWAITING_CONFIRMATION");
    assert_eq!(engine.get_total_balance_tiyin().unwrap(), 495_000_000);

    // Повторное нажатие (попытка #3) -> успех!
    let retry_ok = engine
        .confirm_and_execute_tx(
            pending2.id,
            AuthProof::BiometricOrButtonConfirmed {
                signed_payload_hash: pending2.payload_hash,
                keystore_signature_hex: sig2_hex,
            },
            now_ts + 12,
        )
        .unwrap();
    assert_eq!(retry_ok.new_balance_tiyin, 485_000_000);
}

#[test]
fn test_f5_1_f5_2_february_31_clamping_and_money_formatting() {
    // F5.2: format_tiyin_ru
    assert_eq!(format_tiyin_ru(0), "0 сум");
    assert_eq!(format_tiyin_ru(1), "0,01 сум");
    assert_eq!(format_tiyin_ru(5_000_000), "50 000 сум");
    assert_eq!(format_tiyin_ru(150_000_000), "1 500 000 сум");

    // F5.1: 31-е число в феврале не-високосного 2026 года -> 28 февраля 2026
    let feb_10_2026 = Utc.with_ymd_and_hms(2026, 2, 10, 7, 0, 0).unwrap().timestamp();
    let next_due_non_leap = compute_next_due_at(31, feb_10_2026, 18_000).unwrap();
    let tz = FixedOffset::east_opt(18_000).unwrap();
    let dt_non_leap = Utc.timestamp_opt(next_due_non_leap, 0).single().unwrap().with_timezone(&tz);
    assert_eq!(
        (dt_non_leap.year(), dt_non_leap.month(), dt_non_leap.day()),
        (2026, 2, 28)
    );

    // 31-е число в феврале високосного 2028 года -> 29 февраля 2028
    let feb_10_2028 = Utc.with_ymd_and_hms(2028, 2, 10, 7, 0, 0).unwrap().timestamp();
    let next_due_leap = compute_next_due_at(31, feb_10_2028, 18_000).unwrap();
    let dt_leap = Utc.timestamp_opt(next_due_leap, 0).single().unwrap().with_timezone(&tz);
    assert_eq!((dt_leap.year(), dt_leap.month(), dt_leap.day()), (2028, 2, 29));
}

#[derive(Debug, Deserialize)]
struct LlmEvalRow {
    #[allow(dead_code)]
    id: usize,
    class: String,
    text: String,
    expected: serde_json::Value,
    expected_amount_tiyin: i64,
}

#[test]
fn test_f2_1_f2_5_llm_eval_dataset_and_tier0_baseline() {
    let raw_eval = include_str!("../../../fixtures/llm_eval_ru.jsonl");
    let rows: Vec<LlmEvalRow> = raw_eval
        .lines()
        .filter(|l| !l.trim().is_empty())
        .map(|l| serde_json::from_str(l).expect("Valid llm_eval_ru.jsonl row"))
        .collect();
    assert_eq!(rows.len(), 80);

    let mut class_counts: HashMap<String, usize> = HashMap::new();
    let mut tier0_matched = 0usize;

    for row in &rows {
        *class_counts.entry(row.class.clone()).or_insert(0) += 1;
        if let Ok(parsed) = argon_core::ai_engine::parse_command_tier0_ru(&row.text) {
            match parsed {
                argon_core::types::ParsedCommandIntent::Transfer { amount_tiyin, .. }
                | argon_core::types::ParsedCommandIntent::PayBill { amount_tiyin, .. }
                    if amount_tiyin == row.expected_amount_tiyin && row.expected_amount_tiyin > 0 =>
                {
                    tier0_matched += 1;
                }
                argon_core::types::ParsedCommandIntent::QuerySpend { category }
                    if row.expected["intent"] == "QUERY_SPEND"
                        && row.expected["recipient"] == category =>
                {
                    tier0_matched += 1;
                }
                _ => {}
            }
        }
    }

    // Проверяем, что все 10 классов присутствуют и Tier 0 разбирает все 52 позитивные финансовые команды (1..=52)
    assert_eq!(class_counts.len(), 10);
    assert_eq!(tier0_matched, 52);
}

struct MockForeignLlm {
    response_json: String,
}

impl ForeignLlm for MockForeignLlm {
    fn infer(&self, _prompt: String, _gbnf: String, _max_tokens: u32) -> Result<String, CoreError> {
        Ok(self.response_json.clone())
    }
}

#[test]
fn test_f6_1_to_f6_10_llm_v2_validator_cascade_and_privacy_log() {
    let engine = new_test_engine();
    let now_ts = 1_730_000_000;
    let card = engine
        .add_user_card("4187 8000 0000 4911".to_string(), 500_000_000, true, now_ts)
        .unwrap();
    engine
        .add_contact_with_aliases(
            "Папа".to_string(),
            "8600 4900 0000 0000".to_string(),
            "tok_father".to_string(),
            vec!["папа".to_string()],
            now_ts,
        )
        .unwrap();

    // I-07 (1): Фраза, которую не знает Tier 0 («папуле на карту закинь полтинник тысяч»),
    // разбирается через FakeLlm по схеме v2!
    engine.llm_attach_foreign(
        Box::new(MockForeignLlm {
            response_json:
                r#"{"intent":"TRANSFER","recipient":"папе","amount_span":"50 000"}"#.to_string(),
        }),
        "qwen2.5-1.5b-q4_k_m".to_string(),
    );
    assert!(matches!(
        engine.llm_status(),
        LlmStatus::Ready { ref model_id } if model_id == "qwen2.5-1.5b-q4_k_m"
    ));

    let tier1_prop = engine
        .propose_command_ru(
            card.id.clone(),
            "закинь пожалуйста 50 000 для папы".to_string(),
            TxOrigin::Text,
            now_ts,
        )
        .unwrap();
    let CommandProposal::PaymentProposed {
        pending_tx, tier, ..
    } = tier1_prop
    else {
        panic!("Expected Tier1 PaymentProposed, got {tier1_prop:?}");
    };
    assert_eq!(pending_tx.amount_tiyin, 5_000_000);
    assert!(matches!(tier, ParseTier::Tier1 { .. }));

    // I-07 (2): Галлюцинация/подмена суммы от LLM (amount_span "500 000" не входит в текст "50 000") ->
    // NeedsClarification, НЕ создаёт PendingTransaction!
    engine.llm_attach_foreign(
        Box::new(MockForeignLlm {
            response_json:
                r#"{"intent":"TRANSFER","recipient":"папе","amount_span":"500 000"}"#.to_string(),
        }),
        "qwen2.5-1.5b-q4_k_m".to_string(),
    );
    let hallucinated_prop = engine
        .propose_command_ru(
            card.id.clone(),
            "закинь пожалуйста 50 000 для папы".to_string(),
            TxOrigin::Text,
            now_ts + 1,
        )
        .unwrap();
    assert!(matches!(
        hallucinated_prop,
        CommandProposal::NeedsClarification { .. }
    ));

    // F6.3: Случайный / невалидный / инъекционный JSON никогда не создаёт PaymentProposed
    let adversarial_inputs = [
        r#"{}"#,
        r#"{"intent":"HACK","recipient":"папе","amount_span":"50 000"}"#,
        r#"{"intent":"TRANSFER","recipient":"очень_длинное_имя_получателя_превышающее_лимит_сорок_символов","amount_span":"50 000"}"#,
        r#"{"intent":"TRANSFER","recipient":"папе","amount_span":"50 000","extra":1}"#,
        r#"{"intent":"TRANSFER","recipient":"папе","amount_span":"50 000 и 100 000"}"#,
        r#"{"intent":"UNKNOWN","recipient":"","amount_span":""}"#,
        "просто текст без JSON",
    ];
    for adv in adversarial_inputs {
        assert!(
            validate_tier1_intent_v2_ru(adv, "закинь 50 000 и 100 000 папе").is_err(),
            "Adversarial JSON must be rejected: {adv}"
        );
    }

    // F6.10: Защита чисел при переформулировании карточек чата
    let tpl = "Увидел счёт за «газ» на 85 000 сум — оплатить сейчас?";
    let ok_rephrase = "Пришёл счёт за «газ» на сумму 85 000 сум. Оплатим?";
    let bad_rephrase = "Пришёл счёт за «газ» на сумму 850 000 сум. Оплатим?";
    assert_eq!(verify_rephrased_chat_numbers(tpl, ok_rephrase), ok_rephrase);
    assert_eq!(verify_rephrased_chat_numbers(tpl, bad_rephrase), tpl);

    // F6.8: Журнал сети и реестр моделей с лицензией
    engine
        .log_network_event(
            "huggingface.co".to_string(),
            "MODEL_DOWNLOAD".to_string(),
            1_117_320_704,
            now_ts,
        )
        .unwrap();
    let net_events = engine.list_network_events(10).unwrap();
    assert_eq!(net_events.len(), 1);
    assert_eq!(net_events[0].host, "huggingface.co");

    engine
        .register_model(
            ModelKind::Llm,
            "qwen2.5-1.5b-instruct-q4_k_m".to_string(),
            "/data/user/0/uz.tingeai.argon/files/models/qwen.gguf".to_string(),
            "6b79f8b92e1a12b63628b9207b9d6c6b77f809d6e4c703b9a841455264f9f1a0".to_string(),
            1_117_320_704,
            "Apache-2.0".to_string(),
            now_ts,
        )
        .unwrap();
    let models = engine.list_models().unwrap();
    assert_eq!(models.len(), 1);
    assert_eq!(models[0].license, "Apache-2.0");

    engine.llm_unload();
    assert_eq!(engine.llm_status(), LlmStatus::NotLoaded);
}

#[test]
fn test_f7_6_and_f8_speaker_verification_9_cell_policy_and_wipe() {
    let engine = new_test_engine();
    let now_ts = 1_730_000_000;
    let card = engine
        .add_user_card("4187 8000 0000 4911".to_string(), 500_000_000, true, now_ts)
        .unwrap();
    engine
        .add_contact_with_aliases(
            "Папа".to_string(),
            "8600 4900 0000 0000".to_string(),
            "tok_father".to_string(),
            vec!["папа".to_string()],
            now_ts,
        )
        .unwrap();

    // F7.6: «да» и «нет» вместе -> Unclear
    assert_eq!(
        engine.evaluate_voice_confirmation_phrase_ru("Да нет наверное".to_string()),
        VoiceConfirmationDecision::Unclear
    );

    // --- Таблица политики Ф8 (9 ячеек) ---
    // Столбец 1: Профиль не создан (NoProfile) -> голосовая команда и голосовое «да» (<= лимита) разрешены (Q11)
    assert!(engine.speaker_profile_info().is_none());
    let prop_no_profile = engine
        .propose_command_ru(
            card.id.clone(),
            "скинь папе 50 000 сум".to_string(),
            TxOrigin::Voice,
            now_ts,
        )
        .unwrap();
    let CommandProposal::PaymentProposed {
        pending_tx: p_no_prof,
        ..
    } = prop_no_profile
    else {
        panic!("Expected PaymentProposed when no speaker profile exists");
    };
    engine
        .confirm_and_execute_tx(
            p_no_prof.id,
            AuthProof::VoiceConfirmed {
                signed_payload_hash: p_no_prof.payload_hash,
            },
            now_ts + 1,
        )
        .unwrap();

    // Создаём голосовой профиль владельца из 5 близких векторов (dim = 8)
    let owner_vec = vec![0.9f32, 0.1, 0.0, 0.0, 0.2, 0.1, 0.0, 0.0];
    for i in 0..5 {
        let mut sample = owner_vec.clone();
        sample[1] += (i as f32) * 0.01;
        let st = engine
            .speaker_enroll_add_sample(sample, "wespeaker_campp".to_string(), now_ts + i)
            .unwrap();
        assert_eq!(st.samples_collected, (i + 1) as u32);
    }
    let prof = engine.speaker_enroll_finish(now_ts + 10).unwrap();
    assert_eq!(prof.samples, 5);
    assert_eq!(prof.dim, 8);

    // Столбец 2: Владелец (Owner) -> голосовая команда создаёт pending, голосовое «да» (<= лимита) исполняет,
    // а крупная сумма (> лимита) всё равно требует биометрию!
    let verify_owner = engine
        .speaker_verify(owner_vec.clone(), "wespeaker_campp".to_string())
        .unwrap();
    assert!(matches!(verify_owner, SpeakerDecision::Owner { .. }));

    let prop_owner = engine
        .propose_command_ru(
            card.id.clone(),
            "скинь папе 40 000 сум".to_string(),
            TxOrigin::Voice,
            now_ts + 20,
        )
        .unwrap();
    let CommandProposal::PaymentProposed {
        pending_tx: p_owner,
        ..
    } = prop_owner
    else {
        panic!("Expected PaymentProposed for verified owner");
    };
    engine
        .confirm_and_execute_tx(
            p_owner.id,
            AuthProof::VoiceConfirmed {
                signed_payload_hash: p_owner.payload_hash,
            },
            now_ts + 21,
        )
        .unwrap();

    // Крупная сумма (> 100 000 сум) даже для владельца отклоняет VoiceConfirmed -> BiometricRequired
    let prop_high = engine
        .propose_command_ru(
            card.id.clone(),
            "скинь папе 200 000 сум".to_string(),
            TxOrigin::Voice,
            now_ts + 30,
        )
        .unwrap();
    let CommandProposal::PaymentProposed {
        pending_tx: p_high, ..
    } = prop_high
    else {
        panic!("Expected PaymentProposed for high amount");
    };
    let high_voice_res = engine.confirm_and_execute_tx(
        p_high.id,
        AuthProof::VoiceConfirmed {
            signed_payload_hash: p_high.payload_hash,
        },
        now_ts + 31,
    );
    assert!(matches!(high_voice_res, Err(CoreError::BiometricRequired)));

    // Столбец 3: Не владелец (NotOwner) -> голосовая команда отклоняется (SpeakerNotVerified),
    // голосовое «да» отклоняется (SpeakerNotVerified), но подтверждение кнопкой/биометрией работает!
    let impostor_vec = vec![0.0f32, 0.0, 0.9, 0.4, 0.0, -0.2, 0.1, 0.0];
    let verify_impostor = engine
        .speaker_verify(impostor_vec, "wespeaker_campp".to_string())
        .unwrap();
    assert!(matches!(verify_impostor, SpeakerDecision::NotOwner { .. }));

    let impostor_cmd = engine.propose_command_ru(
        card.id.clone(),
        "скинь папе 30 000 сум".to_string(),
        TxOrigin::Voice,
        now_ts + 40,
    );
    assert!(matches!(impostor_cmd, Err(CoreError::SpeakerNotVerified)));

    // Если команда введена текстом, а подтвердить пытается чужой голос -> SpeakerNotVerified
    let text_prop = engine
        .propose_command_ru(
            card.id.clone(),
            "скинь папе 30 000 сум".to_string(),
            TxOrigin::Text,
            now_ts + 41,
        )
        .unwrap();
    let CommandProposal::PaymentProposed {
        pending_tx: p_text, ..
    } = text_prop
    else {
        panic!("Expected PaymentProposed for text command");
    };
    let impostor_confirm = engine.confirm_and_execute_tx(
        p_text.id.clone(),
        AuthProof::VoiceConfirmed {
            signed_payload_hash: p_text.payload_hash.clone(),
        },
        now_ts + 42,
    );
    assert!(matches!(
        impostor_confirm,
        Err(CoreError::SpeakerNotVerified)
    ));

    // Но кнопка/биометрия подтверждает этот платёж успешно:
    let secret_key = [0x51u8; 32];
    let (spki_der, text_sig_der) =
        derive_spki_and_sign_for_test(&secret_key, p_text.payload_hash.as_bytes());
    engine.register_confirmation_public_key(spki_der).unwrap();
    engine
        .confirm_and_execute_tx(
            p_text.id,
            AuthProof::BiometricOrButtonConfirmed {
                signed_payload_hash: p_text.payload_hash,
                keystore_signature_hex: hex::encode(text_sig_der),
            },
            now_ts + 43,
        )
        .unwrap();

    // Проверка ModelMismatch при смене модели
    let mismatch_dec = engine
        .speaker_verify(owner_vec, "new_model_v2".to_string())
        .unwrap();
    assert_eq!(mismatch_dec, SpeakerDecision::ModelMismatch);

    // Удаление голосового профиля -> NoProfile
    engine.speaker_delete_profile().unwrap();
    assert!(engine.speaker_profile_info().is_none());

    // I-10: wipe_all_data очищает все данные, сохраняя schema_version == 1
    engine.wipe_all_data().unwrap();
    assert!(engine.list_user_cards().unwrap().is_empty());
    assert!(engine.list_contacts().unwrap().is_empty());
    assert!(engine.list_recent_transactions(50).unwrap().is_empty());
    assert_eq!(engine.core_info().schema_version, 1);
}

#[test]
fn test_f5_7_m1_end_to_end_demo_scenario_without_llm() {
    // M1: сквозной прогон демо-сценария §8 без LLM (только Tier 0):
    // 1. Онбординг карты -> 2. Приход уведомления о расходе и счёте ЖКУ ->
    // 3. Срабатывание триггера регулярного платежа -> 4. Оплата из чата через PayNow ->
    // 5. Текстовая команда перевода контакту -> 6. Проверка отсутствия несанкционированных pending
    let engine = new_test_engine();
    let now_ts = 1_730_000_000;

    let card = engine
        .add_user_card("8600 4900 0000 0000".to_string(), 845_000_000, true, now_ts)
        .unwrap();
    engine
        .add_contact_with_aliases(
            "Папа".to_string(),
            "8600 1200 0000 0003".to_string(),
            "tok_father_demo".to_string(),
            vec!["папа".to_string()],
            now_ts,
        )
        .unwrap();

    // Приходит уведомление о покупке в Корзинке и счёт за газ
    engine
        .ingest_notification_with_title(
            "uz.uzumbank.mobile".to_string(),
            Some("Uzum Bank".to_string()),
            "Оплата: 120 000 сум, карта *0000, Корзинка Чиланзар".to_string(),
            now_ts + 10,
        )
        .unwrap();
    engine
        .ingest_notification_with_title(
            "uz.uzumbank.mobile".to_string(),
            Some("Uzum Bank".to_string()),
            "Счёт за газ на сумму 85 000 сум".to_string(),
            now_ts + 20,
        )
        .unwrap();

    // Регулярный платёж со сроком через 2 дня
    engine
        .add_recurring_bill_with_display(
            "Домашний интернет".to_string(),
            "UTILITIES".to_string(),
            "Uztelecom".to_string(),
            "tok_uztelecom".to_string(),
            12_000_000,
            15,
            now_ts + 2 * 86_400,
        )
        .unwrap();

    let triggered = engine
        .evaluate_deterministic_triggers(card.id.clone(), now_ts + 30)
        .unwrap();
    assert_eq!(triggered.len(), 1);

    let feed = engine.get_active_chat_feed(now_ts + 30).unwrap();
    assert_eq!(feed.len(), 2); // счёт за газ + напоминание об интернете
    assert!(feed.iter().all(|item| item.pending_tx_id.is_none()));

    // Пользователь нажимает «Оплатить» на карточке интернета
    let pay_action = engine
        .handle_chat_card_action(
            card.id.clone(),
            triggered[0].id.clone(),
            ChatCardAction::PayNow,
            now_ts + 40,
        )
        .unwrap();
    let ChatActionOutcome::PaymentReady { pending_tx } = pay_action else {
        panic!("Expected PaymentReady");
    };
    let secret_key = [0x52u8; 32];
    let (spki_der, bill_sig_der) =
        derive_spki_and_sign_for_test(&secret_key, pending_tx.payload_hash.as_bytes());
    engine.register_confirmation_public_key(spki_der).unwrap();

    engine
        .confirm_and_execute_tx(
            pending_tx.id,
            AuthProof::BiometricOrButtonConfirmed {
                signed_payload_hash: pending_tx.payload_hash,
                keystore_signature_hex: hex::encode(bill_sig_der),
            },
            now_ts + 45,
        )
        .unwrap();

    // Текстовая команда «Узум, скинь папе пятьдесят тысяч»
    let cmd_prop = engine
        .propose_command_ru(
            card.id,
            "Узум, скинь папе пятьдесят тысяч".to_string(),
            TxOrigin::Text,
            now_ts + 50,
        )
        .unwrap();
    let CommandProposal::PaymentProposed {
        pending_tx: p_dad, ..
    } = cmd_prop
    else {
        panic!("Expected PaymentProposed");
    };
    let (_, dad_sig_der) =
        derive_spki_and_sign_for_test(&secret_key, p_dad.payload_hash.as_bytes());
    let receipt_dad = engine
        .confirm_and_execute_tx(
            p_dad.id,
            AuthProof::BiometricOrButtonConfirmed {
                signed_payload_hash: p_dad.payload_hash,
                keystore_signature_hex: hex::encode(dad_sig_der),
            },
            now_ts + 55,
        )
        .unwrap();
    // 8 450 000 - 120 000 (интернет) - 50 000 (папе) = 8 280 000 сум (828_000_000 тийинов)
    assert_eq!(receipt_dad.new_balance_tiyin, 828_000_000);
}

#[test]
fn test_i11_sqlite_dump_no_pan_no_unmatched_raw_text() {
    let db_path = std::env::temp_dir().join(format!("argon_i11_{}.db", uuid::Uuid::new_v4()));
    let db_path_str = db_path.to_string_lossy().to_string();
    let key_bytes = b"0123456789abcdef0123456789abcdef".to_vec();

    let engine = ArgonEngine::new(
        db_path_str.clone(),
        key_bytes.clone(),
        include_str!("../../../config/test_card_bins.json").to_string(),
        include_str!("../../../config/test_notification_rules.json").to_string(),
        include_str!("../../../config/test_engine_limits.json").to_string(),
    )
    .unwrap();

    let now_ts = 1_730_000_000;
    let raw_card_pan = "8600490000000000";
    let raw_contact_pan = "9860350000000009";
    let unmatched_secret_text = "Секретный код подтверждения 998877 от неизвестного отправителя";

    let card = engine
        .add_user_card(
            "8600 4900 0000 0000".to_string(),
            500_000_000,
            true,
            now_ts,
        )
        .unwrap();
    engine
        .add_contact_with_aliases(
            "Папа".to_string(),
            "9860 3500 0000 0009".to_string(),
            "tok_father_i11".to_string(),
            vec!["папа".to_string()],
            now_ts,
        )
        .unwrap();

    // 1. Приход валидного банковского пуша
    engine
        .ingest_notification_with_title(
            "uz.uzumbank.mobile".to_string(),
            Some("Uzum Bank".to_string()),
            "Списание: 120 000 сум, карта *0000, Корзинка".to_string(),
            now_ts + 1,
        )
        .unwrap();

    // 2. Приход UNMATCHED уведомления от разрешённого пакета (например, реклама или код)
    let unmatched_out = engine
        .ingest_notification_with_title(
            "uz.uzumbank.mobile".to_string(),
            Some("Uzum Bank".to_string()),
            unmatched_secret_text.to_string(),
            now_ts + 2,
        )
        .unwrap();
    assert_eq!(unmatched_out, IngestOutcome::UnmatchedNotification);

    // 3. Приход SMS от неразрешённого отправителя -> IgnoredNotAllowed
    let ignored_out = engine
        .ingest_notification_with_title(
            "com.google.android.apps.messaging".to_string(),
            Some("+998901234567".to_string()),
            "Привет, скинь на карту 8600491234567890".to_string(),
            now_ts + 3,
        )
        .unwrap();
    assert_eq!(ignored_out, IngestOutcome::IgnoredNotAllowed);

    // 4. Перевод контакту
    let prop = engine
        .propose_command_ru(
            card.id,
            "скинь папе 50 000 сум".to_string(),
            TxOrigin::Text,
            now_ts + 4,
        )
        .unwrap();
    if let CommandProposal::PaymentProposed { pending_tx, .. } = prop {
        let secret_key = [0x53u8; 32];
        let (spki_der, i11_sig_der) =
            derive_spki_and_sign_for_test(&secret_key, pending_tx.payload_hash.as_bytes());
        engine.register_confirmation_public_key(spki_der).unwrap();
        engine
            .confirm_and_execute_tx(
                pending_tx.id,
                AuthProof::BiometricOrButtonConfirmed {
                    signed_payload_hash: pending_tx.payload_hash,
                    keystore_signature_hex: hex::encode(i11_sig_der),
                },
                now_ts + 5,
            )
            .unwrap();
    }

    drop(engine);

    // Проверяем, что сырые байты файла БД зашифрованы SQLCipher
    let raw_file_bytes = std::fs::read(&db_path).unwrap();
    let raw_file_lossy = String::from_utf8_lossy(&raw_file_bytes);
    assert!(!raw_file_lossy.contains("SQLite format 3"));
    assert!(!raw_file_lossy.contains("Корзинка"));
    assert!(!raw_file_lossy.contains(raw_card_pan));
    assert!(!raw_file_lossy.contains(raw_contact_pan));

    // Открываем расшифрованную БД и проверяем каждую ячейку каждой таблицы (инвариант I-11)
    let conn = rusqlite::Connection::open(&db_path).unwrap();
    let hex_key = hex::encode(&key_bytes);
    conn.pragma_update(None, "key", format!("x'{hex_key}'"))
        .unwrap();

    let pan_re = regex::Regex::new(r"\b(?:\d{16}|(?:\d{4} ){3}\d{4}|(?:\d{4}-){3}\d{4})\b").unwrap();
    let tables = [
        "cards",
        "contacts",
        "contact_aliases",
        "transactions",
        "ingest_events",
        "chat_items",
        "pending_transactions",
        "recurring_bills",
    ];

    for table in tables {
        let mut stmt = conn.prepare(&format!("SELECT * FROM {table}")).unwrap();
        let col_count = stmt.column_count();
        let mut rows = stmt.query([]).unwrap();
        while let Some(row) = rows.next().unwrap() {
            for idx in 0..col_count {
                if let Ok(rusqlite::types::ValueRef::Text(bytes)) = row.get_ref(idx) {
                    let val = String::from_utf8_lossy(bytes);
                    assert!(
                        !pan_re.is_match(&val),
                        "I-11 violation: 16-digit PAN found in table {table}: {val}"
                    );
                    assert!(
                        !val.contains(raw_card_pan) && !val.contains(raw_contact_pan),
                        "I-11 violation: raw PAN substring in table {table}: {val}"
                    );
                    assert!(
                        !val.contains(unmatched_secret_text),
                        "I-11 violation: raw unmatched notification text stored in table {table}: {val}"
                    );
                }
            }
        }
    }

    let _ = std::fs::remove_file(&db_path);
    for suffix in ["-wal", "-shm"] {
        let mut sidecar = db_path.as_os_str().to_os_string();
        sidecar.push(suffix);
        let _ = std::fs::remove_file(sidecar);
    }
}

