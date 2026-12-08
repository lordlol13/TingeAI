use crate::analytics::DEFAULT_UZ_TZ_OFFSET_SECS;
use crate::card::mask_pan_in_text;
use crate::config::EngineLimitsConfig;
use crate::contacts::{resolve_recipient_by_alias, resolve_recipient_by_id};
use crate::error::CoreError;
use crate::parser::verify_amount_in_text;
use crate::payment_rail::{
    bank_compatibility_score, build_handoff_instruction, resolve_uzbek_bank,
    ExternalDeepLinkRail, PaymentRail,
};
use crate::types::{
    AuthProof, ExternalPaymentHandoffPayload, HandoffInstruction, PaymentRailKind,
    PendingTransaction, RailMode, ReconcileResult, TransactionReceipt, TxOrigin,
};
use chrono::{Datelike, FixedOffset, NaiveDate, TimeZone, Utc};
use rusqlite::{params, Connection, Transaction, TransactionBehavior};
use sha2::{Digest, Sha256};
use std::time::{SystemTime, UNIX_EPOCH};
use subtle::{Choice, ConstantTimeEq};
use uuid::Uuid;

pub const CONFIRMATION_PUBKEY_META_KEY: &str = "confirmation_pubkey_der_hex";
pub const CONFIRMATION_BIO_PUBKEY_META_KEY: &str = "confirmation_bio_pubkey_der_hex";
pub const RAIL_MODE_META_KEY: &str = "rail_mode";
pub const RECONCILE_WINDOW_MS: i64 = 10 * 60 * 1_000;
pub const HANDOFF_EXPIRY_MS: i64 = 15 * 60 * 1_000;

fn ct_eq_str(a: &str, b: &str) -> bool {
    a.len() == b.len() && bool::from(a.as_bytes().ct_eq(b.as_bytes()))
}

/// Однозначная сериализация с префиксами длины каждого поля (п. 3).
/// Исключает коллизии склейки строк.
pub fn compute_canonical_payload_hash(
    id: &str,
    source_card_id: &str,
    recipient_token: &str,
    amount_tiyin: i64,
    currency: &str,
    expires_at: i64,
) -> String {
    let mut hasher = Sha256::new();

    fn feed_str(hasher: &mut Sha256, field: &str) {
        let bytes = field.as_bytes();
        hasher.update((bytes.len() as u32).to_be_bytes());
        hasher.update(bytes);
    }

    feed_str(&mut hasher, id);
    feed_str(&mut hasher, source_card_id);
    feed_str(&mut hasher, recipient_token);
    hasher.update(8u32.to_be_bytes());
    hasher.update(amount_tiyin.to_be_bytes());
    feed_str(&mut hasher, currency);
    hasher.update(8u32.to_be_bytes());
    hasher.update(expires_at.to_be_bytes());

    hex::encode(hasher.finalize())
}

#[allow(clippy::too_many_arguments)]
pub fn create_transfer_proposal(
    conn: &Connection,
    limits: &EngineLimitsConfig,
    source_card_id: &str,
    recipient_query_ru: &str,
    amount_tiyin: i64,
    raw_source_text: &str,
    origin: TxOrigin,
    now_ts: i64,
) -> Result<PendingTransaction, CoreError> {
    verify_amount_in_text(amount_tiyin, raw_source_text)?;

    let recipient = resolve_recipient_by_alias(conn, recipient_query_ru)?;
    create_pending_tx_direct(
        conn,
        limits,
        source_card_id,
        Some(&recipient.contact_id),
        &format!("{} ({})", recipient.display_name, recipient.card_pan_masked),
        &recipient.card_token,
        amount_tiyin,
        origin,
        now_ts,
    )
}

#[allow(clippy::too_many_arguments)]
pub fn create_transfer_proposal_by_contact_id(
    conn: &Connection,
    limits: &EngineLimitsConfig,
    source_card_id: &str,
    contact_id: &str,
    amount_tiyin: i64,
    raw_source_text: &str,
    origin: TxOrigin,
    now_ts: i64,
) -> Result<PendingTransaction, CoreError> {
    verify_amount_in_text(amount_tiyin, raw_source_text)?;

    let recipient = resolve_recipient_by_id(conn, contact_id)?;
    create_pending_tx_direct(
        conn,
        limits,
        source_card_id,
        Some(&recipient.contact_id),
        &format!("{} ({})", recipient.display_name, recipient.card_pan_masked),
        &recipient.card_token,
        amount_tiyin,
        origin,
        now_ts,
    )
}

#[allow(clippy::too_many_arguments)]
pub fn create_pending_tx_direct(
    conn: &Connection,
    limits: &EngineLimitsConfig,
    source_card_id: &str,
    recipient_contact_id: Option<&str>,
    recipient_display: &str,
    recipient_token: &str,
    amount_tiyin: i64,
    origin: TxOrigin,
    now_ts: i64,
) -> Result<PendingTransaction, CoreError> {
    if amount_tiyin <= 0 {
        return Err(CoreError::InvalidAmount);
    }

    let id = Uuid::new_v4().to_string();
    let currency = "UZS".to_string();
    let expires_at = now_ts + limits.pending_tx_ttl_secs;

    // Любая сумма выше лимита ИЛИ любой перевод кроме мелкой голосовой команды
    // строго требует системной биометрии смартфона / кнопки с подписью.
    let requires_biometric =
        amount_tiyin > limits.voice_confirm_limit_tiyin || origin != TxOrigin::Voice;

    let payload_hash = compute_canonical_payload_hash(
        &id,
        source_card_id,
        recipient_token,
        amount_tiyin,
        &currency,
        expires_at,
    );

    conn.execute(
        "INSERT INTO pending_transactions (
            id, source_origin, source_card_id, recipient_contact_id,
            recipient_display, recipient_token, amount_tiyin, currency,
            requires_biometric, payload_hash, status, created_at, expires_at
        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 'AWAITING_CONFIRMATION', ?11, ?12)",
        params![
            id,
            origin.as_str(),
            source_card_id,
            recipient_contact_id,
            recipient_display,
            recipient_token,
            amount_tiyin,
            currency,
            i32::from(requires_biometric),
            payload_hash,
            now_ts,
            expires_at
        ],
    )?;

    Ok(PendingTransaction {
        id,
        source_origin: origin.as_str().to_string(),
        source_card_id: source_card_id.to_string(),
        recipient_contact_id: recipient_contact_id.map(ToString::to_string),
        recipient_display: recipient_display.to_string(),
        recipient_token: recipient_token.to_string(),
        amount_tiyin,
        currency,
        requires_biometric,
        payload_hash,
        status: "AWAITING_CONFIRMATION".to_string(),
        created_at: now_ts,
        expires_at,
    })
}

