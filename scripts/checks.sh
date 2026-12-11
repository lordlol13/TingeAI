#!/usr/bin/env bash
# scripts/checks.sh — automated quality, security invariant, and Web UI checks for TingeAI (Argon)
# Mirrors scripts/checks.ps1 and .github/workflows/ci.yml (docs/MASTER_PLAN.md §6.1 & §6.2).
# Usage: ./scripts/checks.sh [--with-llm]

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

source "$REPO_ROOT/scripts/env.sh"

FEATURE_FLAGS=(--no-default-features)
if [[ "${1:-}" == "--with-llm" ]]; then
    FEATURE_FLAGS=()
fi

echo "==> [1/7] Running cargo test --workspace (${FEATURE_FLAGS[*]:-default llm})..."
cargo test --workspace "${FEATURE_FLAGS[@]}"

echo "==> [2/7] Running cargo test --workspace --features experimental..."
cargo test --workspace "${FEATURE_FLAGS[@]}" --features experimental

echo "==> [3/7] Running cargo clippy --workspace --all-targets -- -D warnings..."
cargo clippy --workspace --all-targets "${FEATURE_FLAGS[@]}" -- -D warnings

echo "==> [4/7] Running cargo clippy --workspace --all-targets --features experimental -- -D warnings..."
cargo clippy --workspace --all-targets "${FEATURE_FLAGS[@]}" --features experimental -- -D warnings

echo "==> [5/7] Running llm_bench and argon_wallet_server --check..."
cargo run --quiet "${FEATURE_FLAGS[@]}" --bin llm_bench
cargo run --quiet "${FEATURE_FLAGS[@]}" --bin argon_wallet_server -- --check

echo "==> [6/7] Checking Web UI scripts (JS syntax & zero-XSS DOM sinks)..."
if command -v node >/dev/null 2>&1; then
    for js_file in ui/*.js; do
        node --check "$js_file"
    done
else
    echo "NOTE: node not found in PATH; skipping JS syntax check (running zero-XSS sink check)." >&2
fi
XSS_SINK_REGEX='(\.[[:space:]]*(innerHTML|outerHTML|insertAdjacentHTML)\b|\[[[:space:]]*["'"'"'](innerHTML|outerHTML|insertAdjacentHTML)["'"'"'][[:space:]]*\])'
if grep -rn -E "$XSS_SINK_REGEX" ui/*.js >/dev/null 2>&1; then
    echo "FAIL [Web XSS]: Unsafe HTML sink found in ui/*.js" >&2
    exit 1
fi
if [[ -d ui/web/src ]]; then
    WEB_XSS_REGEX='(\.[[:space:]]*(innerHTML|outerHTML|insertAdjacentHTML)\b|\[[[:space:]]*["'"'"'](innerHTML|outerHTML|insertAdjacentHTML)["'"'"'][[:space:]]*\]|dangerouslySetInnerHTML)'
    if grep -rn -E "$WEB_XSS_REGEX" ui/web/src --include='*.ts' --include='*.tsx' >/dev/null 2>&1; then
        echo "FAIL [Web XSS]: Unsafe HTML sink found in ui/web/src" >&2
        exit 1
    fi
fi

echo "==> [7/7] Checking static invariants (I-01..I-12) and config sync..."
if [[ -f bindings/kotlin/uniffi/argon_core/argon_core.kt ]]; then
    echo "FAIL [Bindings Hygiene]: Duplicate UniFFI binding found at bindings/kotlin/uniffi/argon_core/argon_core.kt (canonical path is android/app/src/main/java/uniffi/argon_core/argon_core.kt)" >&2
    exit 1
fi
BINDING_FILE="android/app/src/main/java/uniffi/argon_core/argon_core.kt"
if [[ ! -f "$BINDING_FILE" ]]; then
    echo "FAIL [F0.6]: Missing canonical UniFFI binding $BINDING_FILE" >&2
    exit 1
fi
if grep -E "Invest|SavingsGoal|scanBill" "$BINDING_FILE" >/dev/null 2>&1; then
    echo "FAIL [F0.6]: Experimental symbols leaked into $BINDING_FILE" >&2
    exit 1
fi
if grep -rn "RecurringAuto" crates/ >/dev/null 2>&1; then
    echo "FAIL [I-01/F0.12]: RecurringAuto found in crates/" >&2
    exit 1
fi
if grep -E "READ_SMS|READ_CONTACTS" android/app/src/main/AndroidManifest.xml >/dev/null 2>&1; then
    echo "FAIL [F1.5]: Forbidden permissions READ_SMS/READ_CONTACTS found in AndroidManifest.xml" >&2
    exit 1
fi
if grep -rn -E "llm_load|llmLoad" android/app/src/main/java/uz/tingeai/argon/notifications >/dev/null 2>&1; then
    echo "FAIL [I-06]: llm_load/llmLoad referenced in NotificationListenerService package" >&2
    exit 1
fi

for asset_cfg in android/app/src/main/assets/config/*.json; do
    name="$(basename "$asset_cfg")"
    root_cfg="config/$name"
    if [[ ! -f "$root_cfg" ]]; then
        echo "FAIL [Config Sync]: Missing $root_cfg matching $asset_cfg" >&2
        exit 1
    fi
    if ! diff -u --strip-trailing-cr "$root_cfg" "$asset_cfg"; then
        echo "FAIL [Config Sync]: Drift detected between $root_cfg and $asset_cfg" >&2
        exit 1
    fi
done

echo "==> ALL CHECKS PASSED SUCCESSFULLY."
