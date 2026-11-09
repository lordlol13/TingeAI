use crate::error::CoreError;
use crate::types::{CardNetwork, InvestmentProduct};
use serde::Deserialize;

#[derive(Debug, Clone, Deserialize)]
pub struct CardBinsConfig {
    pub _meta: String,
    pub network_rules: Vec<NetworkRule>,
    pub issuer_bins: Vec<IssuerBinRule>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct NetworkRule {
    pub network: String,
    pub prefixes: Vec<String>,
}

impl NetworkRule {
    pub fn parsed_network(&self) -> CardNetwork {
        CardNetwork::from_db(&self.network)
    }
}

#[derive(Debug, Clone, Deserialize)]
pub struct IssuerBinRule {
    pub bin_prefix: String,
    pub issuer_name: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct NotificationRulesConfig {
    pub _meta: String,
    pub allowed_source_packages: Vec<String>,
    pub expense_patterns: Vec<ExpensePatternConfig>,
    pub incoming_bill_patterns: Vec<IncomingBillPatternConfig>,
    pub merchant_category_keywords: Vec<MerchantCategoryKeyword>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct ExpensePatternConfig {
    pub id: String,
    pub regex: String,
    pub amount_group: usize,
    pub card_last4_group: usize,
    pub merchant_group: usize,
}

#[derive(Debug, Clone, Deserialize)]
pub struct IncomingBillPatternConfig {
    pub id: String,
    pub regex: String,
    pub merchant_group: usize,
    pub amount_group: usize,
    pub default_category: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct MerchantCategoryKeyword {
    pub keyword_ru: String,
    pub category: String,
}

fn default_excess_buffer_tiyin() -> i64 {
    100_000_000
}

fn default_excess_suggest_percent() -> i64 {
    30
}

#[derive(Debug, Clone, Deserialize)]
pub struct EngineLimitsConfig {
    pub _meta: String,
    pub voice_confirm_limit_tiyin: i64,
    pub pending_tx_ttl_secs: i64,
    pub dedup_window_secs: i64,
    pub bill_due_soon_days: i64,
    pub default_snooze_secs: i64,
    pub spend_anomaly_threshold_percent: i64,
    pub spend_anomaly_min_history_months: usize,
    pub spend_anomaly_min_category_tiyin: i64,
    #[serde(default = "default_excess_buffer_tiyin")]
    pub excess_balance_min_buffer_tiyin: i64,
    #[serde(default = "default_excess_suggest_percent")]
    pub excess_balance_suggest_percent: i64,
    pub mock_rail_latency_ms: u64,
}

#[derive(Debug, Clone, Deserialize)]
pub struct InvestmentProductsConfig {
    pub _meta: String,
    pub products: Vec<InvestmentProduct>,
}

#[derive(Debug, Clone)]
pub struct AppConfigs {
    pub bins: CardBinsConfig,
    pub notifications: NotificationRulesConfig,
    pub limits: EngineLimitsConfig,
    pub investments: InvestmentProductsConfig,
}

impl AppConfigs {
    pub fn from_json_strs(
        bins_json: &str,
        notifications_json: &str,
        limits_json: &str,
    ) -> Result<Self, CoreError> {
        Self::from_all_json_strs(
            bins_json,
            notifications_json,
            limits_json,
            r#"{"_meta":"TEST_DATA","products":[]}"#,
        )
    }

    pub fn from_all_json_strs(
        bins_json: &str,
        notifications_json: &str,
        limits_json: &str,
        investments_json: &str,
    ) -> Result<Self, CoreError> {
        let bins: CardBinsConfig =
            serde_json::from_str(bins_json).map_err(|e| CoreError::ConfigError {
                reason: format!("bins JSON: {e}"),
            })?;
        let notifications: NotificationRulesConfig = serde_json::from_str(notifications_json)
            .map_err(|e| CoreError::ConfigError {
                reason: format!("notifications JSON: {e}"),
            })?;
        let limits: EngineLimitsConfig =
            serde_json::from_str(limits_json).map_err(|e| CoreError::ConfigError {
                reason: format!("limits JSON: {e}"),
            })?;
        let investments: InvestmentProductsConfig = serde_json::from_str(investments_json)
            .map_err(|e| CoreError::ConfigError {
                reason: format!("investments JSON: {e}"),
            })?;
        Ok(Self {
            bins,
            notifications,
            limits,
            investments,
        })
    }
}
