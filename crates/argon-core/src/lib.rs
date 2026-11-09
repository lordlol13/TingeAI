#![allow(linker_messages)]

pub mod ai_engine;
pub mod analytics;
pub mod bills_vision;
pub mod card;
pub mod chat_engine;
pub mod config;
pub mod contacts;
pub mod error;
pub mod investments;
pub mod parser;
pub mod rails;
pub mod savings;
pub mod storage;
pub mod tx_pipeline;
pub mod types;
pub mod voice_pipeline;

use crate::config::AppConfigs;
use crate::error::CoreError;
use crate::rails::MockLedgerRail;
use crate::storage::EncryptedStorage;
use crate::types::{
    AuthProof, Card, CardInspectionResult, CategorySpendSummary, ChatActionOutcome, ChatCardAction,
    ChatItem, CommandExecutionOutcome, ContactRecord, IngestOutcome, PendingTransaction,
    RecurringBill, TransactionReceipt, TransactionRecord, TxOrigin,
};
use std::sync::Mutex;

/// Потокобезопасный фасад UniFFI (proc-macro, без `.udl`) для вызова MVP-ядра Argon из Kotlin (Android).
#[derive(uniffi::Object)]
pub struct ArgonCore {
    storage: Mutex<EncryptedStorage>,
    configs: AppConfigs,
    rail: MockLedgerRail,
}

#[uniffi::export]
impl ArgonCore {
    #[uniffi::constructor]
    pub fn new(
        db_path: String,
        encryption_key: Vec<u8>,
        bins_json: String,
        notifications_json: String,
        limits_json: String,
    ) -> Result<Self, CoreError> {
        let configs = AppConfigs::from_json_strs(&bins_json, &notifications_json, &limits_json)?;
        let storage = EncryptedStorage::open(&db_path, &encryption_key)?;
        let rail = MockLedgerRail::new(configs.limits.mock_rail_latency_ms);
        Ok(Self {
            storage: Mutex::new(storage),
            configs,
            rail,
        })
    }

    // --- 1. Карты и онбординг ---

    pub fn inspect_card(&self, raw_input: String) -> CardInspectionResult {
        card::inspect_card_input(&raw_input, &self.configs.bins)
    }

    pub fn add_user_card(
        &self,
        raw_pan_input: String,
        initial_balance_tiyin: i64,
        is_default: bool,
        now_ts: i64,
    ) -> Result<Card, CoreError> {
        let guard = self.storage.lock().map_err(|_| CoreError::StorageError {
            reason: "Poisoned storage mutex".to_string(),
        })?;
        card::add_user_card(
            guard.conn(),
            &self.configs.bins,
            &raw_pan_input,
            initial_balance_tiyin,
            is_default,
            now_ts,
        )
    }

    pub fn list_user_cards(&self) -> Result<Vec<Card>, CoreError> {
        let guard = self.storage.lock().map_err(|_| CoreError::StorageError {
            reason: "Poisoned storage mutex".to_string(),
        })?;
        card::list_user_cards(guard.conn())
    }

    pub fn set_default_card(&self, card_id: String) -> Result<Card, CoreError> {
        let guard = self.storage.lock().map_err(|_| CoreError::StorageError {
            reason: "Poisoned storage mutex".to_string(),
        })?;
        card::set_default_card(guard.conn(), &card_id)
    }

    pub fn get_total_balance_tiyin(&self) -> Result<i64, CoreError> {
        let guard = self.storage.lock().map_err(|_| CoreError::StorageError {
            reason: "Poisoned storage mutex".to_string(),
        })?;
        card::get_total_balance_tiyin(guard.conn())
    }

    // --- 2. Контакты и русские алиасы ---

    pub fn add_contact_with_aliases(
        &self,
        display_name: String,
        raw_card_pan: String,
        card_token: String,
        aliases_ru: Vec<String>,
        now_ts: i64,
    ) -> Result<ContactRecord, CoreError> {
        let guard = self.storage.lock().map_err(|_| CoreError::StorageError {
            reason: "Poisoned storage mutex".to_string(),
        })?;
        contacts::add_contact_with_aliases(
            guard.conn(),
            &self.configs.bins,
            &display_name,
            &raw_card_pan,
            &card_token,
            &aliases_ru,
            now_ts,
        )
    }

