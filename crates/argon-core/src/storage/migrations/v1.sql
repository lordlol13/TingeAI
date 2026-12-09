PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS app_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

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

-- Уникальность в паре (contact_id, alias_normalized) для поддержки неоднозначных алиасов
CREATE TABLE IF NOT EXISTS contact_aliases (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    contact_id TEXT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
    alias_normalized TEXT NOT NULL,
    is_generated INTEGER NOT NULL DEFAULT 0,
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
    source_channel TEXT NOT NULL DEFAULT 'APP',
    raw_hash TEXT,
    raw_source_masked TEXT,
    status TEXT NOT NULL,
    occurred_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_transactions_dedup
    ON transactions(amount_tiyin, card_last4, occurred_at);

CREATE INDEX IF NOT EXISTS idx_transactions_outflow_occurred
    ON transactions(direction, status, occurred_at);

CREATE INDEX IF NOT EXISTS idx_transactions_occurred_desc
    ON transactions(occurred_at DESC);

CREATE INDEX IF NOT EXISTS idx_transactions_card_occurred
    ON transactions(card_id, occurred_at DESC);

CREATE INDEX IF NOT EXISTS idx_transactions_last4_occurred
    ON transactions(card_last4, occurred_at DESC);

CREATE TABLE IF NOT EXISTS ingest_events (
    id TEXT PRIMARY KEY,
    source_channel TEXT NOT NULL,
    source_package TEXT NOT NULL,
    raw_hash TEXT NOT NULL,
    outcome TEXT NOT NULL,
    received_at INTEGER NOT NULL
);

-- Регулярные платежи без автооплаты
CREATE TABLE IF NOT EXISTS recurring_bills (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    category TEXT NOT NULL,
    recipient_display TEXT NOT NULL DEFAULT '',
    recipient_token TEXT NOT NULL,
    expected_amount_tiyin INTEGER NOT NULL,
    due_day_of_month INTEGER NOT NULL,
    next_due_at INTEGER NOT NULL,
    last_paid_at INTEGER,
    is_active INTEGER NOT NULL DEFAULT 1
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
    expires_at INTEGER NOT NULL,
    target_bank TEXT NOT NULL DEFAULT '',
    handoff_created_at_ms INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_pending_tx_status
    ON pending_transactions(status);

CREATE INDEX IF NOT EXISTS idx_pending_tx_status_created
    ON pending_transactions(status, handoff_created_at_ms);

CREATE INDEX IF NOT EXISTS idx_pending_tx_status_amount
    ON pending_transactions(status, amount_tiyin);

CREATE INDEX IF NOT EXISTS idx_pending_tx_source_card
    ON pending_transactions(source_card_id);

CREATE INDEX IF NOT EXISTS idx_pending_tx_recipient_contact
    ON pending_transactions(recipient_contact_id);

CREATE TABLE IF NOT EXISTS reconciled_notifications (
    raw_hash TEXT PRIMARY KEY,
    bank TEXT NOT NULL,
    amount_uzs INTEGER NOT NULL,
    timestamp_ms INTEGER NOT NULL,
    pending_tx_id TEXT REFERENCES pending_transactions(id) ON DELETE SET NULL,
    transaction_id TEXT,
    reconciled_at_ms INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_reconciled_notifications_pending_tx
    ON reconciled_notifications(pending_tx_id);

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

CREATE INDEX IF NOT EXISTS idx_chat_items_status_remind
    ON chat_items(status, remind_at);

CREATE INDEX IF NOT EXISTS idx_chat_items_trigger_lookup
    ON chat_items(trigger_kind, trigger_ref_id, status);

CREATE INDEX IF NOT EXISTS idx_chat_items_pending_tx
    ON chat_items(pending_tx_id);

CREATE TABLE IF NOT EXISTS suppressed_triggers (
    trigger_kind TEXT NOT NULL,
    trigger_scope TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (trigger_kind, trigger_scope)
);

CREATE TABLE IF NOT EXISTS network_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    host TEXT NOT NULL,
    purpose TEXT NOT NULL,
    bytes INTEGER NOT NULL,
    ts INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_network_log_ts_id
    ON network_log(ts DESC, id DESC);

CREATE TABLE IF NOT EXISTS models (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    path TEXT NOT NULL,
    sha256 TEXT NOT NULL,
    size_bytes INTEGER NOT NULL,
    license TEXT NOT NULL DEFAULT '',
    registered_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS speaker_profile (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    model_id TEXT NOT NULL,
    dim INTEGER NOT NULL,
    centroid BLOB NOT NULL,
    threshold REAL NOT NULL,
    samples INTEGER NOT NULL,
    created_at INTEGER NOT NULL
);

INSERT OR IGNORE INTO app_meta (key, value) VALUES ('schema_version', '1');
PRAGMA user_version = 1;
