#![allow(linker_messages)]

use argon_core::ecdsa_p256::derive_spki_and_sign_for_test;
use argon_core::error::CoreError;
use argon_core::storage::EncryptedStorage;
use argon_core::types::{
    AuthProof, ConfirmTransferOutcome, RailMode, ReconcileResult, TxOrigin,
};
use argon_core::ArgonCore;
use rusqlite::Connection;
use std::collections::HashMap;
use std::path::PathBuf;

fn new_test_core_at(db_path: &str) -> ArgonCore {
    ArgonCore::new(
        db_path.to_string(),
        b"0123456789abcdef0123456789abcdef".to_vec(),
        include_str!("../../../config/test_card_bins.json").to_string(),
        include_str!("../../../config/test_notification_rules.json").to_string(),
        include_str!("../../../config/test_engine_limits.json").to_string(),
    )
    .expect("ArgonCore init")
}

fn new_mem_core() -> ArgonCore {
    new_test_core_at(":memory:")
}

fn temp_db_path(name: &str) -> PathBuf {
    let mut p = std::env::temp_dir();
    p.push(format!(
        "argon_smart_handoff_{name}_{}.db",
        uuid::Uuid::new_v4()
    ));
    p
}

#[test]
fn test_verified_uzbek_bank_registry_exact_packages() {
    let core = new_mem_core();
    let banks = core.supported_uzbek_banks();
    assert_eq!(banks.len(), 6);

    let map: HashMap<String, String> = banks
        .into_iter()
        .map(|b| (b.display_name, b.package_name))
        .collect();

    assert_eq!(
        map.get("Uzum Bank").map(String::as_str),
        Some("uz.kapitalbank.android")
    );
    assert_eq!(map.get("Payme").map(String::as_str), Some("uz.dida.payme"));
    assert_eq!(
        map.get("Click SuperApp").map(String::as_str),
        Some("air.com.ssdsoftwaresolutions.clickuz")
    );
    assert_eq!(
        map.get("TBC UZ").map(String::as_str),
        Some("ge.space.app.uzbekistan")
    );
    assert_eq!(
        map.get("AVO Bank").map(String::as_str),
        Some("uz.avo.app")
    );
    assert_eq!(
        map.get("Paynet").map(String::as_str),
        Some("uz.paynet.flagship_mobile")
    );
}

#[test]
fn test_rail_mode_defaults_to_smart_handoff_and_persists_in_sqlcipher() {
    let db_path = temp_db_path("rail_mode_persist");
    let db_str = db_path.to_string_lossy().to_string();

    {
        let core = new_test_core_at(&db_str);
        assert_eq!(core.get_rail_mode().unwrap(), RailMode::SmartHandoff);

        core.set_rail_mode(RailMode::Demo).unwrap();
        assert_eq!(core.get_rail_mode().unwrap(), RailMode::Demo);
    }

    {
        let reopened = new_test_core_at(&db_str);
        assert_eq!(reopened.get_rail_mode().unwrap(), RailMode::Demo);

        reopened.set_rail_mode(RailMode::SmartHandoff).unwrap();
        assert_eq!(reopened.get_rail_mode().unwrap(), RailMode::SmartHandoff);
    }

    let _ = std::fs::remove_file(&db_path);
}

