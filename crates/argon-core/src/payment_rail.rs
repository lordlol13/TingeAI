//! Подключаемая архитектура платёжных рельс (`PaymentRail`) и генерация deep-link handoff для Click, Payme и Uzum.
//!
//! Инвариант безопасности: ни одна внешняя рельса не может сформировать deep-link или исполнить перевод
//! до локальной проверки SQLCipher + криптографической подписи P-256 (`tx_pipeline::prepare_and_reserve_tx`).

use crate::card::mask_pan_in_text;
use crate::error::CoreError;
use crate::tx_pipeline::compute_canonical_payload_hash;
use crate::types::{
    ExternalPaymentHandoffPayload, HandoffInstruction, PaymentRailKind, PendingTransaction,
    RailMode, UzbekBankApp,
};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Arc;
use std::time::Duration;

pub trait PaymentRail: Send + Sync {
    fn kind(&self) -> PaymentRailKind;

    fn execute_transfer(
        &self,
        idempotency_key: &str,
        source_card_id: &str,
        recipient_token: &str,
        amount_tiyin: i64,
    ) -> Result<String, CoreError>;
}

#[derive(Debug, Clone)]
pub struct MockLedgerRail {
    pub simulated_latency_ms: u64,
    pub simulate_failure_reason: Option<String>,
    pub failure_every_n: u32,
    pub attempt_counter: Arc<AtomicU32>,
}

impl MockLedgerRail {
    pub fn new(simulated_latency_ms: u64) -> Self {
        Self {
            simulated_latency_ms,
            simulate_failure_reason: None,
            failure_every_n: 0,
            attempt_counter: Arc::new(AtomicU32::new(0)),
        }
    }

    pub fn with_failure_every_n(simulated_latency_ms: u64, failure_every_n: u32) -> Self {
        Self {
            simulated_latency_ms,
            simulate_failure_reason: None,
            failure_every_n,
            attempt_counter: Arc::new(AtomicU32::new(0)),
        }
    }
}

impl PaymentRail for MockLedgerRail {
    fn kind(&self) -> PaymentRailKind {
        PaymentRailKind::MockLedger
    }

    fn execute_transfer(
        &self,
        idempotency_key: &str,
        _source_card_id: &str,
        _recipient_token: &str,
        amount_tiyin: i64,
    ) -> Result<String, CoreError> {
        if amount_tiyin <= 0 {
            return Err(CoreError::InvalidAmount);
        }
        let attempt = self.attempt_counter.fetch_add(1, Ordering::SeqCst) + 1;
        if self.simulated_latency_ms > 0 {
            std::thread::sleep(Duration::from_millis(self.simulated_latency_ms));
        }
        if let Some(reason) = &self.simulate_failure_reason {
            return Err(CoreError::PaymentRailError {
                reason: reason.clone(),
            });
        }
        if self.failure_every_n > 0 && attempt.is_multiple_of(self.failure_every_n) {
            return Err(CoreError::PaymentRailError {
                reason: format!("Сбой демо-шлюза на попытке #{attempt} (повторите отправку)"),
            });
        }
        Ok(format!("mock_rail_tx_{idempotency_key}"))
    }
}

/// Внешняя deep-link рельса для передачи подтверждённого платежа в приложения Click, Payme или Uzum Bank.
#[derive(Debug, Clone)]
pub struct ExternalDeepLinkRail {
    kind: PaymentRailKind,
}

impl ExternalDeepLinkRail {
    pub fn new(kind: PaymentRailKind) -> Result<Self, CoreError> {
        match kind {
            PaymentRailKind::MockLedger => Err(CoreError::PaymentRailError {
                reason: "MockLedger не является внешней deep-link рельсой".to_string(),
            }),
            PaymentRailKind::Click
            | PaymentRailKind::Payme
            | PaymentRailKind::Uzum
            | PaymentRailKind::TbcUz
            | PaymentRailKind::AvoBank
            | PaymentRailKind::Paynet => Ok(Self { kind }),
        }
    }

