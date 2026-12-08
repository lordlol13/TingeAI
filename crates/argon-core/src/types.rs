use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, uniffi::Record)]
pub struct CoreInfo {
    pub version: String,
    pub schema_version: u32,
    pub experimental_enabled: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, uniffi::Enum)]
pub enum CardNetwork {
    Uzcard,
    Humo,
    Visa,
    Mastercard,
    Unknown,
}

impl CardNetwork {
    pub fn as_str(&self) -> &'static str {
        match self {
            CardNetwork::Uzcard => "UZCARD",
            CardNetwork::Humo => "HUMO",
            CardNetwork::Visa => "VISA",
            CardNetwork::Mastercard => "MASTERCARD",
            CardNetwork::Unknown => "UNKNOWN",
        }
    }

    pub fn from_db(s: &str) -> Self {
        match s {
            "UZCARD" => CardNetwork::Uzcard,
            "HUMO" => CardNetwork::Humo,
            "VISA" => CardNetwork::Visa,
            "MASTERCARD" => CardNetwork::Mastercard,
            _ => CardNetwork::Unknown,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, uniffi::Record)]
pub struct CardInspectionResult {
    pub network: CardNetwork,
    pub issuer_name: Option<String>,
    pub is_length_complete: bool,
    pub is_luhn_valid: bool,
    pub pan_masked_preview: String,
    pub card_last4: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, uniffi::Record)]
pub struct Card {
    pub id: String,
    pub pan_masked: String,
    pub card_last4: String,
    pub network: CardNetwork,
    pub issuer_name: Option<String>,
    pub balance_tiyin: i64,
    pub is_default: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, uniffi::Record)]
pub struct ContactCandidate {
    pub contact_id: String,
    pub display_name: String,
    pub card_pan_masked: String,
    pub network: CardNetwork,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, uniffi::Record)]
pub struct ContactRecord {
    pub id: String,
    pub display_name: String,
    pub card_pan_masked: String,
    pub card_token: String,
    pub network: CardNetwork,
    pub aliases_ru: Vec<String>,
}

#[cfg(not(feature = "experimental"))]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, uniffi::Enum)]
pub enum TxOrigin {
    Voice,
    Text,
    ChatSuggestion,
    RecurringReminder,
}

#[cfg(not(feature = "experimental"))]
impl TxOrigin {
    pub fn as_str(&self) -> &'static str {
        match self {
            TxOrigin::Voice => "VOICE",
            TxOrigin::Text => "TEXT",
            TxOrigin::ChatSuggestion => "CHAT_SUGGESTION",
            TxOrigin::RecurringReminder => "RECURRING_REMINDER",
        }
    }
}

#[cfg(feature = "experimental")]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, uniffi::Enum)]
pub enum TxOrigin {
    Voice,
    Text,
    ChatSuggestion,
    RecurringReminder,
    QrOrOcrBill,
    SavingsTransfer,
    InvestmentDeposit,
}

#[cfg(feature = "experimental")]
impl TxOrigin {
    pub fn as_str(&self) -> &'static str {
        match self {
            TxOrigin::Voice => "VOICE",
            TxOrigin::Text => "TEXT",
            TxOrigin::ChatSuggestion => "CHAT_SUGGESTION",
            TxOrigin::RecurringReminder => "RECURRING_REMINDER",
            TxOrigin::QrOrOcrBill => "QR_OR_OCR_BILL",
            TxOrigin::SavingsTransfer => "SAVINGS_TRANSFER",
            TxOrigin::InvestmentDeposit => "INVESTMENT_DEPOSIT",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, uniffi::Record)]
pub struct PendingTransaction {
    pub id: String,
    pub source_origin: String,
    pub source_card_id: String,
    pub recipient_contact_id: Option<String>,
    pub recipient_display: String,
    pub recipient_token: String,
    pub amount_tiyin: i64,
    pub currency: String,
    pub requires_biometric: bool,
    pub payload_hash: String,
    pub status: String,
    pub created_at: i64,
    pub expires_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, uniffi::Enum)]
pub enum AuthProof {
    VoiceConfirmed { signed_payload_hash: String },
    BiometricOrButtonConfirmed {
        signed_payload_hash: String,
        keystore_signature_hex: String,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, uniffi::Record)]