#[test]
fn test_existing_v1_db_migrates_cleanly_without_breaking_user_version() {
    let db_path = temp_db_path("legacy_v1_migrate");
    let db_str = db_path.to_string_lossy().to_string();
    let key = b"0123456789abcdef0123456789abcdef";

    // Create a legacy v1 SQLCipher DB without target_bank / handoff_created_at_ms / reconciled_notifications
    {
        let conn = Connection::open(&db_str).unwrap();
        let hex_key = hex::encode(key);
        conn.execute_batch(&format!("PRAGMA key = \"x'{hex_key}'\";"))
            .unwrap();
        conn.execute_batch(
            "PRAGMA foreign_keys = ON;
             CREATE TABLE app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
             CREATE TABLE cards (id TEXT PRIMARY KEY, pan_masked TEXT NOT NULL, card_last4 TEXT NOT NULL, network TEXT NOT NULL, issuer_name TEXT, balance_tiyin INTEGER NOT NULL DEFAULT 0, is_default INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
             CREATE TABLE contacts (id TEXT PRIMARY KEY, display_name TEXT NOT NULL, card_pan_masked TEXT NOT NULL, card_token TEXT NOT NULL, network TEXT NOT NULL, created_at INTEGER NOT NULL);
             CREATE TABLE contact_aliases (id INTEGER PRIMARY KEY AUTOINCREMENT, contact_id TEXT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE, alias_normalized TEXT NOT NULL, is_generated INTEGER NOT NULL DEFAULT 0, UNIQUE(contact_id, alias_normalized));
             CREATE TABLE transactions (id TEXT PRIMARY KEY, card_id TEXT REFERENCES cards(id), card_last4 TEXT NOT NULL, direction TEXT NOT NULL, amount_tiyin INTEGER NOT NULL, currency TEXT NOT NULL DEFAULT 'UZS', category TEXT NOT NULL, merchant_or_recipient TEXT NOT NULL, source_channel TEXT NOT NULL DEFAULT 'APP', raw_hash TEXT, raw_source_masked TEXT, status TEXT NOT NULL, occurred_at INTEGER NOT NULL);
             CREATE TABLE ingest_events (id TEXT PRIMARY KEY, source_channel TEXT NOT NULL, source_package TEXT NOT NULL, raw_hash TEXT NOT NULL, outcome TEXT NOT NULL, received_at INTEGER NOT NULL);
             CREATE TABLE recurring_bills (id TEXT PRIMARY KEY, title TEXT NOT NULL, category TEXT NOT NULL, recipient_display TEXT NOT NULL DEFAULT '', recipient_token TEXT NOT NULL, expected_amount_tiyin INTEGER NOT NULL, due_day_of_month INTEGER NOT NULL, next_due_at INTEGER NOT NULL, last_paid_at INTEGER, is_active INTEGER NOT NULL DEFAULT 1);
             CREATE TABLE pending_transactions (id TEXT PRIMARY KEY, source_origin TEXT NOT NULL, source_card_id TEXT NOT NULL REFERENCES cards(id), recipient_contact_id TEXT REFERENCES contacts(id), recipient_display TEXT NOT NULL, recipient_token TEXT NOT NULL, amount_tiyin INTEGER NOT NULL, currency TEXT NOT NULL DEFAULT 'UZS', requires_biometric INTEGER NOT NULL, payload_hash TEXT NOT NULL, status TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL);
             CREATE TABLE chat_items (id TEXT PRIMARY KEY, role TEXT NOT NULL, trigger_kind TEXT, trigger_ref_id TEXT, trigger_scope TEXT, body_text TEXT NOT NULL, structured_payload_json TEXT, status TEXT NOT NULL, remind_at INTEGER, pending_tx_id TEXT REFERENCES pending_transactions(id), created_at INTEGER NOT NULL);
             CREATE TABLE suppressed_triggers (trigger_kind TEXT NOT NULL, trigger_scope TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (trigger_kind, trigger_scope));
             CREATE TABLE network_log (id INTEGER PRIMARY KEY AUTOINCREMENT, host TEXT NOT NULL, purpose TEXT NOT NULL, bytes INTEGER NOT NULL, ts INTEGER NOT NULL);
             CREATE TABLE models (id TEXT PRIMARY KEY, kind TEXT NOT NULL, path TEXT NOT NULL, sha256 TEXT NOT NULL, size_bytes INTEGER NOT NULL, license TEXT NOT NULL DEFAULT '', registered_at INTEGER NOT NULL);
             CREATE TABLE speaker_profile (id INTEGER PRIMARY KEY CHECK (id = 1), model_id TEXT NOT NULL, dim INTEGER NOT NULL, centroid BLOB NOT NULL, threshold REAL NOT NULL, samples INTEGER NOT NULL, created_at INTEGER NOT NULL);
             INSERT INTO app_meta (key, value) VALUES ('schema_version', '1');
             PRAGMA user_version = 1;",
        )
        .unwrap();
    }

    {
        let storage = EncryptedStorage::open(&db_str, key).unwrap();
        assert_eq!(storage.user_version().unwrap(), 1);
        let has_composite_idx: bool = storage
            .conn()
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'idx_pending_tx_status_amount')",
                [],
                |r| r.get::<_, i64>(0).map(|v| v != 0),
            )
            .unwrap();
        assert!(has_composite_idx);

        // Simulate a DB that already has idx_reconciled_notifications_pending_tx but predates idx_pending_tx_status_amount
        storage
            .conn()
            .execute_batch("DROP INDEX IF EXISTS idx_pending_tx_status_amount;")
            .unwrap();
    }

    {
        let storage = EncryptedStorage::open(&db_str, key).unwrap();
        assert_eq!(storage.user_version().unwrap(), 1);
        let has_composite_idx: bool = storage
            .conn()
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'idx_pending_tx_status_amount')",
                [],
                |r| r.get::<_, i64>(0).map(|v| v != 0),
            )
            .unwrap();
        assert!(has_composite_idx);
    }

    let core = new_test_core_at(&db_str);
    assert_eq!(core.core_info().schema_version, 1);
    let now_ts = 1_735_000_000i64;
    let card = core
        .add_user_card("4187 8000 0000 4911".to_string(), 100_000_000, true, now_ts)
        .unwrap();
    core.add_contact_with_aliases(
        "Папа".to_string(),
        "8600 4900 0000 0000".to_string(),
        "8600490000000000".to_string(),
        vec!["папа".to_string()],
        now_ts,
    )
    .unwrap();
    let secret = [0x31u8; 32];
    let (spki, _) = derive_spki_and_sign_for_test(&secret, b"init");
    core.register_confirmation_public_key(spki).unwrap();

    let pending = core
        .create_transfer_proposal(
            card.id,
            "папе".to_string(),
            20_000_000,
            "Переведи папе 200 000 сум".to_string(),
            TxOrigin::Text,
            now_ts + 1,
        )
        .unwrap();
    let (_, sig) = derive_spki_and_sign_for_test(&secret, pending.payload_hash.as_bytes());
    let instr = core
        .confirm_and_handoff_tx(
            pending.id,
            Some("TBC UZ".to_string()),
            AuthProof::BiometricOrButtonConfirmed {
                signed_payload_hash: pending.payload_hash,
                keystore_signature_hex: hex::encode(sig),
            },
            (now_ts + 2) * 1000,
        )
        .unwrap();
    assert_eq!(instr.package_name, "ge.space.app.uzbekistan");
    assert_eq!(instr.deep_link_uri, None);

    let _ = std::fs::remove_file(&db_path);
}

