# Argon Core (`argon-core`) & TingeAI

Локальное Rust-ядро и Android/Desktop-клиент приватного финансового ассистента (MVP Фазы 1).

## Границы ответственности и архитектура безопасности

* **Fail-closed проверка ЭЦП Android Keystore в Rust (`tx_pipeline.rs`, `ecdsa_p256.rs`):**
  Метод `confirm_and_execute_tx` для `AuthProof::BiometricOrButtonConfirmed` работает в режиме **fail-closed**: если публичный ключ EC P-256 не зарегистрирован в `app_meta` через `register_confirmation_public_key`, операция отклоняется с `CoreError::AuthProofInvalid`. Ядро проверяет канонический `payload_hash` (SHA-256 с префиксами длины полей) и строгую подпись ECDSA P-256 + SHA-256.
* **BiometricPrompt `CryptoObject` и AppLock 6-значный PIN (`ConfirmationSigner.kt`, `AppLockManager.kt`, `PinLockScreen.kt`):**
  Крупные переводы (`> 100 000 сум`, инварианты `I-03`/`I-04`) подтверждаются через `BiometricPrompt` с аппаратным `CryptoObject` (`Signature` из Android Keystore). Доступ к приложению защищён 6-значным PIN-кодом (`Q1`) с PBKDF2-хешированием и прогрессивным lockout.
* **Ключ шифрования SQLCipher и сохранность средств (`DbKeyManager.kt`, `storage/mod.rs`, `privacy.rs`):**
  32-байтный (`256 бит`) ключ шифрования SQLCipher генерируется `SecureRandom`, хранится зашифрованным ключом Android Keystore (с попыткой StrongBox и синхронным `.commit()`), а в Rust немедленно затирается через `zeroize`. При открытии БД включается `PRAGMA secure_delete = ON` и запускается crash-recovery для зависших `IN_FLIGHT`-транзакций; `wipe_all_data` выполняет `VACUUM`.
* **Локальная LLM и честный статус аудио/OCR-модулей:**
  Фича `llm` включена по умолчанию (`default = ["llm"]`) и линкует `llama-cpp-2` для локального инференса GGUF (в [`config/models.json`](config/models.json) закреплена модель **Qwen3-1.7B Q4_K_M**, `Apache-2.0`; см. [`docs/QWEN3_INTEGRATION_REPORT.md`](docs/QWEN3_INTEGRATION_REPORT.md)).
  - **STT на Android:** используется `RecognizerIntent` (`ru-RU`) с `EXTRA_PREFER_OFFLINE = true` (фактическая офлайн-работа зависит от загруженного на устройстве языкового пакета; встроенный Whisper/Vosk не прилинкован).
  - **Верификация диктора (`SpeakerEmbedder.kt`):** на данном этапе используется локальный in-memory спектральный DSP-дескриптор (`IS_NEURAL_ONNX_MODEL == false`, shift-invariant, L2-нормированный) как честная заглушка/fallback до интеграции нейросетевой ONNX-модели (WeSpeaker CAM++ / ECAPA-TDNN). Голосовая верификация **никогда** не отменяет требование биометрии (`I-03`/`I-04`).
  - **OCR:** модули распознавания счетов находятся под выключенным по умолчанию флагом `experimental`.

## Состав сборки: `default = ["llm"]`, `--no-default-features` и `experimental`

* **По умолчанию (`default = ["llm"]`):**
  В сборку входят `card`, `contacts`, `parser`, `rails`, `storage`, `tx_pipeline`, `chat_engine`, `config`, `types`, `error`, `llm` (с `llama-cpp-2`), `ecdsa_p256` и UniFFI-фасад `ArgonCore` (proc-macro без `.udl`).
* **Минимальная сборка (`--no-default-features`):**
  Отключает нативную линковку `llama-cpp-2` для быстрых хост-тестов логики Tier 0, SQLCipher и криптографии (используется в CI и `scripts/checks.ps1`).
* **Флаг `--features experimental` (вне MVP, выключен по умолчанию):**
  Модули `ai_engine`, `voice_pipeline`, `analytics`, `savings`, `investments`, `bills_vision` компилируются только при явной передаче `--features experimental` и не попадают в MVP-биндинги Kotlin.

## Сборка, тесты и CI/CD