pub struct TransactionReceipt {
    pub transaction_id: String,
    pub pending_tx_id: String,
    pub amount_tiyin: i64,
    pub new_balance_tiyin: i64,
    pub executed_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, uniffi::Enum)]
pub enum IngestOutcome {
    RecordedExpense {
        transaction_id: String,
        amount_tiyin: i64,
        category: String,
    },
    DetectedIncomingBill {
        chat_item_id: String,
        merchant: String,
        amount_tiyin: i64,
    },
    DuplicateIgnored,
    UnmatchedNotification,
    IgnoredNotAllowed,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, uniffi::Record)]
pub struct ChatItem {
    pub id: String,
    pub role: String,
    pub trigger_kind: Option<String>,
    pub trigger_ref_id: Option<String>,
    pub trigger_scope: Option<String>,
    pub body_text: String,
    pub status: String,
    pub remind_at: Option<i64>,
    pub pending_tx_id: Option<String>,
    pub created_at: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, uniffi::Enum)]
pub enum ChatCardAction {
    PayNow,
    RemindLater,
    SuppressSimilar,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, uniffi::Enum)]
pub enum ChatActionOutcome {
    PaymentReady { pending_tx: PendingTransaction },
    Snoozed { remind_at: i64 },
    Suppressed { trigger_kind: String, trigger_scope: String },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, uniffi::Record)]
pub struct RecurringBill {
    pub id: String,
    pub title: String,
    pub category: String,
    pub recipient_display: String,
    pub recipient_token: String,
    pub expected_amount_tiyin: i64,
    pub due_day_of_month: i32,
    pub next_due_at: i64,
    pub last_paid_at: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, uniffi::Record)]
pub struct CategorySpendSummary {
    pub category: String,
    pub total_amount_tiyin: i64,
    pub tx_count: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, uniffi::Record)]
pub struct TransactionRecord {
    pub id: String,
    pub card_last4: String,
    pub direction: String,
    pub amount_tiyin: i64,
    pub currency: String,
    pub category: String,
    pub merchant_or_recipient: String,
    pub status: String,
    pub occurred_at: i64,
}

#[cfg(feature = "experimental")]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, uniffi::Record)]
pub struct SavingsGoal {
    pub id: String,
    pub title: String,
    pub target_amount_tiyin: i64,
    pub current_amount_tiyin: i64,
    pub auto_suggest_excess: bool,
    pub created_at: i64,
}

#[cfg(feature = "experimental")]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, uniffi::Record)]
pub struct ExcessBalanceSuggestion {
    pub goal_id: String,
    pub goal_title: String,
    pub excess_amount_tiyin: i64,
    pub suggested_transfer_tiyin: i64,
    pub chat_item_id: String,
    pub pending_tx: PendingTransaction,
}

#[cfg(feature = "experimental")]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, uniffi::Record)]
pub struct InvestmentProduct {
    pub id: String,
    pub title_ru: String,
    pub instrument_kind: String,
    pub currency: String,
    pub annual_yield_bps_test: i64,
    pub min_amount_tiyin: i64,
    pub max_amount_tiyin: i64,
    pub term_days: i64,
    pub is_withdrawable_anytime: bool,
    pub risk_label_ru: String,
}

#[cfg(feature = "experimental")]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, uniffi::Record)]
pub struct InvestmentPosition {
    pub id: String,
    pub product_id: String,
    pub title_ru: String,
    pub principal_tiyin: i64,
    pub annual_yield_bps_test: i64,
    pub status: String,
    pub opened_at: i64,
}

#[cfg(feature = "experimental")]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, uniffi::Record)]
pub struct PortfolioSummary {
    pub total_principal_tiyin: i64,
    pub estimated_annual_income_tiyin: i64,
    pub positions: Vec<InvestmentPosition>,
}

#[cfg(feature = "experimental")]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, uniffi::Record)]
pub struct SoliqQrReceipt {
    pub fiscal_drive_id: String,
    pub fiscal_receipt_id: String,
    pub fiscal_sign: String,
    pub timestamp_raw: String,
    pub total_amount_tiyin: i64,
}

#[cfg(feature = "experimental")]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, uniffi::Record)]
pub struct ScannedBillResult {
    pub scanned_bill_id: String,
    pub source_kind: String,
    pub merchant: String,
    pub category: String,
    pub amount_tiyin: i64,
    pub chat_item_id: String,
    pub pending_tx: PendingTransaction,
}