#[test]
fn test_pending_handoff_requires_valid_ecdsa_signature_and_does_not_debit_prematurely() {
    let core = new_mem_core();
    let now_ts = 1_735_000_000i64;
    let card = core
        .add_user_card("4187 8000 0000 4911".to_string(), 100_000_000, true, now_ts)
        .unwrap();
    core.add_contact_with_aliases(
        "Папа".to_string(),
        "8600 4912 3456 7897".to_string(),
        "8600491234567897".to_string(),
        vec!["папа".to_string()],
        now_ts,
    )
    .unwrap();

    let good_secret = [0x44u8; 32];
    let bad_secret = [0x99u8; 32];
    let (spki, _) = derive_spki_and_sign_for_test(&good_secret, b"init");
    core.register_confirmation_public_key(spki).unwrap();

    let pending = core
        .create_transfer_proposal(
            card.id.clone(),
            "папе".to_string(),
            50_000_000,
            "Переведи папе 500 000 сум".to_string(),
            TxOrigin::Text,
            now_ts + 1,
        )
        .unwrap();

    // 1. Reject fallback sig
    assert!(matches!(
        core.confirm_and_handoff_tx(
            pending.id.clone(),
            Some("Payme".to_string()),
            AuthProof::BiometricOrButtonConfirmed {
                signed_payload_hash: pending.payload_hash.clone(),
                keystore_signature_hex: "keystore_fallback_sig".to_string(),
            },
            (now_ts + 2) * 1000,
        ),
        Err(CoreError::AuthProofInvalid)
    ));

    // 2. Reject signature from wrong P-256 key
    let (_, bad_sig) = derive_spki_and_sign_for_test(&bad_secret, pending.payload_hash.as_bytes());
    assert!(matches!(
        core.confirm_and_handoff_tx(
            pending.id.clone(),
            Some("Uzum Bank".to_string()),
            AuthProof::BiometricOrButtonConfirmed {
                signed_payload_hash: pending.payload_hash.clone(),
                keystore_signature_hex: hex::encode(bad_sig),
            },
            (now_ts + 3) * 1000,
        ),
        Err(CoreError::AuthProofInvalid)
    ));

    // 3. Reject VoiceConfirmed for high amount (> limit)
    assert!(matches!(
        core.confirm_and_handoff_tx(
            pending.id.clone(),
            Some("Payme".to_string()),
            AuthProof::VoiceConfirmed {
                signed_payload_hash: pending.payload_hash.clone(),
            },
            (now_ts + 4) * 1000,
        ),
        Err(CoreError::BiometricRequired)
    ));

    // 4. Reject tampered payload hash
    let (_, sig_good) = derive_spki_and_sign_for_test(&good_secret, pending.payload_hash.as_bytes());
    assert!(matches!(
        core.confirm_and_handoff_tx(
            pending.id.clone(),
            Some("Payme".to_string()),
            AuthProof::BiometricOrButtonConfirmed {
                signed_payload_hash: "0000".repeat(16),
                keystore_signature_hex: hex::encode(&sig_good),
            },
            (now_ts + 5) * 1000,
        ),
        Err(CoreError::PayloadHashMismatch)
    ));

    // 5. Valid signature succeeds -> PENDING_HANDOFF, balance untouched!
    let instr = core
        .confirm_and_handoff_tx(
            pending.id.clone(),
            Some("Uzum Bank".to_string()),
            AuthProof::BiometricOrButtonConfirmed {
                signed_payload_hash: pending.payload_hash.clone(),
                keystore_signature_hex: hex::encode(&sig_good),
            },
            (now_ts + 6) * 1000,
        )
        .unwrap();

    assert_eq!(instr.pending_tx_id, pending.id);
    assert_eq!(instr.amount_uzs, 500_000);
    assert_eq!(instr.amount_tiyin, 50_000_000);
    assert_eq!(instr.target_bank, "Uzum Bank");
    assert_eq!(instr.package_name, "uz.kapitalbank.android");
    assert_eq!(instr.recipient_card_or_phone, "8600491234567897");
    assert!(!instr.recipient_label.contains("123456"));
    assert!(!instr
        .deep_link_uri
        .as_deref()
        .unwrap_or("")
        .contains("123456"));
    assert_eq!(instr.rail_mode, RailMode::SmartHandoff);

    // Status is PENDING_HANDOFF, balance is still 100_000_000 tiyin
    assert_eq!(
        core.get_pending_tx(pending.id.clone()).unwrap().status,
        "PENDING_HANDOFF"
    );
    assert_eq!(core.get_total_balance_tiyin().unwrap(), 100_000_000);

    // 6. Replay on already PENDING_HANDOFF tx is rejected
    assert!(matches!(
        core.confirm_and_handoff_tx(
            pending.id,
            Some("Uzum Bank".to_string()),
            AuthProof::BiometricOrButtonConfirmed {
                signed_payload_hash: pending.payload_hash,
                keystore_signature_hex: hex::encode(sig_good),
            },
            (now_ts + 7) * 1000,
        ),
        Err(CoreError::PendingTxInvalidStatus { .. })
    ));
}

