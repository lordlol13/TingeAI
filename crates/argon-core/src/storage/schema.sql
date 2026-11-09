PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS cards (
    id TEXT PRIMARY KEY,
    pan_masked TEXT NOT NULL,
    card_last4 TEXT NOT NULL,
    network TEXT NOT NULL,
    issuer_name TEXT,
    balance_tiyin INTEGER NOT NULL DEFAULT 0,
    is_default INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS contacts (
    id TEXT PRIMARY KEY,
    display_name TEXT NOT NULL,
    card_pan_masked TEXT NOT NULL,
    card_token TEXT NOT NULL,
    network TEXT NOT NULL,
    created_at INTEGER NOT NULL
);

-- Уникальность в паре (contact_id, alias_normalized) для поддержки неоднозначных алиасов (п. 12)
CREATE TABLE IF NOT EXISTS contact_aliases (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    contact_id TEXT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
    alias_normalized TEXT NOT NULL,
    UNIQUE(contact_id, alias_normalized)
);

CREATE INDEX IF NOT EXISTS idx_contact_aliases_lookup
    ON contact_aliases(alias_normalized);

CREATE TABLE IF NOT EXISTS transactions (
    id TEXT PRIMARY KEY,
    card_id TEXT REFERENCES cards(id),
    card_last4 TEXT NOT NULL,
    direction TEXT NOT NULL,
    amount_tiyin INTEGER NOT NULL,
    currency TEXT NOT NULL DEFAULT 'UZS',
    category TEXT NOT NULL,
    merchant_or_recipient TEXT NOT NULL,
    raw_source_masked TEXT,
    status TEXT NOT NULL,
    occurred_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_transactions_dedup
    ON transactions(amount_tiyin, card_last4, occurred_at);

-- Регулярные платежи без автооплаты (п. 1)
CREATE TABLE IF NOT EXISTS recurring_bills (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    category TEXT NOT NULL,
    recipient_token TEXT NOT NULL,
    expected_amount_tiyin INTEGER NOT NULL,
    due_day_of_month INTEGER NOT NULL,
    next_due_at INTEGER NOT NULL,
    last_paid_at INTEGER
);

CREATE TABLE IF NOT EXISTS pending_transactions (
    id TEXT PRIMARY KEY,
    source_origin TEXT NOT NULL,
    source_card_id TEXT NOT NULL REFERENCES cards(id),
    recipient_contact_id TEXT REFERENCES contacts(id),
    recipient_display TEXT NOT NULL,
    recipient_token TEXT NOT NULL,
    amount_tiyin INTEGER NOT NULL,
    currency TEXT NOT NULL DEFAULT 'UZS',
    requires_biometric INTEGER NOT NULL,
    payload_hash TEXT NOT NULL,
    status TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS chat_items (
    id TEXT PRIMARY KEY,
    role TEXT NOT NULL,
    trigger_kind TEXT,
    trigger_ref_id TEXT,
    trigger_scope TEXT,
    body_text TEXT NOT NULL,
    structured_payload_json TEXT,
    status TEXT NOT NULL,
    remind_at INTEGER,
    pending_tx_id TEXT REFERENCES pending_transactions(id),
    created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS suppressed_triggers (
    trigger_kind TEXT NOT NULL,
    trigger_scope TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (trigger_kind, trigger_scope)
);

-- Цели накопления и умное перераспределение остатков
CREATE TABLE IF NOT EXISTS savings_goals (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    target_amount_tiyin INTEGER NOT NULL,
    current_amount_tiyin INTEGER NOT NULL DEFAULT 0,
    auto_suggest_excess INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL
);

-- Консервативные инвестиции и вклады (TEST_DATA)
CREATE TABLE IF NOT EXISTS investment_positions (
    id TEXT PRIMARY KEY,
    product_id TEXT NOT NULL,
    title_ru TEXT NOT NULL,
    principal_tiyin INTEGER NOT NULL,
    annual_yield_bps_test INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'ACTIVE',
    opened_at INTEGER NOT NULL
);

-- Распознанные счета и чеки по фото / Soliq QR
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
