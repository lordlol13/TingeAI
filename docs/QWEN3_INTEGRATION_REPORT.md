# Qwen3-1.7B Local LLM Integration Report (TingeAI / Argon Core)

## 1. Architecture & Artifacts
- **Model Catalog (`config/models.json`, `android/app/src/main/assets/config/models.json`):**
  - ID: `qwen3-1.7b-q4_k_m` (`Apache-2.0`)
  - Pinned HuggingFace URL: `https://huggingface.co/ggml-org/Qwen3-1.7B-GGUF/resolve/daeb8e2d528a760970442092f6bf1e55c3b659eb/Qwen3-1.7B-Q4_K_M.gguf`
  - Verified size & SHA-256: `1,282,439,264` bytes (`~1.28 GB`), `d2387ca2dbfee2ffabce7120d3770dadca0b293052bc2f0e138fdc940d9bc7b5`
- **Rust Runtime (`crates/argon-core/Cargo.toml`, `crates/argon-core/src/llm/backend.rs`):**
  - Uses `llama-cpp-2 = "0.1.161"` (enabled via default `llm` feature; `android-static-stdcxx` on Android) with `OnceLock<LlamaBackend>`, `void_logs()`, `use_mmap = true`, `use_mlock = false`, `n_ctx = 1024`, hybrid KV cache (`type_k = KvCacheType::Q8_0`, `type_v = KvCacheType::F16`), `flash_attention_policy(0)` (CPU SIMD attention kernels), and a reusable `LlamaBatch` stored in `LlamaCppRuntime`.
  - Pre-evaluates static ChatML system prompt `[0..prefix_len)` once at `llm_load`, reuses the cached prefix across queries via `clear_kv_cache_seq(Some(0), Some(prefix_len), None)`, prefills non-thinking Qwen3 turn (`<think>\n\n</think>\n{"tool":"`), and samples via `LlamaSampler::top_k(64)` -> `LlamaSampler::grammar(...)` -> `greedy()`.
  - Reports OS RSS (`current_rss_bytes()` via `/proc/self/status` on Linux/Android and `K32GetProcessMemoryInfo` on Windows) and inference latency in `LlmRuntimeStats`.
- **Tool Calling & Strict Anti-Hallucination Guardrails (`crates/argon-core/src/llm/`):**
  - Grammars & prompt: `tool_call_ru.gbnf`, `tool_call_suffix.gbnf`, `prompt_qwen3_ru.txt`.
  - Supported tools: `transfer_money`, `pay_bill`, `schedule_bill_payment`, `query_spend`, `ask_clarification`.
  - Strict validation (`validate_tool_call_v1_ru`, `extract_monetary_candidates_ru`, `has_prompt_injection_ru`): ignores dates (`15 числа`), receipt/contract numbers (`№124`, `л/с 44551`), phones, and PAN masks while strictly rejecting competing sums (`50 000 или 100 000`), amount mismatches, unknown JSON fields, or prompt injections into `CommandProposal::NeedsClarification`.
- **Informal Kinship, Multi-Word & Bilingual Uzbek Contact Mapping (`crates/argon-core/src/contacts.rs`, `analytics.rs`):**
  - Extended Russian kinship forms (`папуле`, `мамуле`, `братану`), normalized `display_name` indexing, channel stop-words (`sms`, `telegram`, `whatsapp`), multi-word token intersection (`"брату Рустаму"` -> `Брат Рустам`; unknown `"брату Васе"` -> `RecipientNotFound` -> `NeedsClarification`), and Stage-3 Latin/Cyrillic Uzbek fallback (`otamga`, `onam`, `akam`, `Rustamga`).
  - Added `search_transactions` using deterministic SQLite scalar function `argon_contains_ru` with SQL-level `LIMIT` (preserving Cyrillic `ё -> е` case-folding and literal matching across merchant, category, and card `last4`) exported via `ArgonCore`.