    pub fn list_contacts(&self) -> Result<Vec<ContactRecord>, CoreError> {
        let guard = self.storage.lock().map_err(|_| CoreError::StorageError {
            reason: "Poisoned storage mutex".to_string(),
        })?;
        contacts::list_contacts(guard.conn())
    }

    // --- 3. Уведомления (Tier 0) ---

    pub fn ingest_notification(
        &self,
        source_package: String,
        raw_text: String,
        timestamp: i64,
    ) -> Result<IngestOutcome, CoreError> {
        let guard = self.storage.lock().map_err(|_| CoreError::StorageError {
            reason: "Poisoned storage mutex".to_string(),
        })?;
        parser::ingest_notification(
            guard.conn(),
            &self.configs.notifications,
            self.configs.limits.dedup_window_secs,
            &source_package,
            &raw_text,
            timestamp,
        )
    }

    // --- 4. Единый конвейер транзакций ---

    #[allow(clippy::too_many_arguments)]
    pub fn create_transfer_proposal(
        &self,
        source_card_id: String,
        recipient_query_ru: String,
        amount_tiyin: i64,
        raw_source_text: String,
        origin: TxOrigin,
        now_ts: i64,
    ) -> Result<PendingTransaction, CoreError> {
        let guard = self.storage.lock().map_err(|_| CoreError::StorageError {
            reason: "Poisoned storage mutex".to_string(),
        })?;
        tx_pipeline::create_transfer_proposal(
            guard.conn(),
            &self.configs.limits,
            &source_card_id,
            &recipient_query_ru,
            amount_tiyin,
            &raw_source_text,
            origin,
            now_ts,
        )
    }

    #[allow(clippy::too_many_arguments)]
    pub fn create_transfer_proposal_by_contact_id(
        &self,
        source_card_id: String,
        contact_id: String,
        amount_tiyin: i64,
        raw_source_text: String,
        origin: TxOrigin,
        now_ts: i64,
    ) -> Result<PendingTransaction, CoreError> {
        let guard = self.storage.lock().map_err(|_| CoreError::StorageError {
            reason: "Poisoned storage mutex".to_string(),
        })?;
        tx_pipeline::create_transfer_proposal_by_contact_id(
            guard.conn(),
            &self.configs.limits,
            &source_card_id,
            &contact_id,
            amount_tiyin,
            &raw_source_text,
            origin,
            now_ts,
        )
    }

    pub fn confirm_and_execute_tx(
        &self,
        pending_tx_id: String,
        auth_proof: AuthProof,
        now_ts: i64,
    ) -> Result<TransactionReceipt, CoreError> {
        let mut guard = self.storage.lock().map_err(|_| CoreError::StorageError {
            reason: "Poisoned storage mutex".to_string(),
        })?;
        tx_pipeline::confirm_and_execute_tx(
            guard.conn_mut(),
            &self.configs.limits,
            &self.rail,
            &pending_tx_id,
            auth_proof,
            now_ts,
        )
    }

    pub fn cancel_pending_tx(&self, pending_tx_id: String) -> Result<(), CoreError> {
        let guard = self.storage.lock().map_err(|_| CoreError::StorageError {
            reason: "Poisoned storage mutex".to_string(),
        })?;
        tx_pipeline::cancel_pending_tx(guard.conn(), &pending_tx_id)
    }

    // --- 5. Регулярные платежи и проактивный чат ассистента ---

    pub fn add_recurring_bill(
        &self,
        title: String,
        category: String,
        recipient_token: String,
        expected_amount_tiyin: i64,
        due_day_of_month: i32,
        next_due_at: i64,
    ) -> Result<RecurringBill, CoreError> {
        let guard = self.storage.lock().map_err(|_| CoreError::StorageError {
            reason: "Poisoned storage mutex".to_string(),
        })?;
        chat_engine::add_recurring_bill(
            guard.conn(),
            &title,
            &category,
            &recipient_token,
            expected_amount_tiyin,
            due_day_of_month,
            next_due_at,
        )
    }

