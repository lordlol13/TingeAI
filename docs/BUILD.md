# Инструкция по сборке (`BUILD.md`)

Проект поддерживает разработку, тестирование и автоматические проверки на **Windows**, **macOS** и **Linux** (включая репозитории по не-ASCII путям Windows через `.toolchain\env.bat`). Инструкцию по установке готового APK и первичной настройке см. в [`docs/INSTALL.md`](INSTALL.md).

---

## 1. Активация окружения и быстрый прогон всех проверок (7 шагов)

Оба скрипта (`scripts/checks.sh` и `scripts/checks.ps1`) синхронизированы с CI ([`.github/workflows/ci.yml`](../.github/workflows/ci.yml)) и проверяют:
1. `cargo test --workspace` (MVP, включая `wallet_server_tests`)
2. `cargo test --workspace --features experimental`
3. `cargo clippy --workspace --all-targets -- -D warnings`
4. `cargo clippy --workspace --all-targets --features experimental -- -D warnings`
5. `llm_bench` + `argon_wallet_server --check`
6. Web UI: `node --check ui/*.js` (`a2ui-renderer.js`, `gestures.js`, `app.js`) и запрет `innerHTML` / `outerHTML` / `insertAdjacentHTML`
7. Статические инварианты безопасности (`I-01`..`I-12`) и синхронизацию `config/*.json` ↔ `android/app/src/main/assets/config/*.json`

### macOS / Linux
```bash
source scripts/env.sh
./scripts/checks.sh

# С компиляцией нативной фичи `llm` (llama-cpp-2):
./scripts/checks.sh --with-llm
```

### Windows (PowerShell)
```powershell
# Полный цикл из 7 проверок (автоматически активирует .toolchain\env.bat, если присутствует)
powershell -ExecutionPolicy Bypass -File scripts/checks.ps1

# То же, но с компиляцией нативной фичи `llm` (llama-cpp-2):
powershell -ExecutionPolicy Bypass -File scripts/checks.ps1 -WithLlm
```

Если нужен ручной запуск команд из `cmd.exe` на Windows (с поддержкой локального тулчейна MSVC / Rust / JDK / NDK и `subst T:` для не-ASCII путей):
```bat
call .toolchain\env.bat
```

---

## 2. Проверка Rust-ядра (`argon-core`) и Web UI

Быстрые хост-проверки без линковки `llama-cpp-2` (совпадают с CI `.github/workflows/ci.yml`):
```bash
# MVP-сборка без нативного llama.cpp (включая A2UI v0.8 и wallet_server_tests)
cargo test --workspace --no-default-features
cargo clippy --workspace --all-targets --no-default-features -- -D warnings

# Сборка со всеми экспериментальными модулями (savings, investments, bills_vision)
cargo test --workspace --no-default-features --features experimental
cargo clippy --workspace --all-targets --no-default-features --features experimental -- -D warnings

# Бенчмарк Tier 0 + валидатор схемы LLM и smoke-проверка десктоп-сервера
cargo run --no-default-features --bin llm_bench
cargo run --no-default-features --bin argon_wallet_server -- --check

# Проверка Web UI (A2UI v0.8, /gestures, основное приложение)
node --check ui/a2ui-renderer.js && node --check ui/gestures.js && node --check ui/app.js
```

Сборка с включённой по умолчанию фичей `llm` (`llama-cpp-2`, требуется CMake + Ninja + libclang):
```bash
cargo test --workspace
cargo clippy --workspace --all-targets -- -D warnings
```

---

## 3. Android: генерация UniFFI-биндингов, `.so`, unit-тесты, lint и Release APK

### macOS / Linux
```bash
# Сборка хост-библиотеки, генерация UniFFI Kotlin-биндингов и кросс-компиляция .so (по умолчанию arm64-v8a;
# для добавления x86_64 эмулятора: ARGON_ANDROID_ABIS="arm64-v8a x86_64" ./scripts/build-android-core.sh)
./scripts/build-android-core.sh

cd android
./gradlew :app:testDebugUnitTest :app:lintDebug
# Сборка Release APK (с R8/ProGuard):
./gradlew :app:assembleRelease
```

### Windows
```bat
call .toolchain\env.bat
cargo build --target aarch64-linux-android --release
cargo run --bin uniffi-bindgen generate --library target/aarch64-linux-android/release/libargon_core.so --language kotlin --out-dir bindings/kotlin

cd android
gradlew.bat :app:testDebugUnitTest :app:lintDebug
gradlew.bat :app:assembleRelease
```

