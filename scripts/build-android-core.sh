#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
source "$SCRIPT_DIR/env.sh"

cd "$REPO_ROOT"

FEATURE_FLAGS="${ARGON_CARGO_FEATURES:-}"
ANDROID_ABIS="${ARGON_ANDROID_ABIS:-arm64-v8a}"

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

echo "==> [3/3] Checking cargo-ndk for Android JNI .so build (ABIs: $ANDROID_ABIS)..."
NDK_DIR="${ANDROID_NDK_HOME:-${NDK_HOME:-}}"
if command -v cargo-ndk >/dev/null 2>&1 && [[ -n "$NDK_DIR" ]]; then
  LLVM_STRIP=""
  if command -v llvm-strip >/dev/null 2>&1; then
    LLVM_STRIP="$(command -v llvm-strip)"
  else
    LLVM_STRIP="$(find "$NDK_DIR/toolchains/llvm/prebuilt" -maxdepth 3 -type f \( -name 'llvm-strip' -o -name 'llvm-strip.exe' \) 2>/dev/null | head -n 1 || true)"
  fi

  for abi in $ANDROID_ABIS; do
    if [[ "$abi" == "arm64-v8a" ]]; then
      export GGML_CPU_KLEIDIAI="${GGML_CPU_KLEIDIAI:-ON}"
      export GGML_CPU_ARM_ARCH="${GGML_CPU_ARM_ARCH:-armv8.2-a+dotprod}"
    else
      unset GGML_CPU_KLEIDIAI || true
      unset GGML_CPU_ARM_ARCH || true
    fi
    if [[ -n "$FEATURE_FLAGS" ]]; then
      cargo ndk -t "$abi" -P "${ANDROID_API_LEVEL:-26}" -o android/app/src/main/jniLibs build --lib --release -p argon-core --features "$FEATURE_FLAGS"
    else
      cargo ndk -t "$abi" -P "${ANDROID_API_LEVEL:-26}" -o android/app/src/main/jniLibs build --lib --release -p argon-core
    fi

    SO_PATH="android/app/src/main/jniLibs/$abi/libargon_core.so"
    SYM_DIR="target/android-symbols/$abi"
    if [[ -f "$SO_PATH" ]]; then
      mkdir -p "$SYM_DIR"
      cp "$SO_PATH" "$SYM_DIR/libargon_core.unstripped.so"
      BEFORE_BYTES=$(wc -c < "$SO_PATH" | tr -d ' ')
      if [[ -n "$LLVM_STRIP" ]]; then
        "$LLVM_STRIP" --strip-unneeded "$SO_PATH"
        AFTER_BYTES=$(wc -c < "$SO_PATH" | tr -d ' ')
        echo "    Stripped $SO_PATH: ${BEFORE_BYTES} B -> ${AFTER_BYTES} B (unstripped saved in $SYM_DIR/libargon_core.unstripped.so)"
      else
        echo "    WARNING: llvm-strip not found; kept unstripped $SO_PATH (${BEFORE_BYTES} B)" >&2
      fi
    fi
  done
  echo "    Built Android JNI libraries in android/app/src/main/jniLibs"
else
  echo "    NOTE: cargo-ndk / ANDROID_NDK_HOME not configured; skipping .so cross-compile (host bindings generated)."
fi
