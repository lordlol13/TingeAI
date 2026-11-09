use crate::error::CoreError;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Arc;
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