Наборы JVM unit-тестов Android (`android/app/src/test/java/uz/tingeai/argon/`):
- `A2UiAndGesturesTest.kt` — протокол A2UI v0.8 (`A2UiSurfaceStore`, `A2UiProposalMapper`) и физика жестов (`GesturePhysics`).
- `AdversarialMilestone6ChallengerTest.kt` — `AppLockManager` (6-значный PIN, PBKDF2, lockout), `SpeakerEmbedder` (shift-invariance, дискриминация, L2, `IS_NEURAL_ONNX_MODEL == false`), `ConfirmationSigner`.
- `Milestone4LifecycleAndCacheStressTest.kt` — реальный `AvatarCacheStore` (бюджет 16 MiB, LRU, negative caching, многопоточность).
- `Milestone4PerformanceStressTest.kt` — `CardStackCarousel` (`computeSafeActiveIndex`, `computeCardRelativeDepth`), `CardThemeKind`, `Money`, форматирование дат `Asia/Tashkent`.
- `LocalModelManagerTest.kt` и `BugfixAndOptimizationTests.kt` — каталог Qwen3-1.7B, SHA-256, редиректы и защита от HTTP-downgrade, проверка манифеста и `backup_rules.xml`.

> **Политика `.so` артефактов:** правило `*.so` в `.gitignore` предотвращает случайный коммит новых локально собранных бинарников; ключи подписи и APK (`*.apk`, `*.aab`, `*.jks`, `*.keystore`) также игнорируются. Предсобранный `android/app/src/main/jniLibs/arm64-v8a/libargon_core.so` пересобирается указанными командами (в релизном цикле рекомендуется поставка через Git LFS или CI-артефакты).

---

## 4. Десктопный UI-сервер (`argon_wallet_server`) и приватность Coarena

Запуск локального веб-кошелька (`http://127.0.0.1:8787`) поверх реального `ArgonCore`:
- **Windows:** `run_wallet_ui.bat`
- **macOS / Linux:** `cargo run --no-default-features --bin argon_wallet_server`

**Приватность внешнего LLM-провайдера (Coarena opt-in):**
- По умолчанию переменная окружения **`COARENA_SHARE_WALLET_CONTEXT` выключена (OFF)** — балансы карт, история транзакций и контакты **не отправляются** во внешние API Coarena.
- Чтобы явно разрешить передачу сводки кошелька в Coarena для десктоп-демо, установите:
  - PowerShell: `$env:COARENA_SHARE_WALLET_CONTEXT = "1"`
  - bash/zsh: `export COARENA_SHARE_WALLET_CONTEXT=1`
- Сервер принимает запросы только с `localhost` / `127.0.0.1` (строгая проверка `Origin`, ограничение параллельных соединений и обработка действий A2UI через `POST /api/a2ui/action`).

---

## 5. Архитектура безопасности и честный статус голосовых модулей

- **Fail-closed ECDSA P-256 (`tx_pipeline.rs`, `ecdsa_p256.rs`):** `confirm_and_execute_tx` с `AuthProof::BiometricOrButtonConfirmed` требует зарегистрированный в `app_meta` публичный ключ подтверждения и строго валидную подпись ASN.1 DER / SEC1 (на базе аудированного крейта `p256`); при отсутствии ключа или невалидной подписи подтверждение отклоняется (`CoreError::AuthProofInvalid`).
- **Аппаратная привязка биометрии (`ConfirmationSigner.kt`, `CommonComponents.kt`):** для операций, требующих биометрию (`requiresBiometric == true`), используется `BiometricPrompt` с `CryptoObject` (`Signature` на ключе из Android Keystore).
- **Блокировка приложения 6-значным PIN (`AppLockManager.kt`, `PinLockScreen.kt`, `Q1`):** 6-значный PIN с PBKDF2-хешированием, проверкой в константное время и экспоненциальной задержкой (lockout) после 5 неверных попыток.
- **SQLCipher и удаление данных (`DbKeyManager.kt`, `storage/mod.rs`, `privacy.rs`):** 32-байтный ключ генерируется `SecureRandom`, шифруется ключом Android Keystore (с попыткой StrongBox и синхронной записью `.commit()`), БД открывается с `PRAGMA secure_delete = ON`, при запуске выполняется восстановление зависших `IN_FLIGHT`-транзакций, а `wipe_all_data` завершается `VACUUM`.
- **Декларативный UI (A2UI v0.8) и `/gestures`:** LLM не генерирует сырую разметку UI — структурированный `CommandProposal` преобразуется детерминированно (`crates/argon-core/src/a2ui.rs` на десктопе, `A2UiProposalMapper.kt` на Android), рендерер `ui/a2ui-renderer.js` не использует `innerHTML`, а платежи из A2UI-карточек по-прежнему проходят обязательную подпись и биометрию.
- **Честный статус STT и `SpeakerEmbedder`:**
  - Распознавание речи (STT) на Android использует системный `RecognizerIntent` (`ru-RU`) с флагом `EXTRA_PREFER_OFFLINE = true` (офлайн-режим зависит от установленного языкового пакета устройства).
  - `SpeakerEmbedder` (`IS_NEURAL_ONNX_MODEL == false`) в текущей сборке реализует **локальный спектрально-кепстральный DSP-дескриптор в памяти** (shift-invariant, L2-нормализованный) для проверки контура регистрации/верификации диктора без внешней ONNX-модели; он **не заменяет** нейросетевую модель (WeSpeaker CAM++ / ECAPA-TDNN ONNX) и никогда не ослабляет биометрический порог (`I-03`, `I-04`).
