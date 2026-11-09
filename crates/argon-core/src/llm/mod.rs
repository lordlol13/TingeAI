//! Модуль валидации и управления локальной LLM (Tier 1, схема намерения v2, §2.6, F6.1–F6.10).
//!
//! Главный инвариант (§0 п.7): LLM никогда не создаёт и не подтверждает платежи напрямую.
//! LLM только копирует подстроку суммы в `amount_span`, а расчёт тийинов и проверка вхождения
//! выполняются детерминированно в Rust (`extract_all_uzs_amounts_as_tiyin` + `verify_amount_in_text`).
//! Любое нарушение схемы v2 переводится в `CommandProposal::NeedsClarification`, а не в `PendingTransaction`.

use crate::parser::{extract_all_uzs_amounts_as_tiyin, verify_amount_in_text};
use crate::types::ParsedCommandIntent;
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::sync::OnceLock;

pub const PROMPT_V2_VERSION: &str = "v2.0-ru";

pub fn gbnf_ru_intent_v2_grammar() -> &'static str {
    include_str!("intent_v2.gbnf")
}

pub fn system_prompt_v2_ru() -> &'static str {
    include_str!("prompt_ru.txt")
}

pub fn build_prompt_v2_ru(user_command_ru: &str) -> String {
    format!(
        "{}\n\nКоманда: \"{}\"\nОтвет: ",
        system_prompt_v2_ru().trim(),
        user_command_ru.trim()
    )
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Tier1IntentV2Json {
    pub intent: String,
    pub recipient: String,
    pub amount_span: String,
}

fn normalize_for_span_check(s: &str) -> String {
    s.trim()
        .to_lowercase()
        .replace('ё', "е")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

/// Строгий валидатор JSON-ответа LLM по схеме v2 (§2.6, F6.3).
/// При любом нарушении возвращает `Err(question_ru)` для `CommandProposal::NeedsClarification`.
pub fn validate_tier1_intent_v2_ru(
    raw_llm_json: &str,
    raw_user_text: &str,
) -> Result<ParsedCommandIntent, String> {
    let parsed: Tier1IntentV2Json = serde_json::from_str(raw_llm_json.trim()).map_err(|_| {
        "Не удалось распознать команду. Уточните, кому и какую сумму перевести.".to_string()
    })?;

    let recipient = parsed.recipient.trim();
    if recipient.chars().count() > 40 {
        return Err("Слишком длинное имя получателя. Уточните кому перевести.".to_string());
    }

    match parsed.intent.as_str() {
        "TRANSFER" | "PAY_BILL" => {
            if recipient.is_empty() {
                return Err("Укажите получателя перевода или название счёта.".to_string());
            }
            let span_norm = normalize_for_span_check(&parsed.amount_span);
            let text_norm = normalize_for_span_check(raw_user_text);
            if span_norm.is_empty() {
                return Err(format!(
                    "Какую сумму в сумах перевести для «{recipient}»?"
                ));
            }
            if !text_norm.contains(&span_norm) {
                return Err(
                    "Не удалось подтвердить сумму в тексте команды. Укажите сумму цифрами."
                        .to_string(),
                );
            }
            let span_amounts = extract_all_uzs_amounts_as_tiyin(&parsed.amount_span);
            let all_text_amounts = extract_all_uzs_amounts_as_tiyin(raw_user_text);
            if span_amounts.len() != 1 || all_text_amounts.len() != 1 {
                return Err(
                    "Укажите ровно одну сумму в сумах (например: «50 000 сум»).".to_string(),
                );
            }
            let amount_tiyin = span_amounts[0];
            if verify_amount_in_text(amount_tiyin, raw_user_text).is_err() {
                return Err(
                    "Не удалось проверить сумму перевода. Повторите сумму цифрами.".to_string(),
                );
            }
            if parsed.intent == "TRANSFER" {
                Ok(ParsedCommandIntent::Transfer {
                    recipient_alias_ru: recipient.to_string(),
                    amount_tiyin,
                })
            } else {
                Ok(ParsedCommandIntent::PayBill {
                    bill_query_ru: recipient.to_string(),
                    amount_tiyin,
                })
            }
        }
        "QUERY_SPEND" => {
            let cat = map_spend_category_ru(recipient);
            Ok(ParsedCommandIntent::QuerySpend { category: cat })
        }
        "UNKNOWN" => Err(
            "Я умею переводить деньги контактам, оплачивать счета и показывать расходы за месяц. Чем помочь?"
                .to_string(),
        ),
        _ => Err("Не удалось распознать команду. Попробуйте переформулировать.".to_string()),
    }
}

fn map_spend_category_ru(raw: &str) -> String {
    let lower = raw.trim().to_lowercase().replace('ё', "е");
    match lower.as_str() {
        "taxi" | "такси" => "TAXI".to_string(),
        "groceries" | "продукты" | "еда" | "еду" => "GROCERIES".to_string(),
        "utilities" | "коммуналка" | "коммуналку" | "жкх" | "свет" | "газ" => {
            "UTILITIES".to_string()
        }
        "rent" | "аренда" | "аренду" => "RENT".to_string(),
        "education" | "детский сад" | "садик" | "учеба" => "EDUCATION".to_string(),
        _ => "ALL".to_string(),
    }
}

/// Проверяет, что переформулированный LLM текст карточки чата сохранил в точности те же числовые токены,
/// что и исходный шаблон (`F6.10`). При любом расхождении возвращает исходный шаблон.
pub fn verify_rephrased_chat_numbers(template_text: &str, candidate_text: &str) -> String {
    let trimmed = candidate_text.trim();
    if trimmed.is_empty() {
        return template_text.to_string();
    }
    let tpl_nums = extract_number_tokens(template_text);
    let cand_nums = extract_number_tokens(trimmed);
    if tpl_nums == cand_nums {
        trimmed.to_string()
    } else {
        template_text.to_string()
    }
}

fn extract_number_tokens(s: &str) -> Vec<String> {
    static RE: OnceLock<Regex> = OnceLock::new();
    let re = RE.get_or_init(|| {
        Regex::new(r"\d+(?:[ \u{00a0}]\d{3})*(?:[.,]\d+)?").expect("valid number token regex")
    });
    re.find_iter(s)
        .map(|m| m.as_str().replace([' ', '\u{00a0}'], "").replace(',', "."))
        .collect()
}
