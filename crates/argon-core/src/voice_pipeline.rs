//! EXPERIMENTAL: Вне MVP (включается только через Cargo feature `experimental`).
//! Содержит текстовые утилиты очистки обращения и разбора текстовой расшифровки ответа («подтверждаю» / «отмена»).
//! Нативные аудио-движки (STT / VAD / TTS) в данный модуль НЕ подключены.

use crate::types::VoiceConfirmationDecision;

/// Удаляет обращение («Узум, ...», «Ассистент, ...») из начала расшифрованной русской голосовой команды.
pub fn strip_wake_word_ru(raw_transcript: &str) -> &str {
    let trimmed = raw_transcript.trim();
    for prefix in [
        "Узум,",
        "узум,",
        "Узум ",
        "узум ",
        "Ассистент,",
        "ассистент,",
        "Ассистент ",
        "ассистент ",
    ] {
        if let Some(rest) = trimmed.strip_prefix(prefix) {
            return rest.trim();
        }
    }
    trimmed
}

/// Разбирает ответ пользователя голосом на запрос подтверждения мелкого перевода
/// (только для сумм `<= voice_confirm_limit_tiyin`; без голосовой биометрии спикера ECAPA).
pub fn evaluate_voice_confirmation_phrase_ru(raw_transcript: &str) -> VoiceConfirmationDecision {
    let norm = raw_transcript
        .trim()
        .to_lowercase()
        .replace('ё', "е")
        .replace([',', '.', '!', '?'], " ");
    let tokens: Vec<&str> = norm.split_whitespace().collect();

    if tokens.is_empty() {
        return VoiceConfirmationDecision::Unclear;
    }

    let has_cancel = tokens.iter().any(|&w| {
        matches!(
            w,
            "нет" | "отмена" | "отмени" | "отменить" | "стоп" | "не" | "нельзя"
        )
    });
    let has_confirm = tokens.iter().any(|&w| {
        matches!(
            w,
            "да" | "подтверждаю"
                | "подтвердить"
                | "отправляй"
                | "переводи"
                | "оплачивай"
                | "верно"
                | "согласен"
        )
    });

    // §6.1: «да» и «нет» вместе -> Unclear
    if has_cancel && has_confirm {
        return VoiceConfirmationDecision::Unclear;
    }
    if has_cancel {
        return VoiceConfirmationDecision::Cancelled;
    }
    if has_confirm {
        return VoiceConfirmationDecision::Confirmed;
    }

    VoiceConfirmationDecision::Unclear
}