Подробная инструкция по сборке приведена в [`docs/BUILD.md`](docs/BUILD.md), а руководство по установке APK и запуску демо — в [`docs/INSTALL.md`](docs/INSTALL.md). Автоматический пайплайн настроен в [`.github/workflows/ci.yml`](.github/workflows/ci.yml) (три job'а: `rust-core`, `web-ui` — `node --check ui/*.js` + zero-`innerHTML`, и `android-unit-lint`), а кроссплатформенные окончания строк закреплены в [`.gitattributes`](.gitattributes).

### Windows
```powershell
# Полный прогон 7 проверок (Rust MVP+experimental, Clippy, llm_bench, server --check, Web UI JS/XSS, инварианты + config sync)
powershell -ExecutionPolicy Bypass -File scripts/checks.ps1

# Android unit-тесты (включая A2UiAndGesturesTest) и lint
cd android
.\gradlew.bat :app:testDebugUnitTest :app:lintDebug
```

### macOS / Linux
```bash
source scripts/env.sh
./scripts/checks.sh
./scripts/build-android-core.sh
```

## Интерактивный кошелёк из Figma (`ui/` + `argon_wallet_server` + `android/`)

Дизайн из Figma подключён к защищённому Rust-ядру `ArgonCore`:
* **5 банковских карт с динамической сменой темы фона:** **Uzum Bank** (фиолетовая), **Kapitalbank** (графит/золото), **Monix** (мятная), **TBC Bank** (12 цветных полос) и **Tez** (чёрный шлифованный металл).
* **Интерактивное перелистывание 3D-стопки карт и 2.5-секундный показ баланса карты:** при свайпе/выборе карты фоновый градиент меняется под тему активной карты, а вместо общего баланса (`Total Balance`) на **2.5 секунды** отображается баланс выбранной карты.
* **Экраны:** `Wallet display`, `Pay`, `Transactions`, шторка ИИ-ассистента (текст отправляется с `TxOrigin.TEXT`, голос — с `TxOrigin.VOICE`) и `Settings & Privacy`.

### Быстрый запуск интерактивного кошелька на ПК и приватность Coarena
```bat
run_wallet_ui.bat
```
Сервер запускается на `http://127.0.0.1:8787` поверх реального `ArgonCore` (SQLCipher в памяти) со строгим localhost CORS и ограниченной конкурентностью.

* **Opt-in приватности Coarena (`COARENA_SHARE_WALLET_CONTEXT`):** по умолчанию выключено (`OFF`) — данные кошелька (карты, балансы, транзакции) **не передаются** во внешние LLM-эндпоинты Coarena. Для явного включения контекста кошелька задайте `COARENA_SHARE_WALLET_CONTEXT=1`.

## Декларативный UI (A2UI v0.8) и физика жестов (`/gestures`)

В веб-клиент и нативное Android-приложение (Jetpack Compose) интегрированы протокол **A2UI v0.8** (`surfaceUpdate` / `dataModelUpdate` / `beginRendering` / `deleteSurface` + `userAction`) и плавная физика жестов:

* **Детерминированный Rust-билдер A2UI и локальный API (`crates/argon-core/src/a2ui.rs`, `argon_wallet_server.rs`):**
  LLM **никогда** не генерирует сырую разметку UI — структурированный `CommandProposal` преобразуется в валидный поток сообщений A2UI v0.8 в Rust (`a2ui_messages` в ответе `POST /api/command`). Интерактивные действия карточек (`confirm_payment`, `cancel_payment`, `select_contact`, `confirm_bill_schedule`, `feedback_up`/`feedback_down`) обрабатываются через `POST /api/a2ui/action` с сохранением строгих localhost CORS-ограничений.
* **Web-рендерер и движок жестов (`ui/a2ui-renderer.js`, `ui/gestures.js`):**
  * `TingeA2UI` строит DOM-дерево A2UI строго через `document.createElement` / `textContent` (ноль `innerHTML`-синков) и поддерживает офлайн-fallback.
  * `TingeGestures` реализует `1:1` трекинг указателя, захват `setPointerCapture`, блокировку мультитача и оси, резиновую амортизацию (`rubberBand`), momentum-свайп по порогу скорости `> 0.11 px/ms`, интерполяцию глубины 3D-стопки карт, смахивание bottom-sheet и тост-уведомлений.
* **Android Jetpack Compose (`ui/a2ui/*`, `GesturePhysics.kt`, `CardStackCarousel.kt`, `AssistantScreen.kt`, `MainActivity.kt`):**
  * Типобезопасный рендерер `A2UiSurfaceStore` + `A2UiProposalMapper` + `A2UiSurfaceView` отрисовывает предложения команд и карточки ассистента из единой модели A2UI v0.8; подтверждение платежа по-прежнему проходит строго через `ConfirmationSigner` / `BiometricPrompt`.
  * `CardStackCarousel` и `SwipeToDismissContainer` используют `awaitEachGesture` + `VelocityTracker` + `Animatable` с пружинным возвратом, резиновым сопротивлением, связанной интерполяцией соседних карт в стопке и свайп-смахиванием баннера/карточек чата.

## Лицензия / License

**Proprietary — All Rights Reserved.**

Copyright © 2026 Azizkhon Zayniddinov and Murodxojaev Muzaffarxoja. Все права защищены.  
Копирование, модификация, распространение и любое коммерческое или иное использование данного программного обеспечения без предварительного письменного разрешения правообладателей строго запрещены. Подробнее см. файл [LICENSE](./LICENSE).