#[cfg(not(feature = "experimental"))]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, uniffi::Enum)]
pub enum ParsedCommandIntent {
    Transfer {
        recipient_alias_ru: String,
        amount_tiyin: i64,
    },
    PayBill {
        bill_query_ru: String,
        amount_tiyin: i64,
    },
    ScheduleBill {
        title: String,
        category: String,
        amount_tiyin: i64,
        due_day_of_month: i32,
    },
    QuerySpend {
        category: String,
    },
}

#[cfg(feature = "experimental")]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, uniffi::Enum)]
pub enum ParsedCommandIntent {
    Transfer {
        recipient_alias_ru: String,
        amount_tiyin: i64,
    },
    PayBill {
        bill_query_ru: String,
        amount_tiyin: i64,
    },
    ScheduleBill {
        title: String,
        category: String,
        amount_tiyin: i64,
        due_day_of_month: i32,
    },
    QuerySpend {
        category: String,
    },
    SaveToGoal {
        goal_query_ru: String,
        amount_tiyin: i64,
    },
    Invest {
        product_id: String,
        amount_tiyin: i64,
    },
}

#[allow(clippy::large_enum_variant)]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, uniffi::Enum)]
pub enum CommandExecutionOutcome {
    PendingPaymentCreated {
        pending_tx: PendingTransaction,
        summary_ru: String,
    },
    SpendSummaryReport {
        category: String,
        total_amount_tiyin: i64,
        summary_ru: String,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, uniffi::Enum)]
pub enum VoiceConfirmationDecision {
    Confirmed,
    Cancelled,
    Unclear,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, uniffi::Enum)]
pub enum ParseTier {
    Tier0,
    Tier1 { model_id: String, latency_ms: u32 },
}

#[allow(clippy::large_enum_variant)]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, uniffi::Enum)]
pub enum CommandProposal {
    PaymentProposed {
        pending_tx: PendingTransaction,
        summary_ru: String,
        tier: ParseTier,
    },
    SpendSummary {
        category: String,
        total_amount_tiyin: i64,
        summary_ru: String,
        tier: ParseTier,
    },
    Disambiguation {
        alias: String,
        candidates: Vec<ContactCandidate>,
        amount_tiyin: i64,
        tier: ParseTier,
    },
    BillScheduleProposed {
        title: String,
        category: String,
        recipient_display: String,
        recipient_token: String,
        amount_tiyin: i64,
        due_day_of_month: i32,
        summary_ru: String,
        tier: ParseTier,
    },
    NeedsClarification {
        question_ru: String,
    },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, uniffi::Enum)]
pub enum SpeakerDecision {
    Owner { score: f32 },
    NotOwner { score: f32 },
    NoProfile,
    ModelMismatch,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, uniffi::Record)]
pub struct SpeakerEnrollmentState {
    pub samples_collected: u32,
    pub samples_required: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, uniffi::Record)]
pub struct SpeakerProfileInfo {
    pub model_id: String,
    pub dim: u32,
    pub samples: u32,
    pub threshold: f32,
    pub created_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, uniffi::Record)]
pub struct WalletSnapshot {
    pub cards: Vec<Card>,
    pub total_balance_tiyin: i64,
    pub contacts: Vec<ContactRecord>,
    pub transactions: Vec<TransactionRecord>,
    pub recurring_bills: Vec<RecurringBill>,
    pub chat_feed: Vec<ChatItem>,
    pub active_chat_count: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, uniffi::Record)]
pub struct LlmParams {
    pub n_ctx: u32,
    pub n_threads: u32,
    pub n_threads_batch: u32,
    pub max_tokens: u32,
    pub temperature: f32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, uniffi::Record)]
pub struct LlmInfo {
    pub model_id: String,
    pub prompt_version: String,
    pub n_ctx: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, uniffi::Record)]
pub struct LlmRuntimeStats {
    pub model_id: String,
    pub model_size_bytes: u64,
    pub n_ctx: u32,
    pub kv_cache_type: String,
    pub prefix_tokens_cached: u32,
    pub last_prompt_ms: u32,
    pub last_gen_ms: u32,
    pub last_total_ms: u32,
    pub last_rss_bytes: u64,
    pub last_prompt_tokens: u32,
    pub last_generated_tokens: u32,
    pub last_decode_tok_per_sec: f64,
    pub last_kv_partial_clear_ok: bool,
    pub kv_fallback_count: u64,
    pub kv_total_turns: u64,
    pub kv_fallback_rate: f64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, uniffi::Enum)]
