-- Экспериментальные таблицы (вне MVP, применяются только при сборке с `--features experimental`)

CREATE TABLE IF NOT EXISTS savings_goals (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    target_amount_tiyin INTEGER NOT NULL,
    current_amount_tiyin INTEGER NOT NULL DEFAULT 0,
    auto_suggest_excess INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS investment_positions (
    id TEXT PRIMARY KEY,
    product_id TEXT NOT NULL,
    title_ru TEXT NOT NULL,
    principal_tiyin INTEGER NOT NULL,
    annual_yield_bps_test INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'ACTIVE',
    opened_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS scanned_bills (
    id TEXT PRIMARY KEY,
    source_kind TEXT NOT NULL,
    merchant TEXT NOT NULL,
    category TEXT NOT NULL,
    amount_tiyin INTEGER NOT NULL,
    fiscal_sign TEXT,
    raw_text_masked TEXT NOT NULL,
    pending_tx_id TEXT REFERENCES pending_transactions(id),
    created_at INTEGER NOT NULL
);
