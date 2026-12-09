#![allow(linker_messages)]

pub mod a2ui;
pub mod ai_engine;
pub mod analytics;
#[cfg(feature = "experimental")]
pub mod bills_vision;
pub mod card;
pub mod chat_engine;
pub mod chat_templates;
#[cfg(not(target_os = "android"))]
pub mod coarena;
pub mod config;
pub mod contacts;
pub mod ecdsa_p256;
pub mod error;
#[cfg(feature = "experimental")]
pub mod investments;
pub mod llm;
pub mod parser;
pub mod payment_rail;
pub mod privacy;
pub mod rails;
#[cfg(feature = "experimental")]
pub mod savings;
pub mod speaker;
pub mod storage;
pub mod tx_pipeline;
pub mod types;
pub mod voice_pipeline;

use crate::config::AppConfigs;
use crate::error::CoreError;
use crate::llm::backend::LlamaCppRuntime;
use crate::llm::{
    build_prompt_v2_ru, gbnf_ru_intent_v2_grammar, gbnf_ru_tool_call_grammar,
    verify_rephrased_chat_numbers,
};
use crate::payment_rail::{
    build_external_payment_handoff, supported_uzbek_banks, MockLedgerRail, PaymentRail,
};
use crate::speaker::SpeakerEnrollmentBuffer;
use crate::storage::{EncryptedStorage, CURRENT_SCHEMA_VERSION};
use crate::types::{
    AuthProof, Card, CardInspectionResult, CategorySpendSummary, ChatActionOutcome, ChatCardAction,
    ChatItem, CommandExecutionOutcome, CommandProposal, ConfirmTransferOutcome, ContactRecord,
    CoreInfo, ExternalPaymentHandoffPayload, HandoffInstruction, IngestOutcome, LlmInfo, LlmParams,
    LlmRuntimeStats, LlmStatus, ModelKind, ModelRecord, NetworkEvent, ParseTier,
    ParsedCommandIntent, PaymentRailKind, PendingTransaction, RailMode, ReconcileResult,
    RecurringBill, SpeakerDecision, SpeakerEnrollmentState, SpeakerProfileInfo,
    TransactionReceipt, TransactionRecord, TxOrigin, UzbekBankApp, VoiceConfirmationDecision,
    WalletSnapshot,
};
use secrecy::SecretSlice;
use std::sync::{Mutex, MutexGuard, RwLock};

/// Внешний callback-интерфейс для локальной LLM (запасной путь UniFFI / FakeLlm, §2.5, F6.1).
#[uniffi::export(callback_interface)]
pub trait ForeignLlm: Send + Sync {
    fn infer(&self, prompt: String, gbnf: String, max_tokens: u32) -> Result<String, CoreError>;
}

#[derive(Default)]
struct LlmRuntimeHolder {
    params: Option<LlmParams>,
    foreign_backend: Option<Box<dyn ForeignLlm>>,
    native_backend: Option<LlamaCppRuntime>,
}

/// Потокобезопасный фасад UniFFI (proc-macro, без `.udl`) для вызова MVP-ядра Argon из Kotlin (Android).
#[derive(uniffi::Object)]
pub struct ArgonCore {
    storage: Mutex<EncryptedStorage>,
    speaker_state: Mutex<SpeakerEnrollmentBuffer>,
    llm_execution: Mutex<LlmRuntimeHolder>,
    llm_status: RwLock<LlmStatus>,
    llm_stats: RwLock<Option<LlmRuntimeStats>>,
    configs: AppConfigs,
    rail: Box<dyn PaymentRail>,
}

pub type ArgonEngine = ArgonCore;

