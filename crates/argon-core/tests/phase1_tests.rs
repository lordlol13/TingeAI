#![allow(linker_messages)]

use argon_core::card::{
    add_user_card, inspect_card_input, mask_balance_in_text, mask_pan_in_text, validate_luhn,
};
use argon_core::chat_engine::{evaluate_deterministic_triggers, handle_chat_card_action};
use argon_core::config::AppConfigs;
use argon_core::contacts::{add_contact_with_aliases, resolve_recipient_by_alias};
use argon_core::ecdsa_p256::derive_spki_and_sign_for_test;
use argon_core::error::CoreError;
use argon_core::parser::{ingest_notification, verify_amount_in_text};
use argon_core::rails::MockLedgerRail;
use argon_core::storage::EncryptedStorage;
use argon_core::tx_pipeline::{
    confirm_and_execute_tx, create_transfer_proposal, create_transfer_proposal_by_contact_id,
    register_confirmation_public_key,
};
use argon_core::types::{
    AuthProof, CardNetwork, ChatActionOutcome, ChatCardAction, IngestOutcome, TxOrigin,
};
use rusqlite::params;

fn load_mvp_configs() -> AppConfigs {
    AppConfigs::from_json_strs(
        include_str!("../../../config/test_card_bins.json"),
        include_str!("../../../config/test_notification_rules.json"),
        include_str!("../../../config/test_engine_limits.json"),
    )
    .expect("MVP test configs must parse")
}

#[test]
fn test_card_luhn_and_masking() {
    let cfg = load_mvp_configs();
    // 4a. Валидный номер карты по алгоритму Луна: 8600 4900 0000 0000 (контрольная сумма = 30, 30 % 10 == 0)
    let res = inspect_card_input("8600 4900 0000 0000", &cfg.bins);
    assert_eq!(res.network, CardNetwork::Uzcard);
    assert_eq!(res.issuer_name.as_deref(), Some("Uzum Bank (TEST_DATA)"));
    assert!(res.is_luhn_valid);
    assert!(validate_luhn("8600490000000000"));
    assert!(validate_luhn("9860350000000009"));

    // Невалидная контрольная сумма Луна (8600 4900 0000 0009 -> сумма = 39)
    assert!(!validate_luhn("8600490000000009"));

    // Маскирование полного PAN в произвольном тексте (п. 6)
    let raw = "Перевод на карту 8600 4912 3456 7890 выполнен";
    let masked = mask_pan_in_text(raw);
    assert!(!masked.contains("4912 3456"));
    assert!(masked.contains("8600 **** **** 7890"));

    // 4g. Маскирование баланса
    let raw_bal = "Оплата 25 000 сум. Доступно: 4 560 000.50 сум";
    let masked_bal = mask_balance_in_text(raw_bal);
    assert!(!masked_bal.contains("4 560 000"));
    assert!(masked_bal.contains("[БАЛАНС СКРЫТ]"));
}

#[test]
fn test_sqlcipher_strict_32_byte_key() {
    // 4d. Ключ SQLCipher должен быть строго 32 байта
    let short_key = b"0123456789abcdef"; // 16 байт
    assert!(matches!(
        EncryptedStorage::open(":memory:", short_key),
        Err(CoreError::InvalidEncryptionKey)
    ));

    let key_31 = b"0123456789abcdef0123456789abcde"; // 31 байт
    assert!(matches!(
        EncryptedStorage::open(":memory:", key_31),
        Err(CoreError::InvalidEncryptionKey)
    ));

    let key_33 = b"0123456789abcdef0123456789abcdef0"; // 33 байта
    assert!(matches!(
        EncryptedStorage::open(":memory:", key_33),
        Err(CoreError::InvalidEncryptionKey)
    ));

    let valid_key_32 = b"0123456789abcdef0123456789abcdef"; // ровно 32 байта
    assert!(EncryptedStorage::open(":memory:", valid_key_32).is_ok());
}

#[test]
fn test_verify_amount_words_and_digits() {
    // Числительные словами (п. 8)
    assert!(verify_amount_in_text(5_000_000, "Узум, скинь папе пятьдесят тысяч сум").is_ok());
    assert!(verify_amount_in_text(150_000_000, "оплати аренду полтора миллиона").is_ok());
    assert!(verify_amount_in_text(12_500_000, "переведи сто двадцать пять тысяч").is_ok());
    assert!(verify_amount_in_text(50_000_000, "скинь полмиллиона").is_ok());

    // Защита от галлюцинации (500 000 вместо 50 000)
    assert!(matches!(
        verify_amount_in_text(50_000_000, "скинь папе пятьдесят тысяч"),
        Err(CoreError::AmountVerificationFailed { .. })
    ));
}

