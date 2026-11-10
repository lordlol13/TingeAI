# TingeAI — Handoff Note for Laptop Continuation (Qwen3-1.7B Integration)

Date: 2026-11-10

## 1. What Is Implemented & Ready

### Rust Core (`crates/argon-core`)
- **`llama-cpp-2` (`v0.1.161`) integration (`crates/argon-core/Cargo.toml`, `crates/argon-core/src/llm/backend.rs`):**
  - Default `llm` feature + Android `android-static-stdcxx` dependency.
  - `LlamaCppRuntime` loads `.gguf` models via `use_mmap = true`, `use_mlock = false`, `LLAMA_FLASH_ATTN_TYPE_ENABLED` (`1`), `KvCacheType::F16`, Qwen3 non-thinking prefix (`<think>\n\n</think>\n` + `/no_think`) + JSON prefill `{"tool":"`, static system-prompt KV prefix caching (`clear_kv_cache_seq` retaining `[0..prefix_len)`), and `LlamaSampler::top_k(64)` -> `LlamaSampler::grammar(...)` -> `greedy()`.
  - Process RSS memory measurement (`current_rss_bytes`) via `/proc/self/status` on Linux/Android and `K32GetProcessMemoryInfo` on Windows.
- **Tool-Calling Schema, Prompt & Strict Validator (`crates/argon-core/src/llm/`):**
  - Grammars: `tool_call_ru.gbnf` and `tool_call_suffix.gbnf` covering `transfer_money`, `pay_bill`, `schedule_bill_payment`, `query_spend`, and `ask_clarification` (short clarifying reason codes).
  - Prompt: `prompt_qwen3_ru.txt` (`PROMPT_QWEN3_TOOL_VERSION = "qwen3-tools-v1-ru"`).
  - Validator (`llm/mod.rs`): `validate_tool_call_v1_ru`, `validate_any_llm_output_ru`, `extract_monetary_candidates_ru` (ignores dates like `15 числа`, account/receipt numbers `№124`, `л/с 44551`, phone numbers, card masks while strictly rejecting competing amounts like `50 000 или 100 000 сум`), and `has_prompt_injection_ru`.
- **Informal Kinship & Multi-Word Recipient Resolution (`crates/argon-core/src/contacts.rs`):**
  - Extended Russian/informal kinship groups (`папуле`, `мамуле`, `братану`, etc.), normalized `display_name` indexing, channel tag stop-words (`sms`, `telegram`, `whatsapp`), and multi-word token intersection in `resolve_recipient_by_alias` (`"брату Рустаму"` -> `Брат Рустам`, `"брату Васе"` -> `RecipientNotFound`).
- **UniFFI Types & APIs (`types.rs`, `ai_engine.rs`, `lib.rs`):**
  - Added `ParsedCommandIntent::ScheduleBill`, `CommandProposal::BillScheduleProposed`, and `LlmRuntimeStats`.
  - Real `llm_load`, `llm_unload`, `llm_stats`, `propose_command_ru`, `propose_command_with_llm_ru`, `analyze_message_with_llm_ru` (`TxOrigin::ChatSuggestion` with PAN/balance masking, always requires confirmation), `confirm_schedule_bill_proposal`, `rephrase_chat_item_ru`, `get_gbnf_tool_call_grammar`.
  - `RecipientNotFound` in cascade converts cleanly to `CommandProposal::NeedsClarification`.
- **Benchmarks & Live Test Scenarios (`crates/argon-core/src/bin/llm_bench.rs`, `fixtures/TEST_DATA_qwen3_scenarios_ru.jsonl`, `crates/argon-core/tests/qwen3_live_tests.rs`):**
  - Supports `cargo run --release --bin llm_bench -- --live --jsonl`.

### Model Catalog & Android (`android/`, `bindings/`, `config/`)
- Updated `config/models.json` and `android/app/src/main/assets/config/models.json` to pinned `qwen3-1.7b-q4_k_m` (`1,282,439,264` bytes, SHA-256 `d2387ca2dbfee2ffabce7120d3770dadca0b293052bc2f0e138fdc940d9bc7b5`, `Apache-2.0`).
- Cross-compiled `android/app/src/main/jniLibs/arm64-v8a/libargon_core.so` (`13,078,648` bytes stripped; needed libs: `libc.so`, `libdl.so`, `liblog.so`, `libm.so`).
- Regenerated `bindings/kotlin/uniffi/argon_core/argon_core.kt` and synced to `android/app/src/main/java/uniffi/argon_core/argon_core.kt`.
- Added `android/app/src/main/java/uz/tingeai/argon/llm/LocalModelManager.kt` (HTTP resumable GGUF download + SHA-256 check + `registerModel`/`logNetworkEvent`).
- Updated `EngineHolder.kt`, `ShareReceiverActivity.kt` (forwards shared SMS/Telegram/WhatsApp text cleanly without loading LLM in `notifications/`), `MainActivity.kt` (`FragmentActivity`, `onStop`/`onTrimMemory` auto `llmUnload()`, Russian Assistant screen with Qwen3 status/RAM/latency metrics, SMS/Telegram/WhatsApp/Voice data-source selector, explicit "Оплатить"/BiometricPrompt & recurring schedule confirmation cards).
- Added Android JVM tests in `android/app/src/test/java/uz/tingeai/argon/LocalModelManagerTest.kt` and `android/gradle.properties`.

