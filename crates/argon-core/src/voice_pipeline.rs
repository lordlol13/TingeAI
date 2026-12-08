//! Детерминированный разбор русских обращений (wake words) и голосовых фраз подтверждения/отмены (Ф7).
//! Нативные аудио-движки (STT / VAD / TTS) работают на платформенном слое Android; здесь только чистый текст.

use crate::types::VoiceConfirmationDecision;

/// Удаляет обращение («Узум, ...», «Тинге, ...», «Тийин, ...», «Ассистент, ...») из начала расшифрованной русской голосовой команды.
pub fn strip_wake_word_ru(raw_transcript: &str) -> &str {
    let trimmed = raw_transcript.trim();
    for prefix in [
        "Узум,",
        "узум,",
        "Узум ",
        "узум ",
        "Тинге,",
        "тинге,",
        "Тинге ",
        "тинге ",
        "Тийин,",
        "тийин,",
        "Тийин ",
        "тийин ",
        "Tiyin,",
        "tiyin,",
        "Tiyin ",
        "tiyin ",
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strips_uzum_tinge_assistant_wake_words_and_evaluates_confirm_phrases() {
        assert_eq!(strip_wake_word_ru("Узум, скинь папе 50 000"), "скинь папе 50 000");
        assert_eq!(strip_wake_word_ru("Тинге, переведи маме 20 000"), "переведи маме 20 000");
        assert_eq!(strip_wake_word_ru("тинге оплати газ 10 000"), "оплати газ 10 000");
        assert_eq!(strip_wake_word_ru("Ассистент, сколько потратил?"), "сколько потратил?");
        assert_eq!(strip_wake_word_ru("просто команда"), "просто команда");

        assert_eq!(
            evaluate_voice_confirmation_phrase_ru("Да, подтверждаю!"),
            VoiceConfirmationDecision::Confirmed
        );
        assert_eq!(
            evaluate_voice_confirmation_phrase_ru("Нет, стоп"),
            VoiceConfirmationDecision::Cancelled
        );
        assert_eq!(
            evaluate_voice_confirmation_phrase_ru("Да, но нет"),
            VoiceConfirmationDecision::Unclear
        );
        assert_eq!(
            evaluate_voice_confirmation_phrase_ru("   "),
            VoiceConfirmationDecision::Unclear
        );
    }
}