#[test]
fn test_allowlist_no_telegram_balance_masking_and_sms_push_deduplication() {
    let cfg = load_mvp_configs();
    let key = b"0123456789abcdef0123456789abcdef";
    let storage = EncryptedStorage::open(":memory:", key).unwrap();
    let conn = storage.conn();

    // Пакет вне allowlist отвергается сразу (п. 5)
    let bad_pkg = ingest_notification(
        conn,
        &cfg.notifications,
        cfg.limits.dedup_window_secs,
        "com.unknown.spyware",
        "Оплата: 25 000 сум, карта *1234, Яндекс Такси",
        1_700_000_000,
    );
    assert!(matches!(
        bad_pkg,
        Err(CoreError::UntrustedNotificationSource { .. })
    ));

    // 4h. Telegram убран из дефолтного allowlist и отвергается
    let tg_pkg = ingest_notification(
        conn,
        &cfg.notifications,
        cfg.limits.dedup_window_secs,
        "org.telegram.messenger",
        "Оплата: 25 000 сум, карта *1234, Яндекс Такси",
        1_700_000_000,
    );
    assert!(matches!(
        tg_pkg,
        Err(CoreError::UntrustedNotificationSource { .. })
    ));

    // Первое уведомление из SMS записывается, при этом PAN и баланс маскируются в raw_source_masked (4g)
    let first = ingest_notification(
        conn,
        &cfg.notifications,
        cfg.limits.dedup_window_secs,
        "com.google.android.apps.messaging",
        "Оплата: 25 000 сум, карта *1234, Яндекс Такси. Карта 8600 4912 3456 7890. Доступно: 4 560 000.00 сум",
        1_700_000_000,
    )
    .unwrap();
    let IngestOutcome::RecordedExpense { transaction_id, .. } = first else {
        panic!("Expected RecordedExpense");
    };

    let raw_masked_in_db: String = conn
        .query_row(
            "SELECT raw_source_masked FROM transactions WHERE id = ?1",
            params![transaction_id],
            |r| r.get(0),
        )
        .unwrap();
    assert!(!raw_masked_in_db.contains("4912 3456"));
    assert!(raw_masked_in_db.contains("8600 **** **** 7890"));
    assert!(!raw_masked_in_db.contains("4 560 000"));
    assert!(raw_masked_in_db.contains("[БАЛАНС СКРЫТ]"));

    // Второе уведомление из пуша банка через 15 секунд дедуплицируется (п. 7)
    let second = ingest_notification(
        conn,
        &cfg.notifications,
        cfg.limits.dedup_window_secs,
        "uz.uzumbank.mobile",
        "Списание 25000 UZS с карты ...1234: Яндекс Такси",
        1_700_000_015,
    )
    .unwrap();
    assert_eq!(second, IngestOutcome::DuplicateIgnored);
}

#[test]
fn test_disambiguation_payload_hash_mismatch_biometric_required_and_atomic_tx() {
    let cfg = load_mvp_configs();
    let key = b"0123456789abcdef0123456789abcdef";
    let mut storage = EncryptedStorage::open(":memory:", key).unwrap();

    let user_card = add_user_card(
        storage.conn(),
        &cfg.bins,
        "8600 4900 0000 0000",
        50_000_000,
        true,
        1_700_000_000,
    )
    .unwrap();

    // Два контакта с одинаковым алиасом «брат» (п. 12)
    let c1 = add_contact_with_aliases(
        storage.conn(),
        &cfg.bins,
        "Брат Рустам",
        "9860 3500 0000 0009",
        "tok_rustam",
        &["брат".to_string(), "брату".to_string()],
        1_700_000_000,
    )
    .unwrap();
    let _c2 = add_contact_with_aliases(
        storage.conn(),
        &cfg.bins,
        "Брат Тимур",
        "8600 1200 0000 0003",
        "tok_timur",
        &["брат".to_string(), "брату".to_string()],
        1_700_000_000,
    )
    .unwrap();

    let ambig = resolve_recipient_by_alias(storage.conn(), "Брат");
    assert!(matches!(
        ambig,
        Err(CoreError::DisambiguationRequired { candidates, .. }) if candidates.len() == 2
    ));

    // После выбора конкретного кандидата в UI перевод создаётся по contact_id
    let disambiguated_tx = create_transfer_proposal_by_contact_id(
        storage.conn(),
        &cfg.limits,
        &user_card.id,
        &c1.id,
        5_000_000,
        "скинь брату пятьдесят тысяч",
        TxOrigin::Voice,
        1_700_000_000,
    )
    .unwrap();
    assert!(!disambiguated_tx.requires_biometric);

    // Однозначный контакт «папа»
    add_contact_with_aliases(
        storage.conn(),
        &cfg.bins,
        "Папа",
        "8600 4900 0000 0000",
        "tok_dad",
        &["папа".to_string(), "папе".to_string()],
        1_700_000_000,
    )
    .unwrap();

    let proposal = create_transfer_proposal(
        storage.conn(),
        &cfg.limits,
        &user_card.id,
        "папе",
        5_000_000, // 50 000 сум <= лимита голосового подтверждения (100 000 сум)
        "скинь папе пятьдесят тысяч",
        TxOrigin::Voice,
        1_700_000_000,
    )
    .unwrap();

    let rail = MockLedgerRail::new(0);

    // Проверка PayloadHashMismatch при передаче неверного хэша
    let bad_hash = confirm_and_execute_tx(
        storage.conn_mut(),
        &cfg.limits,
        &rail,
        &proposal.id,
        AuthProof::VoiceConfirmed {
            signed_payload_hash: "0000000000000000000000000000000000000000000000000000000000000000"
                .to_string(),
        },
        1_700_000_005,
    );
    assert!(matches!(bad_hash, Err(CoreError::PayloadHashMismatch)));

    // Корректное исполнение
    let receipt = confirm_and_execute_tx(
        storage.conn_mut(),
        &cfg.limits,
        &rail,
        &proposal.id,
        AuthProof::VoiceConfirmed {
            signed_payload_hash: proposal.payload_hash.clone(),
        },
        1_700_000_010,
    )
    .unwrap();
    assert_eq!(receipt.new_balance_tiyin, 45_000_000);

    // Повторное подтверждение той же транзакции блокируется (п. 4)
    let double_exec = confirm_and_execute_tx(
        storage.conn_mut(),
        &cfg.limits,
        &rail,
        &proposal.id,
        AuthProof::VoiceConfirmed {
            signed_payload_hash: proposal.payload_hash,
        },
        1_700_000_011,
    );
    assert!(matches!(
        double_exec,
        Err(CoreError::PendingTxInvalidStatus { .. })
    ));

    // Крупный голосовой перевод (> 100 000 сум) строго отклоняет голосовое подтверждение (BiometricRequired)
    let high_value = create_transfer_proposal(
        storage.conn(),
        &cfg.limits,
        &user_card.id,
        "папе",
        30_000_000, // 300 000 сум > лимита голосового подтверждения
        "переведи папе триста тысяч сум",
        TxOrigin::Voice,
        1_700_000_020,
    )
    .unwrap();
    assert!(high_value.requires_biometric);

    let rejected_voice = confirm_and_execute_tx(
        storage.conn_mut(),
        &cfg.limits,
        &rail,
        &high_value.id,
        AuthProof::VoiceConfirmed {
            signed_payload_hash: high_value.payload_hash.clone(),
        },
        1_700_000_025,
    );
    assert!(matches!(rejected_voice, Err(CoreError::BiometricRequired)));

    let secret_key = [0x41u8; 32];
    let (spki_der, high_sig_der) =
        derive_spki_and_sign_for_test(&secret_key, high_value.payload_hash.as_bytes());
    register_confirmation_public_key(storage.conn(), &spki_der).unwrap();

    let biometric_ok = confirm_and_execute_tx(
        storage.conn_mut(),
        &cfg.limits,
        &rail,
        &high_value.id,
        AuthProof::BiometricOrButtonConfirmed {
            signed_payload_hash: high_value.payload_hash,
            keystore_signature_hex: hex::encode(high_sig_der),
        },
        1_700_000_026,
    )
    .unwrap();
    assert_eq!(biometric_ok.new_balance_tiyin, 15_000_000);
}

