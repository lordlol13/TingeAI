#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
source "$SCRIPT_DIR/env.sh"

cd "$REPO_ROOT"

FEATURE_FLAGS="${ARGON_CARGO_FEATURES:-}"

echo "==> [1/3] Building argon-core host release library (${FEATURE_FLAGS:-default MVP features})..."
if [[ -n "$FEATURE_FLAGS" ]]; then
  cargo build --release -p argon-core --features "$FEATURE_FLAGS"
else
  cargo build --release -p argon-core
fi

if [[ -f "target/release/libargon_core.dylib" ]]; then
  HOST_LIB="target/release/libargon_core.dylib"
elif [[ -f "target/release/libargon_core.so" ]]; then
  HOST_LIB="target/release/libargon_core.so"
else
  echo "ERROR: Could not find compiled libargon_core in target/release" >&2
  exit 1
fi

echo "==> [2/3] Generating Kotlin UniFFI bindings from $HOST_LIB..."
mkdir -p bindings/kotlin
cargo run --release -p argon-core --bin uniffi-bindgen -- generate \
  --library "$HOST_LIB" \
  --language kotlin \
  --out-dir bindings/kotlin \
  --metadata-no-deps \
  --no-format

mkdir -p android/app/src/main/java/uniffi/argon_core
cp bindings/kotlin/uniffi/argon_core/argon_core.kt android/app/src/main/java/uniffi/argon_core/argon_core.kt
echo "    Updated bindings/kotlin/uniffi/argon_core/argon_core.kt and android/app/src/main/java/uniffi/argon_core/argon_core.kt"

echo "==> [3/3] Checking cargo-ndk for Android JNI .so build..."
if command -v cargo-ndk >/dev/null 2>&1 && [[ -n "${ANDROID_NDK_HOME:-}" || -n "${NDK_HOME:-}" ]]; then
  if [[ -n "$FEATURE_FLAGS" ]]; then
    cargo ndk -t arm64-v8a -t x86_64 -o android/app/src/main/jniLibs build --release -p argon-core --features "$FEATURE_FLAGS"
  else
    cargo ndk -t arm64-v8a -t x86_64 -o android/app/src/main/jniLibs build --release -p argon-core
  fi
  echo "    Built Android JNI libraries in android/app/src/main/jniLibs"
else
  echo "    NOTE: cargo-ndk / ANDROID_NDK_HOME not configured; skipping .so cross-compile (host bindings generated)."
fi
