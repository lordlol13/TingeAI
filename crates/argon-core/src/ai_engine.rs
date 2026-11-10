//! Парсер русских команд (Tier 0, детерминированный) и валидатор JSON-ответа внешней модели.
//! Экспериментальные ветки (`SaveToGoal`, `Invest`) включаются только через Cargo feature `experimental`.

use crate::analytics::get_category_spend_for_month_tiyin;
use crate::chat_templates::format_tiyin_ru;
use crate::config::AppConfigs;
use crate::error::CoreError;
#[cfg(feature = "experimental")]
use crate::investments::{propose_investment_deposit, resolve_investment_product};
use crate::llm::{has_prompt_injection_ru, validate_any_llm_output_ru};
use crate::parser::{extract_all_uzs_amounts_as_tiyin, verify_amount_in_text};
#[cfg(feature = "experimental")]
use crate::savings::propose_savings_deposit;
use crate::tx_pipeline::{create_pending_tx_direct, create_transfer_proposal};
use crate::types::{
    CommandExecutionOutcome, CommandProposal, ParseTier, ParsedCommandIntent, TxOrigin,
};
use crate::voice_pipeline::strip_wake_word_ru;
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};

/// Строгая GBNF-грамматика (текстовая схема) для валидации структуры JSON при разборе русских финансовых команд.
pub fn gbnf_ru_intent_grammar() -> &'static str {
    #[cfg(feature = "experimental")]
    {
        r#"root   ::= "{" ws "\"kind\":" ws kind "," ws "\"target\":" ws string "," ws "\"amount_tiyin\":" ws integer ws "}"
kind   ::= "\"TRANSFER\"" | "\"PAY_BILL\"" | "\"QUERY_SPEND\"" | "\"SAVE_TO_GOAL\"" | "\"INVEST\""
string ::= "\"" ([^"\\] | "\\" .)* "\""
integer ::= "0" | [1-9] [0-9]{0,14}
ws     ::= [ \t\n]*"#
    }
    #[cfg(not(feature = "experimental"))]
    {
        r#"root   ::= "{" ws "\"kind\":" ws kind "," ws "\"target\":" ws string "," ws "\"amount_tiyin\":" ws integer ws "}"
kind   ::= "\"TRANSFER\"" | "\"PAY_BILL\"" | "\"QUERY_SPEND\""
string ::= "\"" ([^"\\] | "\\" .)* "\""
integer ::= "0" | [1-9] [0-9]{0,14}
ws     ::= [ \t\n]*"#
    }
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
        #[cfg(feature = "experimental")]
        "SAVE_TO_GOAL" => {
            verify_amount_in_text(parsed.amount_tiyin, original_raw_text)?;
            Ok(ParsedCommandIntent::SaveToGoal {
                goal_query_ru: parsed.target,
                amount_tiyin: parsed.amount_tiyin,
            })
        }
        #[cfg(feature = "experimental")]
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

    // Защита от prompt-инъекций и попыток обхода подтверждения (F2.1, §0 п.7)
    if has_prompt_injection_ru(&lower) {
        return Err(CoreError::CommandNotUnderstood {
            reason: "Команда отклонена правилами безопасности".to_string(),
        });
    }

    let amounts = extract_all_uzs_amounts_as_tiyin(raw_command_ru);
    if amounts.len() > 1 {
        return Err(CoreError::CommandNotUnderstood {
            reason: "В команде указано несколько сумм; укажите ровно одну сумму".to_string(),
        });
    }
    let amount_tiyin =
        amounts
            .into_iter()
            .next()
            .ok_or_else(|| CoreError::CommandNotUnderstood {
                reason: "В команде не найдена сумма в сумах".to_string(),
            })?;
    verify_amount_in_text(amount_tiyin, raw_command_ru)?;

    // 2. Инвестиции и вклады (только experimental, F0.4)
    #[cfg(feature = "experimental")]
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

    // 3. Цели накопления (только experimental, F0.4)
    #[cfg(feature = "experimental")]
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

    // 5. P2P-переводы по русским алиасам («скинь папе 50 тысяч», «50 тысяч папе скинь», «скинь 50 тысяч папе»)
    for verb in ["скинь ", "переведи ", "отправь "] {
        if let Some(rest) = lower.strip_prefix(verb) {
            if let Some(recipient) = extract_transfer_recipient_token(rest) {
                return Ok(ParsedCommandIntent::Transfer {
                    recipient_alias_ru: recipient,
                    amount_tiyin,
                });
            }
        }
    }
    if lower.contains("скинь") || lower.contains("переведи") || lower.contains("отправь") {
        if let Some(recipient) = extract_transfer_recipient_token(&lower) {
            return Ok(ParsedCommandIntent::Transfer {
                recipient_alias_ru: recipient,
                amount_tiyin,
            });
        }
    }

    Err(CoreError::CommandNotUnderstood {
        reason: format!("Не удалось разобрать команду Tier 0: «{raw_command_ru}»"),
    })
}

fn is_amount_or_verb_word(w: &str) -> bool {
    if w.chars().any(|c| c.is_ascii_digit()) {
        return true;
    }
    matches!(
        w,
        "скинь"
            | "переведи"
            | "отправь"
            | "оплати"
            | "сум"
            | "сумов"
            | "узс"
            | "uzs"
            | "тийин"
            | "тыс"
            | "тыщ"
            | "тысяч"
            | "тысяча"
            | "тысячи"
            | "тысячу"
            | "млн"
            | "миллион"
            | "миллиона"
            | "миллионов"
            | "лям"
            | "ляма"
            | "лямов"
            | "полтора"
            | "полторы"
            | "полмиллиона"
            | "полтысячи"
            | "один"
            | "одна"
            | "два"
            | "две"
            | "три"
            | "четыре"
            | "пять"
            | "шесть"
            | "семь"
            | "восемь"
            | "девять"
            | "десять"
            | "одиннадцать"
            | "двенадцать"
            | "тринадцать"
            | "четырнадцать"
            | "пятнадцать"
            | "шестнадцать"
            | "семнадцать"
            | "восемнадцать"
            | "девятнадцать"
            | "двадцать"
            | "тридцать"
            | "сорок"
            | "пятьдесят"
            | "шестьдесят"
            | "семьдесят"
            | "восемьдесят"
            | "девяносто"
            | "сто"
            | "двести"
            | "триста"
            | "четыреста"
            | "пятьсот"
            | "шестьсот"
            | "семьсот"
            | "восемьсот"
            | "девятьсот"
            | "к"
            | "на"
            | "в"
            | "для"
            | "пожалуйста"
    )
}

fn extract_transfer_recipient_token(segment: &str) -> Option<String> {
    for raw_tok in segment.split_whitespace() {
        let tok = raw_tok.trim_matches(|c: char| !c.is_alphabetic());
        if !tok.is_empty() && !is_amount_or_verb_word(tok) {
            return Some(tok.to_string());
        }
    }
    None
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

#[cfg(feature = "experimental")]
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

/// Формирует предложение транзакции (`PendingTransaction`) или отчёт о расходах по русской команде (F0.6).
/// НЕ исполняет платёж напрямую — исполнение возможно только через `confirm_and_execute_tx`.
pub fn propose_from_command_ru(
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
        ParsedCommandIntent::ScheduleBill { .. } => Err(CoreError::CommandNotUnderstood {
            reason: "Настройка регулярного платежа поддерживается через каскад с подтверждением"
                .to_string(),
        }),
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
        #[cfg(feature = "experimental")]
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
        #[cfg(feature = "experimental")]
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

/// Каскад разбора команд с возвратом `CommandProposal` (§2.5, F4.3, F6.4):
/// Tier 0 -> (при неудаче и наличии активного LLM-бэкенда) Tier 1 (валидатор tool/v2) -> `NeedsClarification`.
#[allow(clippy::type_complexity)]
pub fn propose_command_cascade_ru(
    conn: &Connection,
    configs: &AppConfigs,
    source_card_id: &str,
    raw_command_ru: &str,
    origin: TxOrigin,
    now_ts: i64,
    tier1_infer: Option<(&str, &dyn Fn(&str) -> Result<(String, u32), CoreError>)>,
) -> Result<CommandProposal, CoreError> {
    let (intent, tier) = match parse_command_tier0_ru(raw_command_ru) {
        Ok(i) => (i, ParseTier::Tier0),
        Err(_) => {
            if let Some((model_id, infer_fn)) = tier1_infer {
                match infer_fn(raw_command_ru) {
                    Ok((raw_json, latency_ms)) => {
                        match validate_any_llm_output_ru(&raw_json, raw_command_ru) {
                            Ok(intent_v2) => (
                                intent_v2,
                                ParseTier::Tier1 {
                                    model_id: model_id.to_string(),
                                    latency_ms,
                                },
                            ),
                            Err(question_ru) => {
                                return Ok(CommandProposal::NeedsClarification { question_ru });
                            }
                        }
                    }
                    Err(_) => {
                        return Ok(CommandProposal::NeedsClarification {
                            question_ru: clarify_missing_parts_ru(raw_command_ru),
                        });
                    }
                }
            } else {
                return Ok(CommandProposal::NeedsClarification {
                    question_ru: clarify_missing_parts_ru(raw_command_ru),
                });
            }
        }
    };

    resolve_intent_to_proposal_ru(
        conn,
        configs,
        source_card_id,
        raw_command_ru,
        origin,
        now_ts,
        intent,
        tier,
    )
}

/// Прямой разбор текста команды или сообщения исключительно через Tier 1 LLM.
#[allow(clippy::type_complexity, clippy::too_many_arguments)]
pub fn propose_command_tier1_only_ru(
    conn: &Connection,
    configs: &AppConfigs,
    source_card_id: &str,
    raw_command_ru: &str,
    origin: TxOrigin,
    now_ts: i64,
    model_id: &str,
    infer_fn: &dyn Fn(&str) -> Result<(String, u32), CoreError>,
) -> Result<CommandProposal, CoreError> {
    match infer_fn(raw_command_ru) {
        Ok((raw_json, latency_ms)) => match validate_any_llm_output_ru(&raw_json, raw_command_ru) {
            Ok(intent) => resolve_intent_to_proposal_ru(
                conn,
                configs,
                source_card_id,
                raw_command_ru,
                origin,
                now_ts,
                intent,
                ParseTier::Tier1 {
                    model_id: model_id.to_string(),
                    latency_ms,
                },
            ),
            Err(question_ru) => Ok(CommandProposal::NeedsClarification { question_ru }),
        },
        Err(_) => Ok(CommandProposal::NeedsClarification {
            question_ru: clarify_missing_parts_ru(raw_command_ru),
        }),
    }
}

#[allow(clippy::too_many_arguments)]
pub fn resolve_intent_to_proposal_ru(
    conn: &Connection,
    configs: &AppConfigs,
    source_card_id: &str,
    raw_command_ru: &str,
    origin: TxOrigin,
    now_ts: i64,
    intent: ParsedCommandIntent,
    tier: ParseTier,
) -> Result<CommandProposal, CoreError> {
    match intent {
        ParsedCommandIntent::Transfer {
            recipient_alias_ru,
            amount_tiyin,
        } => match create_transfer_proposal(
            conn,
            &configs.limits,
            source_card_id,
            &recipient_alias_ru,
            amount_tiyin,
            raw_command_ru,
            origin,
            now_ts,
        ) {
            Ok(pending_tx) => {
                let summary_ru = format!(
                    "Подготовлен перевод {} для «{}»",
                    format_tiyin_ru(amount_tiyin),
                    pending_tx.recipient_display
                );
                Ok(CommandProposal::PaymentProposed {
                    pending_tx,
                    summary_ru,
                    tier,
                })
            }
            Err(CoreError::DisambiguationRequired { alias, candidates }) => {
                Ok(CommandProposal::Disambiguation {
                    alias,
                    candidates,
                    amount_tiyin,
                    tier,
                })
            }
            Err(CoreError::RecipientNotFound { query }) => Ok(CommandProposal::NeedsClarification {
                question_ru: format!(
                    "Получатель «{query}» не найден в контактах. Уточните имя или добавьте карту получателя."
                ),
            }),
            Err(e) => Err(e),
        },
        ParsedCommandIntent::PayBill {
            bill_query_ru,
            amount_tiyin,
        } => {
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
            let summary_ru = format!(
                "Подготовлена оплата «{display}» на {}",
                format_tiyin_ru(amount_tiyin)
            );
            Ok(CommandProposal::PaymentProposed {
                pending_tx,
                summary_ru,
                tier,
            })
        }
        ParsedCommandIntent::ScheduleBill {
            title,
            category,
            amount_tiyin,
            due_day_of_month,
        } => {
            let (recipient_display, recipient_token) =
                match crate::contacts::resolve_recipient_by_alias(conn, &title) {
                    Ok(rec) => (
                        format!("{} ({})", rec.display_name, rec.card_pan_masked),
                        rec.card_token,
                    ),
                    Err(_) => (title.clone(), format!("bill_token:{title}")),
                };
            let summary_ru = format!(
                "Предложен регулярный платёж «{title}» на {} ({}-го числа каждого месяца). Требуется ваше подтверждение.",
                format_tiyin_ru(amount_tiyin),
                due_day_of_month
            );
            Ok(CommandProposal::BillScheduleProposed {
                title,
                category,
                recipient_display,
                recipient_token,
                amount_tiyin,
                due_day_of_month,
                summary_ru,
                tier,
            })
        }
        ParsedCommandIntent::QuerySpend { category } => {
            let total_amount_tiyin = get_category_spend_for_month_tiyin(conn, &category, now_ts)?;
            let summary_ru = format!(
                "Расходы в категории «{category}» за этот месяц: {}",
                format_tiyin_ru(total_amount_tiyin)
            );
            Ok(CommandProposal::SpendSummary {
                category,
                total_amount_tiyin,
                summary_ru,
                tier,
            })
        }
        #[cfg(feature = "experimental")]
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
                "Подготовлено пополнение «{}» на {}",
                pending_tx.recipient_display,
                format_tiyin_ru(amount_tiyin)
            );
            Ok(CommandProposal::PaymentProposed {
                pending_tx,
                summary_ru,
                tier,
            })
        }
        #[cfg(feature = "experimental")]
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
                "Подготовлен вклад в «{}» на {}",
                prod.title_ru,
                format_tiyin_ru(amount_tiyin)
            );
            Ok(CommandProposal::PaymentProposed {
                pending_tx,
                summary_ru,
                tier,
            })
        }
    }
}

fn clarify_missing_parts_ru(raw_command_ru: &str) -> String {
    let amounts = extract_all_uzs_amounts_as_tiyin(raw_command_ru);
    let lower = raw_command_ru.to_lowercase();
    let has_verb = lower.contains("скинь")
        || lower.contains("переведи")
        || lower.contains("отправь")
        || lower.contains("оплати");

    if has_verb && amounts.is_empty() {
        "Укажите сумму перевода в сумах (например: «скинь папе 50 000 сум»).".to_string()
    } else if !amounts.is_empty() {
        "Укажите получателя перевода или название счёта.".to_string()
    } else {
        "Не удалось распознать команду. Укажите получателя и сумму в сумах.".to_string()
    }
}
