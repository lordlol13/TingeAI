use serde::{Deserialize, Serialize};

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

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, uniffi::Enum)]
pub enum TxOrigin {
    Voice,
    Text,
    ChatSuggestion,
    RecurringAuto,
    QrOrOcrBill,
    SavingsTransfer,
    InvestmentDeposit,
}

impl TxOrigin {
    pub fn as_str(&self) -> &'static str {
        match self {
            TxOrigin::Voice => "VOICE",
            TxOrigin::Text => "TEXT",
            TxOrigin::ChatSuggestion => "CHAT_SUGGESTION",
            TxOrigin::RecurringAuto => "RECURRING_AUTO",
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

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, uniffi::Record)]
pub struct SavingsGoal {
    pub id: String,
    pub title: String,
    pub target_amount_tiyin: i64,
    pub current_amount_tiyin: i64,
    pub auto_suggest_excess: bool,
    pub created_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, uniffi::Record)]
pub struct ExcessBalanceSuggestion {
    pub goal_id: String,
    pub goal_title: String,
    pub excess_amount_tiyin: i64,
    pub suggested_transfer_tiyin: i64,
    pub chat_item_id: String,
    pub pending_tx: PendingTransaction,
}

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

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, uniffi::Record)]
pub struct PortfolioSummary {
    pub total_principal_tiyin: i64,
    pub estimated_annual_income_tiyin: i64,
    pub positions: Vec<InvestmentPosition>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, uniffi::Record)]
pub struct SoliqQrReceipt {
    pub fiscal_drive_id: String,
    pub fiscal_receipt_id: String,
    pub fiscal_sign: String,
    pub timestamp_raw: String,
    pub total_amount_tiyin: i64,
}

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