## 2. Verified Measurements & Checks Before Handoff
- **Live Qwen3-1.7B-Q4_K_M (`llm_bench --live --jsonl`, release, 6 threads, `n_ctx=1024`, `F16+FA`):**
  - `passed=20/20 (100.0%)` across voice, informal kinship, SMS, Telegram, WhatsApp, auto-pay recurring bill, spend analytics, unclear/dual-amount/OTP/prompt-injection rejections.
  - `prefix_tokens=739`, `load=7796ms`, `cold=990ms`, `warm_avg=1810.0ms`, `p50=1738ms`, `p95=2588ms`, `max=2939ms`.
  - `rss_before=9.5MiB`, `rss_after_load=1675.2MiB`, `rss_peak=1933.3MiB`.
  - `auto_tx_delta=0`, `auto_bill_delta=0` (zero actions without explicit confirmation).
- **Live Rust Integration Test (`cargo test --test qwen3_live_tests --release`):** `1 passed; 0 failed` (`23.76s`).
- **Android Build & JVM Unit Tests (`gradle -p android :app:testDebugUnitTest :app:assembleDebug`):** `BUILD SUCCESSFUL`, `2/2` tests passed in `LocalModelManagerTest`, APK `app-debug.apk` size `25,118,268` bytes (~23.95 MiB).
- **Static Invariants:** `0` matches for `Invest|SavingsGoal|scanBill` in Kotlin bindings, `0` matches for `RecurringAuto` in `crates/`, `0` `READ_SMS|READ_CONTACTS` in `AndroidManifest.xml`, `0` `llm_load|llmLoad` in `notifications/`.

## 3. Remaining Checks / Laptop Continuation Steps

> **Note:** Git does not store gitignored `.models/`, `.toolchain/`, or `target/`.
1. **Download Qwen3-1.7B GGUF on the laptop** (if testing host `llm_bench` / `qwen3_live_tests` locally or pushing to an Android device):
   - Place `Qwen3-1.7B-Q4_K_M.gguf` (`1,282,439,264` bytes, SHA-256 `d2387ca2dbfee2ffabce7120d3770dadca0b293052bc2f0e138fdc940d9bc7b5`) in `.models/Qwen3-1.7B-Q4_K_M.gguf`, OR download directly inside the Android app via the Assistant panel button.
2. **Run remaining Rust feature/lint checks** (interrupted early here due to user departure):
   - `cargo test --workspace` (re-verify full workspace unit + `master_plan_phases_tests` + `phase1_tests` + `qwen3_live_tests` after final edits — note earlier full `cargo test --workspace` passed 25/25 before `qwen3_live_tests.rs` & final `prompt_qwen3_ru.txt`/`contacts.rs`/`llm/mod.rs` tweaks, and `qwen3_live_tests` passed 1/1 after all Rust edits!)
   - `cargo test --workspace --features experimental`
   - `cargo test --workspace --no-default-features --lib --test master_plan_phases_tests --test phase1_tests`
   - `cargo clippy --workspace --all-targets -- -D warnings`
   - `cargo clippy --workspace --all-targets --features experimental -- -D warnings`
3. **On-device / ARM64 Android profiling & QA:**
   - Install `app-debug.apk` on a physical `arm64-v8a` Android phone (or push GGUF to `/sdcard/Android/data/uz.tingeai.argon/files/models/Qwen3-1.7B-Q4_K_M.gguf`) and profile actual Snapdragon/Dimensity/Tensor on-device `<1s` latency, peak RSS in Android Profiler, and `ShareReceiverActivity` flows from Telegram/WhatsApp/SMS.
   - Tune/confirm whether `KvCacheType::Q8_0` + `LLAMA_FLASH_ATTN_TYPE_ENABLED` or shorter system prompt gives even lower latency on target ARM64 mobile silicon.