#[test]
fn test_bill_due_soon_creates_pending_tx_on_pay_now_and_ttl_expiration() {
    let cfg = load_mvp_configs();
    let key = b"0123456789abcdef0123456789abcdef";
    let mut storage = EncryptedStorage::open(":memory:", key).unwrap();

    storage
        .conn()
        .execute(
            "INSERT INTO cards (id, pan_masked, card_last4, network, balance_tiyin, is_default, created_at)
             VALUES ('card_1', '8600 **** **** 1111', '1111', 'UZCARD', 500000000, 1, 1700000000)",
            [],
        )
        .unwrap();

    let now_ts = 1_715_000_000; // 2024-05-06 UTC
    storage
        .conn()
        .execute(
            "INSERT INTO recurring_bills (id, title, category, recipient_token, expected_amount_tiyin, due_day_of_month, next_due_at, last_paid_at)
             VALUES ('bill_rent', 'Детский сад', 'EDUCATION', 'tok_kinder', 120000000, 8, ?1, NULL)",
            params![now_ts + 2 * 86_400],
        )
        .unwrap();

    // 4b. При срабатывании триггера BILL_DUE_SOON создаётся только карточка чата, БЕЗ PendingTransaction
    let items =
        evaluate_deterministic_triggers(storage.conn(), &cfg.limits, "card_1", now_ts).unwrap();
    assert_eq!(items.len(), 1);
    let bill_item = &items[0];
    assert_eq!(bill_item.trigger_kind.as_deref(), Some("BILL_DUE_SOON"));
    assert!(bill_item.pending_tx_id.is_none());

    let pending_count_at_trigger: i64 = storage
        .conn()
        .query_row("SELECT count(*) FROM pending_transactions", [], |r| r.get(0))
        .unwrap();
    assert_eq!(pending_count_at_trigger, 0);

    // Баланс карты НЕ изменился автоматически (RECURRING_REMINDER без автоисполнения)
    let bal: i64 = storage
        .conn()
        .query_row(
            "SELECT balance_tiyin FROM cards WHERE id = 'card_1'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(bal, 500_000_000);

    // Пользователь открывает чат через 1 час (3600 с) и нажимает «Оплатить» (PayNow) ->
    // именно в этот момент создаётся свежая PendingTransaction с origin = RECURRING_REMINDER
    let click_ts = now_ts + 3_600;
    let action_res = handle_chat_card_action(
        storage.conn(),
        &cfg.limits,
        "card_1",
        &bill_item.id,
        ChatCardAction::PayNow,
        click_ts,
    )
    .unwrap();

    let ChatActionOutcome::PaymentReady { pending_tx } = action_res else {
        panic!("Expected PaymentReady");
    };
    assert_eq!(pending_tx.source_origin, "RECURRING_REMINDER");
    assert!(pending_tx.requires_biometric);
    assert_eq!(pending_tx.created_at, click_ts);
    assert_eq!(
        pending_tx.expires_at,
        click_ts + cfg.limits.pending_tx_ttl_secs
    );

    // T0.5c (часть 1): повторный PayNow до истечения TTL возвращает тот же pending_tx
    let action_res_same = handle_chat_card_action(
        storage.conn(),
        &cfg.limits,
        "card_1",
        &bill_item.id,
        ChatCardAction::PayNow,
        click_ts + 30,
    )
    .unwrap();
    let ChatActionOutcome::PaymentReady {
        pending_tx: same_pending_tx,
    } = action_res_same
    else {
        panic!("Expected PaymentReady on second click before TTL");
    };
    assert_eq!(same_pending_tx.id, pending_tx.id);

    // Попытка подтвердить RECURRING_REMINDER голосом отклоняется (BiometricRequired)
    let rail = MockLedgerRail::new(0);
    let voice_attempt = confirm_and_execute_tx(
        storage.conn_mut(),
        &cfg.limits,
        &rail,
        &pending_tx.id,
        AuthProof::VoiceConfirmed {
            signed_payload_hash: pending_tx.payload_hash.clone(),
        },
        click_ts + 10,
    );
    assert!(matches!(voice_attempt, Err(CoreError::BiometricRequired)));

    // 4b. Тест на истёкший TTL: попытка подтвердить после expires_at возвращает PendingTxExpired
    let expired_ts = pending_tx.expires_at + 1;
    let expired_attempt = confirm_and_execute_tx(
        storage.conn_mut(),
        &cfg.limits,
        &rail,
        &pending_tx.id,
        AuthProof::BiometricOrButtonConfirmed {
            signed_payload_hash: pending_tx.payload_hash.clone(),
            keystore_signature_hex: "ui_confirmed".to_string(),
        },
        expired_ts,
    );
    assert!(matches!(expired_attempt, Err(CoreError::PendingTxExpired)));

    // T0.5c (часть 2): повторный PayNow ПОСЛЕ истечения TTL помечает старый pending как EXPIRED и создаёт новый
    let reclick_ts = pending_tx.expires_at + 10;
    let action_res_renewed = handle_chat_card_action(
        storage.conn(),
        &cfg.limits,
        "card_1",
        &bill_item.id,
        ChatCardAction::PayNow,
        reclick_ts,
    )
    .unwrap();
    let ChatActionOutcome::PaymentReady {
        pending_tx: renewed_pending_tx,
    } = action_res_renewed
    else {
        panic!("Expected PaymentReady on click after expiry");
    };
    assert_ne!(renewed_pending_tx.id, pending_tx.id);
    assert_eq!(renewed_pending_tx.source_origin, "RECURRING_REMINDER");
    assert_eq!(renewed_pending_tx.created_at, reclick_ts);

    let old_status: String = storage
        .conn()
        .query_row(
            "SELECT status FROM pending_transactions WHERE id = ?1",
            params![pending_tx.id],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(old_status, "EXPIRED");
}

#[test]
fn test_spend_anomaly_thresholds_and_russian_category_names() {
    let cfg = load_mvp_configs();
    let key = b"0123456789abcdef0123456789abcdef";
    let storage = EncryptedStorage::open(":memory:", key).unwrap();
    let conn = storage.conn();

    let now_ts = 1_715_000_000; // май 2024
    let mar_ts = 1_710_000_000; // март 2024
    let apr_ts = 1_712_700_000; // апрель 2024

    // Только 1 прошлый месяц истории -> SPEND_ANOMALY НЕ срабатывает (требуется >= 2)
    conn.execute(
        "INSERT INTO transactions (id, card_id, card_last4, direction, amount_tiyin, currency, category, merchant_or_recipient, raw_source_masked, status, occurred_at)
         VALUES ('tx_apr', NULL, '1111', 'OUTFLOW', 40000000, 'UZS', 'TAXI', 'Яндекс Такси', 'masked', 'COMPLETED', ?1)",
        params![apr_ts],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO transactions (id, card_id, card_last4, direction, amount_tiyin, currency, category, merchant_or_recipient, raw_source_masked, status, occurred_at)
         VALUES ('tx_may', NULL, '1111', 'OUTFLOW', 70000000, 'UZS', 'TAXI', 'Яндекс Такси', 'masked', 'COMPLETED', ?1)",
        params![now_ts - 3600],
    )
    .unwrap();

    let items_insufficient_history =
        evaluate_deterministic_triggers(conn, &cfg.limits, "card_1", now_ts).unwrap();
    assert!(items_insufficient_history.is_empty());

    // Добавляем второй прошлый месяц (март 2024) -> теперь есть 2 полных прошлых месяца и превышение на 75%
    conn.execute(
        "INSERT INTO transactions (id, card_id, card_last4, direction, amount_tiyin, currency, category, merchant_or_recipient, raw_source_masked, status, occurred_at)
         VALUES ('tx_mar', NULL, '1111', 'OUTFLOW', 40000000, 'UZS', 'TAXI', 'Яндекс Такси', 'masked', 'COMPLETED', ?1)",
        params![mar_ts],
    )
    .unwrap();

    let items = evaluate_deterministic_triggers(conn, &cfg.limits, "card_1", now_ts).unwrap();
    assert_eq!(items.len(), 1);
    let anomaly_card = &items[0];
    assert_eq!(
        anomaly_card.trigger_kind.as_deref(),
        Some("SPEND_ANOMALY")
    );
    // 4f. Проверяем русское название категории («Такси», а не «TAXI») в тексте чата
    assert!(anomaly_card.body_text.contains("«Такси»"));
    assert!(!anomaly_card.body_text.contains("«TAXI»"));
}

#[test]
fn test_figma_multi_card_wallet_switching_and_transactions() {
    let core = argon_core::ArgonCore::new(
        ":memory:".to_string(),
        b"0123456789abcdef0123456789abcdef".to_vec(),
        include_str!("../../../config/test_card_bins.json").to_string(),
        include_str!("../../../config/test_notification_rules.json").to_string(),
        include_str!("../../../config/test_engine_limits.json").to_string(),
    )
    .unwrap();

    let now_ts = 1_732_200_000;
    // 5 карт из Figma-дизайна с суммарным балансом 20 350 000 сум (2_035_000_000 тийинов):
    // 1. Uzum Bank: 8 450 000 сум
    // 2. Kapitalbank: 5 200 000 сум
    // 3. Monix: 3 150 000 сум (4242 4242 4242 4242)
    // 4. TBC Bank: 2 300 000 сум
    // 5. Tez Bank: 1 250 000 сум
    let c_uzum = core
        .add_user_card("4187 8000 0000 4911".to_string(), 845_000_000, true, now_ts)
        .unwrap();
    let c_kapital = core
        .add_user_card(
            "4062 2800 0000 1201".to_string(),
            520_000_000,
            false,
            now_ts + 1,
        )
        .unwrap();
    let c_monix = core
        .add_user_card(
            "4242 4242 4242 4242".to_string(),
            315_000_000,
            false,
            now_ts + 2,
        )
        .unwrap();
    let c_tbc = core
        .add_user_card(
            "4790 1200 0000 8856".to_string(),
            230_000_000,
            false,
            now_ts + 3,
        )
        .unwrap();
    let c_tez = core
        .add_user_card(
            "4400 7700 0000 3315".to_string(),
            125_000_000,
            false,
            now_ts + 4,
        )
        .unwrap();

    assert_eq!(
        c_uzum.issuer_name.as_deref(),
        Some("Uzum Bank (TEST_DATA)")
    );
    assert_eq!(
        c_kapital.issuer_name.as_deref(),
        Some("Kapitalbank (TEST_DATA)")
    );
    assert_eq!(c_monix.issuer_name.as_deref(), Some("Monix (TEST_DATA)"));
    assert_eq!(c_tbc.issuer_name.as_deref(), Some("TBC Bank (TEST_DATA)"));
    assert_eq!(c_tez.issuer_name.as_deref(), Some("Tez Bank (TEST_DATA)"));

    // Общий баланс всех 5 карт = 20 350 000 сум (2_035_000_000 тийинов)
    assert_eq!(core.get_total_balance_tiyin().unwrap(), 2_035_000_000);

    // При перелистывании на карту Kapitalbank она становится активной, а порядок карусели сохраняется
    let switched = core.set_default_card(c_kapital.id.clone()).unwrap();
    assert!(switched.is_default);
    assert_eq!(switched.balance_tiyin, 520_000_000);

    let all_cards = core.list_user_cards().unwrap();
    assert_eq!(all_cards.len(), 5);
    assert_eq!(all_cards[0].id, c_uzum.id);
    assert!(!all_cards[0].is_default);
    assert_eq!(all_cards[1].id, c_kapital.id);
    assert!(all_cards[1].is_default);

    // Добавляем контакт Matteo Ricci из экрана Pay в Figma
    let matteo = core
        .add_contact_with_aliases(
            "Matteo Ricci".to_string(),
            "8600 4900 0000 0000".to_string(),
            "tok_matteo_1720".to_string(),
            vec!["маттео".to_string(), "matteo".to_string()],
            now_ts + 5,
        )
        .unwrap();
    assert_eq!(core.list_contacts().unwrap().len(), 1);

    // Входящий перевод +750 000 сум от Matteo Ricci на карту Uzum
    let inflow = core
        .record_incoming_transfer(
            c_uzum.id.clone(),
            "Matteo Ricci".to_string(),
            75_000_000,
            now_ts + 10,
        )
        .unwrap();
    assert_eq!(inflow.new_balance_tiyin, 920_000_000);

    // Исходящий перевод 150 000 сум с карты Kapitalbank для Matteo Ricci
    let prop = core
        .create_transfer_proposal_by_contact_id(
            c_kapital.id.clone(),
            matteo.id,
            15_000_000,
            "Перевод 150000 сум".to_string(),
            TxOrigin::Text,
            now_ts + 20,
        )
        .unwrap();
    let secret_key = [0x42u8; 32];
    let (spki_der, prop_sig_der) =
        derive_spki_and_sign_for_test(&secret_key, prop.payload_hash.as_bytes());
    core.register_confirmation_public_key(spki_der).unwrap();

    let out_receipt = core
        .confirm_and_execute_tx(
            prop.id,
            AuthProof::BiometricOrButtonConfirmed {
                signed_payload_hash: prop.payload_hash,
                keystore_signature_hex: hex::encode(prop_sig_der),
            },
            now_ts + 21,
        )
        .unwrap();
    assert_eq!(out_receipt.new_balance_tiyin, 505_000_000);

    // Проверяем фильтрацию транзакций по карте и общий список
    let uzum_txs = core.list_card_transactions(c_uzum.id, 10).unwrap();
    assert_eq!(uzum_txs.len(), 1);
    assert_eq!(uzum_txs[0].direction, "INFLOW");

    let kap_txs = core.list_card_transactions(c_kapital.id, 10).unwrap();
    assert_eq!(kap_txs.len(), 1);
    assert_eq!(kap_txs[0].direction, "OUTFLOW");

    let recent_all = core.list_recent_transactions(10).unwrap();
    assert_eq!(recent_all.len(), 2);
}

#[test]
fn test_f0_7_insufficient_funds_keeps_pending_awaiting_confirmation() {
    let cfg = load_mvp_configs();
    let key = b"0123456789abcdef0123456789abcdef";
    let mut storage = EncryptedStorage::open(":memory:", key).unwrap();
    let now_ts = 1_715_000_000;

    // T0.7: баланс карты 10_000 тийинов (100 сум), перевод 20_000 тийинов (200 сум)
    let card = add_user_card(
        storage.conn(),
        &cfg.bins,
        "8600 4900 0000 0000",
        10_000,
        true,
        now_ts,
    )
    .unwrap();
    add_contact_with_aliases(
        storage.conn(),
        &cfg.bins,
        "Папа",
        "8600 1200 0000 0003",
        "tok_father",
        &["папе".to_string()],
        now_ts,
    )
    .unwrap();

    let pending = create_transfer_proposal(
        storage.conn(),
        &cfg.limits,
        &card.id,
        "папе",
        20_000,
        "Перевод 200 сум",
        TxOrigin::Voice,
        now_ts,
    )
    .unwrap();

    let rail = MockLedgerRail::new(0);
    let res = confirm_and_execute_tx(
        storage.conn_mut(),
        &cfg.limits,
        &rail,
        &pending.id,
        AuthProof::VoiceConfirmed {
            signed_payload_hash: pending.payload_hash.clone(),
        },
        now_ts + 5,
    );
    assert!(matches!(res, Err(CoreError::InsufficientFunds)));

    let status: String = storage
        .conn()
        .query_row(
            "SELECT status FROM pending_transactions WHERE id = ?1",
            params![pending.id],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(status, "AWAITING_CONFIRMATION");
}

#[test]
fn test_f0_8_invalid_regex_in_notification_rules_fails_at_init() {
    let broken_notifications = r#"{
        "version": 1,
        "amount_patterns": ["[unclosed_group("],
        "card_last4_patterns": [],
        "inflow_keywords": [],
        "outflow_keywords": [],
        "category_rules": []
    }"#;
    let res = AppConfigs::from_json_strs(
        include_str!("../../../config/test_card_bins.json"),
        broken_notifications,
        include_str!("../../../config/test_engine_limits.json"),
    );
    assert!(matches!(res, Err(CoreError::ConfigError { .. })));
}

#[test]
fn test_f0_10_schema_migration_user_version_v1() {
    let key = b"0123456789abcdef0123456789abcdef";
    let tmp_path = std::env::temp_dir().join(format!(
        "argon_f0_10_test_{}.db",
        uuid::Uuid::new_v4()
    ));
    let path_str = tmp_path.to_str().unwrap().to_string();

    {
        let core = argon_core::ArgonEngine::new(
            path_str.clone(),
            key.to_vec(),
            include_str!("../../../config/test_card_bins.json").to_string(),
            include_str!("../../../config/test_notification_rules.json").to_string(),
            include_str!("../../../config/test_engine_limits.json").to_string(),
        )
        .unwrap();
        let info = core.core_info();
        assert_eq!(info.schema_version, 1);
        assert_eq!(info.experimental_enabled, cfg!(feature = "experimental"));
    }

    // Повторное открытие существующей БД идемпотентно и сохраняет user_version == 1
    {
        let storage = EncryptedStorage::open(&path_str, key).unwrap();
        assert_eq!(storage.user_version().unwrap(), 1);
    }

    let _ = std::fs::remove_file(&tmp_path);
    for suffix in ["-wal", "-shm"] {
        let mut sidecar = tmp_path.as_os_str().to_os_string();
        sidecar.push(suffix);
        let _ = std::fs::remove_file(sidecar);
    }
}

#[test]
fn test_f0_13_payment_safety_invariants() {
    let cfg = load_mvp_configs();
    let key = b"0123456789abcdef0123456789abcdef";
    let mut storage = EncryptedStorage::open(":memory:", key).unwrap();
    let now_ts = 1_715_000_000;

    let card = add_user_card(
        storage.conn(),
        &cfg.bins,
        "8600 4900 0000 0000",
        500_000_000,
        true,
        now_ts,
    )
    .unwrap();
    add_contact_with_aliases(
        storage.conn(),
        &cfg.bins,
        "Мама",
        "8600 1200 0000 0003",
        "tok_mother",
        &["маме".to_string()],
        now_ts,
    )
    .unwrap();

    // 1. Подмена amount_tiyin в таблице pending_transactions через SQL после создания -> PayloadHashMismatch
    let pending_tampered = create_transfer_proposal(
        storage.conn(),
        &cfg.limits,
        &card.id,
        "маме",
        10_000_000,
        "Перевод 100 000 сум",
        TxOrigin::Text,
        now_ts,
    )
    .unwrap();

    storage
        .conn()
        .execute(
            "UPDATE pending_transactions SET amount_tiyin = 90000000 WHERE id = ?1",
            params![pending_tampered.id],
        )
        .unwrap();

    let rail = MockLedgerRail::new(0);
    let tamper_res = confirm_and_execute_tx(
        storage.conn_mut(),
        &cfg.limits,
        &rail,
        &pending_tampered.id,
        AuthProof::BiometricOrButtonConfirmed {
            signed_payload_hash: pending_tampered.payload_hash.clone(),
            keystore_signature_hex: "valid_sig".to_string(),
        },
        now_ts + 5,
    );
    assert!(matches!(tamper_res, Err(CoreError::PayloadHashMismatch)));

    // 2. Пустой keystore_signature_hex -> AuthProofInvalid
    let pending_valid = create_transfer_proposal(
        storage.conn(),
        &cfg.limits,
        &card.id,
        "маме",
        10_000_000,
        "Перевод 100 000 сум",
        TxOrigin::Text,
        now_ts + 10,
    )
    .unwrap();

    let empty_sig_res = confirm_and_execute_tx(
        storage.conn_mut(),
        &cfg.limits,
        &rail,
        &pending_valid.id,
        AuthProof::BiometricOrButtonConfirmed {
            signed_payload_hash: pending_valid.payload_hash.clone(),
            keystore_signature_hex: "   ".to_string(),
        },
        now_ts + 15,
    );
    assert!(matches!(empty_sig_res, Err(CoreError::AuthProofInvalid)));

    // 3. Успешное подтверждение и защита от повторного исполнения (PendingTxInvalidStatus)
    let secret_key = [0x43u8; 32];
    let (spki_der, valid_sig_der) =
        derive_spki_and_sign_for_test(&secret_key, pending_valid.payload_hash.as_bytes());
    register_confirmation_public_key(storage.conn(), &spki_der).unwrap();
    let valid_sig_hex = hex::encode(valid_sig_der);

    let ok_res = confirm_and_execute_tx(
        storage.conn_mut(),
        &cfg.limits,
        &rail,
        &pending_valid.id,
        AuthProof::BiometricOrButtonConfirmed {
            signed_payload_hash: pending_valid.payload_hash.clone(),
            keystore_signature_hex: valid_sig_hex.clone(),
        },
        now_ts + 16,
    );
    assert!(ok_res.is_ok());

    let double_exec_res = confirm_and_execute_tx(
        storage.conn_mut(),
        &cfg.limits,
        &rail,
        &pending_valid.id,
        AuthProof::BiometricOrButtonConfirmed {
            signed_payload_hash: pending_valid.payload_hash,
            keystore_signature_hex: valid_sig_hex,
        },
        now_ts + 17,
    );
    assert!(matches!(
        double_exec_res,
        Err(CoreError::PendingTxInvalidStatus { .. })
    ));
}

#[cfg(feature = "experimental")]
mod experimental_tests {
    use super::*;
    use argon_core::ai_engine::{
        gbnf_ru_intent_grammar, parse_command_tier0_ru, propose_from_command_ru,
        validate_tier1_llm_json_ru,
    };
    use argon_core::bills_vision::{parse_soliq_qr_url, scan_bill_from_qr_or_ocr_ru};
    use argon_core::investments::get_portfolio_summary;
    use argon_core::savings::{
        create_savings_goal, evaluate_excess_balance_suggestion, list_savings_goals,
    };
    use argon_core::types::{
        CommandExecutionOutcome, ParsedCommandIntent, VoiceConfirmationDecision,
    };
    use argon_core::voice_pipeline::evaluate_voice_confirmation_phrase_ru;
    use serde::Deserialize;

    #[derive(Debug, Deserialize)]
    struct SyntheticPhraseDataset {
        commands: Vec<SyntheticPhraseItem>,
    }

    #[derive(Debug, Deserialize)]
    struct SyntheticPhraseItem {
        id: usize,
        text: String,
        expected_kind: String,
        recipient: Option<String>,
        category: Option<String>,
        amount_tiyin: i64,
    }

    #[test]
    fn test_rule_based_parser_on_50_synthetic_phrases() {
        let raw_bench = include_str!("../../../fixtures/TEST_DATA_tier0_regression.json");
        let dataset: SyntheticPhraseDataset =
            serde_json::from_str(raw_bench).expect("Synthetic phrase JSON must parse");
        assert_eq!(dataset.commands.len(), 50);

        for cmd in &dataset.commands {
            let parsed = parse_command_tier0_ru(&cmd.text)
                .unwrap_or_else(|e| panic!("Phrase #{} ('{}') failed: {e}", cmd.id, cmd.text));

            match (&parsed, cmd.expected_kind.as_str()) {
                (
                    ParsedCommandIntent::Transfer {
                        recipient_alias_ru,
                        amount_tiyin,
                    },
                    "TRANSFER",
                ) => {
                    assert_eq!(Some(recipient_alias_ru.as_str()), cmd.recipient.as_deref());
                    assert_eq!(*amount_tiyin, cmd.amount_tiyin);
                }
                (
                    ParsedCommandIntent::PayBill {
                        bill_query_ru,
                        amount_tiyin,
                    },
                    "PAY_BILL",
                ) => {
                    assert_eq!(Some(bill_query_ru.as_str()), cmd.recipient.as_deref());
                    assert_eq!(*amount_tiyin, cmd.amount_tiyin);
                }
                (ParsedCommandIntent::QuerySpend { category }, "QUERY_SPEND") => {
                    assert_eq!(Some(category.as_str()), cmd.category.as_deref());
                }
                (
                    ParsedCommandIntent::SaveToGoal {
                        goal_query_ru,
                        amount_tiyin,
                    },
                    "SAVE_TO_GOAL",
                ) => {
                    assert_eq!(Some(goal_query_ru.as_str()), cmd.recipient.as_deref());
                    assert_eq!(*amount_tiyin, cmd.amount_tiyin);
                }
                (
                    ParsedCommandIntent::Invest {
                        product_id,
                        amount_tiyin,
                    },
                    "INVEST",
                ) => {
                    assert_eq!(Some(product_id.as_str()), cmd.recipient.as_deref());
                    assert_eq!(*amount_tiyin, cmd.amount_tiyin);
                }
                other => panic!("Unexpected intent for #{}: {other:?}", cmd.id),
            }
        }

        assert!(gbnf_ru_intent_grammar().contains("TRANSFER"));
        let valid_llm = r#"{"kind":"TRANSFER","target":"папе","amount_tiyin":5000000}"#;
        assert!(validate_tier1_llm_json_ru(valid_llm, "скинь папе пятьдесят тысяч").is_ok());

        let hallucinated_llm = r#"{"kind":"TRANSFER","target":"папе","amount_tiyin":50000000}"#;
        assert!(matches!(
            validate_tier1_llm_json_ru(hallucinated_llm, "скинь папе пятьдесят тысяч"),
            Err(CoreError::AmountVerificationFailed { .. })
        ));

        assert_eq!(
            evaluate_voice_confirmation_phrase_ru("Да, подтверждаю"),
            VoiceConfirmationDecision::Confirmed
        );
        assert_eq!(
            evaluate_voice_confirmation_phrase_ru("Нет, отмена!"),
            VoiceConfirmationDecision::Cancelled
        );
    }

    #[test]
    fn test_goals_investments_and_qr_ocr_bills_end_to_end() {
        let cfg = AppConfigs::from_all_json_strs(
            include_str!("../../../config/test_card_bins.json"),
            include_str!("../../../config/test_notification_rules.json"),
            include_str!("../../../config/test_engine_limits.json"),
            include_str!("../../../config/test_investment_products.json"),
        )
        .unwrap();
        let key = b"0123456789abcdef0123456789abcdef";
        let mut storage = EncryptedStorage::open(":memory:", key).unwrap();
        let now_ts = 1_715_000_000;

        let card = add_user_card(
            storage.conn(),
            &cfg.bins,
            "8600 4900 0000 0000",
            300_000_000,
            true,
            now_ts,
        )
        .unwrap();

        let goal = create_savings_goal(storage.conn(), "Отпуск", 500_000_000, true, now_ts).unwrap();
        assert_eq!(goal.current_amount_tiyin, 0);

        let suggestion = evaluate_excess_balance_suggestion(
            storage.conn(),
            &cfg.limits,
            &card.id,
            now_ts,
        )
        .unwrap()
        .expect("Must suggest saving excess balance");
        assert_eq!(suggestion.suggested_transfer_tiyin, 60_000_000);

        let secret_key = [0x44u8; 32];
        let (spki_der, savings_sig_der) = derive_spki_and_sign_for_test(
            &secret_key,
            suggestion.pending_tx.payload_hash.as_bytes(),
        );
        register_confirmation_public_key(storage.conn(), &spki_der).unwrap();

        let rail = MockLedgerRail::new(0);
        confirm_and_execute_tx(
            storage.conn_mut(),
            &cfg.limits,
            &rail,
            &suggestion.pending_tx.id,
            AuthProof::BiometricOrButtonConfirmed {
                signed_payload_hash: suggestion.pending_tx.payload_hash,
                keystore_signature_hex: hex::encode(savings_sig_der),
            },
            now_ts + 5,
        )
        .unwrap();

        let updated_goals = list_savings_goals(storage.conn()).unwrap();
        assert_eq!(updated_goals[0].current_amount_tiyin, 60_000_000);

        let inv_outcome = propose_from_command_ru(
            storage.conn(),
            &cfg,
            &card.id,
            "инвестируй 500 000 сум в сейф",
            TxOrigin::Text,
            now_ts + 10,
        )
        .unwrap();

        let CommandExecutionOutcome::PendingPaymentCreated {
            pending_tx: inv_tx, ..
        } = inv_outcome
        else {
            panic!("Expected PendingPaymentCreated for investment");
        };
        assert!(inv_tx.requires_biometric);

        let (_, inv_sig_der) =
            derive_spki_and_sign_for_test(&secret_key, inv_tx.payload_hash.as_bytes());
        confirm_and_execute_tx(
            storage.conn_mut(),
            &cfg.limits,
            &rail,
            &inv_tx.id,
            AuthProof::BiometricOrButtonConfirmed {
                signed_payload_hash: inv_tx.payload_hash,
                keystore_signature_hex: hex::encode(inv_sig_der),
            },
            now_ts + 15,
        )
        .unwrap();

        let portfolio = get_portfolio_summary(storage.conn()).unwrap();
        assert_eq!(portfolio.total_principal_tiyin, 50_000_000);
        assert_eq!(portfolio.estimated_annual_income_tiyin, 10_000_000);

        let qr_res = parse_soliq_qr_url(
            "https://ofd.soliq.uz/check?t=LG123456&s=85000.00&i=771&f=99887766",
        )
        .unwrap();
        assert_eq!(qr_res.total_amount_tiyin, 8_500_000);

        let scanned_ocr = scan_bill_from_qr_or_ocr_ru(
            storage.conn(),
            &cfg.limits,
            &cfg.notifications,
            &card.id,
            "Квитанция: Худудгаз Тошкент. Карта плательщика 8600 4912 3456 7890. Счёт за газ: 85 000 сум",
            now_ts + 20,
        )
        .unwrap();
        assert_eq!(scanned_ocr.source_kind, "OCR_IMAGE");
        assert_eq!(scanned_ocr.amount_tiyin, 8_500_000);
        assert_eq!(scanned_ocr.category, "UTILITIES");
    }
}
