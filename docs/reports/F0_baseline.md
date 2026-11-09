# Базовый отчёт до правок Ф0 (`F0_baseline.md`)

- **Дата:** 2026-11-09
- **Базовый коммит:** `ca7dd8a`
- **Хост:** macOS (`aarch64-apple-darwin`, `/Users/wnrfx/Documents/tiyin`)
- **Тулчейн:** `cargo 1.99.1 (5f94df478 2026-08-27)` · `rustc 1.99.1 (58cf8f9c3 2026-10-13)` **[ИЗМЕРЕНО]**

## 1. `cargo test --workspace` (MVP по умолчанию)

```text
    Finished `test` profile [unoptimized + debuginfo] target(s) in 0.12s
     Running unittests src/lib.rs (target/debug/deps/argon_core-efde3a8b82582f0d)

running 0 tests

test result: ok. 0 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.00s

     Running tests/phase1_tests.rs (target/debug/deps/phase1_tests-1ac2b0e15845065b)

running 8 tests
test test_verify_amount_words_and_digits ... ok
test test_sqlcipher_strict_32_byte_key ... ok
test test_spend_anomaly_thresholds_and_russian_category_names ... ok
test test_bill_due_soon_creates_pending_tx_on_pay_now_and_ttl_expiration ... ok
test test_disambiguation_payload_hash_mismatch_biometric_required_and_atomic_tx ... ok
test test_card_luhn_and_masking ... ok
test test_allowlist_no_telegram_balance_masking_and_sms_push_deduplication ... ok
test test_figma_multi_card_wallet_switching_and_transactions ... ok

test result: ok. 8 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.07s
```

## 2. `cargo test --workspace --features experimental`

```text
     Running tests/phase1_tests.rs (target/debug/deps/phase1_tests-171bd31003eb0427)

running 10 tests
test experimental_tests::test_rule_based_parser_on_50_synthetic_phrases ... ok
test test_card_luhn_and_masking ... ok
test test_verify_amount_words_and_digits ... ok
test test_spend_anomaly_thresholds_and_russian_category_names ... ok
test test_bill_due_soon_creates_pending_tx_on_pay_now_and_ttl_expiration ... ok
test test_disambiguation_payload_hash_mismatch_biometric_required_and_atomic_tx ... ok
test test_sqlcipher_strict_32_byte_key ... ok
test experimental_tests::test_goals_investments_and_qr_ocr_bills_end_to_end ... ok
test test_allowlist_no_telegram_balance_masking_and_sms_push_deduplication ... ok
test test_figma_multi_card_wallet_switching_and_transactions ... ok

test result: ok. 10 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.08s
```

## 3. `cargo clippy --workspace --all-targets -- -D warnings`

```text
    Checking argon-core v0.1.0 (/Users/wnrfx/Documents/tiyin/crates/argon-core)
    Finished `dev` profile [unoptimized + debuginfo] target(s) in 0.09s
```
