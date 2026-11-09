# Отчёт о завершении Фазы Ф0 — Закрытие долга ядра

**Дата:** 2026-11-10
**Статус:** ЗАВЕРШЕНО (все гейты Ф0 пройдены)

---

## 1. Выполненные шаги Ф0 (`F0.1`–`F0.13`)

| Шаг | Статус | Артефакты и изменения |
|---|---|---|
| `F0.1` Окружение сборки | Выполнено | Созданы `scripts/env.sh` и `docs/BUILD.md`. Зафиксированы версии `cargo 1.99.1` и `rustc 1.99.1`. |
| `F0.2` Гигиена `.gitignore` | Выполнено | В `.gitignore` добавлены правила `*.gguf` и `*.onnx`. |
| `F0.3` Базовый прогон | Выполнено | Исходный прогон записан в `docs/reports/F0_baseline.md` (`[ИЗМЕРЕНО]`: 8 MVP тестов / 10 experimental тестов до изменений Ф0). |
| `F0.4` Очистка UniFFI от экспериментальных символов | Выполнено | В `crates/argon-core/src/{lib,types,error,ai_engine,tx_pipeline}.rs` все экспериментальные типы (`SavingsGoal`, `ExcessBalanceSuggestion`, `InvestmentProduct`, `InvestmentPosition`, `PortfolioSummary`, `SoliqQrReceipt`, `ScannedBillResult`), варианты enum (`QrOrOcrBill`, `SavingsTransfer`, `InvestmentDeposit`, `SaveToGoal`, `Invest`), ошибки и методы `ArgonCore` закрыты за `#[cfg(feature = "experimental")]`. Добавлен `pub type ArgonEngine = ArgonCore;` и `ArgonCore::core_info() -> CoreInfo`. |
| `F0.5` Исправление `TxOrigin::RecurringAuto` и `BILL_DUE_SOON` | Выполнено | `TxOrigin::RecurringAuto` переименован в `TxOrigin::RecurringReminder` (`"RECURRING_REMINDER"`). В `chat_engine.rs` при нажатии `PayNow` повторный вызов до истечения TTL возвращает существующий `PendingTransaction`, а после истечения `expires_at` помечает старый как `EXPIRED` и создаёт новый (`T0.5a–c`). |
| `F0.6` Честное имя `propose_from_command_ru` | Выполнено | `execute_command_ru` переименован в `propose_from_command_ru` во всех модулях (`ai_engine.rs`, `lib.rs`, `argon_wallet_server.rs`, `phase1_tests.rs`). |
| `F0.7` Детерминированная ошибка `InsufficientFunds` | Выполнено | В `CoreError` добавлен `InsufficientFunds`. В `tx_pipeline.rs` проверка баланса до списания возвращает `Err(CoreError::InsufficientFunds)` и оставляет `pending_transactions.status = 'AWAITING_CONFIRMATION'` (`T0.7`). |
| `F0.8` Предкомпиляция regex при загрузке конфига | Выполнено | В `config.rs` добавлен метод `NotificationRulesConfig::compile_regexes()`, вызываемый в `AppConfigs::from_json_strs`. Невалидный regex возвращает `Err(CoreError::ConfigError)` при старте (`T0.8`). |
| `F0.9` Безопасная работа с `Mutex<EncryptedStorage>` | Выполнено | В `crates/argon-core/src/lib.rs` все 24 вызова `.lock().expect(...)` заменены на единый хелпер `fn db(&self) -> Result<MutexGuard<'_, EncryptedStorage>, CoreError>`. |
| `F0.10` Миграции схемы SQLCipher | Выполнено | Создана `crates/argon-core/src/storage/migrations/v1.sql` с полной схемой §5 (`app_meta`, `contact_aliases.is_generated`, `transactions.source_channel` и `raw_hash`, `ingest_events`, `recurring_bills.recipient_display` и `is_active`, `models.license`, `PRAGMA user_version = 1`) и `schema_experimental.sql` под `#[cfg(feature = "experimental")]` (`T0.10`). |
| `F0.11` Скрипт сборки UniFFI и `.so` | Выполнено | Создан `scripts/build-android-core.sh`, генерирующий `bindings/kotlin/uniffi/argon_core/argon_core.kt` и синхронизирующий `android/app/src/main/java/uniffi/argon_core/argon_core.kt`. |
| `F0.12` Переименование фикстуры Tier 0 | Выполнено | `config/test_ru_commands_benchmark.json` перемещён в `fixtures/TEST_DATA_tier0_regression.json` с честным `_meta`. |
| `F0.13` Набор тестов инвариантов безопасности | Выполнено | Добавлен `test_f0_13_payment_safety_invariants` (`PayloadHashMismatch` при SQL-модификации `amount_tiyin`, `AuthProofInvalid` при пустом `keystore_signature_hex`, `PendingTxInvalidStatus` при двойном подтверждении, `PendingTxExpired` после TTL). |