    pub fn package_name(&self) -> &'static str {
        external_package_name(self.kind)
    }

    /// Формирует payload для внешнего deep-link ТОЛЬКО для транзакции, уже прошедшей
    /// локальную проверку подписи/биометрии и переведённой в `IN_FLIGHT` или `EXECUTED`.
    pub fn build_handoff_from_confirmed_tx(
        &self,
        confirmed_tx: &PendingTransaction,
    ) -> Result<ExternalPaymentHandoffPayload, CoreError> {
        if confirmed_tx.amount_tiyin <= 0 {
            return Err(CoreError::InvalidAmount);
        }
        if !matches!(confirmed_tx.status.as_str(), "IN_FLIGHT" | "EXECUTED") {
            return Err(CoreError::PendingTxInvalidStatus {
                current_status: confirmed_tx.status.clone(),
            });
        }

        let expected_hash = compute_canonical_payload_hash(
            &confirmed_tx.id,
            &confirmed_tx.source_card_id,
            &confirmed_tx.recipient_token,
            confirmed_tx.amount_tiyin,
            &confirmed_tx.currency,
            confirmed_tx.expires_at,
        );
        if expected_hash != confirmed_tx.payload_hash {
            return Err(CoreError::PayloadHashMismatch);
        }

        let recipient_display = mask_pan_in_text(&confirmed_tx.recipient_display);
        let recipient_masked = mask_pan_in_text(&confirmed_tx.recipient_token);
        let (deep_link_uri, fallback_url) = build_external_urls(
            self.kind,
            &confirmed_tx.id,
            &recipient_masked,
            confirmed_tx.amount_tiyin,
        )?;

        Ok(ExternalPaymentHandoffPayload {
            rail: self.kind,
            pending_tx_id: confirmed_tx.id.clone(),
            amount_tiyin: confirmed_tx.amount_tiyin,
            amount_uzs: confirmed_tx.amount_tiyin / 100,
            recipient_display,
            recipient_masked,
            deep_link_uri,
            fallback_url,
            package_name: self.package_name().to_string(),
            payload_hash: confirmed_tx.payload_hash.clone(),
        })
    }
}

impl PaymentRail for ExternalDeepLinkRail {
    fn kind(&self) -> PaymentRailKind {
        self.kind
    }

    fn execute_transfer(
        &self,
        idempotency_key: &str,
        source_card_id: &str,
        recipient_token: &str,
        amount_tiyin: i64,
    ) -> Result<String, CoreError> {
        if amount_tiyin <= 0 {
            return Err(CoreError::InvalidAmount);
        }
        if source_card_id.trim().is_empty() || recipient_token.trim().is_empty() {
            return Err(CoreError::PaymentRailError {
                reason: "Пустой идентификатор карты или получателя для внешней рельсы".to_string(),
            });
        }
        let recipient_masked = mask_pan_in_text(recipient_token);
        let (uri, _) = build_external_urls(self.kind, idempotency_key, &recipient_masked, amount_tiyin)?;
        Ok(format!(
            "{}_handoff:{idempotency_key}:{uri}",
            self.kind.as_str().to_lowercase()
        ))
    }
}

/// Маршрутизатор рельс по `PaymentRailKind`.
pub fn route_payment_rail(
    kind: PaymentRailKind,
    mock_latency_ms: u64,
    mock_failure_every_n: u32,
) -> Result<Box<dyn PaymentRail>, CoreError> {
    match kind {
        PaymentRailKind::MockLedger => Ok(Box::new(MockLedgerRail::with_failure_every_n(
            mock_latency_ms,
            mock_failure_every_n,
        ))),
        PaymentRailKind::Click
        | PaymentRailKind::Payme
        | PaymentRailKind::Uzum
        | PaymentRailKind::TbcUz
        | PaymentRailKind::AvoBank
        | PaymentRailKind::Paynet => Ok(Box::new(ExternalDeepLinkRail::new(kind)?)),
    }
}