    pub fn list_recurring_bills(&self) -> Result<Vec<RecurringBill>, CoreError> {
        let guard = self.storage.lock().map_err(|_| CoreError::StorageError {
            reason: "Poisoned storage mutex".to_string(),
        })?;
        chat_engine::list_recurring_bills(guard.conn())
    }

    pub fn evaluate_deterministic_triggers(
        &self,
        default_card_id: String,
        now_ts: i64,
    ) -> Result<Vec<ChatItem>, CoreError> {
        let guard = self.storage.lock().map_err(|_| CoreError::StorageError {
            reason: "Poisoned storage mutex".to_string(),
        })?;
        chat_engine::evaluate_deterministic_triggers(
            guard.conn(),
            &self.configs.limits,
            &default_card_id,
            now_ts,
        )
    }

    pub fn get_active_chat_feed(&self, now_ts: i64) -> Result<Vec<ChatItem>, CoreError> {
        let guard = self.storage.lock().map_err(|_| CoreError::StorageError {
            reason: "Poisoned storage mutex".to_string(),
        })?;
        chat_engine::get_active_chat_feed(guard.conn(), now_ts)
    }

    pub fn handle_chat_card_action(
        &self,
        default_card_id: String,
        chat_item_id: String,
        action: ChatCardAction,
        now_ts: i64,
    ) -> Result<ChatActionOutcome, CoreError> {
        let guard = self.storage.lock().map_err(|_| CoreError::StorageError {
            reason: "Poisoned storage mutex".to_string(),
        })?;
        chat_engine::handle_chat_card_action(
            guard.conn(),
            &self.configs.limits,
            &default_card_id,
            &chat_item_id,
            action,
            now_ts,
        )
    }

    // --- 6. История транзакций, аналитика и голосовые/текстовые команды (Figma Wallet UI) ---

    pub fn list_recent_transactions(&self, limit: u32) -> Result<Vec<TransactionRecord>, CoreError> {
        let guard = self.storage.lock().map_err(|_| CoreError::StorageError {
            reason: "Poisoned storage mutex".to_string(),
        })?;
        analytics::list_recent_transactions(guard.conn(), limit)
    }

    pub fn list_card_transactions(
        &self,
        card_id: String,
        limit: u32,
    ) -> Result<Vec<TransactionRecord>, CoreError> {
        let guard = self.storage.lock().map_err(|_| CoreError::StorageError {
            reason: "Poisoned storage mutex".to_string(),
        })?;
        analytics::list_card_transactions(guard.conn(), &card_id, limit)
    }

    pub fn record_incoming_transfer(
        &self,
        card_id: String,
        sender_display: String,
        amount_tiyin: i64,
        now_ts: i64,
    ) -> Result<TransactionReceipt, CoreError> {
        let mut guard = self.storage.lock().map_err(|_| CoreError::StorageError {
            reason: "Poisoned storage mutex".to_string(),
        })?;
        tx_pipeline::record_incoming_transfer(
            guard.conn_mut(),
            &card_id,
            &sender_display,
            amount_tiyin,
            now_ts,
        )
    }

    pub fn get_monthly_spend_by_category(
        &self,
        now_ts: i64,
    ) -> Result<Vec<CategorySpendSummary>, CoreError> {
        let guard = self.storage.lock().map_err(|_| CoreError::StorageError {
            reason: "Poisoned storage mutex".to_string(),
        })?;
        analytics::get_monthly_spend_by_category(guard.conn(), now_ts)
    }

    pub fn execute_command_ru(
        &self,
        source_card_id: String,
        raw_command_ru: String,
        origin: TxOrigin,
        now_ts: i64,
    ) -> Result<CommandExecutionOutcome, CoreError> {
        let guard = self.storage.lock().map_err(|_| CoreError::StorageError {
            reason: "Poisoned storage mutex".to_string(),
        })?;
        ai_engine::execute_command_ru(
            guard.conn(),
            &self.configs,
            &source_card_id,
            &raw_command_ru,
            origin,
            now_ts,
        )
    }
}

uniffi::setup_scaffolding!();
