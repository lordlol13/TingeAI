use crate::error::CoreError;
use crate::types::CardNetwork;
#[cfg(feature = "experimental")]
use crate::types::InvestmentProduct;
use regex::Regex;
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
    #[serde(default)]
    pub source: Option<String>,
    #[serde(default)]
    pub checked_at: Option<String>,
    pub allowed_source_packages: Vec<String>,
    #[serde(default)]
    pub sms_app_packages: Vec<String>,
    #[serde(default)]
    pub allowed_sms_senders: Vec<String>,
    pub expense_patterns: Vec<ExpensePatternConfig>,
    pub incoming_bill_patterns: Vec<IncomingBillPatternConfig>,
    pub merchant_category_keywords: Vec<MerchantCategoryKeyword>,
}

impl NotificationRulesConfig {
    /// Компилирует все regex-шаблоны один раз при загрузке конфигурации (F0.8).
    /// Невалидный regex возвращает `CoreError::ConfigError`.
    pub fn compile_regexes(&mut self) -> Result<(), CoreError> {
        for pat in &mut self.expense_patterns {
            let re = Regex::new(&pat.regex).map_err(|e| CoreError::ConfigError {
                reason: format!("Некорректный regex в expense_patterns ({}): {e}", pat.id),
            })?;
            pat.compiled_regex = Some(re);
        }
        for bill_pat in &mut self.incoming_bill_patterns {
            let re = Regex::new(&bill_pat.regex).map_err(|e| CoreError::ConfigError {
                reason: format!(
                    "Некорректный regex в incoming_bill_patterns ({}): {e}",
                    bill_pat.id
                ),
            })?;
            bill_pat.compiled_regex = Some(re);
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Deserialize)]
pub struct ExpensePatternConfig {
    pub id: String,
    pub regex: String,
    pub amount_group: usize,
    pub card_last4_group: usize,
    pub merchant_group: usize,
    #[serde(skip)]
    pub compiled_regex: Option<Regex>,
}

impl ExpensePatternConfig {
    pub fn regex(&self) -> Result<&Regex, CoreError> {
        self.compiled_regex
            .as_ref()
            .ok_or_else(|| CoreError::ConfigError {
                reason: format!("Regex {} не был скомпилирован при инициализации", self.id),
            })
    }
}

#[derive(Debug, Clone, Deserialize)]
pub struct IncomingBillPatternConfig {
    pub id: String,
    pub regex: String,
    pub merchant_group: usize,
    pub amount_group: usize,
    pub default_category: String,
    #[serde(skip)]
    pub compiled_regex: Option<Regex>,
}

impl IncomingBillPatternConfig {
    pub fn regex(&self) -> Result<&Regex, CoreError> {
        self.compiled_regex
            .as_ref()
            .ok_or_else(|| CoreError::ConfigError {
                reason: format!("Regex {} не был скомпилирован при инициализации", self.id),
            })
    }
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

fn default_tz_offset_secs() -> i32 {
    18_000 // UTC+5 (Ташкент)
}

fn default_demo_initial_balance_tiyin() -> i64 {
    845_000_000 // 8 450 000 сум (TEST_DATA)
}

fn default_speaker_threshold() -> f32 {
    0.65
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
    #[serde(default)]
    pub mock_rail_failure_every_n: u32,
    #[serde(default = "default_tz_offset_secs")]
    pub tz_offset_secs: i32,
    #[serde(default = "default_demo_initial_balance_tiyin")]
    pub demo_initial_balance_tiyin: i64,
    #[serde(default = "default_speaker_threshold")]
    pub speaker_threshold: f32,
}

#[cfg(feature = "experimental")]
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
    #[cfg(feature = "experimental")]
    pub investments: InvestmentProductsConfig,
}

impl AppConfigs {
    pub fn from_json_strs(
        bins_json: &str,
        notifications_json: &str,
        limits_json: &str,
    ) -> Result<Self, CoreError> {
        let bins: CardBinsConfig =
            serde_json::from_str(bins_json).map_err(|e| CoreError::ConfigError {
                reason: format!("bins JSON: {e}"),
            })?;
        let mut notifications: NotificationRulesConfig = serde_json::from_str(notifications_json)
            .map_err(|e| CoreError::ConfigError {
                reason: format!("notifications JSON: {e}"),
            })?;
        notifications.compile_regexes()?;

        let limits: EngineLimitsConfig =
            serde_json::from_str(limits_json).map_err(|e| CoreError::ConfigError {
                reason: format!("limits JSON: {e}"),
            })?;

        Ok(Self {
            bins,
            notifications,
            limits,
            #[cfg(feature = "experimental")]
            investments: InvestmentProductsConfig {
                _meta: "TEST_DATA".to_string(),
                products: Vec::new(),
            },
        })
    }

    #[cfg(feature = "experimental")]
    pub fn from_all_json_strs(
        bins_json: &str,
        notifications_json: &str,
        limits_json: &str,
        investments_json: &str,
    ) -> Result<Self, CoreError> {
        let mut base = Self::from_json_strs(bins_json, notifications_json, limits_json)?;
        let investments: InvestmentProductsConfig = serde_json::from_str(investments_json)
            .map_err(|e| CoreError::ConfigError {
                reason: format!("investments JSON: {e}"),
            })?;
        base.investments = investments;
        Ok(base)
    }
}
