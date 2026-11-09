use crate::types::ContactCandidate;

#[cfg(not(feature = "experimental"))]
#[derive(Debug, thiserror::Error, uniffi::Error)]
pub enum CoreError {
    #[error("Ошибка конфигурации: {reason}")]
    ConfigError { reason: String },

    #[error("Ошибка базы данных: {reason}")]
    StorageError { reason: String },

    #[error("Некорректный ключ шифрования БД")]
    InvalidEncryptionKey,

    #[error("Источник уведомления не входит в список разрешённых: {package_name}")]
    UntrustedNotificationSource { package_name: String },

    #[error("Получатель по запросу «{query}» не найден")]
    RecipientNotFound { query: String },

    #[error("Найдено несколько получателей для «{alias}», требуется уточнение")]
    DisambiguationRequired {
        alias: String,
        candidates: Vec<ContactCandidate>,
    },

    #[error("Сумма ({amount_tiyin} тийинов) не подтверждена исходным текстом команды")]
    AmountVerificationFailed { amount_tiyin: i64 },

    #[error("Некорректная сумма: должна быть строго положительной")]
    InvalidAmount,

    #[error("Некорректный номер банковской карты (проверка Луна не пройдена)")]
    InvalidCardNumber,

    #[error("Транзакция не найдена: {tx_id}")]
    PendingTxNotFound { tx_id: String },

    #[error("Срок подтверждения транзакции истёк")]
    PendingTxExpired,

    #[error("Транзакция уже обработана или отменена (статус: {current_status})")]
    PendingTxInvalidStatus { current_status: String },

    #[error("Для данной суммы требуется биометрическое подтверждение или кнопка с подписью")]
    BiometricRequired,

    #[error("Несовпадение контрольного хэша транзакции (payload_hash)")]
    PayloadHashMismatch,

    #[error("Некорректное подтверждение транзакции (пустая или неверная подпись)")]
    AuthProofInvalid,

    #[error("Недостаточно средств на карте")]
    InsufficientFunds,

    #[error("Ошибка платёжного шлюза: {reason}")]
    PaymentRailError { reason: String },

    #[error("Команда не распознана: {reason}")]
    CommandNotUnderstood { reason: String },

    #[error("Не узнал ваш голос, используйте текстовый ввод")]
    SpeakerNotVerified,

    #[error("Локальная AI-модель не загружена")]
    ModelNotLoaded,
}

#[cfg(feature = "experimental")]
#[derive(Debug, thiserror::Error, uniffi::Error)]
pub enum CoreError {
    #[error("Ошибка конфигурации: {reason}")]
    ConfigError { reason: String },

    #[error("Ошибка базы данных: {reason}")]
    StorageError { reason: String },

    #[error("Некорректный ключ шифрования БД")]
    InvalidEncryptionKey,

    #[error("Источник уведомления не входит в список разрешённых: {package_name}")]
    UntrustedNotificationSource { package_name: String },

    #[error("Получатель по запросу «{query}» не найден")]
    RecipientNotFound { query: String },

    #[error("Найдено несколько получателей для «{alias}», требуется уточнение")]
    DisambiguationRequired {
        alias: String,
        candidates: Vec<ContactCandidate>,
    },

    #[error("Сумма ({amount_tiyin} тийинов) не подтверждена исходным текстом команды")]
    AmountVerificationFailed { amount_tiyin: i64 },

    #[error("Некорректная сумма: должна быть строго положительной")]
    InvalidAmount,

    #[error("Некорректный номер банковской карты (проверка Луна не пройдена)")]
    InvalidCardNumber,

    #[error("Транзакция не найдена: {tx_id}")]
    PendingTxNotFound { tx_id: String },

    #[error("Срок подтверждения транзакции истёк")]
    PendingTxExpired,

    #[error("Транзакция уже обработана или отменена (статус: {current_status})")]
    PendingTxInvalidStatus { current_status: String },

    #[error("Для данной суммы требуется биометрическое подтверждение или кнопка с подписью")]
    BiometricRequired,

    #[error("Несовпадение контрольного хэша транзакции (payload_hash)")]
    PayloadHashMismatch,

    #[error("Некорректное подтверждение транзакции (пустая или неверная подпись)")]
    AuthProofInvalid,

    #[error("Недостаточно средств на карте")]
    InsufficientFunds,

    #[error("Ошибка платёжного шлюза: {reason}")]
    PaymentRailError { reason: String },

    #[error("Не удалось распознать QR-код или текст чека/счёта: {reason}")]
    BillParseError { reason: String },

    #[error("Инвестиционный продукт не найден или сумма вне допустимого диапазона: {reason}")]
    InvestmentValidationError { reason: String },

    #[error("Цель накопления не найдена: {goal_id}")]
    SavingsGoalNotFound { goal_id: String },

    #[error("Команда не распознана: {reason}")]
    CommandNotUnderstood { reason: String },

    #[error("Не узнал ваш голос, используйте текстовый ввод")]
    SpeakerNotVerified,

    #[error("Локальная AI-модель не загружена")]
    ModelNotLoaded,
}

impl From<rusqlite::Error> for CoreError {
    fn from(err: rusqlite::Error) -> Self {
        CoreError::StorageError {
            reason: err.to_string(),
        }
    }
}
