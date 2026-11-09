# Инструкция по сборке (`BUILD.md`)

> Хост разработки: macOS (`/Users/wnrfx/Documents/tiyin`, ASCII-путь).

## 1. Активация окружения

```bash
source scripts/env.sh
```

## 2. Проверка Rust-ядра (`argon-core`)

```bash
# MVP-сборка (по умолчанию, без экспериментальных модулей)
cargo test --workspace
cargo clippy --workspace --all-targets -- -D warnings

# Сборка со всеми экспериментальными модулями (savings, investments, bills_vision)
cargo test --workspace --features experimental
cargo clippy --workspace --all-targets --features experimental -- -D warnings
```

## 3. Генерация Kotlin-биндингов UniFFI и Android `.so`

```bash
./scripts/build-android-core.sh
```
Скрипт собирает релизную библиотеку `argon-core` (MVP без `experimental`), генерирует Kotlin-биндинги в `bindings/kotlin` и `android/app/src/main/java/uniffi`, и при наличии Android NDK (`cargo-ndk`) собирает `libargon_core.so` для `arm64-v8a` и `x86_64`.