#[test]
fn test_reconcile_within_10min_confirms_once_and_is_idempotent_on_raw_hash() {
    let core = new_mem_core();
    let now_ts = 1_735_000_000i64;
    let card = core
        .add_user_card("4187 8000 0000 4911".to_string(), 100_000_000, true, now_ts)
        .unwrap();
    core.add_contact_with_aliases(
        "Мама".to_string(),
        "9860 3500 0000 0009".to_string(),
        "9860350000000009".to_string(),
        vec!["мама".to_string()],
        now_ts,
    )
    .unwrap();

    let secret = [0x55u8; 32];
    let (spki, _) = derive_spki_and_sign_for_test(&secret, b"init");
    core.register_confirmation_public_key(spki).unwrap();

    // Create two PENDING_HANDOFF transfers of 300 000 UZS
    let p1 = core
        .create_transfer_proposal(
            card.id.clone(),
            "маме".to_string(),
            30_000_000,
            "Переведи маме 300 000 сум".to_string(),
            TxOrigin::Text,
            now_ts + 1,
        )
        .unwrap();
    let (_, sig1) = derive_spki_and_sign_for_test(&secret, p1.payload_hash.as_bytes());
    let handoff_ms_1 = (now_ts + 2) * 1000;
    core.confirm_and_handoff_tx(
        p1.id.clone(),
        Some("Payme".to_string()),
        AuthProof::BiometricOrButtonConfirmed {
            signed_payload_hash: p1.payload_hash.clone(),
            keystore_signature_hex: hex::encode(sig1),
        },
        handoff_ms_1,
    )
    .unwrap();

    let p2 = core
        .create_transfer_proposal(
            card.id,
            "маме".to_string(),
            30_000_000,
            "Переведи маме 300 000 сум".to_string(),
            TxOrigin::Text,
            now_ts + 3,
        )
        .unwrap();
    let (_, sig2) = derive_spki_and_sign_for_test(&secret, p2.payload_hash.as_bytes());
    core.confirm_and_handoff_tx(
        p2.id.clone(),
        Some("Click SuperApp".to_string()),
        AuthProof::BiometricOrButtonConfirmed {
            signed_payload_hash: p2.payload_hash.clone(),
            keystore_signature_hex: hex::encode(sig2),
        },
        (now_ts + 4) * 1000,
    )
    .unwrap();

    // Incoming Payme debit notification 2 minutes later -> matches exact bank p1!
    let res1 = core
        .reconcile_incoming_notification(
            "uz.dida.payme".to_string(),
            300_000,
            handoff_ms_1 + 120_000,
            "sha256_notif_payme_1".to_string(),
        )
        .unwrap();

    match res1 {
        ReconcileResult::Confirmed {
            pending_tx_id,
            bank,
            amount_uzs,
            amount_tiyin,
            new_balance_tiyin,
            ..
        } => {
            assert_eq!(pending_tx_id, p1.id);
            assert_eq!(bank, "Payme");
            assert_eq!(amount_uzs, 300_000);
            assert_eq!(amount_tiyin, 30_000_000);
            assert_eq!(new_balance_tiyin, 70_000_000);
        }
        other => panic!("Expected Confirmed for p1, got {other:?}"),
    }

    assert_eq!(core.get_pending_tx(p1.id).unwrap().status, "CONFIRMED");
    assert_eq!(
        core.get_pending_tx(p2.id.clone()).unwrap().status,
        "PENDING_HANDOFF"
    );
    assert_eq!(core.get_total_balance_tiyin().unwrap(), 70_000_000);

    // Duplicate notification with SAME raw_hash MUST NOT confirm p2 or double-debit!
    let dup = core
        .reconcile_incoming_notification(
            "uz.dida.payme".to_string(),
            300_000,
            handoff_ms_1 + 125_000,
            "sha256_notif_payme_1".to_string(),
        )
        .unwrap();
    assert_eq!(
        dup,
        ReconcileResult::DuplicateIgnored {
            raw_hash: "sha256_notif_payme_1".to_string()
        }
    );
    assert_eq!(core.get_pending_tx(p2.id).unwrap().status, "PENDING_HANDOFF");
    assert_eq!(core.get_total_balance_tiyin().unwrap(), 70_000_000);
    assert_eq!(core.list_recent_transactions(10).unwrap().len(), 1);
}

