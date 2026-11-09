//! EXPERIMENTAL: Вне MVP (включается только через Cargo feature `experimental`).
//! Содержит правиловый (regex/словарь) парсер русских команд и валидатор JSON-ответа внешней модели.
//! Нативные движки инференса (LLM / STT / VAD) в данный модуль НЕ подключены.

use crate::analytics::get_category_spend_for_month_tiyin;
use crate::config::AppConfigs;
use crate::error::CoreError;
use crate::investments::{propose_investment_deposit, resolve_investment_product};
use crate::parser::{extract_all_uzs_amounts_as_tiyin, verify_amount_in_text};
use crate::savings::propose_savings_deposit;
use crate::tx_pipeline::{create_pending_tx_direct, create_transfer_proposal};
use crate::types::{CommandExecutionOutcome, ParsedCommandIntent, TxOrigin};
use crate::voice_pipeline::strip_wake_word_ru;
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};

/// Строгая GBNF-грамматика (текстовая схема) для валидации структуры JSON при разборе русских финансовых команд.
pub fn gbnf_ru_intent_grammar() -> &'static str {
    r#"root   ::= "{" ws "\"kind\":" ws kind "," ws "\"target\":" ws string "," ws "\"amount_tiyin\":" ws integer ws "}"
kind   ::= "\"TRANSFER\"" | "\"PAY_BILL\"" | "\"QUERY_SPEND\"" | "\"SAVE_TO_GOAL\"" | "\"INVEST\""
string ::= "\"" ([^"\\] | "\\" .)* "\""
integer ::= "0" | [1-9] [0-9]{0,14}
ws     ::= [ \t\n]*"#
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Tier1LlmJsonOutput {
    pub kind: String,
    pub target: String,
    pub amount_tiyin: i64,
}

/// Абстрактный трейт для внешнего обработчика текста (нативный LLM-рантайм в Rust не подключён).
pub trait LocalLlmBackend: Send + Sync {
    fn infer_structured_intent_ru(&self, raw_command_ru: &str) -> Result<String, CoreError>;
}

/// Проверяет JSON-ответ от локальной LLM (Tier 1) и обязательно сверяет сумму
/// с исходным текстом команды пользователя через `verify_amount_in_text` (защита от галлюцинаций).
pub fn validate_tier1_llm_json_ru(
    llm_json: &str,
    original_raw_text: &str,
) -> Result<ParsedCommandIntent, CoreError> {
    let parsed: Tier1LlmJsonOutput =
        serde_json::from_str(llm_json).map_err(|e| CoreError::CommandNotUnderstood {
            reason: format!("Невалидный JSON от Tier-1 LLM: {e}"),
        })?;

    match parsed.kind.as_str() {
        "TRANSFER" => {
            verify_amount_in_text(parsed.amount_tiyin, original_raw_text)?;
            Ok(ParsedCommandIntent::Transfer {
                recipient_alias_ru: parsed.target,
                amount_tiyin: parsed.amount_tiyin,
            })
        }
        "PAY_BILL" => {
            verify_amount_in_text(parsed.amount_tiyin, original_raw_text)?;
            Ok(ParsedCommandIntent::PayBill {
                bill_query_ru: parsed.target,
                amount_tiyin: parsed.amount_tiyin,
            })
        }
        "QUERY_SPEND" => Ok(ParsedCommandIntent::QuerySpend {
            category: parsed.target,
        }),
        "SAVE_TO_GOAL" => {
            verify_amount_in_text(parsed.amount_tiyin, original_raw_text)?;
            Ok(ParsedCommandIntent::SaveToGoal {
                goal_query_ru: parsed.target,
                amount_tiyin: parsed.amount_tiyin,
            })
        }
        "INVEST" => {
            verify_amount_in_text(parsed.amount_tiyin, original_raw_text)?;
            Ok(ParsedCommandIntent::Invest {
                product_id: parsed.target,
                amount_tiyin: parsed.amount_tiyin,
            })
        }
        other => Err(CoreError::CommandNotUnderstood {
            reason: format!("Неизвестный тип намерения: {other}"),
        }),
    }
}

/// Детерминированный парсер русских голосовых и текстовых команд (Tier 0, без пробуждения LLM).
pub fn parse_command_tier0_ru(raw_command_ru: &str) -> Result<ParsedCommandIntent, CoreError> {
    let cleaned = strip_wake_word_ru(raw_command_ru);
    let lower = cleaned.trim().to_lowercase().replace('ё', "е");

    // 1. Запросы аналитики трат («сколько я потратил на такси в этом месяце», «покажи расходы на аренду»)
    if lower.contains("сколько")
        || lower.contains("покажи расход")
        || lower.contains("какие траты")
    {
        let category = if lower.contains("такси") {
            "TAXI"
        } else if lower.contains("продукт") || lower.contains("еду") || lower.contains("еда") {
            "GROCERIES"
        } else if lower.contains("коммунал")
            || lower.contains("свет")
            || lower.contains("газ")
            || lower.contains("вод")
        {
            "UTILITIES"
        } else if lower.contains("аренд") {
            "RENT"
        } else {
            "ALL"
        };
        return Ok(ParsedCommandIntent::QuerySpend {
            category: category.to_string(),
        });
    }

    let amounts = extract_all_uzs_amounts_as_tiyin(raw_command_ru);
    let amount_tiyin =
        amounts
            .into_iter()
            .max()
            .ok_or_else(|| CoreError::CommandNotUnderstood {
                reason: "В команде не найдена сумма в сумах".to_string(),
            })?;
    verify_amount_in_text(amount_tiyin, raw_command_ru)?;

    // 2. Инвестиции и вклады («инвестируй 500 000 сум в сейф», «вложи миллион в срочный вклад»)
    if lower.starts_with("инвестируй") || lower.starts_with("вложи") {
        let product_id = if lower.contains("срочн") {
            "uzum_term_deposit_12m_uzs"
        } else if lower.contains("облигац") {
            "uzum_gov_bonds_fund_uzs"
        } else {
            "uzum_flex_deposit_uzs"
        };
        return Ok(ParsedCommandIntent::Invest {
            product_id: product_id.to_string(),
            amount_tiyin,
        });
    }

    // 3. Цели накопления («отложи сто тысяч на отпуск», «переведи в накопления 300 тыс сум»)
    if lower.starts_with("отложи") || lower.contains("в копилку") || lower.contains("в накопления")
    {
        let goal_query = extract_goal_target_ru(&lower);
        return Ok(ParsedCommandIntent::SaveToGoal {
            goal_query_ru: goal_query,
            amount_tiyin,
        });
    }

    // 4. Оплата счетов и регулярных платежей («оплати аренду 1.2 миллиона», «оплати газ 85 000 сум»)
    if let Some(rest) = lower.strip_prefix("оплати ") {
        let bill_query = extract_bill_target_ru(rest);
        return Ok(ParsedCommandIntent::PayBill {
            bill_query_ru: bill_query,
            amount_tiyin,
        });
    }

    // 5. P2P-переводы по русским алиасам («скинь папе 50 тысяч», «переведи маме сто тысяч», «отправь брату 250000 сум»)
    for verb in ["скинь ", "переведи ", "отправь "] {
        if let Some(rest) = lower.strip_prefix(verb) {
            let recipient = rest.split_whitespace().next().unwrap_or("").trim();
            if !recipient.is_empty() {
                return Ok(ParsedCommandIntent::Transfer {
                    recipient_alias_ru: recipient.to_string(),
                    amount_tiyin,
                });
            }
        }
    }

    Err(CoreError::CommandNotUnderstood {
        reason: format!("Не удалось разобрать команду Tier 0: «{raw_command_ru}»"),
    })
}

fn extract_bill_target_ru(after_verb: &str) -> String {
    if after_verb.starts_with("детский сад") {
        return "детский сад".to_string();
    }
    after_verb
        .split_whitespace()
        .next()
        .unwrap_or("услуга")
        .to_string()
}

fn extract_goal_target_ru(lower: &str) -> String {
    for marker in ["на ", "в "] {
        if let Some((_, tail)) = lower.rsplit_once(marker) {
            let word = tail
                .split_whitespace()
                .next()
                .unwrap_or("копилку")
                .trim_matches(|c: char| !c.is_alphabetic());
            if !word.is_empty() && word != "сум" && word != "тысяч" && word != "тыс" {
                return word.to_string();
            }
        }
    }
    "копилку".to_string()
}

/// Выполняет русскую голосовую или текстовую команду через единый пайплайн безопасности.
pub fn execute_command_ru(
    conn: &Connection,
    configs: &AppConfigs,
    source_card_id: &str,
    raw_command_ru: &str,
    origin: TxOrigin,
    now_ts: i64,
) -> Result<CommandExecutionOutcome, CoreError> {
    let intent = parse_command_tier0_ru(raw_command_ru)?;
    match intent {
        ParsedCommandIntent::Transfer {
            recipient_alias_ru,
            amount_tiyin,
        } => {
            let pending_tx = create_transfer_proposal(
                conn,
                &configs.limits,
                source_card_id,
                &recipient_alias_ru,
                amount_tiyin,
                raw_command_ru,
                origin,
                now_ts,
            )?;
            let summary_ru = format!(
                "Подготовлен перевод {} сум для «{}»",
                amount_tiyin / 100,
                pending_tx.recipient_display
            );
            Ok(CommandExecutionOutcome::PendingPaymentCreated {
                pending_tx,
                summary_ru,
            })
        }
        ParsedCommandIntent::PayBill {
            bill_query_ru,
            amount_tiyin,
        } => {
            // Ищем токен регулярного платежа в БД, если он есть, иначе создаём платёж по токену услуги
            let q_like = format!("%{}%", bill_query_ru.to_lowercase());
            let bill_match: Option<(String, String)> = conn
                .query_row(
                    "SELECT title, recipient_token FROM recurring_bills WHERE lower(title) LIKE ?1 LIMIT 1",
                    params![q_like],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .ok();

            let (display, token) = bill_match.unwrap_or_else(|| {
                (
                    format!("Оплата счёта «{bill_query_ru}»"),
                    format!("bill_token:{bill_query_ru}"),
                )
            });

            let pending_tx = create_pending_tx_direct(
                conn,
                &configs.limits,
                source_card_id,
                None,
                &display,
                &token,
                amount_tiyin,
                origin,
                now_ts,
            )?;
            let summary_ru =
                format!("Подготовлена оплата «{display}» на {} сум", amount_tiyin / 100);
            Ok(CommandExecutionOutcome::PendingPaymentCreated {
                pending_tx,
                summary_ru,
            })
        }
        ParsedCommandIntent::QuerySpend { category } => {
            let total_amount_tiyin = get_category_spend_for_month_tiyin(conn, &category, now_ts)?;
            let summary_ru = format!(
                "Расходы в категории «{category}» за этот месяц: {} сум",
                total_amount_tiyin / 100
            );
            Ok(CommandExecutionOutcome::SpendSummaryReport {
                category,
                total_amount_tiyin,
                summary_ru,
            })
        }
        ParsedCommandIntent::SaveToGoal {
            goal_query_ru,
            amount_tiyin,
        } => {
            let pending_tx = propose_savings_deposit(
                conn,
                &configs.limits,
                source_card_id,
                &goal_query_ru,
                amount_tiyin,
                raw_command_ru,
                TxOrigin::SavingsTransfer,
                now_ts,
            )?;
            let summary_ru = format!(
                "Подготовлено пополнение «{}» на {} сум",
                pending_tx.recipient_display,
                amount_tiyin / 100
            );
            Ok(CommandExecutionOutcome::PendingPaymentCreated {
                pending_tx,
                summary_ru,
            })
        }
        ParsedCommandIntent::Invest {
            product_id,
            amount_tiyin,
        } => {
            let prod = resolve_investment_product(&configs.investments, &product_id)?;
            let pending_tx = propose_investment_deposit(
                conn,
                &configs.limits,
                &configs.investments,
                source_card_id,
                &prod.id,
                amount_tiyin,
                raw_command_ru,
                now_ts,
            )?;
            let summary_ru = format!(
                "Подготовлен вклад в «{}» на {} сум",
                prod.title_ru,
                amount_tiyin / 100
            );
            Ok(CommandExecutionOutcome::PendingPaymentCreated {
                pending_tx,
                summary_ru,
            })
        }
    }
}