pub fn get_pending_tx(conn: &Connection, pending_tx_id: &str) -> Result<PendingTransaction, CoreError> {
    conn.query_row(
        "SELECT id, source_origin, source_card_id, recipient_contact_id,
                recipient_display, recipient_token, amount_tiyin, currency,
                requires_biometric, payload_hash, status, created_at, expires_at
         FROM pending_transactions WHERE id = ?1",
        params![pending_tx_id],
        |r| {
            Ok(PendingTransaction {
                id: r.get(0)?,
                source_origin: r.get(1)?,
                source_card_id: r.get(2)?,
                recipient_contact_id: r.get(3)?,
                recipient_display: r.get(4)?,
                recipient_token: r.get(5)?,
                amount_tiyin: r.get(6)?,
                currency: r.get(7)?,
                requires_biometric: r.get::<_, i32>(8)? != 0,
                payload_hash: r.get(9)?,
                status: r.get(10)?,
                created_at: r.get(11)?,
                expires_at: r.get(12)?,
            })
        },
    )
    .map_err(|_| CoreError::PendingTxNotFound {
        tx_id: pending_tx_id.to_string(),
    })
}

/// Регистрирует публичный ключ подтверждения ECDSA P-256 (DER SPKI или SEC1) в `app_meta` (Q5 / F4.8).
pub fn register_confirmation_public_key(
    conn: &Connection,
    public_key_der: &[u8],
) -> Result<(), CoreError> {
    crate::ecdsa_p256::parse_p256_public_key_der(public_key_der)?;
    let pubkey_hex = hex::encode(public_key_der);
    conn.execute(
        "INSERT OR REPLACE INTO app_meta (key, value) VALUES (?1, ?2)",
        params![CONFIRMATION_PUBKEY_META_KEY, pubkey_hex],
    )?;
    Ok(())
}

/// Регистрирует отдельный публичный ключ биометрического подтверждения ECDSA P-256 (в hex DER SPKI или SEC1)
/// в `app_meta` (`confirmation_bio_pubkey_der_hex`), не перезаписывая стандартный ключ кнопки.
pub fn register_biometric_confirmation_pubkey_hex(
    conn: &Connection,
    pubkey_der_hex: &str,
) -> Result<(), CoreError> {
    let public_key_der =
        hex::decode(pubkey_der_hex.trim()).map_err(|_| CoreError::AuthProofInvalid)?;
    crate::ecdsa_p256::parse_p256_public_key_der(&public_key_der)?;
    let normalized_hex = hex::encode(&public_key_der);
    conn.execute(
        "INSERT OR REPLACE INTO app_meta (key, value) VALUES (?1, ?2)",
        params![CONFIRMATION_BIO_PUBKEY_META_KEY, normalized_hex],
    )?;
    Ok(())
}

pub fn cancel_pending_tx(conn: &Connection, pending_tx_id: &str) -> Result<(), CoreError> {
    let tx = conn.unchecked_transaction()?;
    let current_status: String = tx
        .query_row(
            "SELECT status FROM pending_transactions WHERE id = ?1",
            params![pending_tx_id],
            |r| r.get(0),
        )
        .map_err(|_| CoreError::PendingTxNotFound {
            tx_id: pending_tx_id.to_string(),
        })?;

    if !matches!(
        current_status.as_str(),
        "AWAITING_CONFIRMATION" | "PENDING_HANDOFF"
    ) {
        return Err(CoreError::PendingTxInvalidStatus { current_status });
    }

    tx.execute(
        "UPDATE pending_transactions SET status = 'CANCELLED' WHERE id = ?1",
        params![pending_tx_id],
    )?;
    // Если платёж был инициирован карточкой чата (BILL_DUE_SOON / NEW_BILL_DETECTED),
    // возвращаем карточку в статус ACTIVE, чтобы отменённый счёт оставался доступным.
    tx.execute(
        "UPDATE chat_items
         SET status = 'ACTIVE', pending_tx_id = NULL
         WHERE pending_tx_id = ?1 AND status = 'ACTED'",
        params![pending_tx_id],
    )?;
    tx.commit()?;
    Ok(())
}

pub fn get_rail_mode(conn: &Connection) -> Result<RailMode, CoreError> {
    let raw: Option<String> = conn
        .query_row(
            "SELECT value FROM app_meta WHERE key = ?1",
            params![RAIL_MODE_META_KEY],
            |r| r.get(0),
        )
        .ok();
    Ok(raw
        .as_deref()
        .map(RailMode::from_db)
        .unwrap_or(RailMode::SmartHandoff))
}

pub fn set_rail_mode(conn: &Connection, mode: RailMode) -> Result<(), CoreError> {
    conn.execute(
        "INSERT OR REPLACE INTO app_meta (key, value) VALUES (?1, ?2)",
        params![RAIL_MODE_META_KEY, mode.as_str()],
    )?;
    Ok(())
}

pub struct PreparedTransfer {
    pub row: PendingTransaction,
    pub card_last4: String,
}

enum AuthCheckOutcome {
    Verified {
        row: Box<PendingTransaction>,
        current_balance: i64,
        card_last4: String,
    },
    Expired,
}