impl ArgonCore {
    /// Вспомогательный метод захвата мьютекса хранилища (F0.9).
    fn db(&self) -> Result<MutexGuard<'_, EncryptedStorage>, CoreError> {
        self.storage.lock().map_err(|_| CoreError::StorageError {
            reason: "Poisoned storage mutex".to_string(),
        })
    }

    fn speaker_buf(&self) -> Result<MutexGuard<'_, SpeakerEnrollmentBuffer>, CoreError> {
        self.speaker_state
            .lock()
            .map_err(|_| CoreError::StorageError {
                reason: "Poisoned speaker mutex".to_string(),
            })
    }

    fn llm_execution(&self) -> Result<MutexGuard<'_, LlmRuntimeHolder>, CoreError> {
        self.llm_execution.lock().map_err(|_| CoreError::StorageError {
            reason: "Poisoned llm mutex".to_string(),
        })
    }

    fn set_llm_status(&self, status: LlmStatus) {
        if let Ok(mut guard) = self.llm_status.write() {
            *guard = status;
        }
    }

    fn set_llm_stats(&self, stats: Option<LlmRuntimeStats>) {
        if let Ok(mut guard) = self.llm_stats.write() {
            *guard = stats;
        }
    }

    fn infer_tier1_with_loaded_llm(
        &self,
        raw_text_ru: &str,
    ) -> Result<Option<(String, String, u32)>, CoreError> {
        let mut holder = self.llm_execution()?;
        let max_tokens = holder.params.as_ref().map(|p| p.max_tokens);
        if let Some(ref mut native) = holder.native_backend {
            let model_id = native.model_id().to_string();
            let res = match native.infer_tool_call(raw_text_ru, max_tokens) {
                Ok(out) => {
                    self.set_llm_stats(Some(native.stats()));
                    Ok(Some((model_id, out.raw_text, out.total_ms.max(1))))
                }
                Err(_) => Ok(None),
            };
            return res;
        }
        let current_status = self.llm_status();
        if let (LlmStatus::Ready { model_id }, Some(backend)) =
            (current_status, &holder.foreign_backend)
        {
            let prompt = build_prompt_v2_ru(raw_text_ru);
            let gbnf = gbnf_ru_intent_v2_grammar().to_string();
            return match backend.infer(prompt, gbnf, max_tokens.unwrap_or(96)) {
                Ok(raw_json) => Ok(Some((model_id, raw_json, 120))),
                Err(_) => Ok(None),
            };
        }
        Ok(None)
    }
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
        let secret_key = SecretSlice::from(encryption_key);
        let storage = EncryptedStorage::open_secret(&db_path, secret_key)?;
        let rail: Box<dyn PaymentRail> = Box::new(MockLedgerRail::with_failure_every_n(
            configs.limits.mock_rail_latency_ms,
            configs.limits.mock_rail_failure_every_n,
        ));
        Ok(Self {
            storage: Mutex::new(storage),
            speaker_state: Mutex::new(SpeakerEnrollmentBuffer::new()),
            llm_execution: Mutex::new(LlmRuntimeHolder::default()),
            llm_status: RwLock::new(LlmStatus::NotLoaded),
            llm_stats: RwLock::new(None),
            configs,
            rail,
        })
    }

    pub fn core_info(&self) -> CoreInfo {
        let schema_version = self
            .db()
            .and_then(|g| g.user_version())
            .unwrap_or(CURRENT_SCHEMA_VERSION);
        CoreInfo {
            version: env!("CARGO_PKG_VERSION").to_string(),
            schema_version,
            experimental_enabled: cfg!(feature = "experimental"),
        }
    }

    pub fn format_tiyin_ru(&self, amount_tiyin: i64) -> String {
        chat_templates::format_tiyin_ru(amount_tiyin)
    }

    pub fn wipe_all_data(&self) -> Result<(), CoreError> {
        let guard = self.db()?;
        privacy::wipe_all_data(guard.conn())?;
        if let Ok(mut spk) = self.speaker_buf() {
            spk.clear_enrollment();
            spk.invalidate_profile_cache();
            spk.last_decision = None;
            spk.last_verified_at = None;
        }
        Ok(())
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
        let guard = self.db()?;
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
        let guard = self.db()?;
        card::list_user_cards(guard.conn())
    }

    pub fn set_default_card(&self, card_id: String) -> Result<Card, CoreError> {
        let guard = self.db()?;
        card::set_default_card(guard.conn(), &card_id)
    }

    pub fn delete_user_card(&self, card_id: String) -> Result<(), CoreError> {
        let guard = self.db()?;
        card::delete_user_card(guard.conn(), &card_id)
    }

    pub fn get_total_balance_tiyin(&self) -> Result<i64, CoreError> {
        let guard = self.db()?;
        card::get_total_balance_tiyin(guard.conn())
    }

    pub fn get_wallet_snapshot(&self) -> Result<WalletSnapshot, CoreError> {
        let now_ts = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs() as i64)
            .unwrap_or(0);
        let guard = self.db()?;
        let cards = card::list_user_cards(guard.conn())?;
        let total_balance_tiyin: i64 = cards
            .iter()
            .map(|c| c.balance_tiyin)
            .fold(0i64, i64::saturating_add);
        let contacts = contacts::list_contacts(guard.conn())?;
        let transactions = analytics::list_recent_transactions(guard.conn(), 100)?;
        let recurring_bills = chat_engine::list_recurring_bills(guard.conn())?;
        let chat_feed = chat_engine::get_active_chat_feed(guard.conn(), now_ts)?;
        let active_chat_count = u32::try_from(chat_feed.len()).unwrap_or(u32::MAX);
        Ok(WalletSnapshot {
            cards,
            total_balance_tiyin,
            contacts,
            transactions,
            recurring_bills,
            chat_feed,
            active_chat_count,
        })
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
        let guard = self.db()?;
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
        let guard = self.db()?;
        contacts::list_contacts(guard.conn())
    }

    pub fn delete_contact(&self, contact_id: String) -> Result<(), CoreError> {
        let guard = self.db()?;
        contacts::delete_contact(guard.conn(), &contact_id)
    }

    // --- 3. Уведомления (Tier 0) ---

    pub fn ingest_notification(
        &self,
        source_package: String,
        raw_text: String,
        timestamp: i64,
    ) -> Result<IngestOutcome, CoreError> {
        let guard = self.db()?;
        parser::ingest_notification(
            guard.conn(),
            &self.configs.notifications,
            self.configs.limits.dedup_window_secs,
            &source_package,
            &raw_text,
            timestamp,
        )
    }

    pub fn ingest_notification_with_title(
        &self,
        source_package: String,
        title: Option<String>,
        raw_text: String,
        timestamp: i64,
    ) -> Result<IngestOutcome, CoreError> {
        let guard = self.db()?;
        parser::ingest_notification_with_title(
            guard.conn(),
            &self.configs.notifications,
            self.configs.limits.dedup_window_secs,
            &source_package,
            title.as_deref(),
            &raw_text,
            timestamp,
        )
    }

    pub fn ingest_shared_text(
        &self,
        raw_text: String,
        timestamp: i64,
    ) -> Result<IngestOutcome, CoreError> {
        let guard = self.db()?;
        parser::ingest_shared_text(
            guard.conn(),
            &self.configs.notifications,
            self.configs.limits.dedup_window_secs,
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
        let guard = self.db()?;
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
        let guard = self.db()?;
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

    pub fn get_pending_tx(&self, pending_tx_id: String) -> Result<PendingTransaction, CoreError> {
        let guard = self.db()?;
        tx_pipeline::get_pending_tx(guard.conn(), &pending_tx_id)
    }

    pub fn register_confirmation_public_key(
        &self,
        public_key_der: Vec<u8>,
    ) -> Result<(), CoreError> {
        let guard = self.db()?;
        tx_pipeline::register_confirmation_public_key(guard.conn(), &public_key_der)
    }

    pub fn register_biometric_confirmation_pubkey_hex(
        &self,
        pubkey_der_hex: String,
    ) -> Result<(), CoreError> {
        let guard = self.db()?;
        tx_pipeline::register_biometric_confirmation_pubkey_hex(guard.conn(), &pubkey_der_hex)
    }

    pub fn confirm_and_execute_tx(
        &self,
        pending_tx_id: String,
        auth_proof: AuthProof,
        now_ts: i64,
    ) -> Result<TransactionReceipt, CoreError> {
        let prepared = {
            let mut guard = self.db()?;
            if matches!(auth_proof, AuthProof::VoiceConfirmed { .. }) {
                let spk = self.speaker_buf()?;
                speaker::enforce_speaker_policy_for_voice(guard.conn(), &spk)?;
            }
            tx_pipeline::prepare_and_reserve_tx(
                guard.conn_mut(),
                &self.configs.limits,
                &pending_tx_id,
                auth_proof,
                now_ts,
            )?
        };

        let rail_result = self.rail.execute_transfer(
            &prepared.row.id,
            &prepared.row.source_card_id,
            &prepared.row.recipient_token,
            prepared.row.amount_tiyin,
        );

        let mut guard = self.db()?;
        tx_pipeline::finalize_or_rollback_tx(guard.conn_mut(), prepared, rail_result, now_ts)
    }

    pub fn prepare_external_handoff(
        &self,
        pending_tx_id: String,
        rail: PaymentRailKind,
        auth_proof: AuthProof,
        now_ts: i64,
    ) -> Result<ExternalPaymentHandoffPayload, CoreError> {
        let mut guard = self.db()?;
        if matches!(auth_proof, AuthProof::VoiceConfirmed { .. }) {
            let spk = self.speaker_buf()?;
            speaker::enforce_speaker_policy_for_voice(guard.conn(), &spk)?;
        }
        tx_pipeline::prepare_external_handoff(
            guard.conn_mut(),
            &self.configs.limits,
            rail,
            &pending_tx_id,
            auth_proof,
            now_ts,
        )
    }

    pub fn build_external_payment_handoff(
        &self,
        rail: PaymentRailKind,
        confirmed_tx: PendingTransaction,
    ) -> Result<ExternalPaymentHandoffPayload, CoreError> {
        build_external_payment_handoff(rail, &confirmed_tx)
    }

    pub fn active_payment_rail_kind(&self) -> PaymentRailKind {
        self.rail.kind()
    }

    pub fn get_rail_mode(&self) -> Result<RailMode, CoreError> {
        let guard = self.db()?;
        tx_pipeline::get_rail_mode(guard.conn())
    }

    pub fn set_rail_mode(&self, mode: RailMode) -> Result<(), CoreError> {
        let guard = self.db()?;
        tx_pipeline::set_rail_mode(guard.conn(), mode)
    }

    pub fn supported_uzbek_banks(&self) -> Vec<UzbekBankApp> {
        supported_uzbek_banks()
    }

    pub fn confirm_and_handoff_tx(
        &self,
        pending_tx_id: String,
        target_bank: Option<String>,
        auth_proof: AuthProof,
        now_ms: i64,
    ) -> Result<HandoffInstruction, CoreError> {
        let mut guard = self.db()?;
        if matches!(auth_proof, AuthProof::VoiceConfirmed { .. }) {
            let spk = self.speaker_buf()?;
            speaker::enforce_speaker_policy_for_voice(guard.conn(), &spk)?;
        }
        tx_pipeline::confirm_and_handoff_tx(
            guard.conn_mut(),
            &self.configs.limits,
            &pending_tx_id,
            target_bank.as_deref(),
            auth_proof,
            now_ms,
        )
    }

    pub fn confirm_transfer(
        &self,
        pending_tx_id: String,
        target_bank: Option<String>,
        auth_proof: AuthProof,
        now_ms: i64,
    ) -> Result<ConfirmTransferOutcome, CoreError> {
        match self.get_rail_mode()? {
            RailMode::Demo => {
                let receipt =
                    self.confirm_and_execute_tx(pending_tx_id, auth_proof, now_ms / 1000)?;
                Ok(ConfirmTransferOutcome::DemoExecuted { receipt })
            }
            RailMode::SmartHandoff => {
                let instruction =
                    self.confirm_and_handoff_tx(pending_tx_id, target_bank, auth_proof, now_ms)?;
                Ok(ConfirmTransferOutcome::SmartHandoff { instruction })
            }
        }
    }

    pub fn update_handoff_target_bank(
        &self,
        pending_tx_id: String,
        target_bank: String,
    ) -> Result<HandoffInstruction, CoreError> {
        let mut guard = self.db()?;
        tx_pipeline::update_handoff_target_bank(guard.conn_mut(), &pending_tx_id, &target_bank)
    }

    pub fn reconcile_incoming_notification(
        &self,
        bank: String,
        amount_uzs: i64,
        timestamp_ms: i64,
        raw_hash: String,
    ) -> Result<ReconcileResult, CoreError> {
        let mut guard = self.db()?;
        tx_pipeline::reconcile_incoming_notification(
            guard.conn_mut(),
            &bank,
            amount_uzs,
            timestamp_ms,
            &raw_hash,
        )
    }

    pub fn expire_stale_pending_transfers(&self, now_ms: i64) -> Result<u32, CoreError> {
        let mut guard = self.db()?;
        tx_pipeline::expire_stale_pending_transfers(guard.conn_mut(), now_ms)
    }

    pub fn cancel_pending_tx(&self, pending_tx_id: String) -> Result<(), CoreError> {
        let guard = self.db()?;
        tx_pipeline::cancel_pending_tx(guard.conn(), &pending_tx_id)
    }

    pub fn evaluate_voice_confirmation_phrase_ru(
        &self,
        raw_transcript_ru: String,
    ) -> VoiceConfirmationDecision {
        voice_pipeline::evaluate_voice_confirmation_phrase_ru(&raw_transcript_ru)
    }

    // --- 5. Регулярные платежи и проактивный чат ассистента ---

    pub fn compute_next_due_at(
        &self,
        due_day_of_month: i32,
        now_ts: i64,
    ) -> Result<i64, CoreError> {
        chat_engine::compute_next_due_at(
            due_day_of_month,
            now_ts,
            self.configs.limits.tz_offset_secs,
        )
    }

    pub fn add_recurring_bill(
        &self,
        title: String,
        category: String,
        recipient_token: String,
        expected_amount_tiyin: i64,
        due_day_of_month: i32,
        next_due_at: i64,
    ) -> Result<RecurringBill, CoreError> {
        let guard = self.db()?;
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

    #[allow(clippy::too_many_arguments)]
    pub fn add_recurring_bill_with_display(
        &self,
        title: String,
        category: String,
        recipient_display: String,
        recipient_token: String,
        expected_amount_tiyin: i64,
        due_day_of_month: i32,
        next_due_at: i64,
    ) -> Result<RecurringBill, CoreError> {
        let guard = self.db()?;
        chat_engine::add_recurring_bill_with_display(
            guard.conn(),
            &title,
            &category,
            &recipient_display,
            &recipient_token,
            expected_amount_tiyin,
            due_day_of_month,
            next_due_at,
        )
    }

    pub fn list_recurring_bills(&self) -> Result<Vec<RecurringBill>, CoreError> {
        let guard = self.db()?;
        chat_engine::list_recurring_bills(guard.conn())
    }

    pub fn delete_recurring_bill(&self, bill_id: String) -> Result<(), CoreError> {
        let guard = self.db()?;
        chat_engine::delete_recurring_bill(guard.conn(), &bill_id)
    }

    pub fn evaluate_deterministic_triggers(
        &self,
        default_card_id: String,
        now_ts: i64,
    ) -> Result<Vec<ChatItem>, CoreError> {
        let guard = self.db()?;
        chat_engine::evaluate_deterministic_triggers(
            guard.conn(),
            &self.configs.limits,
            &default_card_id,
            now_ts,
        )
    }

    pub fn get_active_chat_feed(&self, now_ts: i64) -> Result<Vec<ChatItem>, CoreError> {
        let guard = self.db()?;
        chat_engine::get_active_chat_feed(guard.conn(), now_ts)
    }

    pub fn reactivate_unexecuted_chat_items(&self, now_ts: i64) -> Result<u32, CoreError> {
        let guard = self.db()?;
        let count = chat_engine::reactivate_unexecuted_chat_items(guard.conn(), now_ts)?;
        Ok(u32::try_from(count).unwrap_or(u32::MAX))
    }

    pub fn handle_chat_card_action(
        &self,
        default_card_id: String,
        chat_item_id: String,
        action: ChatCardAction,
        now_ts: i64,
    ) -> Result<ChatActionOutcome, CoreError> {
        let guard = self.db()?;
        chat_engine::handle_chat_card_action(
            guard.conn(),
            &self.configs.limits,
            &default_card_id,
            &chat_item_id,
            action,
            now_ts,
        )
    }

    // --- 6. История транзакций, аналитика и голосовые/текстовые команды ---

    pub fn list_recent_transactions(&self, limit: u32) -> Result<Vec<TransactionRecord>, CoreError> {
        let guard = self.db()?;
        analytics::list_recent_transactions(guard.conn(), limit)
    }

    pub fn list_card_transactions(
        &self,
        card_id: String,
        limit: u32,
    ) -> Result<Vec<TransactionRecord>, CoreError> {
        let guard = self.db()?;
        analytics::list_card_transactions(guard.conn(), &card_id, limit)
    }

    pub fn search_transactions(
        &self,
        query: String,
        card_id: Option<String>,
        limit: u32,
    ) -> Result<Vec<TransactionRecord>, CoreError> {
        let guard = self.db()?;
        analytics::search_transactions(guard.conn(), &query, card_id.as_deref(), limit)
    }

    pub fn record_incoming_transfer(
        &self,
        card_id: String,
        sender_display: String,
        amount_tiyin: i64,
        now_ts: i64,
    ) -> Result<TransactionReceipt, CoreError> {
        let mut guard = self.db()?;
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
        let guard = self.db()?;
        analytics::get_monthly_spend_by_category_with_tz(
            guard.conn(),
            now_ts,
            self.configs.limits.tz_offset_secs,
        )
    }

    pub fn parse_command_tier0_ru(
        &self,
        raw_command_ru: String,
    ) -> Result<ParsedCommandIntent, CoreError> {
        ai_engine::parse_command_tier0_ru(&raw_command_ru)
    }

    pub fn propose_from_command_ru(
        &self,
        source_card_id: String,
        raw_command_ru: String,
        origin: TxOrigin,
        now_ts: i64,
    ) -> Result<CommandExecutionOutcome, CoreError> {
        let guard = self.db()?;
        if origin == TxOrigin::Voice {
            let spk = self.speaker_buf()?;
            speaker::enforce_speaker_policy_for_voice(guard.conn(), &spk)?;
        }
        ai_engine::propose_from_command_ru(
            guard.conn(),
            &self.configs,
            &source_card_id,
            &raw_command_ru,
            origin,
            now_ts,
        )
    }

    /// Совместимый метод для существующего Android UI (`MainActivity.kt`).
    pub fn execute_voice_or_text_command(
        &self,
        source_card_id: String,
        raw_command_ru: String,
        origin: TxOrigin,
        now_ts: i64,
    ) -> Result<CommandExecutionOutcome, CoreError> {
        self.propose_from_command_ru(source_card_id, raw_command_ru, origin, now_ts)
    }

    /// Каскад Tier 0 -> Tier 1 LLM -> `CommandProposal` (§2.5, F4.3, F6.1, F6.4).
    /// Инференс LLM выполняется под отдельным мьютексом `llm_state`, не блокируя `storage`.
    pub fn propose_command_ru(
        &self,
        source_card_id: String,
        raw_command_ru: String,
        origin: TxOrigin,
        now_ts: i64,
    ) -> Result<CommandProposal, CoreError> {
        if origin == TxOrigin::Voice {
            let guard = self.db()?;
            let spk = self.speaker_buf()?;
            speaker::enforce_speaker_policy_for_voice(guard.conn(), &spk)?;
        }

        if llm::has_prompt_injection_ru(&raw_command_ru) {
            return Ok(CommandProposal::NeedsClarification {
                question_ru: "Запрос отклонён правилами безопасности: перевод и оплата возможны только с вашим явным подтверждением.".to_string(),
            });
        }

        if let Ok(intent) = ai_engine::parse_command_tier0_ru(&raw_command_ru) {
            let guard = self.db()?;
            return ai_engine::resolve_intent_to_proposal_ru(
                guard.conn(),
                &self.configs,
                &source_card_id,
                &raw_command_ru,
                origin,
                now_ts,
                intent,
                ParseTier::Tier0,
            );
        }

        let llm_infer_result = self.infer_tier1_with_loaded_llm(&raw_command_ru)?;
        let guard = self.db()?;
        let tier1_ref = llm_infer_result
            .as_ref()
            .map(|(model_id, raw_json, latency_ms)| (model_id.as_str(), raw_json.as_str(), *latency_ms));
        ai_engine::resolve_tier1_result_ru(
            guard.conn(),
            &self.configs,
            &source_card_id,
            &raw_command_ru,
            origin,
            now_ts,
            tier1_ref,
        )
    }

    /// Прямой разбор команды через загруженную локальную LLM Qwen3-1.7B (без короткого пути Tier 0).
    pub fn propose_command_with_llm_ru(
        &self,
        source_card_id: String,
        raw_command_ru: String,
        origin: TxOrigin,
        now_ts: i64,
    ) -> Result<CommandProposal, CoreError> {
        if origin == TxOrigin::Voice {
            let guard = self.db()?;
            let spk = self.speaker_buf()?;
            speaker::enforce_speaker_policy_for_voice(guard.conn(), &spk)?;
        }

        if llm::has_prompt_injection_ru(&raw_command_ru) {
            return Ok(CommandProposal::NeedsClarification {
                question_ru: "Запрос отклонён правилами безопасности: перевод и оплата возможны только с вашим явным подтверждением.".to_string(),
            });
        }

        let (model_id, raw_json, latency_ms) = self
            .infer_tier1_with_loaded_llm(&raw_command_ru)?
            .ok_or(CoreError::ModelNotLoaded)?;
        let infer_closure = |_: &str| Ok((raw_json.clone(), latency_ms));
        let guard = self.db()?;
        ai_engine::propose_command_tier1_only_ru(
            guard.conn(),
            &self.configs,
            &source_card_id,
            &raw_command_ru,
            origin,
            now_ts,
            &model_id,
            &infer_closure,
        )
    }

    /// Анализ входящего/расшаренного сообщения (SMS, Telegram, WhatsApp — только как источник данных)
    /// через Qwen3-1.7B с маскированием номеров карт/балансов и обязательным ручным подтверждением (`TxOrigin::ChatSuggestion`).
    pub fn analyze_message_with_llm_ru(
        &self,
        source_card_id: String,
        channel: String,
        sender_label: String,
        message_text: String,
        now_ts: i64,
    ) -> Result<CommandProposal, CoreError> {
        if llm::has_prompt_injection_ru(&message_text) {
            return Ok(CommandProposal::NeedsClarification {
                question_ru: "Запрос отклонён правилами безопасности: перевод и оплата возможны только с вашим явным подтверждением.".to_string(),
            });
        }

        let masked_body = card::mask_balance_in_text(&card::mask_pan_in_text(&message_text));
        let ch = channel.trim();
        let snd = sender_label.trim();
        let formatted = if ch.is_empty() && snd.is_empty() {
            masked_body.clone()
        } else if snd.is_empty() {
            format!("[{ch}]: {masked_body}")
        } else {
            format!("[{ch} {snd}]: {masked_body}")
        };

        if let Some((model_id, raw_json, latency_ms)) =
            self.infer_tier1_with_loaded_llm(&formatted)?
        {
            let infer_closure = |_: &str| Ok((raw_json.clone(), latency_ms));
            let guard = self.db()?;
            return ai_engine::propose_command_tier1_only_ru(
                guard.conn(),
                &self.configs,
                &source_card_id,
                &formatted,
                TxOrigin::ChatSuggestion,
                now_ts,
                &model_id,
                &infer_closure,
            );
        }

        // Если LLM ещё не загружена (например, идёт скачивание GGUF), безопасно пробуем детерминированный каскад
        let guard = self.db()?;
        ai_engine::propose_command_cascade_ru(
            guard.conn(),
            &self.configs,
            &source_card_id,
            &masked_body,
            TxOrigin::ChatSuggestion,
            now_ts,
            None,
        )
    }

    /// Сохраняет регулярный платёж ТОЛЬКО после явного нажатия кнопки подтверждения пользователем.
    #[allow(clippy::too_many_arguments)]
    pub fn confirm_schedule_bill_proposal(
        &self,
        title: String,
        category: String,
        recipient_display: String,
        recipient_token: String,
        expected_amount_tiyin: i64,
        due_day_of_month: i32,
        next_due_at: i64,
    ) -> Result<RecurringBill, CoreError> {
        self.add_recurring_bill_with_display(
            title,
            category,
            recipient_display,
            recipient_token,
            expected_amount_tiyin,
            due_day_of_month,
            next_due_at,
        )
    }

    // --- 7. Управление локальной LLM (Ф6) ---

    pub fn llm_load(&self, model_path: String, params: LlmParams) -> Result<LlmInfo, CoreError> {
        if model_path.trim().is_empty() {
            return Err(CoreError::ModelNotLoaded);
        }

        // Ищем зарегистрированный id модели в БД или строим по имени файла
        let registered_id: Option<String> = self
            .db()
            .ok()
            .and_then(|guard| {
                guard
                    .conn()
                    .query_row(
                        "SELECT id FROM models WHERE path = ?1 LIMIT 1",
                        rusqlite::params![&model_path],
                        |r| r.get(0),
                    )
                    .ok()
            });
        let model_id = registered_id.unwrap_or_else(|| {
            std::path::Path::new(&model_path)
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or(&model_path)
                .to_lowercase()
        });

        // Удерживаем `llm_execution` на время выгрузки и загрузки, чтобы два параллельных
        // `llm_load` не удваивали пиковую ОЗУ; чтение `llm_status`/`llm_stats` идёт без блокировки (RwLock).
        self.set_llm_status(LlmStatus::Loading);
        self.set_llm_stats(None);
        let mut holder = self.llm_execution()?;
        holder.params = None;
        holder.native_backend = None;
        holder.foreign_backend = None;

        match LlamaCppRuntime::load(&model_path, model_id, &params) {
            Ok(runtime) => {
                let info = runtime.info();
                let initial_stats = runtime.stats();
                holder.params = Some(params);
                holder.foreign_backend = None;
                holder.native_backend = Some(runtime);
                self.set_llm_status(LlmStatus::Ready {
                    model_id: info.model_id.clone(),
                });
                self.set_llm_stats(Some(initial_stats));
                Ok(info)
            }
            Err(e) => {
                self.set_llm_status(LlmStatus::Failed {
                    reason: e.to_string(),
                });
                Err(e)
            }
        }
    }

    pub fn llm_attach_foreign(&self, backend: Box<dyn ForeignLlm>, model_id: String) {
        if let Ok(mut holder) = self.llm_execution() {
            holder.native_backend = None;
            holder.foreign_backend = Some(backend);
            self.set_llm_status(LlmStatus::Ready { model_id });
            self.set_llm_stats(None);
        }
    }

    pub fn llm_unload(&self) {
        if let Ok(mut holder) = self.llm_execution() {
            holder.params = None;
            holder.foreign_backend = None;
            holder.native_backend = None;
            self.set_llm_status(LlmStatus::NotLoaded);
            self.set_llm_stats(None);
        }
    }

    pub fn llm_status(&self) -> LlmStatus {
        self.llm_status
            .read()
            .map(|guard| guard.clone())
            .unwrap_or(LlmStatus::NotLoaded)
    }

    pub fn llm_stats(&self) -> Option<LlmRuntimeStats> {
        self.llm_stats
            .read()
            .map(|guard| guard.clone())
            .unwrap_or(None)
    }

    pub fn get_gbnf_ru_intent_grammar(&self) -> String {
        gbnf_ru_intent_v2_grammar().to_string()
    }

    pub fn get_gbnf_tool_call_grammar(&self) -> String {
        gbnf_ru_tool_call_grammar().to_string()
    }

    pub fn rephrase_chat_item_ru(&self, chat_item_id: String) -> Result<String, CoreError> {
        let template_body: String = {
            let guard = self.db()?;
            guard.conn().query_row(
                "SELECT body_text FROM chat_items WHERE id = ?1",
                rusqlite::params![chat_item_id],
                |r| r.get(0),
            )?
        };
        let prompt = format!(
            "Перефразируй вежливо и кратко на русском одним предложением, сохранив все числа без изменений: {template_body}"
        );
        let mut holder = self.llm_execution()?;
        if let Some(ref mut native) = holder.native_backend {
            if let Ok(out) = native.infer_standalone(&prompt, None, Some(64)) {
                self.set_llm_stats(Some(native.stats()));
                return Ok(verify_rephrased_chat_numbers(&template_body, &out.raw_text));
            }
        } else if let (LlmStatus::Ready { .. }, Some(backend)) =
            (self.llm_status(), &holder.foreign_backend)
        {
            if let Ok(candidate) = backend.infer(prompt, String::new(), 96) {
                return Ok(verify_rephrased_chat_numbers(&template_body, &candidate));
            }
        }
        Ok(template_body)
    }

    // --- 8. Голос владельца (Ф8) ---

    pub fn speaker_enroll_add_sample(
        &self,
        embedding: Vec<f32>,
        model_id: String,
        _now_ts: i64,
    ) -> Result<SpeakerEnrollmentState, CoreError> {
        let mut spk = self.speaker_buf()?;
        speaker::enroll_add_sample(&mut spk, embedding, &model_id)
    }

    pub fn speaker_enroll_finish(&self, now_ts: i64) -> Result<SpeakerProfileInfo, CoreError> {
        let guard = self.db()?;
        let mut spk = self.speaker_buf()?;
        speaker::enroll_finish(
            guard.conn(),
            &mut spk,
            self.configs.limits.speaker_threshold,
            now_ts,
        )
    }

    pub fn speaker_verify(
        &self,
        embedding: Vec<f32>,
        model_id: String,
    ) -> Result<SpeakerDecision, CoreError> {
        let guard = self.db()?;
        let mut spk = self.speaker_buf()?;
        speaker::verify_speaker(guard.conn(), &mut spk, &embedding, &model_id)
    }

    pub fn speaker_profile_info(&self) -> Option<SpeakerProfileInfo> {
        let guard = self.db().ok()?;
        speaker::get_speaker_profile_info(guard.conn())
    }

    pub fn speaker_delete_profile(&self) -> Result<(), CoreError> {
        let guard = self.db()?;
        let mut spk = self.speaker_buf()?;
        speaker::delete_speaker_profile(guard.conn(), &mut spk)
    }

    pub fn speaker_set_enforce_owner(&self, enforce: bool) -> Result<(), CoreError> {
        let mut spk = self.speaker_buf()?;
        spk.enforce_owner_for_voice = enforce;
        Ok(())
    }

    // --- 9. Прозрачность и приватность (Ф6.8) ---

    pub fn log_network_event(
        &self,
        host: String,
        purpose: String,
        bytes: i64,
        ts: i64,
    ) -> Result<(), CoreError> {
        let guard = self.db()?;
        privacy::log_network_event(guard.conn(), &host, &purpose, bytes, ts)
    }

    pub fn list_network_events(&self, limit: u32) -> Result<Vec<NetworkEvent>, CoreError> {
        let guard = self.db()?;
        privacy::list_network_events(guard.conn(), limit)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn register_model(
        &self,
        kind: ModelKind,
        model_id: String,
        path: String,
        sha256: String,
        size_bytes: i64,
        license: String,
        now_ts: i64,
    ) -> Result<ModelRecord, CoreError> {
        let guard = self.db()?;
        privacy::register_model(
            guard.conn(),
            kind,
            &model_id,
            &path,
            &sha256,
            size_bytes,
            &license,
            now_ts,
        )
    }

    pub fn list_models(&self) -> Result<Vec<ModelRecord>, CoreError> {
        let guard = self.db()?;
        privacy::list_models(guard.conn())
    }

    pub fn delete_all_models(&self) -> Result<(), CoreError> {
        let guard = self.db()?;
        privacy::delete_all_models(guard.conn())
    }
}

uniffi::setup_scaffolding!();

#[cfg(not(target_os = "android"))]
impl ArgonCore {
    /// Каскадный разбор команды с внешним Tier 1 LLM-ответом (например, Coarena API).
    /// Сохраняет все детерминированные проверки `ArgonCore` (`amount_span`, лимиты, контакты).
    pub fn propose_command_with_external_tier1_ru(
        &self,
        source_card_id: String,
        raw_command_ru: String,
        origin: TxOrigin,
        now_ts: i64,
        external_tier1: Option<(&str, &str, u32)>,
    ) -> Result<CommandProposal, CoreError> {
        let guard = self.db()?;
        if origin == TxOrigin::Voice {
            let spk = self.speaker_buf()?;
            speaker::enforce_speaker_policy_for_voice(guard.conn(), &spk)?;
        }
        match external_tier1 {
            Some((model_id, raw_json, latency_ms)) => {
                let infer_closure = |_: &str| Ok((raw_json.to_string(), latency_ms));
                ai_engine::propose_command_cascade_ru(
                    guard.conn(),
                    &self.configs,
                    &source_card_id,
                    &raw_command_ru,
                    origin,
                    now_ts,
                    Some((model_id, &infer_closure)),
                )
            }
            None => ai_engine::propose_command_cascade_ru(
                guard.conn(),
                &self.configs,
                &source_card_id,
                &raw_command_ru,
                origin,
                now_ts,
                None,
            ),
        }
    }
}

#[cfg(test)]
mod concurrency_tests {
    use super::*;
    use std::sync::Arc;
    use std::time::Instant;

    struct SlowForeignLlm;
    impl ForeignLlm for SlowForeignLlm {
        fn infer(&self, _prompt: String, _gbnf: String, _max_tokens: u32) -> Result<String, CoreError> {
            std::thread::sleep(std::time::Duration::from_millis(300));
            Ok(r#"{"intent":"TRANSFER","recipient":"папе","amount_span":"50 000"}"#.to_string())
        }
    }

    #[test]
    fn test_llm_status_and_stats_reads_do_not_block_during_inference() {
        let engine = Arc::new(
            ArgonCore::new(
                ":memory:".to_string(),
                b"0123456789abcdef0123456789abcdef".to_vec(),
                include_str!("../../../config/test_card_bins.json").to_string(),
                include_str!("../../../config/test_notification_rules.json").to_string(),
                include_str!("../../../config/test_engine_limits.json").to_string(),
            )
            .expect("ArgonCore init"),
        );

        engine.llm_attach_foreign(Box::new(SlowForeignLlm), "slow-mock-llm".to_string());
        assert_eq!(
            engine.llm_status(),
            LlmStatus::Ready {
                model_id: "slow-mock-llm".to_string()
            }
        );

        let card = engine
            .add_user_card("4187 8000 0000 4911".to_string(), 100_000_000, true, 1_730_000_000)
            .unwrap();
        engine
            .add_contact_with_aliases(
                "Папа".to_string(),
                "8600 4900 0000 0000".to_string(),
                "tok_dad".to_string(),
                vec!["папа".to_string(), "папе".to_string()],
                1_730_000_000,
            )
            .unwrap();

        let engine_clone = Arc::clone(&engine);
        let card_id = card.id.clone();
        let infer_handle = std::thread::spawn(move || {
            engine_clone.propose_command_with_llm_ru(
                card_id,
                "скинь папе 50 000 сум".to_string(),
                TxOrigin::Text,
                1_730_000_001,
            )
        });

        // Даём потоку инференса захватить мьютекс выполнения LLM
        std::thread::sleep(std::time::Duration::from_millis(50));

        // Вызовы llm_status() и llm_stats() обязаны возвращаться немедленно (< 100 мс),
        // не блокируясь за долгим 300-мс инференсом
        let t0 = Instant::now();
        let status = engine.llm_status();
        let stats = engine.llm_stats();
        let elapsed = t0.elapsed();

        assert_eq!(
            status,
            LlmStatus::Ready {
                model_id: "slow-mock-llm".to_string()
            }
        );
        let _ = stats;
        assert!(
            elapsed.as_millis() < 100,
            "llm_status/stats read took {} ms, must be non-blocking (< 100 ms)",
            elapsed.as_millis()
        );

        let outcome = infer_handle.join().expect("thread join").expect("infer ok");
        assert!(matches!(outcome, CommandProposal::PaymentProposed { .. }));
    }
}