---

## 2. Сырой вывод проверок выхода из Фазы Ф0 (`[ИЗМЕРЕНО]`)

### 2.1. `cargo test --workspace` (MVP без `experimental`)
```text
running 12 tests
test test_f0_8_invalid_regex_in_notification_rules_fails_at_init ... ok
test test_card_luhn_and_masking ... ok
test test_bill_due_soon_creates_pending_tx_on_pay_now_and_ttl_expiration ... ok
test test_f0_7_insufficient_funds_keeps_pending_awaiting_confirmation ... ok
test test_verify_amount_words_and_digits ... ok
test test_disambiguation_payload_hash_mismatch_biometric_required_and_atomic_tx ... ok
test test_f0_13_payment_safety_invariants ... ok
test test_allowlist_no_telegram_balance_masking_and_sms_push_deduplication ... ok
test test_sqlcipher_strict_32_byte_key ... ok
test test_spend_anomaly_thresholds_and_russian_category_names ... ok
test test_f0_10_schema_migration_user_version_v1 ... ok
test test_figma_multi_card_wallet_switching_and_transactions ... ok

test result: ok. 12 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.09s
```

### 2.2. `cargo test --workspace --features experimental`
```text
running 14 tests
test experimental_tests::test_rule_based_parser_on_50_synthetic_phrases ... ok
test test_card_luhn_and_masking ... ok
test test_f0_8_invalid_regex_in_notification_rules_fails_at_init ... ok
test test_bill_due_soon_creates_pending_tx_on_pay_now_and_ttl_expiration ... ok
test test_f0_13_payment_safety_invariants ... ok
test test_allowlist_no_telegram_balance_masking_and_sms_push_deduplication ... ok
test test_verify_amount_words_and_digits ... ok
test test_disambiguation_payload_hash_mismatch_biometric_required_and_atomic_tx ... ok
test experimental_tests::test_goals_investments_and_qr_ocr_bills_end_to_end ... ok
test test_f0_7_insufficient_funds_keeps_pending_awaiting_confirmation ... ok
test test_sqlcipher_strict_32_byte_key ... ok
test test_spend_anomaly_thresholds_and_russian_category_names ... ok
test test_f0_10_schema_migration_user_version_v1 ... ok
test test_figma_multi_card_wallet_switching_and_transactions ... ok

test result: ok. 14 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.10s
```

### 2.3. `cargo clippy` (обе конфигурации, `-D warnings`)
```text
Checking argon-core v0.1.0 (/Users/wnrfx/Documents/tiyin/crates/argon-core)
Finished `dev` profile [unoptimized + debuginfo] target(s) in 1.37s
Checking argon-core v0.1.0 (/Users/wnrfx/Documents/tiyin/crates/argon-core)
Finished `dev` profile [unoptimized + debuginfo] target(s) in 1.17s
```

### 2.4. Проверка сгенерированных Kotlin UniFFI-биндингов и отсутствия `RecurringAuto`
```text
=== GREP CHECKS ===
RecurringAuto in crates/:
0 matches
Experimental symbols in bindings/kotlin/uniffi/argon_core/argon_core.kt:
0 matches
CoreInfo in bindings:
2229:data class CoreInfo (
```