fn verify_pending_tx_for_confirmation(
    tx: &Transaction<'_>,
    limits: &EngineLimitsConfig,
    pending_tx_id: &str,
    auth_proof: AuthProof,
    now_ts: i64,
) -> Result<AuthCheckOutcome, CoreError> {
    let row = tx
        .query_row(
            "SELECT id, source_origin, source_card_id, recipient_contact_id,
                    recipient_display, recipient_token, amount_tiyin, currency,
                    requires_biometric, payload_hash, status, created_at, expires_at
             FROM pending_transactions WHERE id = ?1",
            params![pending_tx_id],
            |r| {
                Ok(PendingTransaction {
                    id: r.get(0)?,
                    source_origin: r.get(1)?,
                    source_card_id: r.get(2)?,
                    recipient_contact_id: r.get(3)?,
                    recipient_display: r.get(4)?,
                    recipient_token: r.get(5)?,
                    amount_tiyin: r.get(6)?,
                    currency: r.get(7)?,
                    requires_biometric: r.get::<_, i32>(8)? != 0,
                    payload_hash: r.get(9)?,
                    status: r.get(10)?,
                    created_at: r.get(11)?,
                    expires_at: r.get(12)?,
                })
            },
        )
        .map_err(|_| CoreError::PendingTxNotFound {
            tx_id: pending_tx_id.to_string(),
        })?;

    if row.status != "AWAITING_CONFIRMATION" {
        return Err(CoreError::PendingTxInvalidStatus {
            current_status: row.status,
        });
    }

    if now_ts > row.expires_at {
        tx.execute(
            "UPDATE pending_transactions SET status = 'EXPIRED' WHERE id = ?1",
            params![pending_tx_id],
        )?;
        return Ok(AuthCheckOutcome::Expired);
    }

    if row.amount_tiyin <= 0 {
        return Err(CoreError::InvalidAmount);
    }

    // Пересчитываем канонический payload_hash и requires_biometric в Rust, не доверяя UI (T0.13)
    let expected_hash = compute_canonical_payload_hash(
        &row.id,
        &row.source_card_id,
        &row.recipient_token,
        row.amount_tiyin,
        &row.currency,
        row.expires_at,
    );
    if !ct_eq_str(&expected_hash, &row.payload_hash) {
        return Err(CoreError::PayloadHashMismatch);
    }

    let must_use_biometric =
        row.requires_biometric || row.amount_tiyin > limits.voice_confirm_limit_tiyin;

    match auth_proof {
        AuthProof::VoiceConfirmed {
            signed_payload_hash,
        } => {
            if must_use_biometric {
                return Err(CoreError::BiometricRequired);
            }
            if !ct_eq_str(&signed_payload_hash, &expected_hash) {
                return Err(CoreError::PayloadHashMismatch);
            }
        }
        AuthProof::BiometricOrButtonConfirmed {
            signed_payload_hash,
            keystore_signature_hex,
        } => {
            if !ct_eq_str(&signed_payload_hash, &expected_hash) {
                return Err(CoreError::PayloadHashMismatch);
            }
            let sig_trimmed = keystore_signature_hex.trim();
            if sig_trimmed.is_empty() || ct_eq_str(sig_trimmed, "keystore_fallback_sig") {
                return Err(CoreError::AuthProofInvalid);
            }
            // F4.8 (Q5 = «да»): строго fail-closed проверка криптографической подписи ECDSA P-256
            // над signed_payload_hash — проверяем стандартный и биометрический слоты в app_meta;
            // если ни один ключ не зарегистрирован или подпись не проходит ни по одному ключу, отклоняем.
            let mut key_stmt = tx.prepare(
                "SELECT key, value FROM app_meta WHERE key IN (?1, ?2)",
            )?;
            let registered_keys: Vec<(String, String)> = key_stmt
                .query_map(
                    params![CONFIRMATION_PUBKEY_META_KEY, CONFIRMATION_BIO_PUBKEY_META_KEY],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )?
                .collect::<Result<Vec<_>, _>>()?;
            drop(key_stmt);

            let sig_bytes =
                hex::decode(sig_trimmed).map_err(|_| CoreError::AuthProofInvalid)?;
            let mut verified = Choice::from(0u8);
            let mut valid_slot_count = 0usize;
            for (slot_key, pubkey_hex) in registered_keys {
                let is_known_slot = ct_eq_str(&slot_key, CONFIRMATION_PUBKEY_META_KEY)
                    || ct_eq_str(&slot_key, CONFIRMATION_BIO_PUBKEY_META_KEY);
                if !is_known_slot {
                    continue;
                }
                if let Ok(pubkey_der) = hex::decode(pubkey_hex.trim()) {
                    valid_slot_count += 1;
                    let ok = crate::ecdsa_p256::verify_p256_sha256(
                        &pubkey_der,
                        signed_payload_hash.as_bytes(),
                        &sig_bytes,
                    )
                    .is_ok();
                    verified |= Choice::from(u8::from(ok));
                }
            }
            if valid_slot_count == 0 || !bool::from(verified) {
                return Err(CoreError::AuthProofInvalid);
            }
        }
    }

    // Проверяем баланс карты списания и её last4 (F0.7, T0.7)
    let (current_balance, card_last4): (i64, String) = tx
        .query_row(
            "SELECT balance_tiyin, card_last4 FROM cards WHERE id = ?1",
            params![row.source_card_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .map_err(|_| CoreError::StorageError {
            reason: format!("Карта списания не найдена: {}", row.source_card_id),
        })?;

    let remaining = current_balance
        .checked_sub(row.amount_tiyin)
        .ok_or(CoreError::InsufficientFunds)?;
    if remaining < 0 {
        return Err(CoreError::InsufficientFunds);
    }

    Ok(AuthCheckOutcome::Verified {
        row: Box::new(row),
        current_balance,
        card_last4,
    })
}

/// Фаза 1 подтверждения: проверяет TTL, `payload_hash`, подпись, баланс и переводит `pending_transactions`
/// в `IN_FLIGHT` с резервированием средств до вызова внешней платёжной рельсы без удержания мьютекса БД.
pub fn prepare_and_reserve_tx(
    conn: &mut Connection,
    limits: &EngineLimitsConfig,
    pending_tx_id: &str,
    auth_proof: AuthProof,
    now_ts: i64,
) -> Result<PreparedTransfer, CoreError> {
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;

    let (row, current_balance, card_last4) =
        match verify_pending_tx_for_confirmation(&tx, limits, pending_tx_id, auth_proof, now_ts)? {
            AuthCheckOutcome::Expired => {
                tx.commit()?;
                return Err(CoreError::PendingTxExpired);
            }
            AuthCheckOutcome::Verified {
                row,
                current_balance,
                card_last4,
            } => (*row, current_balance, card_last4),
        };

    let new_balance = current_balance - row.amount_tiyin;

    // Защита от двойного исполнения: переводим статус в IN_FLIGHT и резервируем баланс
    let updated = tx.execute(
        "UPDATE pending_transactions
         SET status = 'IN_FLIGHT'
         WHERE id = ?1 AND status = 'AWAITING_CONFIRMATION'",
        params![pending_tx_id],
    )?;
    if updated != 1 {
        return Err(CoreError::PendingTxInvalidStatus {
            current_status: "CONCURRENT_MODIFICATION".to_string(),
        });
    }

    tx.execute(
        "UPDATE cards SET balance_tiyin = ?1 WHERE id = ?2",
        params![new_balance, row.source_card_id],
    )?;

    tx.commit()?;

    Ok(PreparedTransfer { row, card_last4 })
}

/// Фаза 2 подтверждения: после вызова рельсы финализирует `EXECUTED` + запись в журнал,
/// либо откатывает резерв баланса и возвращает `pending_transactions` в `AWAITING_CONFIRMATION`.
pub fn finalize_or_rollback_tx(
    conn: &mut Connection,
    prepared: PreparedTransfer,
    rail_result: Result<String, CoreError>,
    now_ts: i64,
) -> Result<TransactionReceipt, CoreError> {
    let PreparedTransfer { row, card_last4 } = prepared;
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;

    if let Err(rail_err) = rail_result {
        // Сначала атомарно переводим из IN_FLIGHT, и возвращаем резерв ТОЛЬКО если строка
        // действительно была в IN_FLIGHT — исключает двойной возврат при гонке с crash-recovery.
        let rolled_back = tx.execute(
            "UPDATE pending_transactions
             SET status = 'AWAITING_CONFIRMATION'
             WHERE id = ?1 AND status = 'IN_FLIGHT'",
            params![row.id],
        )?;
        if rolled_back == 1 {
            tx.execute(
                "UPDATE cards SET balance_tiyin = balance_tiyin + ?1 WHERE id = ?2",
                params![row.amount_tiyin, row.source_card_id],
            )?;
        }
        tx.commit()?;
        return Err(rail_err);
    }

    let updated = tx.execute(
        "UPDATE pending_transactions
         SET status = 'EXECUTED'
         WHERE id = ?1 AND status = 'IN_FLIGHT'",
        params![row.id],
    )?;
    if updated != 1 {
        return Err(CoreError::PendingTxInvalidStatus {
            current_status: "IN_FLIGHT_STATE_LOST".to_string(),
        });
    }

    let ledger_tx_id = record_confirmed_outflow_in_tx(
        &tx,
        &row,
        &card_last4,
        "APP",
        None,
        &format!("pending_tx:{}", row.id),
        now_ts,
    )?;

    let new_balance: i64 = tx.query_row(
        "SELECT balance_tiyin FROM cards WHERE id = ?1",
        params![row.source_card_id],
        |r| r.get(0),
    )?;

    tx.commit()?;

    Ok(TransactionReceipt {
        transaction_id: ledger_tx_id,
        pending_tx_id: row.id,
        amount_tiyin: row.amount_tiyin,
        new_balance_tiyin: new_balance,
        executed_at: now_ts,
    })
}

#[allow(clippy::too_many_arguments)]
fn record_confirmed_outflow_in_tx(
    tx: &Transaction<'_>,
    row: &PendingTransaction,
    card_last4: &str,
    source_channel: &str,
    raw_hash: Option<&str>,
    raw_source_masked: &str,
    occurred_at_ts: i64,
) -> Result<String, CoreError> {
    #[cfg(feature = "experimental")]
    let category = if let Some(goal_id) = row.recipient_token.strip_prefix("savings_goal:") {
        tx.execute(
            "UPDATE savings_goals
             SET current_amount_tiyin = current_amount_tiyin + ?1
             WHERE id = ?2",
            params![row.amount_tiyin, goal_id],
        )?;
        "SAVINGS"
    } else if let Some(rest) = row.recipient_token.strip_prefix("investment_product:") {
        let mut parts = rest.splitn(2, ':');
        let product_id = parts.next().unwrap_or("unknown");
        let yield_bps: i64 = parts.next().and_then(|s| s.parse().ok()).unwrap_or(0);
        let pos_id = Uuid::new_v4().to_string();
        tx.execute(
            "INSERT INTO investment_positions (
                id, product_id, title_ru, principal_tiyin, annual_yield_bps_test, status, opened_at
            ) VALUES (?1, ?2, ?3, ?4, ?5, 'ACTIVE', ?6)",
            params![
                pos_id,
                product_id,
                row.recipient_display,
                row.amount_tiyin,
                yield_bps,
                occurred_at_ts
            ],
        )?;
        "INVESTMENT"
    } else {
        advance_recurring_bills_on_payment(tx, &row.recipient_token, occurred_at_ts)?;
        "TRANSFER"
    };

    #[cfg(not(feature = "experimental"))]
    let category = {
        advance_recurring_bills_on_payment(tx, &row.recipient_token, occurred_at_ts)?;
        "TRANSFER"
    };

    let ledger_tx_id = Uuid::new_v4().to_string();
    tx.execute(
        "INSERT INTO transactions (
            id, card_id, card_last4, direction, amount_tiyin, currency,
            category, merchant_or_recipient, source_channel, raw_hash, raw_source_masked, status, occurred_at
        ) VALUES (?1, ?2, ?3, 'OUTFLOW', ?4, ?5, ?6, ?7, ?8, ?9, ?10, 'COMPLETED', ?11)",
        params![
            ledger_tx_id,
            row.source_card_id,
            card_last4,
            row.amount_tiyin,
            row.currency,
            category,
            mask_pan_in_text(&row.recipient_display),
            source_channel,
            raw_hash,
            raw_source_masked,
            occurred_at_ts
        ],
    )?;

    Ok(ledger_tx_id)
}

