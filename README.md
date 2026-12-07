# Argon Core (`argon-core`)

Локальное Rust-ядро финансового ассистента (MVP Фазы 1).

## Границы ответственности и безопасности (п. 4e)

* **Проверка подписи Android Keystore в Rust не реализована:**
  В `confirm_and_execute_tx` вариант `AuthProof::BiometricOrButtonConfirmed` сверяет целостность канонического хэша транзакции (`payload_hash` по SHA-256 с префиксами длины полей) и непустой токен подтверждения, однако **криптографическая верификация аппаратной ЭЦП Android Keystore (`BiometricPrompt.CryptoObject`) внутри Rust-ядра не выполняется**. Фактическое прохождение биометрии смартфона или нажатие физической кнопки подтверждения контролируется на уровне Android UI и платёжного шлюза банка.
* **Ключ шифрования SQLCipher:**
  Принимается извне срезом ровно **32 байта** (`256 бит`), форматируется во временный буфер для `PRAGMA key = "x'...'"` и немедленно затирается в памяти через `zeroize`.
* **Нативные ML/аудио/OCR-движки не подключены:**
  Библиотеки `llama.cpp`, `Whisper`, `Silero VAD`, `sherpa-onnx` и `PaddleOCR` **не слинкованы и не подключены** к `argon-core`.

## Состав сборки: MVP (по умолчанию) и `experimental`

* **По умолчанию (`default = []`, MVP Фазы 1):**
  В сборку входят только модули `card`, `contacts`, `parser`, `rails`, `storage`, `tx_pipeline`, `chat_engine`, `config`, `types`, `error` и UniFFI-фасад `ArgonCore` (на процедурных макросах без `.udl`).
* **Флаг `--features experimental` (вне MVP, выключен по умолчанию):**
  Модули `ai_engine`, `voice_pipeline`, `analytics`, `savings`, `investments`, `bills_vision` помечены как `EXPERIMENTAL` и скомпилируются только при явной передаче флага `--features experimental`.

## Сборка, тесты и генерация биндингов UniFFI (proc-macro, без `.udl`)

```bat
:: 1. Активация локального тулчейна для хост-тестов и линтера (.toolchain/env.bat)
call .toolchain\env.bat

:: 2. Запуск тестов и Clippy (MVP по умолчанию)
cargo test
cargo clippy --all-targets -- -D warnings

:: 3. Кросс-компиляция .so под Android arm64-v8a (MVP) и генерация Kotlin-биндингов (proc-macro без .udl)
call .toolchain\env_android.bat
cargo build --target aarch64-linux-android --release
cargo run --bin uniffi-bindgen generate --library target/aarch64-linux-android/release/libargon_core.so --language kotlin --out-dir bindings/kotlin
```

## Интерактивный кошелёк из Figma (`ui/` + `argon_wallet_server` + `android/`)

Дизайн из Figma подключён к защищённому Rust-ядру `ArgonCore`:
* **5 банковских карт с динамической сменой темы фона:** **Uzum Bank** (фиолетовая), **Kapitalbank** (золотая с радужными волнами), **Monix** (мятная), **TBC Bank** (12 вертикальных цветовых полос) и **Tez** (чёрный шлифованный металл).
* **Интерактивное перелистывание 3D-стопки карт и 2.5-секундный показ баланса карты:** при свайпе/переключении карты фоновый градиент плавно меняется под тему активной карты, а вместо общего баланса (`Total Balance`) на **2.5 секунды** отображается баланс выбранной карты с индикатором времени, после чего плавно возвращается общий баланс всех карт (`20 350 000 сум`).
* **3 экрана из Figma + ИИ-ассистент:** `Wallet display`, `Pay` (цифровая клавиатура, смена карты и получателя, атомарная отправка перевода через `ArgonCore`), `Transactions` (фильтрация по карте и поиск) и шторка русского голосового/текстового ИИ-ассистента Tier 0.

### Быстрый запуск интерактивного кошелька на ПК
```bat
run_wallet_ui.bat
```
Сервер запустится на `http://127.0.0.1:8787` поверх реального `ArgonCore` (SQLCipher в памяти).

## Лицензия / License

**Proprietary — All Rights Reserved.**

Copyright © 2026 Azizkhon Zayniddinov and Murodxojaev Muzaffarxoja. Все права защищены.  
Копирование, модификация, распространение и любое коммерческое или иное использование данного программного обеспечения без предварительного письменного разрешения правообладателей строго запрещены. Подробнее см. файл [LICENSE](./LICENSE).
