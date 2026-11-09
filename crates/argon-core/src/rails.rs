use crate::error::CoreError;
use std::time::Duration;

pub trait PaymentRail: Send + Sync {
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
}

impl MockLedgerRail {
    pub fn new(simulated_latency_ms: u64) -> Self {
        Self {
            simulated_latency_ms,
            simulate_failure_reason: None,
        }
    }
}

impl PaymentRail for MockLedgerRail {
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
        if self.simulated_latency_ms > 0 {
            std::thread::sleep(Duration::from_millis(self.simulated_latency_ms));
        }
        if let Some(reason) = &self.simulate_failure_reason {
            return Err(CoreError::PaymentRailError {
                reason: reason.clone(),
            });
        }
        Ok(format!("mock_rail_tx_{idempotency_key}"))
    }
}