/// Финализирует/продлевает дату следующего платежа для активных регулярных счетов с данным токеном.
fn clamped_naive_date(year: i32, month: u32, desired_day: u32) -> NaiveDate {
    for day in (1..=desired_day.min(31)).rev() {
        if let Some(d) = NaiveDate::from_ymd_opt(year, month, day) {
            return d;
        }
    }
    NaiveDate::from_ymd_opt(year, month, 1).unwrap_or(NaiveDate::MIN)
}

fn advance_recurring_bills_on_payment(
    tx: &Connection,
    recipient_token: &str,
    now_ts: i64,
) -> Result<(), CoreError> {
    let mut stmt = tx.prepare(
        "SELECT id, due_day_of_month, next_due_at
         FROM recurring_bills
         WHERE recipient_token = ?1 AND is_active = 1",
    )?;
    let bills: Vec<(String, i32, i64)> = stmt
        .query_map(params![recipient_token], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
        .collect::<Result<Vec<_>, _>>()?;

    if bills.is_empty() {
        return Ok(());
    }

    let tz = FixedOffset::east_opt(DEFAULT_UZ_TZ_OFFSET_SECS).expect("valid +05:00 offset");
    for (bill_id, due_day, current_due_at) in bills {
        let anchor_ts = current_due_at.max(now_ts);
        let anchor_local = Utc
            .timestamp_opt(anchor_ts, 0)
            .single()
            .unwrap_or_default()
            .with_timezone(&tz);
        let (next_y, next_m) = if anchor_local.month() == 12 {
            (anchor_local.year() + 1, 1)
        } else {
            (anchor_local.year(), anchor_local.month() + 1)
        };
        let clamped_day = due_day.clamp(1, 31) as u32;
        let next_date = clamped_naive_date(next_y, next_m, clamped_day);
        let next_due_at = next_date
            .and_hms_opt(12, 0, 0)
            .and_then(|dt| dt.and_local_timezone(tz).single())
            .map(|dt| dt.timestamp())
            .unwrap_or_else(|| anchor_ts.saturating_add(30 * 86_400));

        tx.execute(
            "UPDATE recurring_bills
             SET last_paid_at = ?1, next_due_at = ?2
             WHERE id = ?3",
            params![now_ts, next_due_at, bill_id],
        )?;
    }
    Ok(())
}

/// Двухфазно проверяет, резервирует и исполняет транзакцию, не удерживая блокировку БД на время I/O рельсы.
pub fn confirm_and_execute_tx(
    conn: &mut Connection,
    limits: &EngineLimitsConfig,
    rail: &dyn PaymentRail,
    pending_tx_id: &str,
    auth_proof: AuthProof,
    now_ts: i64,
) -> Result<TransactionReceipt, CoreError> {
    let prepared = prepare_and_reserve_tx(conn, limits, pending_tx_id, auth_proof, now_ts)?;
    let rail_res = rail.execute_transfer(
        &prepared.row.id,
        &prepared.row.source_card_id,
        &prepared.row.recipient_token,
        prepared.row.amount_tiyin,
    );
    finalize_or_rollback_tx(conn, prepared, rail_res, now_ts)
}

/// Проверяет P-256 подпись/голосовое подтверждение в SQLCipher, резервирует баланс,
/// строит deep-link payload (`Click` / `Payme` / `Uzum`) из подтверждённой `IN_FLIGHT`-транзакции
/// и финализирует запись в журнале. При ошибке генерации payload — атомарно откатывает резерв.
pub fn prepare_external_handoff(
    conn: &mut Connection,
    limits: &EngineLimitsConfig,
    rail_kind: PaymentRailKind,
    pending_tx_id: &str,
    auth_proof: AuthProof,
    now_ts: i64,
) -> Result<ExternalPaymentHandoffPayload, CoreError> {
    let ext_rail = ExternalDeepLinkRail::new(rail_kind)?;
    let prepared = prepare_and_reserve_tx(conn, limits, pending_tx_id, auth_proof, now_ts)?;
    let mut confirmed_tx = prepared.row.clone();
    confirmed_tx.status = "IN_FLIGHT".to_string();

    let payload_res = ext_rail.build_handoff_from_confirmed_tx(&confirmed_tx);
    let rail_res = match &payload_res {
        Ok(payload) => ext_rail.execute_transfer(
            &prepared.row.id,
            &prepared.row.source_card_id,
            &payload.recipient_masked,
            prepared.row.amount_tiyin,
        ),
        Err(err) => Err(CoreError::PaymentRailError {
            reason: err.to_string(),
        }),
    };

    finalize_or_rollback_tx(conn, prepared, rail_res, now_ts)?;
    payload_res
}

/// Подтверждает `AWAITING_CONFIRMATION` через ECDSA P-256 (или голосовое подтверждение в пределах лимита),
/// проверяет достаточность средств (БЕЗ списания баланса до фактического уведомления банка)
/// и переводит запись в `PENDING_HANDOFF`, возвращая `HandoffInstruction`.
pub fn confirm_and_handoff_tx(
    conn: &mut Connection,
    limits: &EngineLimitsConfig,
    pending_tx_id: &str,
    target_bank: Option<&str>,
    auth_proof: AuthProof,
    now_ms: i64,
) -> Result<HandoffInstruction, CoreError> {
    if now_ms < 0 {
        return Err(CoreError::ConfigError {
            reason: "Отрицательная метка времени now_ms".to_string(),
        });
    }
    let now_ts = now_ms / 1000;
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;

    let row = match verify_pending_tx_for_confirmation(&tx, limits, pending_tx_id, auth_proof, now_ts)? {
        AuthCheckOutcome::Expired => {
            tx.commit()?;
            return Err(CoreError::PendingTxExpired);
        }
        AuthCheckOutcome::Verified { row, .. } => *row,
    };

    let rail_mode = get_rail_mode(&tx)?;
    let mut handoff_row = row.clone();
    handoff_row.status = "PENDING_HANDOFF".to_string();
    let instruction = build_handoff_instruction(&handoff_row, target_bank, now_ms, rail_mode)?;

    let updated = tx.execute(
        "UPDATE pending_transactions
         SET status = 'PENDING_HANDOFF',
             target_bank = ?1,
             handoff_created_at_ms = ?2
         WHERE id = ?3 AND status = 'AWAITING_CONFIRMATION'",
        params![instruction.target_bank, now_ms, pending_tx_id],
    )?;
    if updated != 1 {
        return Err(CoreError::PendingTxInvalidStatus {
            current_status: "CONCURRENT_MODIFICATION".to_string(),
        });
    }

    tx.commit()?;
    Ok(instruction)
}

/// Обновляет выбранный банк для открытой `PENDING_HANDOFF`-заявки (например, при выборе банка в picker-меню)
/// и возвращает обновлённую инструкцию Smart Handoff.
pub fn update_handoff_target_bank(
    conn: &mut Connection,
    pending_tx_id: &str,
    target_bank: &str,
) -> Result<HandoffInstruction, CoreError> {
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let (row, handoff_created_at_ms): (PendingTransaction, i64) = tx
        .query_row(
            "SELECT id, source_origin, source_card_id, recipient_contact_id,
                    recipient_display, recipient_token, amount_tiyin, currency,
                    requires_biometric, payload_hash, status, created_at, expires_at,
                    handoff_created_at_ms
             FROM pending_transactions WHERE id = ?1",
            params![pending_tx_id],
            |r| {
                let created_at: i64 = r.get(11)?;
                let handoff_ms: i64 = r.get(13)?;
                let effective_ms = if handoff_ms > 0 {
                    handoff_ms
                } else {
                    created_at.saturating_mul(1000)
                };
                Ok((
                    PendingTransaction {
                        id: r.get(0)?,
                        source_origin: r.get(1)?,
                        source_card_id: r.get(2)?,
                        recipient_contact_id: r.get(3)?,
                        recipient_display: r.get(4)?,
                        recipient_token: r.get(5)?,
                        amount_tiyin: r.get(6)?,
                        currency: r.get(7)?,
                        requires_biometric: r.get::<_, i32>(8)? != 0,
                        payload_hash: r.get(9)?,
                        status: r.get(10)?,
                        created_at,
                        expires_at: r.get(12)?,
                    },
                    effective_ms,
                ))
            },
        )
        .map_err(|_| CoreError::PendingTxNotFound {
            tx_id: pending_tx_id.to_string(),
        })?;

    if row.status != "PENDING_HANDOFF" {
        return Err(CoreError::PendingTxInvalidStatus {
            current_status: row.status,
        });
    }

    let rail_mode = get_rail_mode(&tx)?;
    let instruction =
        build_handoff_instruction(&row, Some(target_bank), handoff_created_at_ms, rail_mode)?;

    tx.execute(
        "UPDATE pending_transactions SET target_bank = ?1 WHERE id = ?2 AND status = 'PENDING_HANDOFF'",
        params![instruction.target_bank, pending_tx_id],
    )?;
    tx.commit()?;
    Ok(instruction)
}

/// Детерминированный авто-сверитель входящих банковских уведомлений о списании:
/// - Идемпотентен по `raw_hash` (через таблицу `reconciled_notifications`) — дубликат никогда не подтверждает и не списывает повторно.
/// - Ищет открытую `PENDING_HANDOFF` в окне 10 минут (`0 <= timestamp_ms - created_at_ms <= 600_000`) с точным совпадением `amount_uzs`
///   и совместимым банком (или wildcard / выбором другого банка пользователем).
/// - Атомарно переводит `PENDING_HANDOFF` -> `CONFIRMED`, списывает баланс карты, записывает транзакцию и сохраняет `raw_hash`.
pub fn reconcile_incoming_notification(
    conn: &mut Connection,
    bank: &str,
    amount_uzs: i64,
    timestamp_ms: i64,
    raw_hash: &str,
) -> Result<ReconcileResult, CoreError> {
    let clean_hash = raw_hash.trim();
    if clean_hash.is_empty() {
        return Err(CoreError::ConfigError {
            reason: "Пустой raw_hash уведомления для авто-сверки".to_string(),
        });
    }
    if amount_uzs <= 0 {
        return Err(CoreError::InvalidAmount);
    }
    let target_amount_tiyin = amount_uzs
        .checked_mul(100)
        .ok_or(CoreError::InvalidAmount)?;

    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;

    let already_reconciled: bool = tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM reconciled_notifications WHERE raw_hash = ?1)",
        params![clean_hash],
        |r| r.get::<_, i64>(0).map(|v| v != 0),
    )?;
    if already_reconciled {
        tx.commit()?;
        return Ok(ReconcileResult::DuplicateIgnored {
            raw_hash: clean_hash.to_string(),
        });
    }

    let candidates: Vec<(PendingTransaction, String, i64)> = {
        let mut stmt = tx.prepare(
            "SELECT id, source_origin, source_card_id, recipient_contact_id,
                    recipient_display, recipient_token, amount_tiyin, currency,
                    requires_biometric, payload_hash, status, created_at, expires_at,
                    target_bank, handoff_created_at_ms
             FROM pending_transactions
             WHERE status = 'PENDING_HANDOFF' AND amount_tiyin = ?1",
        )?;
        let rows = stmt.query_map(params![target_amount_tiyin], |r| {
            let created_at: i64 = r.get(11)?;
            let handoff_ms: i64 = r.get(14)?;
            let effective_created_ms = if handoff_ms > 0 {
                handoff_ms
            } else {
                created_at.saturating_mul(1000)
            };
            Ok((
                PendingTransaction {
                    id: r.get(0)?,
                    source_origin: r.get(1)?,
                    source_card_id: r.get(2)?,
                    recipient_contact_id: r.get(3)?,
                    recipient_display: r.get(4)?,
                    recipient_token: r.get(5)?,
                    amount_tiyin: r.get(6)?,
                    currency: r.get(7)?,
                    requires_biometric: r.get::<_, i32>(8)? != 0,
                    payload_hash: r.get(9)?,
                    status: r.get(10)?,
                    created_at,
                    expires_at: r.get(12)?,
                },
                r.get::<_, String>(13)?,
                effective_created_ms,
            ))
        })?;
        rows.collect::<Result<Vec<_>, _>>()?
    };

    let best_match = candidates
        .into_iter()
        .filter(|(_, _, created_ms)| {
            timestamp_ms >= *created_ms && (timestamp_ms - *created_ms) <= RECONCILE_WINDOW_MS
        })
        .max_by_key(|(_, target_bank, created_ms)| {
            (bank_compatibility_score(target_bank, bank), *created_ms)
        });

    let Some((row, _, _)) = best_match else {
        tx.commit()?;
        return Ok(ReconcileResult::NoMatch);
    };

    let updated = tx.execute(
        "UPDATE pending_transactions
         SET status = 'CONFIRMED'
         WHERE id = ?1 AND status = 'PENDING_HANDOFF'",
        params![row.id],
    )?;
    if updated != 1 {
        return Err(CoreError::PendingTxInvalidStatus {
            current_status: "CONCURRENT_MODIFICATION".to_string(),
        });
    }

    let (current_balance, card_last4): (i64, String) = tx
        .query_row(
            "SELECT balance_tiyin, card_last4 FROM cards WHERE id = ?1",
            params![row.source_card_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .map_err(|_| CoreError::StorageError {
            reason: format!("Карта списания не найдена: {}", row.source_card_id),
        })?;

    let new_balance = current_balance.saturating_sub(row.amount_tiyin).max(0);
    tx.execute(
        "UPDATE cards SET balance_tiyin = ?1 WHERE id = ?2",
        params![new_balance, row.source_card_id],
    )?;

    let canonical_bank = resolve_uzbek_bank(bank)
        .map(|spec| spec.display_name.to_string())
        .unwrap_or_else(|| bank.trim().to_string());

    let occurred_at_ts = (timestamp_ms / 1000).max(row.created_at);
    let ledger_tx_id = record_confirmed_outflow_in_tx(
        &tx,
        &row,
        &card_last4,
        "SMART_HANDOFF",
        Some(clean_hash),
        &format!("handoff:{canonical_bank}:{}", row.id),
        occurred_at_ts,
    )?;

    tx.execute(
        "INSERT INTO reconciled_notifications (
            raw_hash, bank, amount_uzs, timestamp_ms, pending_tx_id, transaction_id, reconciled_at_ms
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![
            clean_hash,
            canonical_bank,
            amount_uzs,
            timestamp_ms,
            row.id,
            ledger_tx_id,
            timestamp_ms
        ],
    )?;

    tx.commit()?;

    Ok(ReconcileResult::Confirmed {
        pending_tx_id: row.id,
        transaction_id: ledger_tx_id,
        bank: canonical_bank,
        amount_uzs,
        amount_tiyin: row.amount_tiyin,
        new_balance_tiyin: new_balance,
    })
}

/// Помечает неподтверждённые `PENDING_HANDOFF` заявки старше 15 минут (900 000 мс) как `EXPIRED`.
pub fn expire_stale_pending_transfers(conn: &mut Connection, now_ms: i64) -> Result<u32, CoreError> {
    if now_ms < 0 {
        return Ok(0);
    }
    let cutoff_ms = now_ms.saturating_sub(HANDOFF_EXPIRY_MS);
    let updated = conn.execute(
        "UPDATE pending_transactions
         SET status = 'EXPIRED'
         WHERE status = 'PENDING_HANDOFF'
           AND (CASE
                    WHEN handoff_created_at_ms > 0 THEN handoff_created_at_ms
                    ELSE created_at * 1000
                END) < ?1",
        params![cutoff_ms],
    )?;
    Ok(u32::try_from(updated).unwrap_or(u32::MAX))
}

/// Восстанавливает транзакции, застрявшие в статусе `IN_FLIGHT` после аварийного завершения процесса:
/// возвращает зарезервированные средства на `cards.balance_tiyin` и переводит запись
/// в `AWAITING_CONFIRMATION` (или в `EXPIRED`, если срок `expires_at` уже истёк).
pub fn recover_stuck_in_flight_txs(conn: &mut Connection) -> Result<usize, CoreError> {
    let now_ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    recover_stuck_in_flight_txs_at(conn, now_ts)
}

/// Детерминированный вариант восстановления `IN_FLIGHT` транзакций с явным `now_ts` (для тестов и отладки).
pub fn recover_stuck_in_flight_txs_at(
    conn: &mut Connection,
    now_ts: i64,
) -> Result<usize, CoreError> {
    let has_stuck: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM pending_transactions WHERE status = 'IN_FLIGHT')",
        [],
        |r| r.get::<_, i64>(0).map(|v| v != 0),
    )?;
    if !has_stuck {
        return Ok(0);
    }

    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let stuck: Vec<(String, String, i64, i64)> = {
        let mut stmt = tx.prepare(
            "SELECT id, source_card_id, amount_tiyin, expires_at
             FROM pending_transactions
             WHERE status = 'IN_FLIGHT'",
        )?;
        let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))?;
        rows.collect::<Result<Vec<_>, _>>()?
    };

    if stuck.is_empty() {
        return Ok(0);
    }

    let mut recovered = 0usize;
    for (id, source_card_id, amount_tiyin, expires_at) in stuck {
        let next_status = if now_ts > expires_at {
            "EXPIRED"
        } else {
            "AWAITING_CONFIRMATION"
        };
        let updated = tx.execute(
            "UPDATE pending_transactions
             SET status = ?1
             WHERE id = ?2 AND status = 'IN_FLIGHT'",
            params![next_status, id],
        )?;
        if updated == 1 {
            if amount_tiyin > 0 {
                tx.execute(
                    "UPDATE cards SET balance_tiyin = balance_tiyin + ?1 WHERE id = ?2",
                    params![amount_tiyin, source_card_id],
                )?;
            }
            recovered += 1;
        }
    }

    tx.commit()?;
    Ok(recovered)
}