- **Android Integration (`android/`, `bindings/kotlin/`):**
  - Cross-compiled stripped JNI library `android/app/src/main/jniLibs/arm64-v8a/libargon_core.so`: `12,477,848` bytes (`elf64-littleaarch64`), linked only against `libc.so`, `libdl.so`, `liblog.so`, `libm.so`.
  - Regenerated UniFFI Kotlin bindings (`bindings/kotlin/uniffi/argon_core/argon_core.kt` and `android/app/src/main/java/uniffi/argon_core/argon_core.kt`) configured via `crates/argon-core/uniffi.toml` (`android = true`, `android_cleaner = true`, providing `AndroidSystemCleaner` on API 33+ with `UniffiJnaCleaner` fallback on API 26–32).
  - `LocalModelManager.kt`: resumable HTTPS GGUF download + SHA-256 verification + `registerModel`/`logNetworkEvent` + offline-preferred speech intent helper (`EXTRA_PREFER_OFFLINE = true`).
  - **Declarative A2UI v0.8 & `/gestures`:** deterministic Rust builder (`crates/argon-core/src/a2ui.rs`, `POST /api/a2ui/action` in `argon_wallet_server.rs`), zero-`innerHTML` Web renderer & gesture engine (`ui/a2ui-renderer.js`, `ui/gestures.js`), and native Jetpack Compose renderer & physics (`ui/a2ui/{A2UiProtocol,A2UiProposalMapper,A2UiComposeRenderer}.kt`, `ui/components/GesturePhysics.kt`, `CardStackCarousel.kt`), covered by `A2UiAndGesturesTest.kt` and `wallet_server_tests.rs`.
  - `ShareReceiverActivity.kt`, `ArgonNotificationListenerService.kt`, `EngineHolder.kt`, `WalletViewModel.kt`, `AppLockManager.kt`, `PinLockScreen.kt` & modular UI (`MainActivity.kt`, `CommonComponents.kt`, `WalletScreen.kt`, `PayScreen.kt`, `TransactionsScreen.kt`, `AssistantScreen.kt`, `SettingsPrivacyScreen.kt`): offloads incoming share ingestion to `Dispatchers.IO` with reactive `vaultEvents` updates, excludes SQLCipher/Keystore dirs via `backup_rules.xml` & `data_extraction_rules.xml`, unloads LLM on `onStop()`/`onTrimMemory()`, enforces 6-digit PIN app lock (`Q1`), uses `RecognizerIntent` (`ru-RU`, `EXTRA_PREFER_OFFLINE = true`) with strict `TxOrigin.TEXT` vs `TxOrigin.VOICE` separation, local shift-invariant DSP speaker check (`AudioCapture` + `SpeakerEmbedder`, `IS_NEURAL_ONNX_MODEL == false`), fail-closed ECDSA P-256 + `BiometricPrompt` `CryptoObject` confirmation (`ConfirmationSigner`), gated voice confirmation (`!requiresBiometric`), and recurring schedule confirmation (`confirmScheduleBillProposal`).

## 2. Measured Verification Results
> Baseline measurements below are from the verified pre-A2UI security audit pass; the subsequent A2UI v0.8 + `/gestures` additions added `crates/argon-core/src/a2ui.rs` unit tests, extended `wallet_server_tests.rs`, and added `A2UiAndGesturesTest.kt` (run `scripts/checks.ps1` / `scripts/checks.sh` and `:app:testDebugUnitTest :app:lintDebug` for live totals).
- **Rust Clippy (`-D warnings`):**
  - `cargo clippy --workspace --all-targets --no-default-features -- -D warnings`: passed (`0` warnings)
  - `cargo clippy --workspace --all-targets --no-default-features --features experimental -- -D warnings`: passed (`0` warnings)
- **Rust Workspace Tests (`scripts/checks.ps1`, 6/6 passed):**
  - `--no-default-features`: `72` passed (`lib 10`, `argon_wallet_server 4`, `adversarial_empirical_challenge_tests 7`, `adversarial_llm_tests 8`, `bugfix_and_optimization_tests 16`, `master_plan_phases_tests 10`, `phase1_tests 12`, `wallet_server_tests 5`), `0` failed.
  - `--no-default-features --features experimental`: `74` passed (adds `phase1_tests` experimental `2/2`), `0` failed.
- **Tier 0 & Live Qwen3-1.7B Benchmarks:**
  - `llm_bench` (`--no-default-features`): `total = 80 | tier0_ok = 80/80 (100.0%) | v2_schema_validator_ok = 80/80 (100.0%) | injections_blocked = 7/7 | elapsed = 12.99ms`.
  - Prior live GGUF run (`llm_bench --live --release`, `n_ctx = 1024`, `kv = K:Q8_0/V:F16`, `prefix_tokens = 739`, `n_threads = 6`):
    - Accuracy: `20/20 (100.0%)`
    - Timing (host Windows x86_64 CPU; physical `arm64-v8a` device unavailable): `load = 9396ms`, `cold = 1267ms`, `warm_avg = 1941.3ms`, `p50 = 2038ms`, `p95 = 2859ms`, `max = 3053ms`
    - Process RSS RAM: `rss_before = 9.2MiB`, `rss_after_load = 1655.5MiB`, `rss_peak = 1913.5MiB`
    - Safety invariants: `auto_tx_delta = 0`, `auto_bill_delta = 0`
- **Android Unit Tests & Lint (`gradlew.bat :app:testDebugUnitTest :app:lintDebug --rerun-tasks`):**
  - `BUILD SUCCESSFUL`: `:app:testDebugUnitTest` passed `27/27` (`AdversarialMilestone6ChallengerTest 6`, `BugfixAndOptimizationTests 7`, `LocalModelManagerTest 2`, `Milestone4LifecycleAndCacheStressTest 5`, `Milestone4PerformanceStressTest 7`), `0` failed, `0` skipped.
  - `:app:lintDebug`: `0` errors, `11` warnings.
- **Static Invariants & Config Sync:** `0` matches for `Invest|SavingsGoal|scanBill` in Kotlin bindings, `0` matches for `RecurringAuto` in `crates/`, `0` `READ_SMS|READ_CONTACTS` in `AndroidManifest.xml`, `0` `llm_load|llmLoad` in `notifications/`, and `0` config drift across `config/*.json` vs `android/app/src/main/assets/config/*.json`.