pub enum LlmStatus {
    NotLoaded,
    Loading,
    Ready { model_id: String },
    Failed { reason: String },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, uniffi::Record)]
pub struct NetworkEvent {
    pub id: i64,
    pub host: String,
    pub purpose: String,
    pub bytes: i64,
    pub ts: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, uniffi::Enum)]
pub enum ModelKind {
    Llm,
    Stt,
    Vad,
    SpeakerEmbedding,
}

impl ModelKind {
    pub fn as_str(&self) -> &'static str {
        match self {
            ModelKind::Llm => "LLM",
            ModelKind::Stt => "STT",
            ModelKind::Vad => "VAD",
            ModelKind::SpeakerEmbedding => "SPEAKER_EMBEDDING",
        }
    }

    pub fn from_db(s: &str) -> Self {
        match s {
            "LLM" => ModelKind::Llm,
            "STT" => ModelKind::Stt,
            "VAD" => ModelKind::Vad,
            _ => ModelKind::SpeakerEmbedding,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, uniffi::Record)]
pub struct ModelRecord {
    pub id: String,
    pub kind: ModelKind,
    pub path: String,
    pub sha256: String,
    pub size_bytes: i64,
    pub license: String,
    pub registered_at: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, uniffi::Enum)]
pub enum PaymentRailKind {
    MockLedger,
    Click,
    Payme,
    Uzum,
    TbcUz,
    AvoBank,
    Paynet,
}

impl PaymentRailKind {
    pub fn as_str(&self) -> &'static str {
        match self {
            PaymentRailKind::MockLedger => "MOCK_LEDGER",
            PaymentRailKind::Click => "CLICK",
            PaymentRailKind::Payme => "PAYME",
            PaymentRailKind::Uzum => "UZUM",
            PaymentRailKind::TbcUz => "TBC_UZ",
            PaymentRailKind::AvoBank => "AVO_BANK",
            PaymentRailKind::Paynet => "PAYNET",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, uniffi::Enum)]
pub enum RailMode {
    Demo,
    SmartHandoff,
}

impl RailMode {
    pub fn as_str(&self) -> &'static str {
        match self {
            RailMode::Demo => "DEMO",
            RailMode::SmartHandoff => "SMART_HANDOFF",
        }
    }

    pub fn from_db(s: &str) -> Self {
        match s.trim().to_ascii_uppercase().as_str() {
            "DEMO" => RailMode::Demo,
            _ => RailMode::SmartHandoff,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, uniffi::Record)]
pub struct UzbekBankApp {
    pub id: String,
    pub display_name: String,
    pub package_name: String,
    pub deep_link_scheme: Option<String>,
    pub fallback_url: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, uniffi::Record)]
pub struct HandoffInstruction {
    pub pending_tx_id: String,
    pub amount_uzs: i64,
    pub amount_tiyin: i64,
    pub target_bank: String,
    pub recipient_label: String,
    pub recipient_card_or_phone: String,
    pub created_at_ms: i64,
    pub deep_link_uri: Option<String>,
    pub fallback_url: Option<String>,
    pub package_name: String,
    pub rail_mode: RailMode,
}

#[allow(clippy::large_enum_variant)]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, uniffi::Enum)]
pub enum ConfirmTransferOutcome {
    DemoExecuted { receipt: TransactionReceipt },
    SmartHandoff { instruction: HandoffInstruction },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, uniffi::Enum)]
pub enum ReconcileResult {
    Confirmed {
        pending_tx_id: String,
        transaction_id: String,
        bank: String,
        amount_uzs: i64,
        amount_tiyin: i64,
        new_balance_tiyin: i64,
    },
    DuplicateIgnored {
        raw_hash: String,
    },
    NoMatch,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, uniffi::Record)]
pub struct ExternalPaymentHandoffPayload {
    pub rail: PaymentRailKind,
    pub pending_tx_id: String,
    pub amount_tiyin: i64,
    pub amount_uzs: i64,
    pub recipient_display: String,
    pub recipient_masked: String,
    pub deep_link_uri: String,
    pub fallback_url: String,
    pub package_name: String,
    pub payload_hash: String,
}
