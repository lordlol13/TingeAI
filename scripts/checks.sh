#!/usr/bin/env bash
# scripts/checks.sh — автоматические проверки качества и инвариантов TingeAI (Argon)
# Согласно docs/MASTER_PLAN.md §6.1 и §6.2.

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

source "$REPO_ROOT/scripts/env.sh"

echo "==> [1/6] Running cargo test --workspace (MVP default features)..."
cargo test --workspace

echo "==> [2/6] Running cargo test --workspace --features experimental..."
cargo test --workspace --features experimental

echo "==> [3/6] Running cargo clippy --workspace --all-targets -- -D warnings..."
cargo clippy --workspace --all-targets -- -D warnings

echo "==> [4/6] Running cargo clippy --workspace --all-targets --features experimental -- -D warnings..."
cargo clippy --workspace --all-targets --features experimental -- -D warnings

echo "==> [5/6] Running llm_bench on fixtures/llm_eval_ru.jsonl..."
cargo run --quiet --bin llm_bench

echo "==> [6/6] Checking static invariants (I-01..I-12)..."
if grep -E "Invest|SavingsGoal|scanBill" bindings/kotlin/uniffi/argon_core/argon_core.kt >/dev/null 2>&1; then
    echo "FAIL [F0.6]: Experimental symbols leaked into bindings/kotlin/uniffi/argon_core/argon_core.kt" >&2
    exit 1
fi
if grep -rn "RecurringAuto" crates/ >/dev/null 2>&1; then
    echo "FAIL [F0.12]: RecurringAuto found in crates/" >&2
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

echo "==> ALL CHECKS PASSED SUCCESSFULLY."
