#!/usr/bin/env bash
# scripts/env.sh — окружение сборки для macOS / Linux (F0.1)
export PATH="$HOME/.cargo/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"

if ! command -v cargo >/dev/null 2>&1; then
    echo "ERROR: cargo не найден в PATH" >&2
    return 1 2>/dev/null || exit 1
fi

if [ -d "$HOME/Library/Android/sdk" ] && [ -z "${ANDROID_HOME:-}" ]; then
    export ANDROID_HOME="$HOME/Library/Android/sdk"
fi

echo "Argon build env ready: $(cargo --version) | $(rustc --version)"
