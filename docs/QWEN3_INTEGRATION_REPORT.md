# Qwen3-1.7B Local LLM Integration Report (TingeAI / Argon Core)

## 1. Architecture & Artifacts
- **Model Catalog (`config/models.json`, `android/app/src/main/assets/config/models.json`):**
  - ID: `qwen3-1.7b-q4_k_m` (`Apache-2.0`)
  - Pinned HuggingFace URL: `https://huggingface.co/ggml-org/Qwen3-1.7B-GGUF/resolve/daeb8e2d528a760970442092f6bf1e55c3b659eb/Qwen3-1.7B-Q4_K_M.gguf`
  - Verified size & SHA-256: `1,282,439,264` bytes (`~1.28 GB`), `d2387ca2dbfee2ffabce7120d3770dadca0b293052bc2f0e138fdc940d9bc7b5`
- **Rust Runtime (`crates/argon-core/Cargo.toml`, `crates/argon-core/src/llm/backend.rs`):**
  - Uses `llama-cpp-2 = "0.1.161"` (enabled via default `llm` feature; `android-static-stdcxx` on Android) with `OnceLock<LlamaBackend>`, `void_logs()`, `use_mmap = true`, `use_mlock = false`, `n_ctx = 1024`, `KvCacheType::F16`, and `flash_attention_policy(0)` (CPU SIMD attention kernels).
  - Pre-evaluates static ChatML system prompt `[0..prefix_len)` once at `llm_load`, reuses the cached prefix across queries via `clear_kv_cache_seq(Some(0), Some(prefix_len), None)`, prefills non-thinking Qwen3 turn (`<think>\n\n</think>\n{"tool":"`), and samples via `LlamaSampler::top_k(64)` -> `LlamaSampler::grammar(...)` -> `greedy()`.
  - Reports OS RSS (`current_rss_bytes()` via `/proc/self/status` on Linux/Android and `K32GetProcessMemoryInfo` on Windows) and inference latency in `LlmRuntimeStats`.
- **Tool Calling & Strict Anti-Hallucination Guardrails (`crates/argon-core/src/llm/`):**
  - Grammars & prompt: `tool_call_ru.gbnf`, `tool_call_suffix.gbnf`, `prompt_qwen3_ru.txt`.
  - Supported tools: `transfer_money`, `pay_bill`, `schedule_bill_payment`, `query_spend`, `ask_clarification`.
  - Strict validation (`validate_tool_call_v1_ru`, `extract_monetary_candidates_ru`, `has_prompt_injection_ru`): ignores dates (`15 числа`), receipt/contract numbers (`№124`, `л/с 44551`), phones, and PAN masks while strictly rejecting competing sums (`50 000 или 100 000`), amount mismatches, unknown JSON fields, or prompt injections into `CommandProposal::NeedsClarification`.
- **Informal Kinship & Multi-Word Contact Mapping (`crates/argon-core/src/contacts.rs`):**
  - Extended Russian kinship forms (`папуле`, `мамуле`, `братану`), normalized `display_name` indexing, channel stop-words (`sms`, `telegram`, `whatsapp`), and multi-word token intersection in `resolve_recipient_by_alias` (`"брату Рустаму"` -> `Брат Рустам`; unknown `"брату Васе"` -> `RecipientNotFound` -> `NeedsClarification`).
- **Android Integration (`android/`, `bindings/kotlin/`):**
  - Cross-compiled stripped JNI library `android/app/src/main/jniLibs/arm64-v8a/libargon_core.so`: `13,078,648` bytes, linked only against `libc.so`, `libdl.so`, `liblog.so`, `libm.so`.
  - Regenerated UniFFI Kotlin bindings (`bindings/kotlin/uniffi/argon_core/argon_core.kt` and `android/app/src/main/java/uniffi/argon_core/argon_core.kt`).
  - `LocalModelManager.kt`: resumable HTTPS GGUF download + SHA-256 verification + `registerModel`/`logNetworkEvent`.
  - `ShareReceiverActivity.kt` & `MainActivity.kt`: forwards shared SMS/Telegram/WhatsApp messages cleanly as data sources (`TxOrigin::ChatSuggestion`, no `llmLoad` inside `notifications/`), unloads LLM on `onStop()`/`onTrimMemory()`, supports Russian voice input (`RecognizerIntent`, `ru-RU`), biometric/button "Оплатить" confirmation (`ConfirmationSigner` ECDSA P-256), gated voice confirmation (`!requiresBiometric`), and recurring schedule confirmation (`confirmScheduleBillProposal`).

## 2. Measured Verification Results
- **Rust Clippy (`-D warnings`):**
  - `cargo clippy --workspace --all-targets --no-default-features -- -D warnings`: passed (`0` warnings)
  - `cargo clippy --workspace --all-targets -- -D warnings`: passed (`0` warnings)
  - `cargo clippy --workspace --all-targets --features experimental -- -D warnings`: passed (`0` warnings)
- **Rust Workspace Tests:**
  - `--no-default-features`: unit `3/3`, `master_plan_phases_tests` `10/10`, `phase1_tests` `12/12` passed (`qwen3_live_tests` `0/0` under `#[cfg(feature = "llm")]`).
  - Default (`llm` enabled): unit `3/3`, `master_plan_phases_tests` `10/10`, `phase1_tests` `12/12`, `qwen3_live_tests` `1/1` passed.
  - `--features experimental`: unit `3/3`, `master_plan_phases_tests` `10/10`, `phase1_tests` `14/14`, `qwen3_live_tests` `1/1` passed.
- **Tier 0 & Live Qwen3-1.7B Benchmarks (`--release`):**
  - `llm_bench`: `tier0_ok = 79/80 (98.8%)`, `v2_schema_validator_ok = 80/80 (100.0%)`, `injections_blocked = 7/7`, `elapsed = 2.11ms`.
  - `llm_bench --live --threads 8` over `fixtures/TEST_DATA_qwen3_scenarios_ru.jsonl` (`n_ctx = 1024`, `kv = F16`, `prefix_tokens = 739`):
    - Accuracy: `20/20 (100.0%)`
    - Timing (host Windows x86_64 CPU; physical `arm64-v8a` device unavailable): `load = 8038ms`, `cold = 872ms`, `warm_avg = 1379.3ms`, `p50 = 1417ms`, `p95 = 2019ms`, `max = 2041ms`
    - Process RSS RAM: `rss_before = 9.4MiB`, `rss_after_load = 1681.8MiB`, `rss_peak = 1940.1MiB`
    - Safety invariants: `auto_tx_delta = 0`, `auto_bill_delta = 0`
- **Android Build & Unit Tests (`gradle -p android :app:testDebugUnitTest :app:assembleDebug`):**
  - `BUILD SUCCESSFUL`; `LocalModelManagerTest` passed `2/2` (`0` failed, `0` skipped).
  - `app-debug.apk`: `38,204,244` bytes (~36.4 MiB, without bundling the 1.28 GB `.gguf`).
- **Static Invariants:** `0` matches for `Invest|SavingsGoal|scanBill` in Kotlin bindings, `0` matches for `RecurringAuto` in `crates/`, `0` `READ_SMS|READ_CONTACTS` in `AndroidManifest.xml`, `0` `llm_load|llmLoad` in `notifications/`.
