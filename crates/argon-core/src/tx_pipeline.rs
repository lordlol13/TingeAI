use crate::card::mask_pan_in_text;
use crate::config::EngineLimitsConfig;
use crate::contacts::{resolve_recipient_by_alias, resolve_recipient_by_id};
use crate::error::CoreError;
use crate::parser::verify_amount_in_text;
use crate::rails::PaymentRail;
use crate::types::{AuthProof, PendingTransaction, TransactionReceipt, TxOrigin};
use rusqlite::{params, Connection, TransactionBehavior};
use sha2::{Digest, Sha256};
use uuid::Uuid;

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
        "INSERT OR REPLACE INTO app_meta (key, value) VALUES ('confirmation_pubkey_der_hex', ?1)",
        params![pubkey_hex],
    )?;
    Ok(())
}

pub fn cancel_pending_tx(conn: &Connection, pending_tx_id: &str) -> Result<(), CoreError> {
    let current_status: String = conn
        .query_row(
            "SELECT status FROM pending_transactions WHERE id = ?1",
            params![pending_tx_id],
            |r| r.get(0),
        )
        .map_err(|_| CoreError::PendingTxNotFound {
            tx_id: pending_tx_id.to_string(),
        })?;

    if current_status != "AWAITING_CONFIRMATION" {
        return Err(CoreError::PendingTxInvalidStatus { current_status });
    }

    conn.execute(
        "UPDATE pending_transactions SET status = 'CANCELLED' WHERE id = ?1",
        params![pending_tx_id],
    )?;
    Ok(())
}

/// Атомарно проверяет и исполняет транзакцию внутри одной IMMEDIATE-транзакции БД (п. 4, F0.7).
pub fn confirm_and_execute_tx(
    conn: &mut Connection,
    limits: &EngineLimitsConfig,
    rail: &dyn PaymentRail,
    pending_tx_id: &str,
    auth_proof: AuthProof,
    now_ts: i64,
) -> Result<TransactionReceipt, CoreError> {
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;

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
        tx.commit()?;
        return Err(CoreError::PendingTxExpired);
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
    if expected_hash != row.payload_hash {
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
            if signed_payload_hash != expected_hash {
                return Err(CoreError::PayloadHashMismatch);
            }
        }
        AuthProof::BiometricOrButtonConfirmed {
            signed_payload_hash,
            keystore_signature_hex,
        } => {
            if signed_payload_hash != expected_hash {
                return Err(CoreError::PayloadHashMismatch);
            }
            let sig_trimmed = keystore_signature_hex.trim();
            if sig_trimmed.is_empty() {
                return Err(CoreError::AuthProofInvalid);
            }
            // F4.8 (Q5 = «да»): если в app_meta зарегистрирован публичный ключ ECDSA P-256,
            // проверяем криптографическую подпись над signed_payload_hash
            let registered_pubkey_hex: Option<String> = tx
                .query_row(
                    "SELECT value FROM app_meta WHERE key = 'confirmation_pubkey_der_hex'",
                    [],
                    |r| r.get(0),
                )
                .ok();
            if let Some(pubkey_hex) = registered_pubkey_hex {
                let pubkey_der =
                    hex::decode(pubkey_hex).map_err(|_| CoreError::AuthProofInvalid)?;
                let sig_bytes =
                    hex::decode(sig_trimmed).map_err(|_| CoreError::AuthProofInvalid)?;
                crate::ecdsa_p256::verify_p256_sha256(
                    &pubkey_der,
                    signed_payload_hash.as_bytes(),
                    &sig_bytes,
                )?;
            }
        }
    }

    // Проверяем баланс карты списания и её last4 (F0.7, T0.7)
    let (current_balance, card_last4): (i64, String) = tx.query_row(
        "SELECT balance_tiyin, card_last4 FROM cards WHERE id = ?1",
        params![row.source_card_id],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;

    if current_balance < row.amount_tiyin {
        return Err(CoreError::InsufficientFunds);
    }

    // Защита от двойного исполнения: условный UPDATE со сверкой текущего статуса
    let updated = tx.execute(
        "UPDATE pending_transactions
         SET status = 'EXECUTED'
         WHERE id = ?1 AND status = 'AWAITING_CONFIRMATION'",
        params![pending_tx_id],
    )?;
    if updated != 1 {
        return Err(CoreError::PendingTxInvalidStatus {
            current_status: "CONCURRENT_MODIFICATION".to_string(),
        });
    }

    // Вызываем платёжную рельсу. При ошибке транзакция БД откатится автоматически при drop(tx)
    let _rail_ref = rail.execute_transfer(
        &row.id,
        &row.source_card_id,
        &row.recipient_token,
        row.amount_tiyin,
    )?;

    let new_balance = current_balance - row.amount_tiyin;
    tx.execute(
        "UPDATE cards SET balance_tiyin = ?1 WHERE id = ?2",
        params![new_balance, row.source_card_id],
    )?;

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
                now_ts
            ],
        )?;
        "INVESTMENT"
    } else {
        tx.execute(
            "UPDATE recurring_bills SET last_paid_at = ?1 WHERE recipient_token = ?2",
            params![now_ts, row.recipient_token],
        )?;
        "TRANSFER"
    };

    #[cfg(not(feature = "experimental"))]
    let category = {
        tx.execute(
            "UPDATE recurring_bills SET last_paid_at = ?1 WHERE recipient_token = ?2",
            params![now_ts, row.recipient_token],
        )?;
        "TRANSFER"
    };

    let ledger_tx_id = Uuid::new_v4().to_string();
    tx.execute(
        "INSERT INTO transactions (
            id, card_id, card_last4, direction, amount_tiyin, currency,
            category, merchant_or_recipient, raw_source_masked, status, occurred_at
        ) VALUES (?1, ?2, ?3, 'OUTFLOW', ?4, ?5, ?6, ?7, ?8, 'COMPLETED', ?9)",
        params![
            ledger_tx_id,
            row.source_card_id,
            card_last4,
            row.amount_tiyin,
            row.currency,
            category,
            mask_pan_in_text(&row.recipient_display),
            format!("pending_tx:{}", row.id),
            now_ts
        ],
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

    let new_balance = current_balance + amount_tiyin;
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
