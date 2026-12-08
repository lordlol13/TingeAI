//! Декларативный протокол A2UI v0.8 (Agent-to-User Interface, `github.com/a2ui-project/a2ui`).
//!
//! Строгий инвариант безопасности (`I-01`..`I-12`):
//! LLM никогда не генерирует произвольный UI и не исполняет платежи.
//! Деревья компонентов `surfaceUpdate` и связанные данные `dataModelUpdate` формируются
//! исключительно детерминированным Rust-кодом на основе уже провалидированных структур
//! `CommandProposal` и `ChatItem`.

use crate::card::mask_pan_in_text;
use crate::chat_templates::format_tiyin_ru;
use crate::types::{ChatItem, CommandProposal, ParseTier};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Number, Value};

pub const A2UI_CATALOG_ID: &str = "https://a2ui.org/specification/v0_8/standard_catalog_definition.json";

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum A2UiMessage {
    SurfaceUpdate {
        #[serde(rename = "surfaceId")]
        surface_id: String,
        components: Vec<A2UiComponent>,
    },
    DataModelUpdate {
        #[serde(rename = "surfaceId")]
        surface_id: String,
        path: String,
        contents: Vec<A2UiDataEntry>,
    },
    BeginRendering {
        #[serde(rename = "surfaceId")]
        surface_id: String,
        root: String,
        #[serde(rename = "catalogId", skip_serializing_if = "Option::is_none")]
        catalog_id: Option<String>,
    },
    DeleteSurface {
        #[serde(rename = "surfaceId")]
        surface_id: String,
    },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct A2UiComponent {
    pub id: String,
    pub component: Value,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct A2UiDataEntry {
    pub key: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub value_string: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub value_number: Option<Number>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub value_boolean: Option<bool>,
}

impl A2UiDataEntry {
    pub fn string(key: impl Into<String>, value: impl Into<String>) -> Self {
        Self {
            key: key.into(),
            value_string: Some(value.into()),
            value_number: None,
            value_boolean: None,
        }
    }

    pub fn number_i64(key: impl Into<String>, value: i64) -> Self {
        Self {
            key: key.into(),
            value_string: None,
            value_number: Some(Number::from(value)),
            value_boolean: None,
        }
    }

    pub fn boolean(key: impl Into<String>, value: bool) -> Self {
        Self {
            key: key.into(),
            value_string: None,
            value_number: None,
            value_boolean: Some(value),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct A2UiUserAction {
    pub name: String,
    pub surface_id: String,
    pub source_component_id: String,
    #[serde(default)]
    pub timestamp: String,
    #[serde(default)]
    pub context: Map<String, Value>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct A2UiClientEvent {
    pub user_action: A2UiUserAction,
}

#[derive(Debug, Clone)]
pub struct A2UiContextItem {
    pub key: String,
    pub value: Value,
}

impl A2UiContextItem {
    pub fn literal_string(key: impl Into<String>, val: impl Into<String>) -> Self {
        Self {
            key: key.into(),
            value: json!({ "literalString": val.into() }),
        }
    }

    pub fn literal_number_i64(key: impl Into<String>, val: i64) -> Self {
        Self {
            key: key.into(),
            value: json!({ "literalNumber": val }),
        }
    }

    pub fn literal_boolean(key: impl Into<String>, val: bool) -> Self {
        Self {
            key: key.into(),
            value: json!({ "literalBoolean": val }),
        }
    }

    pub fn path(key: impl Into<String>, ptr: impl Into<String>) -> Self {
        Self {
            key: key.into(),
            value: json!({ "path": ptr.into() }),
        }
    }

    fn into_json(self) -> Value {
        json!({
            "key": self.key,
            "value": self.value
        })
    }
}

pub fn comp_column(id: impl Into<String>, children: Vec<&str>) -> A2UiComponent {
    A2UiComponent {
        id: id.into(),
        component: json!({
            "Column": {
                "children": {
                    "explicitList": children
                }
            }
        }),
    }
}

pub fn comp_row(id: impl Into<String>, children: Vec<&str>) -> A2UiComponent {
    A2UiComponent {
        id: id.into(),
        component: json!({
            "Row": {
                "children": {
                    "explicitList": children
                }
            }
        }),
    }
}

pub fn comp_card(id: impl Into<String>, child: impl Into<String>, tone: Option<&str>) -> A2UiComponent {
    let mut card_obj = Map::new();
    card_obj.insert("child".to_string(), Value::String(child.into()));
    if let Some(t) = tone {
        card_obj.insert("tone".to_string(), Value::String(t.to_string()));
    }
    let mut outer = Map::new();
    outer.insert("Card".to_string(), Value::Object(card_obj));
    A2UiComponent {
        id: id.into(),
        component: Value::Object(outer),
    }
}

pub fn comp_text_literal(
    id: impl Into<String>,
    literal: impl Into<String>,
    usage_hint: &str,
) -> A2UiComponent {
    A2UiComponent {
        id: id.into(),
        component: json!({
            "Text": {
                "text": { "literalString": literal.into() },
                "usageHint": usage_hint
            }
        }),
    }
}

pub fn comp_text_bound(
    id: impl Into<String>,
    path: impl Into<String>,
    usage_hint: &str,
) -> A2UiComponent {
    A2UiComponent {
        id: id.into(),
        component: json!({
            "Text": {
                "text": { "path": path.into() },
                "usageHint": usage_hint
            }
        }),
    }
}

pub fn comp_divider(id: impl Into<String>) -> A2UiComponent {
    A2UiComponent {
        id: id.into(),
        component: json!({ "Divider": {} }),
    }
}

pub fn comp_button(
    id: impl Into<String>,
    child_label_id: impl Into<String>,
    primary: bool,
    action_name: impl Into<String>,
    context_items: Vec<A2UiContextItem>,
) -> A2UiComponent {
    let context_json: Vec<Value> = context_items.into_iter().map(|c| c.into_json()).collect();
    A2UiComponent {
        id: id.into(),
        component: json!({
            "Button": {
                "child": child_label_id.into(),
                "primary": primary,
                "action": {
                    "name": action_name.into(),
                    "context": context_json
                }
            }
        }),
    }
}

pub fn comp_text_field(
    id: impl Into<String>,
    label_literal: impl Into<String>,
    path: impl Into<String>,
) -> A2UiComponent {
    A2UiComponent {
        id: id.into(),
        component: json!({
            "TextField": {
                "label": { "literalString": label_literal.into() },
                "text": { "path": path.into() }
            }
        }),
    }
}

fn format_tier_label(tier: &ParseTier) -> String {
    match tier {
        ParseTier::Tier0 => "Tier 0 (правила)".to_string(),
        ParseTier::Tier1 {
            model_id,
            latency_ms,
        } => format!("{model_id} · {latency_ms} мс"),
    }
}

fn maybe_append_feedback_section(
    components: &mut Vec<A2UiComponent>,
    col_children: &mut Vec<String>,
    request_id: Option<&str>,
    model: Option<&str>,
) {
    let Some(req_id) = request_id.map(str::trim).filter(|s| !s.is_empty()) else {
        return;
    };
    let fb_label = match model.map(str::trim).filter(|s| !s.is_empty()) {
        Some(m) => format!("Оценить ответ ({m}):"),
        None => "Оценить ответ:".to_string(),
    };
    components.push(comp_divider("feedback_divider"));
    components.push(comp_text_literal("feedback_label", fb_label, "caption"));
    components.push(comp_text_literal("feedback_up_lbl", "👍", "body"));
    components.push(comp_text_literal("feedback_down_lbl", "👎", "body"));
    components.push(comp_button(
        "feedback_up_btn",
        "feedback_up_lbl",
        false,
        "feedback_up",
        vec![A2UiContextItem::literal_string("request_id", req_id)],
    ));
    components.push(comp_button(
        "feedback_down_btn",
        "feedback_down_lbl",
        false,
        "feedback_down",
        vec![A2UiContextItem::literal_string("request_id", req_id)],
    ));
    components.push(comp_row(
        "feedback_row",
        vec!["feedback_label", "feedback_up_btn", "feedback_down_btn"],
    ));
    col_children.push("feedback_divider".to_string());
    col_children.push("feedback_row".to_string());
}

fn build_surface_triplet(
    surface_id: &str,
    components: Vec<A2UiComponent>,
    data_path: &str,
    data_contents: Vec<A2UiDataEntry>,
) -> Vec<A2UiMessage> {
    let mut messages = vec![A2UiMessage::SurfaceUpdate {
        surface_id: surface_id.to_string(),
        components,
    }];
    if !data_contents.is_empty() {
        messages.push(A2UiMessage::DataModelUpdate {
            surface_id: surface_id.to_string(),
            path: data_path.to_string(),
            contents: data_contents,
        });
    }
    messages.push(A2UiMessage::BeginRendering {
        surface_id: surface_id.to_string(),
        root: "root".to_string(),
        catalog_id: Some(A2UI_CATALOG_ID.to_string()),
    });
    messages
}

/// Строит канонический поток сообщений A2UI v0.8 для результата разбора команды `CommandProposal`.
pub fn build_command_proposal_surface(
    surface_id: &str,
    proposal: &CommandProposal,
    request_id: Option<&str>,
    model: Option<&str>,
) -> Vec<A2UiMessage> {
    match proposal {
        CommandProposal::PaymentProposed {
            pending_tx,
            summary_ru,
            tier,
        } => {
            let amount_display = format_tiyin_ru(pending_tx.amount_tiyin);
            let tier_label = format_tier_label(tier);

            let mut components = vec![
                comp_card("root", "card_col", Some("success")),
                comp_text_literal("title", "Требуется подтверждение", "h3"),
                comp_text_bound("summary", "/proposal/summary", "body"),
                comp_text_bound("amount_line", "/proposal/amount_display", "h2"),
                comp_text_bound("recipient_line", "/proposal/recipient", "caption"),
                comp_text_bound("tier_line", "/proposal/tier", "caption"),
                comp_divider("actions_divider"),
                comp_text_literal(
                    "confirm_btn_lbl",
                    format!("Подтвердить {amount_display}"),
                    "body",
                ),
                comp_button(
                    "confirm_btn",
                    "confirm_btn_lbl",
                    true,
                    "confirm_payment",
                    vec![
                        A2UiContextItem::literal_string("pending_tx_id", &pending_tx.id),
                        A2UiContextItem::literal_string("payload_hash", &pending_tx.payload_hash),
                        A2UiContextItem::literal_boolean(
                            "requires_biometric",
                            pending_tx.requires_biometric,
                        ),
                    ],
                ),
                comp_text_literal("cancel_btn_lbl", "Отмена", "body"),
                comp_button(
                    "cancel_btn",
                    "cancel_btn_lbl",
                    false,
                    "cancel_payment",
                    vec![A2UiContextItem::literal_string(
                        "pending_tx_id",
                        &pending_tx.id,
                    )],
                ),
            ];

            let mut action_row_ids = vec!["confirm_btn"];
            if !pending_tx.requires_biometric {
                components.push(comp_text_literal("voice_btn_lbl", "🎤 Голосом", "body"));
                components.push(comp_button(
                    "voice_confirm_btn",
                    "voice_btn_lbl",
                    false,
                    "voice_confirm_payment",
                    vec![
                        A2UiContextItem::literal_string("pending_tx_id", &pending_tx.id),
                        A2UiContextItem::literal_string("payload_hash", &pending_tx.payload_hash),
                    ],
                ));
                action_row_ids.push("voice_confirm_btn");
            }
            action_row_ids.push("cancel_btn");
            components.push(comp_row("actions_row", action_row_ids));

            let mut col_children = vec![
                "title".to_string(),
                "summary".to_string(),
                "amount_line".to_string(),
                "recipient_line".to_string(),
                "tier_line".to_string(),
                "actions_divider".to_string(),
                "actions_row".to_string(),
            ];
            maybe_append_feedback_section(&mut components, &mut col_children, request_id, model);
            let col_refs: Vec<&str> = col_children.iter().map(String::as_str).collect();
            components.push(comp_column("card_col", col_refs));

            let data_contents = vec![
                A2UiDataEntry::string("summary", mask_pan_in_text(summary_ru)),
                A2UiDataEntry::string("amount_display", amount_display),
                A2UiDataEntry::string(
                    "recipient",
                    format!("Получатель: {}", mask_pan_in_text(&pending_tx.recipient_display)),
                ),
                A2UiDataEntry::string("tier", format!("Источник: {tier_label}")),
                A2UiDataEntry::string("pending_tx_id", &pending_tx.id),
                A2UiDataEntry::string("payload_hash", &pending_tx.payload_hash),
                A2UiDataEntry::boolean("requires_biometric", pending_tx.requires_biometric),
            ];

            build_surface_triplet(surface_id, components, "/proposal", data_contents)
        }
        CommandProposal::BillScheduleProposed {
            title,
            category,
            recipient_display,
            recipient_token,
            amount_tiyin,
            due_day_of_month,
            summary_ru,
            tier,
        } => {
            let amount_display = format_tiyin_ru(*amount_tiyin);
            let tier_label = format_tier_label(tier);
            let masked_title = mask_pan_in_text(title);
            let masked_recipient_display = mask_pan_in_text(recipient_display);
            let masked_summary = mask_pan_in_text(summary_ru);

            let mut components = vec![
                comp_card("root", "card_col", Some("info")),
                comp_text_literal("title", "Предложение автоплатежа", "h3"),
                comp_text_bound("summary", "/proposal/summary", "body"),
                comp_text_bound("bill_title_line", "/proposal/title", "body"),
                comp_text_bound("bill_amount_line", "/proposal/amount_display", "h2"),
                comp_text_bound("bill_due_line", "/proposal/due_day", "caption"),
                comp_text_bound("tier_line", "/proposal/tier", "caption"),
                comp_divider("actions_divider"),
                comp_text_literal("confirm_bill_lbl", "Подтвердить автоплатёж", "body"),
                comp_button(
                    "confirm_bill_btn",
                    "confirm_bill_lbl",
                    true,
                    "confirm_bill_schedule",
                    vec![
                        A2UiContextItem::literal_string("title", &masked_title),
                        A2UiContextItem::literal_string("category", category),
                        A2UiContextItem::literal_string(
                            "recipient_display",
                            &masked_recipient_display,
                        ),
                        A2UiContextItem::literal_string("recipient_token", recipient_token),
                        A2UiContextItem::literal_number_i64("amount_tiyin", *amount_tiyin),
                        A2UiContextItem::literal_number_i64(
                            "due_day_of_month",
                            i64::from(*due_day_of_month),
                        ),
                    ],
                ),
                comp_text_literal("cancel_lbl", "Отмена", "body"),
                comp_button("cancel_btn", "cancel_lbl", false, "cancel_proposal", vec![]),
                comp_row("actions_row", vec!["confirm_bill_btn", "cancel_btn"]),
            ];

            let mut col_children = vec![
                "title".to_string(),
                "summary".to_string(),
                "bill_title_line".to_string(),
                "bill_amount_line".to_string(),
                "bill_due_line".to_string(),
                "tier_line".to_string(),
                "actions_divider".to_string(),
                "actions_row".to_string(),
            ];
            maybe_append_feedback_section(&mut components, &mut col_children, request_id, model);
            let col_refs: Vec<&str> = col_children.iter().map(String::as_str).collect();
            components.push(comp_column("card_col", col_refs));

            let data_contents = vec![
                A2UiDataEntry::string("summary", masked_summary),
                A2UiDataEntry::string("title", format!("Счёт: {masked_title} ({category})")),
                A2UiDataEntry::string("amount_display", amount_display),
                A2UiDataEntry::string("due_day", format!("День оплаты: {due_day_of_month}-го числа")),
                A2UiDataEntry::string("tier", format!("Источник: {tier_label}")),
            ];

            build_surface_triplet(surface_id, components, "/proposal", data_contents)
        }
        CommandProposal::Disambiguation {
            alias,
            candidates,
            amount_tiyin,
            tier,
        } => {
            let amount_display = format_tiyin_ru(*amount_tiyin);
            let tier_label = format_tier_label(tier);

            let mut components = vec![
                comp_card("root", "card_col", Some("accent")),
                comp_text_bound("title", "/proposal/heading", "h3"),
                comp_text_bound("amount_line", "/proposal/amount_display", "body"),
                comp_text_bound("tier_line", "/proposal/tier", "caption"),
                comp_divider("candidates_divider"),
            ];
            let mut col_children = vec![
                "title".to_string(),
                "amount_line".to_string(),
                "tier_line".to_string(),
                "candidates_divider".to_string(),
            ];

            for (idx, cand) in candidates.iter().enumerate() {
                let lbl_id = format!("cand_lbl_{idx}");
                let btn_id = format!("cand_btn_{idx}");
                components.push(comp_text_literal(
                    &lbl_id,
                    format!("{} ({})", cand.display_name, cand.card_pan_masked),
                    "body",
                ));
                components.push(comp_button(
                    &btn_id,
                    &lbl_id,
                    idx == 0,
                    "select_contact",
                    vec![
                        A2UiContextItem::literal_string("contact_id", &cand.contact_id),
                        A2UiContextItem::literal_string("display_name", &cand.display_name),
                        A2UiContextItem::literal_number_i64("amount_tiyin", *amount_tiyin),
                    ],
                ));
                col_children.push(btn_id);
            }

            components.push(comp_text_literal("cancel_lbl", "Отмена", "body"));
            components.push(comp_button("cancel_btn", "cancel_lbl", false, "cancel_proposal", vec![]));
            col_children.push("cancel_btn".to_string());

            maybe_append_feedback_section(&mut components, &mut col_children, request_id, model);
            let col_refs: Vec<&str> = col_children.iter().map(String::as_str).collect();
            components.push(comp_column("card_col", col_refs));

            let data_contents = vec![
                A2UiDataEntry::string(
                    "heading",
                    format!("Уточните получателя («{}»)", mask_pan_in_text(alias)),
                ),
                A2UiDataEntry::string("amount_display", format!("Сумма перевода: {amount_display}")),
                A2UiDataEntry::string("tier", format!("Источник: {tier_label}")),
            ];

            build_surface_triplet(surface_id, components, "/proposal", data_contents)
        }
        CommandProposal::SpendSummary {
            category,
            total_amount_tiyin,
            summary_ru,
            tier,
        } => {
            let formatted_total = format_tiyin_ru(*total_amount_tiyin);
            let tier_label = format_tier_label(tier);

            let mut components = vec![
                comp_card("root", "card_col", Some("accent")),
                comp_text_literal(
                    "title",
                    if category == "BALANCE" {
                        "Текущий баланс"
                    } else {
                        "Сводка расходов (UTC+5)"
                    },
                    "h3",
                ),
                comp_text_bound("amount_line", "/proposal/amount_display", "h2"),
                comp_text_bound("summary", "/proposal/summary", "body"),
                comp_text_bound("category_line", "/proposal/category", "caption"),
                comp_text_bound("tier_line", "/proposal/tier", "caption"),
            ];
            let mut col_children = vec![
                "title".to_string(),
                "amount_line".to_string(),
                "summary".to_string(),
                "category_line".to_string(),
                "tier_line".to_string(),
            ];
            maybe_append_feedback_section(&mut components, &mut col_children, request_id, model);
            let col_refs: Vec<&str> = col_children.iter().map(String::as_str).collect();
            components.push(comp_column("card_col", col_refs));

            let data_contents = vec![
                A2UiDataEntry::string("amount_display", formatted_total),
                A2UiDataEntry::string("summary", mask_pan_in_text(summary_ru)),
                A2UiDataEntry::string("category", format!("Категория: {category}")),
                A2UiDataEntry::string("tier", format!("Источник: {tier_label}")),
            ];

            build_surface_triplet(surface_id, components, "/proposal", data_contents)
        }
        CommandProposal::NeedsClarification { question_ru } => {
            let mut components = vec![
                comp_card("root", "card_col", Some("warning")),
                comp_text_literal("title", "Уточните детали", "h3"),
                comp_text_bound("question", "/proposal/question", "body"),
            ];
            let mut col_children = vec!["title".to_string(), "question".to_string()];
            maybe_append_feedback_section(&mut components, &mut col_children, request_id, model);
            let col_refs: Vec<&str> = col_children.iter().map(String::as_str).collect();
            components.push(comp_column("card_col", col_refs));

            let data_contents = vec![A2UiDataEntry::string("question", mask_pan_in_text(question_ru))];
            build_surface_triplet(surface_id, components, "/proposal", data_contents)
        }
    }
}

/// Строит A2UI v0.8 поверхность для разговорного ответа ассистента (например, Coarena AI).
pub fn build_ai_reply_surface(
    surface_id: &str,
    reply_text: &str,
    request_id: Option<&str>,
    model: Option<&str>,
) -> Vec<A2UiMessage> {
    let mut components = vec![
        comp_card("root", "card_col", Some("info")),
        comp_text_literal("title", "Ассистент Tiyin", "h3"),
        comp_text_bound("reply_body", "/reply/text", "body"),
    ];
    let mut col_children = vec!["title".to_string(), "reply_body".to_string()];
    maybe_append_feedback_section(&mut components, &mut col_children, request_id, model);
    let col_refs: Vec<&str> = col_children.iter().map(String::as_str).collect();
    components.push(comp_column("card_col", col_refs));

    let data_contents = vec![A2UiDataEntry::string("text", mask_pan_in_text(reply_text))];
    build_surface_triplet(surface_id, components, "/reply", data_contents)
}

/// Строит A2UI v0.8 поверхность для проактивной карточки ленты `ChatItem`.
pub fn build_chat_item_surface(surface_id: &str, item: &ChatItem) -> Vec<A2UiMessage> {
    let kind_label = item.trigger_kind.as_deref().unwrap_or("Событие");
    let supports_pay = matches!(
        kind_label,
        "BILL_DUE_SOON" | "NEW_BILL_DETECTED"
    );

    let mut components = vec![
        comp_card("root", "card_col", Some("default")),
        comp_text_bound("kind_lbl", "/chat_item/trigger_kind", "caption"),
        comp_text_bound("body_lbl", "/chat_item/body", "body"),
        comp_divider("actions_divider"),
        comp_text_literal("later_lbl", "Позже", "body"),
        comp_button(
            "snooze_btn",
            "later_lbl",
            false,
            "chat_snooze",
            vec![A2UiContextItem::literal_string("chat_item_id", &item.id)],
        ),
        comp_text_literal("dismiss_lbl", "Скрыть", "body"),
        comp_button(
            "dismiss_btn",
            "dismiss_lbl",
            false,
            "chat_dismiss",
            vec![A2UiContextItem::literal_string("chat_item_id", &item.id)],
        ),
        comp_text_literal("suppress_lbl", "Не предлагать", "caption"),
        comp_button(
            "suppress_btn",
            "suppress_lbl",
            false,
            "chat_suppress",
            vec![A2UiContextItem::literal_string("chat_item_id", &item.id)],
        ),
    ];

    let mut row_ids = Vec::new();
    if supports_pay {
        components.push(comp_text_literal("pay_lbl", "Оплатить", "body"));
        components.push(comp_button(
            "pay_btn",
            "pay_lbl",
            true,
            "chat_pay_now",
            vec![A2UiContextItem::literal_string("chat_item_id", &item.id)],
        ));
        row_ids.push("pay_btn");
    }
    row_ids.push("snooze_btn");
    row_ids.push("dismiss_btn");
    row_ids.push("suppress_btn");

    components.push(comp_row("actions_row", row_ids));
    components.push(comp_column(
        "card_col",
        vec!["kind_lbl", "body_lbl", "actions_divider", "actions_row"],
    ));

    let data_contents = vec![
        A2UiDataEntry::string("trigger_kind", kind_label),
        A2UiDataEntry::string("body", mask_pan_in_text(&item.body_text)),
    ];

    build_surface_triplet(surface_id, components, "/chat_item", data_contents)
}

/// Строит компактную A2UI v0.8 статус-карточку (после подтверждения/отмены операции).
pub fn build_status_surface(
    surface_id: &str,
    title: &str,
    message: &str,
    tone: &str,
) -> Vec<A2UiMessage> {
    let components = vec![
        comp_card("root", "card_col", Some(tone)),
        comp_text_bound("title_lbl", "/status/title", "h3"),
        comp_text_bound("msg_lbl", "/status/message", "body"),
        comp_column("card_col", vec!["title_lbl", "msg_lbl"]),
    ];
    let data_contents = vec![
        A2UiDataEntry::string("title", mask_pan_in_text(title)),
        A2UiDataEntry::string("message", mask_pan_in_text(message)),
    ];
    build_surface_triplet(surface_id, components, "/status", data_contents)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::{CardNetwork, ContactCandidate, PendingTransaction};

    fn sample_pending(requires_biometric: bool) -> PendingTransaction {
        PendingTransaction {
            id: "ptx_123".to_string(),
            source_origin: "VOICE".to_string(),
            source_card_id: "card_1".to_string(),
            recipient_contact_id: Some("c_1".to_string()),
            recipient_display: "Папа (8600 **** **** 0000)".to_string(),
            recipient_token: "tok_dad".to_string(),
            amount_tiyin: 5_000_000,
            currency: "UZS".to_string(),
            requires_biometric,
            payload_hash: "deadbeef".to_string(),
            status: "AWAITING_CONFIRMATION".to_string(),
            created_at: 1_730_000_000,
            expires_at: 1_730_000_300,
        }
    }

    #[test]
    fn payment_proposal_emits_canonical_a2ui_v08_stream_and_requires_confirm_action() {
        let proposal = CommandProposal::PaymentProposed {
            pending_tx: sample_pending(false),
            summary_ru: "Подготовлен перевод 50 000 сум для «Папа»".to_string(),
            tier: ParseTier::Tier0,
        };
        let msgs = build_command_proposal_surface(
            "assistant_proposal",
            &proposal,
            Some("req_42"),
            Some("gemini-3-8-flash"),
        );

        assert_eq!(msgs.len(), 3);
        let json_str = serde_json::to_string(&msgs).expect("serialize A2UI messages");
        let parsed: Value = serde_json::from_str(&json_str).expect("parse serialized JSON");
        let arr = parsed.as_array().expect("JSON array");

        // 1. surfaceUpdate first
        assert!(arr[0].get("surfaceUpdate").is_some());
        assert_eq!(
            arr[0]["surfaceUpdate"]["surfaceId"],
            json!("assistant_proposal")
        );
        let comps = arr[0]["surfaceUpdate"]["components"]
            .as_array()
            .expect("components array");

        // Verify explicitList + bound path + explicit confirm_payment button
        let card_col = comps
            .iter()
            .find(|c| c["id"] == "card_col")
            .expect("card_col exists");
        assert!(card_col["component"]["Column"]["children"]["explicitList"].is_array());

        let amount_line = comps
            .iter()
            .find(|c| c["id"] == "amount_line")
            .expect("amount_line exists");
        assert_eq!(
            amount_line["component"]["Text"]["text"]["path"],
            json!("/proposal/amount_display")
        );

        let confirm_btn = comps
            .iter()
            .find(|c| c["id"] == "confirm_btn")
            .expect("confirm_btn exists");
        assert_eq!(
            confirm_btn["component"]["Button"]["action"]["name"],
            json!("confirm_payment")
        );
        assert!(comps.iter().any(|c| c["id"] == "voice_confirm_btn"));
        assert!(comps.iter().any(|c| c["id"] == "feedback_up_btn"));

        // 2. dataModelUpdate second
        assert!(arr[1].get("dataModelUpdate").is_some());
        assert_eq!(arr[1]["dataModelUpdate"]["path"], json!("/proposal"));

        // 3. beginRendering third
        assert!(arr[2].get("beginRendering").is_some());
        assert_eq!(arr[2]["beginRendering"]["root"], json!("root"));
        assert_eq!(
            arr[2]["beginRendering"]["surfaceId"],
            json!("assistant_proposal")
        );
    }

    #[test]
    fn biometric_gated_payment_omits_voice_confirm_button() {
        let proposal = CommandProposal::PaymentProposed {
            pending_tx: sample_pending(true),
            summary_ru: "Перевод".to_string(),
            tier: ParseTier::Tier1 {
                model_id: "qwen3-1.7b".to_string(),
                latency_ms: 420,
            },
        };
        let msgs = build_command_proposal_surface("assistant_proposal", &proposal, None, None);
        let json_val = serde_json::to_value(&msgs).unwrap();
        let comps = json_val[0]["surfaceUpdate"]["components"]
            .as_array()
            .unwrap();
        assert!(!comps.iter().any(|c| c["id"] == "voice_confirm_btn"));
        assert!(comps.iter().any(|c| c["id"] == "confirm_btn"));
        assert!(!comps.iter().any(|c| c["id"] == "feedback_up_btn"));
    }

    #[test]
    fn disambiguation_and_user_action_roundtrip() {
        let proposal = CommandProposal::Disambiguation {
            alias: "алишер".to_string(),
            candidates: vec![
                ContactCandidate {
                    contact_id: "c1".to_string(),
                    display_name: "Алишер А.".to_string(),
                    card_pan_masked: "8600 **** **** 1111".to_string(),
                    network: CardNetwork::Uzcard,
                },
                ContactCandidate {
                    contact_id: "c2".to_string(),
                    display_name: "Алишер Б.".to_string(),
                    card_pan_masked: "9860 **** **** 2222".to_string(),
                    network: CardNetwork::Humo,
                },
            ],
            amount_tiyin: 10_000_000,
            tier: ParseTier::Tier0,
        };
        let msgs = build_command_proposal_surface("s1", &proposal, None, None);
        let v = serde_json::to_value(&msgs).unwrap();
        let comps = v[0]["surfaceUpdate"]["components"].as_array().unwrap();
        let select_btns: Vec<_> = comps
            .iter()
            .filter(|c| c["component"]["Button"]["action"]["name"] == "select_contact")
            .collect();
        assert_eq!(select_btns.len(), 2);

        let raw_client_event = r#"{
            "userAction": {
                "name": "confirm_payment",
                "surfaceId": "assistant_proposal",
                "sourceComponentId": "confirm_btn",
                "timestamp": "2026-11-22T14:00:00Z",
                "context": {
                    "pending_tx_id": "ptx_123",
                    "payload_hash": "deadbeef"
                }
            }
        }"#;
        let evt: A2UiClientEvent =
            serde_json::from_str(raw_client_event).expect("deserialize A2UiClientEvent");
        assert_eq!(evt.user_action.name, "confirm_payment");
        assert_eq!(evt.user_action.surface_id, "assistant_proposal");
        assert_eq!(
            evt.user_action.context.get("pending_tx_id").and_then(Value::as_str),
            Some("ptx_123")
        );
    }

    #[test]
    fn chat_item_and_status_surfaces_render_properly() {
        let item = ChatItem {
            id: "chat_1".to_string(),
            role: "ASSISTANT_SUGGESTION".to_string(),
            trigger_kind: Some("BILL_DUE_SOON".to_string()),
            trigger_ref_id: Some("bill_1".to_string()),
            trigger_scope: None,
            body_text: "Напоминание: Свет".to_string(),
            status: "ACTIVE".to_string(),
            remind_at: None,
            pending_tx_id: None,
            created_at: 1_730_000_000,
        };
        let chat_msgs = build_chat_item_surface("chat_1", &item);
        assert_eq!(chat_msgs.len(), 3);
        let v = serde_json::to_value(&chat_msgs).unwrap();
        let comps = v[0]["surfaceUpdate"]["components"].as_array().unwrap();
        assert!(comps.iter().any(|c| c["id"] == "pay_btn"));

        let status_msgs = build_status_surface("s_ok", "Готово", "Платёж выполнен", "success");
        assert_eq!(status_msgs.len(), 3);
    }

    #[test]
    fn all_proposal_variants_and_pan_masking_in_a2ui_surfaces() {
        let sched = CommandProposal::BillScheduleProposed {
            title: "Интернет".to_string(),
            category: "TELECOM".to_string(),
            recipient_display: "Uztelecom".to_string(),
            recipient_token: "tok_uztel".to_string(),
            amount_tiyin: 12_000_000,
            due_day_of_month: 15,
            summary_ru: "Регулярный платёж".to_string(),
            tier: ParseTier::Tier0,
        };
        let sched_msgs = build_command_proposal_surface("s_sched", &sched, None, None);
        assert_eq!(sched_msgs.len(), 3);
        let sched_v = serde_json::to_value(&sched_msgs).unwrap();
        assert!(sched_v[0]["surfaceUpdate"]["components"]
            .as_array()
            .unwrap()
            .iter()
            .any(|c| c["component"]["Button"]["action"]["name"] == "confirm_bill_schedule"));

        let spend = CommandProposal::SpendSummary {
            category: "TAXI".to_string(),
            total_amount_tiyin: 3_500_000,
            summary_ru: "Такси за месяц".to_string(),
            tier: ParseTier::Tier0,
        };
        let spend_msgs = build_command_proposal_surface("s_spend", &spend, None, None);
        assert_eq!(spend_msgs.len(), 3);

        let clarify = CommandProposal::NeedsClarification {
            question_ru: "Уточните сумму".to_string(),
        };
        let clarify_msgs = build_command_proposal_surface("s_clarify", &clarify, None, None);
        assert_eq!(clarify_msgs.len(), 3);

        // AI reply and status surfaces mask any accidental 16-digit PANs (I-11 defense-in-depth)
        let ai_msgs = build_ai_reply_surface(
            "s_ai",
            "Карта 8600 4912 3456 7890 проверена",
            Some("req_9"),
            Some("gemini"),
        );
        let ai_json = serde_json::to_string(&ai_msgs).unwrap();
        assert!(!ai_json.contains("4912 3456"));
        assert!(ai_json.contains("8600 **** **** 7890"));

        // SPEND_ANOMALY chat item must NOT emit pay_btn
        let anomaly_item = ChatItem {
            id: "chat_anom".to_string(),
            role: "ASSISTANT_SUGGESTION".to_string(),
            trigger_kind: Some("SPEND_ANOMALY".to_string()),
            trigger_ref_id: Some("TAXI:2026-11".to_string()),
            trigger_scope: Some("TAXI".to_string()),
            body_text: "Рост трат на такси".to_string(),
            status: "ACTIVE".to_string(),
            remind_at: None,
            pending_tx_id: None,
            created_at: 1_730_000_000,
        };
        let anom_msgs = build_chat_item_surface("chat_anom", &anomaly_item);
        let anom_v = serde_json::to_value(&anom_msgs).unwrap();
        assert!(!anom_v[0]["surfaceUpdate"]["components"]
            .as_array()
            .unwrap()
            .iter()
            .any(|c| c["id"] == "pay_btn"));
    }
}