#[test]
fn test_wrong_amount_or_expired_notification_does_not_confirm() {
    let core = new_mem_core();
    let now_ts = 1_735_000_000i64;
    let card = core
        .add_user_card("4187 8000 0000 4911".to_string(), 100_000_000, true, now_ts)
        .unwrap();
    core.add_contact_with_aliases(
        "Брат".to_string(),
        "8600 4900 0000 0000".to_string(),
        "8600490000000000".to_string(),
        vec!["брат".to_string()],
        now_ts,
    )
    .unwrap();
    let secret = [0x66u8; 32];
    let (spki, _) = derive_spki_and_sign_for_test(&secret, b"init");
    core.register_confirmation_public_key(spki).unwrap();

    let p = core
        .create_transfer_proposal(
            card.id,
            "брат".to_string(),
            25_000_000,
            "Переведи брат 250 000 сум".to_string(),
            TxOrigin::Text,
            now_ts + 1,
        )
        .unwrap();
    let (_, sig) = derive_spki_and_sign_for_test(&secret, p.payload_hash.as_bytes());
    let created_ms = (now_ts + 2) * 1000;
    core.confirm_and_handoff_tx(
        p.id.clone(),
        None,
        AuthProof::BiometricOrButtonConfirmed {
            signed_payload_hash: p.payload_hash.clone(),
            keystore_signature_hex: hex::encode(sig),
        },
        created_ms,
    )
    .unwrap();

    // 1. Wrong amount within window -> NoMatch
    assert_eq!(
        core.reconcile_incoming_notification(
            "AVO Bank".to_string(),
            249_999,
            created_ms + 30_000,
            "hash_wrong_amt".to_string(),
        )
        .unwrap(),
        ReconcileResult::NoMatch
    );

    // 2. Notification timestamp BEFORE handoff created -> NoMatch
    assert_eq!(
        core.reconcile_incoming_notification(
            "AVO Bank".to_string(),
            250_000,
            created_ms - 1_000,
            "hash_before_handoff".to_string(),
        )
        .unwrap(),
        ReconcileResult::NoMatch
    );

    // 3. Notification older than 10 minutes (e.g. 11 minutes) -> NoMatch
    assert_eq!(
        core.reconcile_incoming_notification(
            "AVO Bank".to_string(),
            250_000,
            created_ms + 11 * 60 * 1_000,
            "hash_too_late_11m".to_string(),
        )
        .unwrap(),
        ReconcileResult::NoMatch
    );

    // 4. Not yet expired at exactly 15 minutes
    assert_eq!(
        core.expire_stale_pending_transfers(created_ms + 15 * 60 * 1_000)
            .unwrap(),
        0
    );
    assert_eq!(
        core.get_pending_tx(p.id.clone()).unwrap().status,
        "PENDING_HANDOFF"
    );

    // 5. Marked EXPIRED when > 15 minutes
    assert_eq!(
        core.expire_stale_pending_transfers(created_ms + 15 * 60 * 1_000 + 1)
            .unwrap(),
        1
    );
    assert_eq!(core.get_pending_tx(p.id).unwrap().status, "EXPIRED");
    assert_eq!(core.get_total_balance_tiyin().unwrap(), 100_000_000);
}