/// Проверяет подтверждённую транзакцию и строит deep-link payload для внешней платёжной рельсы.
pub fn build_external_payment_handoff(
    kind: PaymentRailKind,
    confirmed_tx: &PendingTransaction,
) -> Result<ExternalPaymentHandoffPayload, CoreError> {
    let rail = ExternalDeepLinkRail::new(kind)?;
    rail.build_handoff_from_confirmed_tx(confirmed_tx)
}

#[derive(Debug, Clone, Copy)]
pub struct UzbekBankSpec {
    pub id: &'static str,
    pub rail_kind: PaymentRailKind,
    pub display_name: &'static str,
    pub package_name: &'static str,
    pub deep_link_scheme: Option<&'static str>,
    pub fallback_url: &'static str,
    pub aliases: &'static [&'static str],
}

/// Верифицированный реестр банковских и платёжных приложений Узбекистана.
pub const UZBEK_BANK_REGISTRY: &[UzbekBankSpec] = &[
    UzbekBankSpec {
        id: "UZUM",
        rail_kind: PaymentRailKind::Uzum,
        display_name: "Uzum Bank",
        package_name: "uz.kapitalbank.android",
        deep_link_scheme: Some("uzumbank"),
        fallback_url: "https://uzumbank.uz/pay",
        aliases: &[
            "uzum",
            "uzum bank",
            "uzumbank",
            "узум",
            "узум банк",
            "kapitalbank",
            "капиталбанк",
            "uz.kapitalbank.android",
            "uz.uzumbank.mobile",
        ],
    },
    UzbekBankSpec {
        id: "PAYME",
        rail_kind: PaymentRailKind::Payme,
        display_name: "Payme",
        package_name: "uz.dida.payme",
        deep_link_scheme: Some("payme"),
        fallback_url: "https://checkout.paycom.uz/",
        aliases: &["payme", "пайми", "пейми", "paycom", "uz.dida.payme", "paymebot"],
    },
    UzbekBankSpec {
        id: "CLICK",
        rail_kind: PaymentRailKind::Click,
        display_name: "Click SuperApp",
        package_name: "air.com.ssdsoftwaresolutions.clickuz",
        deep_link_scheme: Some("clickuz"),
        fallback_url: "https://my.click.uz/services/pay",
        aliases: &[
            "click",
            "click superapp",
            "clickuz",
            "клик",
            "air.com.ssdsoftwaresolutions.clickuz",
        ],
    },
    UzbekBankSpec {
        id: "TBC_UZ",
        rail_kind: PaymentRailKind::TbcUz,
        display_name: "TBC UZ",
        package_name: "ge.space.app.uzbekistan",
        deep_link_scheme: None,
        fallback_url: "https://tbcbank.uz",
        aliases: &[
            "tbc",
            "tbc uz",
            "tbc_uz",
            "tbc bank",
            "тбс",
            "ge.space.app.uzbekistan",
            "uz.tbcbank.mobile",
        ],
    },
    UzbekBankSpec {
        id: "AVO",
        rail_kind: PaymentRailKind::AvoBank,
        display_name: "AVO Bank",
        package_name: "uz.avo.app",
        deep_link_scheme: None,
        fallback_url: "https://avo.uz",
        aliases: &["avo", "avo bank", "аво", "аво банк", "uz.avo.app"],
    },
    UzbekBankSpec {
        id: "PAYNET",
        rail_kind: PaymentRailKind::Paynet,
        display_name: "Paynet",
        package_name: "uz.paynet.flagship_mobile",
        deep_link_scheme: None,
        fallback_url: "https://paynet.uz",
        aliases: &["paynet", "пайнет", "пейнет", "uz.paynet.flagship_mobile"],
    },
];

pub fn supported_uzbek_banks() -> Vec<UzbekBankApp> {
    UZBEK_BANK_REGISTRY
        .iter()
        .map(|spec| UzbekBankApp {
            id: spec.id.to_string(),
            display_name: spec.display_name.to_string(),
            package_name: spec.package_name.to_string(),
            deep_link_scheme: spec.deep_link_scheme.map(ToString::to_string),
            fallback_url: Some(spec.fallback_url.to_string()),
        })
        .collect()
}

