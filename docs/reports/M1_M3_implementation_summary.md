# Итоговый отчёт о реализации мастер-плана v1.2 (`Ф0`–`Ф8`)

- **Дата:** 2026-11-10
- **Мастер-план:** [`docs/MASTER_PLAN.md`](file:///Users/wnrfx/Documents/tiyin/docs/MASTER_PLAN.md) (`v1.2`)
- **Архитектурные решения:** [`docs/DECISIONS.md`](file:///Users/wnrfx/Documents/tiyin/docs/DECISIONS.md) (`Q1`–`Q12`)

---

## 1. Статус выполнения по фазам

| Фаза | Задачи | Статус | Ключевые артефакты и тесты |
|---|---|---|---|
| **Ф0: Чистка и стабилизация** | `F0.1`–`F0.13` | Выполнено | [`v1.sql`](file:///Users/wnrfx/Documents/tiyin/crates/argon-core/src/storage/migrations/v1.sql), [`schema_experimental.sql`](file:///Users/wnrfx/Documents/tiyin/crates/argon-core/src/storage/schema_experimental.sql), [`build-android-core.sh`](file:///Users/wnrfx/Documents/tiyin/scripts/build-android-core.sh), [`F0_summary.md`](file:///Users/wnrfx/Documents/tiyin/docs/reports/F0_summary.md) |
| **Ф1: Каркас и SQLCipher** | `F1.1`–`F1.6` | Выполнено | [`DbKeyManager.kt`](file:///Users/wnrfx/Documents/tiyin/android/app/src/main/java/uz/tingeai/argon/security/DbKeyManager.kt), [`EngineHolder.kt`](file:///Users/wnrfx/Documents/tiyin/android/app/src/main/java/uz/tingeai/argon/EngineHolder.kt), `test_i11_sqlite_dump_no_pan_no_unmatched_raw_text` |
| **Ф2: Бенчмарк и выбор LLM** | `F2.1`–`F2.6` | Выполнено | [`llm_eval_ru.jsonl`](file:///Users/wnrfx/Documents/tiyin/fixtures/llm_eval_ru.jsonl), [`llm_bench.rs`](file:///Users/wnrfx/Documents/tiyin/crates/argon-core/src/bin/llm_bench.rs), [`F2_llm_selection.md`](file:///Users/wnrfx/Documents/tiyin/docs/reports/F2_llm_selection.md) |
| **Ф3: Финансовый дневник** | `F3.1`–`F3.11` | Выполнено | [`parser.rs`](file:///Users/wnrfx/Documents/tiyin/crates/argon-core/src/parser.rs), [`analytics.rs`](file:///Users/wnrfx/Documents/tiyin/crates/argon-core/src/analytics.rs), [`ArgonNotificationListenerService.kt`](file:///Users/wnrfx/Documents/tiyin/android/app/src/main/java/uz/tingeai/argon/notifications/ArgonNotificationListenerService.kt), [`ShareReceiverActivity.kt`](file:///Users/wnrfx/Documents/tiyin/android/app/src/main/java/uz/tingeai/argon/notifications/ShareReceiverActivity.kt) |
| **Ф4: Кошелёк и переводы P2P** | `F4.1`–`F4.10` | Выполнено | [`contacts.rs`](file:///Users/wnrfx/Documents/tiyin/crates/argon-core/src/contacts.rs), [`ecdsa_p256.rs`](file:///Users/wnrfx/Documents/tiyin/crates/argon-core/src/ecdsa_p256.rs), [`ConfirmationSigner.kt`](file:///Users/wnrfx/Documents/tiyin/android/app/src/main/java/uz/tingeai/argon/security/ConfirmationSigner.kt), [`tx_pipeline.rs`](file:///Users/wnrfx/Documents/tiyin/crates/argon-core/src/tx_pipeline.rs) |
| **Ф5: Чат-ассистент** | `F5.1`–`F5.7` | Выполнено | [`chat_engine.rs`](file:///Users/wnrfx/Documents/tiyin/crates/argon-core/src/chat_engine.rs), [`chat_templates.rs`](file:///Users/wnrfx/Documents/tiyin/crates/argon-core/src/chat_templates.rs), `test_f5_7_m1_end_to_end_demo_scenario_without_llm` |
| **Ф6: Интеграция LLM Tier 1** | `F6.1`–`F6.10` | Выполнено | [`llm/mod.rs`](file:///Users/wnrfx/Documents/tiyin/crates/argon-core/src/llm/mod.rs), [`intent_v2.gbnf`](file:///Users/wnrfx/Documents/tiyin/crates/argon-core/src/llm/intent_v2.gbnf), [`privacy.rs`](file:///Users/wnrfx/Documents/tiyin/crates/argon-core/src/privacy.rs), [`models.json`](file:///Users/wnrfx/Documents/tiyin/config/models.json) |
| **Ф7: Голосовой ввод (Push-to-Talk)** | `F7.1`–`F7.6` | Выполнено | [`AudioCapture.kt`](file:///Users/wnrfx/Documents/tiyin/android/app/src/main/java/uz/tingeai/argon/voice/AudioCapture.kt), `evaluate_voice_confirmation_phrase_ru` (`Unclear` при одновременном «да» и «нет») |
| **Ф8: Верификация голоса владельца** | `F8.1`–`F8.8` | Выполнено | [`speaker.rs`](file:///Users/wnrfx/Documents/tiyin/crates/argon-core/src/speaker.rs), [`SpeakerEmbedder.kt`](file:///Users/wnrfx/Documents/tiyin/android/app/src/main/java/uz/tingeai/argon/voice/SpeakerEmbedder.kt), `test_f7_6_and_f8_speaker_verification_9_cell_policy_and_wipe` |

---

## 2. Проверка инвариантов безопасности (`I-01`–`I-12`) (`[ИЗМЕРЕНО]`)

1. **`I-01` (Запрет автосписаний):** В `crates/` отсутствуют `RecurringAuto` (`grep -rn "RecurringAuto" crates/` = 0) и любые вызовы `PaymentRail::execute_payment` вне `confirm_and_execute_tx`.
2. **`I-02` (Сумма только из детерминированного парсера):** `validate_tier1_intent_v2_ru` требует дословного вхождения `amount_span` в текст пользователя и вычисляет тийины только через `extract_single_uzs_amount_tiyin`.
3. **`I-03` (Крупные суммы > 100 000 сум только через биометрию):** Проверено в `phase1_p2p_transfer_voice_vs_biometric_gate_and_idempotency` и `test_f7_6_and_f8_speaker_verification_9_cell_policy_and_wipe`.
4. **`I-04` (Порог верификации диктора не ослабляет `I-03`):** Даже при `SpeakerDecision::Owner` перевод на 200 000 сум возвращает `Err(CoreError::BiometricRequired)` при попытке `AuthProof::VoiceConfirmed`.
5. **`I-05` (Только `i64` тийины):** Все суммы и балансы хранятся и передаются в `i64` тийинах; форматирование выполняется через `format_tiyin_ru`.
6. **`I-06` (Запрет LLM в `NotificationListenerService`):** `grep -rn -E "llm_load|llmLoad" android/app/src/main/java/uz/tingeai/argon/notifications` = 0.
7. **`I-08` (Никаких тестовых ключей БД в продакшн-коде):** `DbKeyManager.kt` генерирует 32 байта через `SecureRandom` и шифрует `AES/GCM/NoPadding` ключом из Android Keystore, обнуляя `keyBytes.fill(0)` в `finally`.
8. **`I-10` (Полное удаление данных):** `wipe_all_data` очищает все пользовательские таблицы и сбрасывает голосовой профиль в памяти, сохраняя `schema_version == 1`.
9. **`I-11` (Никаких полных PAN и текстов нераспознанных пушей в БД):** Проверено в `test_i11_sqlite_dump_no_pan_no_unmatched_raw_text` по всем таблицам SQLCipher.
10. **`I-12` (Аудио только в памяти):** `AudioCapture.kt` записывает только при удержании кнопки (Push-to-Talk) и обнуляет `pcmShortBuffer` и `floatSamples` в блоке `finally`.

---

## 3. Сырой вывод `./scripts/checks.sh` (`[ИЗМЕРЕНО]`)

```text
Argon build env ready: cargo 1.99.1 (5f94df478 2026-08-27) | rustc 1.99.1 (58cf8f9c3 2026-10-13)
==> [1/6] Running cargo test --workspace (MVP default features)...
     Running tests/master_plan_phases_tests.rs
running 10 tests
test test_f5_1_f5_2_february_31_clamping_and_money_formatting ... ok
test test_f3_9_timezone_boundary_utc_plus_5_tashkent ... ok
test test_f2_1_f2_5_llm_eval_dataset_and_tier0_baseline ... ok
test test_f6_1_to_f6_10_llm_v2_validator_cascade_and_privacy_log ... ok
test test_f4_2_russian_alias_case_forms_30_pairs ... ok
test test_f3_1_to_f3_6_masked_notifications_sender_filter_and_dedup_channels ... ok
test test_i11_sqlite_dump_no_pan_no_unmatched_raw_text ... ok
test test_f5_7_m1_end_to_end_demo_scenario_without_llm ... ok
test test_f7_6_and_f8_speaker_verification_9_cell_policy_and_wipe ... ok
test test_f4_5_f4_8_f4_9_disambiguation_ecdsa_p256_and_rail_failure_retry ... ok
test result: ok. 10 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 2.79s

     Running tests/phase1_tests.rs
running 12 tests
test result: ok. 12 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.10s

==> [2/6] Running cargo test --workspace --features experimental...
     Running tests/master_plan_phases_tests.rs (10 passed)
     Running tests/phase1_tests.rs (14 passed)
==> [3/6] Running cargo clippy --workspace --all-targets -- -D warnings...
    Finished `dev` profile [unoptimized + debuginfo] target(s) in 0.98s
==> [4/6] Running cargo clippy --workspace --all-targets --features experimental -- -D warnings...
    Finished `dev` profile [unoptimized + debuginfo] target(s) in 0.87s
==> [5/6] Running llm_bench on fixtures/llm_eval_ru.jsonl...
llm-bench summary [ИЗМЕРЕНО]: total=80 | tier0_ok=79/80 (98.8%) | v2_schema_validator_ok=80/80 (100.0%) | injections_blocked=7/7 | elapsed=15.39ms
==> [6/6] Checking static invariants (I-01..I-12)...
==> ALL CHECKS PASSED SUCCESSFULLY.
```

---

## 4. Что требует физического Android-телефона (`Ф9` / ручной прогон)

Следующие шаги требуют подключённого по `adb` физического смартфона (Snapdragon 7+ Gen 2 / 8 ГБ RAM) и установленного Android SDK/NDK:
- Кросс-компиляция `.so` под `arm64-v8a` (`cargo ndk -t arm64-v8a -o android/app/src/main/jniLibs build --release -p argon-core`) и сборка APK (`./gradlew :app:assembleDebug`).
- Замер холодного старта, RSS в `NotificationListenerService` (`adb shell dumpsys meminfo uz.tingeai.argon`) и латентности GGUF/Sherpa-ONNX на целевом железе (`F2.3`, `F9.2`, `F9.3`).
- Запись резервного демо-видео (`F9.5`).