#[test]
fn test_wildcard_and_user_picked_another_bank_reconcile_and_demo_mode_executes_immediately() {
    let core = new_mem_core();
    let now_ts = 1_735_000_000i64;
    let card = core
        .add_user_card("4187 8000 0000 4911".to_string(), 100_000_000, true, now_ts)
        .unwrap();
    core.add_contact_with_aliases(
        "Папа".to_string(),
        "8600 4900 0000 0000".to_string(),
        "8600490000000000".to_string(),
        vec!["папа".to_string()],
        now_ts,
    )
    .unwrap();
    let secret = [0x77u8; 32];
    let (spki, _) = derive_spki_and_sign_for_test(&secret, b"init");
    core.register_confirmation_public_key(spki).unwrap();

    // 1. User launched Payme handoff, wasn't installed, picked Paynet in bank picker -> HUMO/Paynet reconciles!
    let p_handoff = core
        .create_transfer_proposal(
            card.id.clone(),
            "папе".to_string(),
            15_000_000,
            "Переведи папе 150 000 сум".to_string(),
            TxOrigin::Text,
            now_ts + 1,
        )
        .unwrap();
    let (_, sig_h) = derive_spki_and_sign_for_test(&secret, p_handoff.payload_hash.as_bytes());
    let ms_h = (now_ts + 2) * 1000;
    let out = core
        .confirm_transfer(
            p_handoff.id.clone(),
            Some("Payme".to_string()),
            AuthProof::BiometricOrButtonConfirmed {
                signed_payload_hash: p_handoff.payload_hash.clone(),
                keystore_signature_hex: hex::encode(sig_h),
            },
            ms_h,
        )
        .unwrap();
    assert!(matches!(out, ConfirmTransferOutcome::SmartHandoff { .. }));

    let updated = core
        .update_handoff_target_bank(p_handoff.id.clone(), "Paynet".to_string())
        .unwrap();
    assert_eq!(updated.package_name, "uz.paynet.flagship_mobile");
    assert_eq!(updated.target_bank, "Paynet");

    let rec = core
        .reconcile_incoming_notification(
            "uz.paynet.flagship_mobile".to_string(),
            150_000,
            ms_h + 60_000,
            "hash_paynet_1".to_string(),
        )
        .unwrap();
    assert!(matches!(
        rec,
        ReconcileResult::Confirmed {
            new_balance_tiyin: 85_000_000,
            ..
        }
    ));

    // 2. Toggle to RailMode::Demo -> confirm_transfer executes immediately on MockLedgerRail!
    core.set_rail_mode(RailMode::Demo).unwrap();
    let p_demo = core
        .create_transfer_proposal(
            card.id,
            "папе".to_string(),
            10_000_000,
            "Переведи папе 100 000 сум".to_string(),
            TxOrigin::Text,
            now_ts + 10,
        )
        .unwrap();
    let (_, sig_d) = derive_spki_and_sign_for_test(&secret, p_demo.payload_hash.as_bytes());
    let demo_out = core
        .confirm_transfer(
            p_demo.id.clone(),
            None,
            AuthProof::BiometricOrButtonConfirmed {
                signed_payload_hash: p_demo.payload_hash,
                keystore_signature_hex: hex::encode(sig_d),
            },
            (now_ts + 11) * 1000,
        )
        .unwrap();
    match demo_out {
        ConfirmTransferOutcome::DemoExecuted { receipt } => {
            assert_eq!(receipt.amount_tiyin, 10_000_000);
            assert_eq!(receipt.new_balance_tiyin, 75_000_000);
        }
        other => panic!("Expected DemoExecuted, got {other:?}"),
    }
    assert_eq!(core.get_pending_tx(p_demo.id).unwrap().status, "EXECUTED");
}