pub fn resolve_uzbek_bank(bank_query: &str) -> Option<&'static UzbekBankSpec> {
    let norm = bank_query.trim().to_lowercase();
    if norm.is_empty() {
        return None;
    }
    for spec in UZBEK_BANK_REGISTRY {
        if spec.id.eq_ignore_ascii_case(&norm)
            || spec.display_name.eq_ignore_ascii_case(&norm)
            || spec.package_name.eq_ignore_ascii_case(&norm)
            || spec.aliases.iter().any(|alias| *alias == norm)
        {
            return Some(spec);
        }
    }
    UZBEK_BANK_REGISTRY.iter().find(|spec| {
        spec.aliases
            .iter()
            .any(|alias| norm.contains(alias) || alias.contains(&norm))
    })
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BankIdentity {
    Canonical(&'static str),
    CardNetwork,
    Wildcard,
    Other(String),
}

pub fn normalize_bank_identity(raw: &str) -> BankIdentity {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed == "*"
        || trimmed.eq_ignore_ascii_case("ANY")
        || trimmed.eq_ignore_ascii_case("WILDCARD")
    {
        return BankIdentity::Wildcard;
    }
    if let Some(spec) = resolve_uzbek_bank(trimmed) {
        return BankIdentity::Canonical(spec.id);
    }
    let lower = trimmed.to_lowercase();
    if matches!(
        lower.as_str(),
        "humo" | "uzcard" | "sms" | "4900" | "5800" | "9900"
    ) || lower.contains("humo")
        || lower.contains("uzcard")
        || lower.contains("messaging")
        || lower.contains("mms")
    {
        return BankIdentity::CardNetwork;
    }
    BankIdentity::Other(lower)
}

/// Оценивает совместимость целевого банка `PENDING_HANDOFF` и входящего уведомления:
/// - 3: точное совпадение банка (`Uzum Bank` == `uz.kapitalbank.android`)
/// - 2: wildcard в заявке (`""`/`*`) или универсальный канал карты (`HUMO`/`UZCARD`/SMS)
/// - 1: пользователь открыл другой банк из picker-меню для перевода той же суммы
pub fn bank_compatibility_score(pending_target_bank: &str, incoming_bank: &str) -> u8 {
    let pending_id = normalize_bank_identity(pending_target_bank);
    let incoming_id = normalize_bank_identity(incoming_bank);
    match (&pending_id, &incoming_id) {
        (BankIdentity::Canonical(a), BankIdentity::Canonical(b)) if a == b => 3,
        (BankIdentity::Other(a), BankIdentity::Other(b)) if a == b => 3,
        (BankIdentity::Wildcard, _)
        | (_, BankIdentity::Wildcard)
        | (_, BankIdentity::CardNetwork) => 2,
        _ => 1,
    }
}

/// Строит инструкцию Smart Handoff для подтверждённого `PendingTransaction` (`PENDING_HANDOFF`).
/// Номера карт в URL всегда маскируются; полный токен карты/телефона передаётся в `recipient_card_or_phone`
/// исключительно для локального буфера обмена (`EXTRA_IS_SENSITIVE = true`).
pub fn build_handoff_instruction(
    pending_tx: &PendingTransaction,
    target_bank: Option<&str>,
    created_at_ms: i64,
    rail_mode: RailMode,
) -> Result<HandoffInstruction, CoreError> {
    if pending_tx.amount_tiyin <= 0 {
        return Err(CoreError::InvalidAmount);
    }
    let resolved_spec = target_bank.and_then(resolve_uzbek_bank);
    let canonical_target_bank = match resolved_spec {
        Some(spec) => spec.display_name.to_string(),
        None => target_bank
            .map(str::trim)
            .filter(|s| !s.is_empty() && *s != "*")
            .unwrap_or("")
            .to_string(),
    };
    let package_name = resolved_spec
        .map(|s| s.package_name.to_string())
        .unwrap_or_default();

    let recipient_masked = mask_pan_in_text(&pending_tx.recipient_token);
    let (deep_link_uri, fallback_url) = match resolved_spec {
        Some(spec) => {
            let (dl, fb) = build_external_urls(
                spec.rail_kind,
                &pending_tx.id,
                &recipient_masked,
                pending_tx.amount_tiyin,
            )?;
            let deep = if spec.deep_link_scheme.is_some() {
                Some(dl)
            } else {
                None
            };
            (deep, Some(fb))
        }
        None => (None, None),
    };

    Ok(HandoffInstruction {
        pending_tx_id: pending_tx.id.clone(),
        amount_uzs: pending_tx.amount_tiyin / 100,
        amount_tiyin: pending_tx.amount_tiyin,
        target_bank: canonical_target_bank,
        recipient_label: mask_pan_in_text(&pending_tx.recipient_display),
        recipient_card_or_phone: pending_tx.recipient_token.trim().to_string(),
        created_at_ms,
        deep_link_uri,
        fallback_url,
        package_name,
        rail_mode,
    })
}

fn external_package_name(kind: PaymentRailKind) -> &'static str {
    match kind {
        PaymentRailKind::Click => "air.com.ssdsoftwaresolutions.clickuz",
        PaymentRailKind::Payme => "uz.dida.payme",
        PaymentRailKind::Uzum => "uz.kapitalbank.android",
        PaymentRailKind::TbcUz => "ge.space.app.uzbekistan",
        PaymentRailKind::AvoBank => "uz.avo.app",
        PaymentRailKind::Paynet => "uz.paynet.flagship_mobile",
        PaymentRailKind::MockLedger => "",
    }
}