/// Атомарно зачисляет входящий перевод (`INFLOW`) на выбранную карту и создаёт запись в `transactions`.
pub fn record_incoming_transfer(
    conn: &mut Connection,
    card_id: &str,
    sender_display: &str,
    amount_tiyin: i64,
    now_ts: i64,
) -> Result<TransactionReceipt, CoreError> {
    if amount_tiyin <= 0 {
        return Err(CoreError::InvalidAmount);
    }

    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;

    let (current_balance, card_last4): (i64, String) = tx
        .query_row(
            "SELECT balance_tiyin, card_last4 FROM cards WHERE id = ?1",
            params![card_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .map_err(|_| CoreError::StorageError {
            reason: format!("Карта не найдена: {card_id}"),
        })?;

    let new_balance = current_balance.checked_add(amount_tiyin).ok_or_else(|| {
        CoreError::StorageError {
            reason: "Переполнение баланса карты при операции".to_string(),
        }
    })?;
    tx.execute(
        "UPDATE cards SET balance_tiyin = ?1 WHERE id = ?2",
        params![new_balance, card_id],
    )?;

    let ledger_tx_id = Uuid::new_v4().to_string();
    let masked_sender = mask_pan_in_text(sender_display);
    tx.execute(
        "INSERT INTO transactions (
            id, card_id, card_last4, direction, amount_tiyin, currency,
            category, merchant_or_recipient, raw_source_masked, status, occurred_at
        ) VALUES (?1, ?2, ?3, 'INFLOW', ?4, 'UZS', 'TRANSFER', ?5, ?6, 'COMPLETED', ?7)",
        params![
            ledger_tx_id,
            card_id,
            card_last4,
            amount_tiyin,
            masked_sender,
            format!("incoming:{ledger_tx_id}"),
            now_ts
        ],
    )?;

    tx.commit()?;

    Ok(TransactionReceipt {
        transaction_id: ledger_tx_id.clone(),
        pending_tx_id: ledger_tx_id,
        amount_tiyin,
        new_balance_tiyin: new_balance,
        executed_at: now_ts,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::AppConfigs;
    use crate::ecdsa_p256::{derive_spki_for_secret, sign_p256_sha256_der};
    use crate::storage::EncryptedStorage;

    fn test_configs() -> AppConfigs {
        AppConfigs::from_json_strs(
            include_str!("../../../config/test_card_bins.json"),
            include_str!("../../../config/test_notification_rules.json"),
            include_str!("../../../config/test_engine_limits.json"),
        )
        .unwrap()
    }

    #[test]
    fn finalize_rollback_never_double_refunds_after_crash_recovery() {
        let cfg = test_configs();
        let mut storage =
            EncryptedStorage::open(":memory:", b"0123456789abcdef0123456789abcdef").unwrap();
        let now_ts = 1_735_000_000i64;
        let card = crate::card::add_user_card(
            storage.conn(),
            &cfg.bins,
            "8600 4900 0000 0000",
            100_000_000,
            true,
            now_ts,
        )
        .unwrap();

        let secret = [0x77u8; 32];
        let spki = derive_spki_for_secret(&secret).unwrap();
        register_confirmation_public_key(storage.conn(), &spki).unwrap();

        let ptx = create_pending_tx_direct(
            storage.conn(),
            &cfg.limits,
            &card.id,
            None,
            "Тест",
            "tok_test",
            25_000_000,
            TxOrigin::Text,
            now_ts,
        )
        .unwrap();
        let sig = sign_p256_sha256_der(&secret, ptx.payload_hash.as_bytes()).unwrap();
        let prepared = prepare_and_reserve_tx(
            storage.conn_mut(),
            &cfg.limits,
            &ptx.id,
            AuthProof::BiometricOrButtonConfirmed {
                signed_payload_hash: ptx.payload_hash,
                keystore_signature_hex: hex::encode(sig),
            },
            now_ts + 1,
        )
        .unwrap();
        assert_eq!(
            crate::card::get_total_balance_tiyin(storage.conn()).unwrap(),
            75_000_000
        );

        // Simulate crash recovery running first (refunds 25M and moves back to AWAITING_CONFIRMATION)
        let recovered = recover_stuck_in_flight_txs_at(storage.conn_mut(), now_ts + 2).unwrap();
        assert_eq!(recovered, 1);
        assert_eq!(
            crate::card::get_total_balance_tiyin(storage.conn()).unwrap(),
            100_000_000
        );

        // Late rollback from failed rail call MUST NOT refund a second time
        let err = finalize_or_rollback_tx(
            storage.conn_mut(),
            prepared,
            Err(CoreError::PaymentRailError {
                reason: "timeout".to_string(),
            }),
            now_ts + 3,
        );
        assert!(matches!(err, Err(CoreError::PaymentRailError { .. })));
        assert_eq!(
            crate::card::get_total_balance_tiyin(storage.conn()).unwrap(),
            100_000_000
        );
    }

    #[test]
    fn dual_confirmation_pubkeys_coexist_and_verify_independently() {
        let cfg = test_configs();
        let mut storage =
            EncryptedStorage::open(":memory:", b"0123456789abcdef0123456789abcdef").unwrap();
        let now_ts = 1_735_000_000i64;
        let card = crate::card::add_user_card(
            storage.conn(),
            &cfg.bins,
            "8600 4900 0000 0000",
            100_000_000,
            true,
            now_ts,
        )
        .unwrap();

        let std_secret = [0x11u8; 32];
        let bio_secret = [0x22u8; 32];
        let other_secret = [0x33u8; 32];
        let std_spki = derive_spki_for_secret(&std_secret).unwrap();
        let bio_spki = derive_spki_for_secret(&bio_secret).unwrap();

        register_confirmation_public_key(storage.conn(), &std_spki).unwrap();
        register_biometric_confirmation_pubkey_hex(storage.conn(), &hex::encode(&bio_spki))
            .unwrap();

        // Neither slot overwrote the other
        let std_stored: String = storage
            .conn()
            .query_row(
                "SELECT value FROM app_meta WHERE key = ?1",
                params![CONFIRMATION_PUBKEY_META_KEY],
                |r| r.get(0),
            )
            .unwrap();
        let bio_stored: String = storage
            .conn()
            .query_row(
                "SELECT value FROM app_meta WHERE key = ?1",
                params![CONFIRMATION_BIO_PUBKEY_META_KEY],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(std_stored, hex::encode(&std_spki));
        assert_eq!(bio_stored, hex::encode(&bio_spki));
        assert_ne!(std_stored, bio_stored);

        // Signature from biometric key succeeds
        let ptx_bio = create_pending_tx_direct(
            storage.conn(),
            &cfg.limits,
            &card.id,
            None,
            "Био тест",
            "tok_bio",
            10_000_000,
            TxOrigin::Text,
            now_ts,
        )
        .unwrap();
        let sig_bio = sign_p256_sha256_der(&bio_secret, ptx_bio.payload_hash.as_bytes()).unwrap();
        let rail = crate::rails::MockLedgerRail::new(0);
        let r1 = confirm_and_execute_tx(
            storage.conn_mut(),
            &cfg.limits,
            &rail,
            &ptx_bio.id,
            AuthProof::BiometricOrButtonConfirmed {
                signed_payload_hash: ptx_bio.payload_hash,
                keystore_signature_hex: hex::encode(sig_bio),
            },
            now_ts + 1,
        )
        .unwrap();
        assert_eq!(r1.new_balance_tiyin, 90_000_000);

        // Signature from standard key still succeeds
        let ptx_std = create_pending_tx_direct(
            storage.conn(),
            &cfg.limits,
            &card.id,
            None,
            "Кнопка тест",
            "tok_std",
            10_000_000,
            TxOrigin::Text,
            now_ts + 2,
        )
        .unwrap();
        let sig_std = sign_p256_sha256_der(&std_secret, ptx_std.payload_hash.as_bytes()).unwrap();
        let r2 = confirm_and_execute_tx(
            storage.conn_mut(),
            &cfg.limits,
            &rail,
            &ptx_std.id,
            AuthProof::BiometricOrButtonConfirmed {
                signed_payload_hash: ptx_std.payload_hash.clone(),
                keystore_signature_hex: hex::encode(sig_std),
            },
            now_ts + 3,
        )
        .unwrap();
        assert_eq!(r2.new_balance_tiyin, 80_000_000);

        // Signature from unregistered third key fails
        let ptx_bad = create_pending_tx_direct(
            storage.conn(),
            &cfg.limits,
            &card.id,
            None,
            "Чужой ключ",
            "tok_bad",
            10_000_000,
            TxOrigin::Text,
            now_ts + 4,
        )
        .unwrap();
        let sig_bad = sign_p256_sha256_der(&other_secret, ptx_bad.payload_hash.as_bytes()).unwrap();
        let err = confirm_and_execute_tx(
            storage.conn_mut(),
            &cfg.limits,
            &rail,
            &ptx_bad.id,
            AuthProof::BiometricOrButtonConfirmed {
                signed_payload_hash: ptx_bad.payload_hash,
                keystore_signature_hex: hex::encode(sig_bad),
            },
            now_ts + 5,
        );
        assert!(matches!(err, Err(CoreError::AuthProofInvalid)));
    }
}