fn build_external_urls(
    kind: PaymentRailKind,
    tx_id: &str,
    recipient_masked: &str,
    amount_tiyin: i64,
) -> Result<(String, String), CoreError> {
    let amount_uzs = amount_tiyin / 100;
    let enc_recipient = percent_encode_uri_component(recipient_masked);
    let enc_tx = percent_encode_uri_component(tx_id);

    match kind {
        PaymentRailKind::Click => Ok((
            format!("clickuz://pay?amount={amount_uzs}&recipient={enc_recipient}&tx_id={enc_tx}"),
            format!(
                "https://my.click.uz/services/pay?amount={amount_uzs}&recipient={enc_recipient}&tx_id={enc_tx}"
            ),
        )),
        PaymentRailKind::Payme => Ok((
            format!("payme://pay?amount={amount_tiyin}&recipient={enc_recipient}&tx_id={enc_tx}"),
            format!(
                "https://checkout.paycom.uz/?amount={amount_tiyin}&recipient={enc_recipient}&tx_id={enc_tx}"
            ),
        )),
        PaymentRailKind::Uzum => Ok((
            format!("uzumbank://transfer?amount={amount_tiyin}&recipient={enc_recipient}&tx_id={enc_tx}"),
            format!(
                "https://uzumbank.uz/pay?amount={amount_tiyin}&recipient={enc_recipient}&tx_id={enc_tx}"
            ),
        )),
        PaymentRailKind::TbcUz => Ok((
            format!("tbcuz://transfer?amount={amount_uzs}&recipient={enc_recipient}&tx_id={enc_tx}"),
            "https://tbcbank.uz".to_string(),
        )),
        PaymentRailKind::AvoBank => Ok((
            format!("avo://transfer?amount={amount_uzs}&recipient={enc_recipient}&tx_id={enc_tx}"),
            "https://avo.uz".to_string(),
        )),
        PaymentRailKind::Paynet => Ok((
            format!("paynet://transfer?amount={amount_uzs}&recipient={enc_recipient}&tx_id={enc_tx}"),
            "https://paynet.uz".to_string(),
        )),
        PaymentRailKind::MockLedger => Err(CoreError::PaymentRailError {
            reason: "MockLedger не поддерживает внешние URL".to_string(),
        }),
    }
}

fn percent_encode_uri_component(input: &str) -> String {
    let mut out = String::with_capacity(input.len() * 3);
    for byte in input.as_bytes() {
        let ch = *byte as char;
        if ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '.' | '~') {
            out.push(ch);
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}
