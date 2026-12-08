package uz.tingeai.argon.ui.a2ui

import uniffi.argon_core.ChatItem
import uniffi.argon_core.CommandProposal
import uniffi.argon_core.ParseTier
import uz.tingeai.argon.util.Money

/**
 * Детерминированный маппер доменных результатов `ArgonCore` (`CommandProposal` и `ChatItem`)
 * в декларативный поток сообщений A2UI v0.8 (`surfaceUpdate` -> `dataModelUpdate` -> `beginRendering`).
 * Поддерживает те же имена действий и data paths, что и Rust-модуль `argon_core::a2ui`.
 */
object A2UiProposalMapper {
    const val CATALOG_ID: String = "https://a2ui.org/specification/v0_8/standard_catalog_definition.json"

    private fun formatTierLabel(tier: ParseTier): String = when (tier) {
        is ParseTier.Tier0 -> "Tier 0 (правила)"
        is ParseTier.Tier1 -> "${tier.modelId} · ${tier.latencyMs} мс"
    }

    fun fromCommandProposal(
        surfaceId: String,
        proposal: CommandProposal,
        sourceCardId: String? = null,
        rawCommandRu: String = ""
    ): List<A2UiMessage> {
        return when (proposal) {
            is CommandProposal.PaymentProposed -> {
                val tx = proposal.pendingTx
                val amountDisplay = Money.formatTiyinToUzs(tx.amountTiyin)
                val tierLabel = formatTierLabel(proposal.tier)

                val components = mutableListOf(
                    A2UiComponentNode(
                        "root",
                        A2UiComponentKind.Card(child = "card_col", tone = "success")
                    ),
                    A2UiComponentNode(
                        "title",
                        A2UiComponentKind.Text(A2UiBoundValue.LiteralString("Требуется подтверждение"), "h3")
                    ),
                    A2UiComponentNode(
                        "summary",
                        A2UiComponentKind.Text(A2UiBoundValue.Path("/proposal/summary"), "body")
                    ),
                    A2UiComponentNode(
                        "amount_line",
                        A2UiComponentKind.Text(A2UiBoundValue.Path("/proposal/amount_display"), "h2")
                    ),
                    A2UiComponentNode(
                        "recipient_line",
                        A2UiComponentKind.Text(A2UiBoundValue.Path("/proposal/recipient"), "caption")
                    ),
                    A2UiComponentNode(
                        "tier_line",
                        A2UiComponentKind.Text(A2UiBoundValue.Path("/proposal/tier"), "caption")
                    ),
                    A2UiComponentNode("actions_divider", A2UiComponentKind.Divider),
                    A2UiComponentNode(
                        "confirm_btn_lbl",
                        A2UiComponentKind.Text(A2UiBoundValue.LiteralString("Оплатить $amountDisplay"), "body")
                    ),
                    A2UiComponentNode(
                        "confirm_btn",
                        A2UiComponentKind.Button(
                            child = "confirm_btn_lbl",
                            primary = true,
                            action = A2UiAction(
                                name = "confirm_payment",
                                context = listOf(
                                    A2UiContextBinding("pending_tx_id", A2UiBoundValue.LiteralString(tx.id)),
                                    A2UiContextBinding("payload_hash", A2UiBoundValue.LiteralString(tx.payloadHash)),
                                    A2UiContextBinding("requires_biometric", A2UiBoundValue.LiteralBoolean(tx.requiresBiometric))
                                )
                            )
                        )
                    ),
                    A2UiComponentNode(
                        "cancel_btn_lbl",
                        A2UiComponentKind.Text(A2UiBoundValue.LiteralString("Отмена"), "body")
                    ),
                    A2UiComponentNode(
                        "cancel_btn",
                        A2UiComponentKind.Button(
                            child = "cancel_btn_lbl",
                            primary = false,
                            action = A2UiAction(
                                name = "cancel_payment",
                                context = listOf(
                                    A2UiContextBinding("pending_tx_id", A2UiBoundValue.LiteralString(tx.id))
                                )
                            )
                        )
                    )
                )

                val actionRowIds = mutableListOf("confirm_btn")
                if (!tx.requiresBiometric) {
                    components.add(
                        A2UiComponentNode(
                            "voice_btn_lbl",
                            A2UiComponentKind.Text(A2UiBoundValue.LiteralString("🎤 Голосом"), "body")
                        )
                    )
                    components.add(
                        A2UiComponentNode(
                            "voice_confirm_btn",
                            A2UiComponentKind.Button(
                                child = "voice_btn_lbl",
                                primary = false,
                                action = A2UiAction(
                                    name = "voice_confirm_payment",
                                    context = listOf(
                                        A2UiContextBinding("pending_tx_id", A2UiBoundValue.LiteralString(tx.id)),
                                        A2UiContextBinding("payload_hash", A2UiBoundValue.LiteralString(tx.payloadHash))
                                    )
                                )
                            )
                        )
                    )
                    actionRowIds.add("voice_confirm_btn")
                }
                actionRowIds.add("cancel_btn")

                components.add(
                    A2UiComponentNode("actions_row", A2UiComponentKind.Row(actionRowIds))
                )
                components.add(
                    A2UiComponentNode(
                        "card_col",
                        A2UiComponentKind.Column(
                            listOf("title", "summary", "amount_line", "recipient_line", "tier_line", "actions_divider", "actions_row")
                        )
                    )
                )

                listOf(
                    A2UiMessage.SurfaceUpdate(surfaceId, components),
                    A2UiMessage.DataModelUpdate(
                        surfaceId = surfaceId,
                        path = "/proposal",
                        contents = listOf(
                            A2UiDataEntry("summary", proposal.summaryRu),
                            A2UiDataEntry("amount_display", amountDisplay),
                            A2UiDataEntry("recipient", "Получатель: ${tx.recipientDisplay}"),
                            A2UiDataEntry("tier", "Источник: $tierLabel"),
                            A2UiDataEntry("pending_tx_id", tx.id),
                            A2UiDataEntry("payload_hash", tx.payloadHash),
                            A2UiDataEntry("requires_biometric", tx.requiresBiometric)
                        )
                    ),
                    A2UiMessage.BeginRendering(surfaceId, root = "root", catalogId = CATALOG_ID)
                )
            }

            is CommandProposal.BillScheduleProposed -> {
                val amountDisplay = Money.formatTiyinToUzs(proposal.amountTiyin)
                val tierLabel = formatTierLabel(proposal.tier)

                val components = listOf(
                    A2UiComponentNode("root", A2UiComponentKind.Card(child = "card_col", tone = "info")),
                    A2UiComponentNode("title", A2UiComponentKind.Text(A2UiBoundValue.LiteralString("Предложение автоплатежа"), "h3")),
                    A2UiComponentNode("summary", A2UiComponentKind.Text(A2UiBoundValue.Path("/proposal/summary"), "body")),
                    A2UiComponentNode("bill_title_line", A2UiComponentKind.Text(A2UiBoundValue.Path("/proposal/title"), "body")),
                    A2UiComponentNode("bill_amount_line", A2UiComponentKind.Text(A2UiBoundValue.Path("/proposal/amount_display"), "h2")),
                    A2UiComponentNode("bill_due_line", A2UiComponentKind.Text(A2UiBoundValue.Path("/proposal/due_day"), "caption")),
                    A2UiComponentNode("tier_line", A2UiComponentKind.Text(A2UiBoundValue.Path("/proposal/tier"), "caption")),
                    A2UiComponentNode("actions_divider", A2UiComponentKind.Divider),
                    A2UiComponentNode("confirm_bill_lbl", A2UiComponentKind.Text(A2UiBoundValue.LiteralString("Подтвердить автоплатёж"), "body")),
                    A2UiComponentNode(
                        "confirm_bill_btn",
                        A2UiComponentKind.Button(
                            child = "confirm_bill_lbl",
                            primary = true,
                            action = A2UiAction(
                                name = "confirm_bill_schedule",
                                context = listOf(
                                    A2UiContextBinding("title", A2UiBoundValue.LiteralString(proposal.title)),
                                    A2UiContextBinding("category", A2UiBoundValue.LiteralString(proposal.category)),
                                    A2UiContextBinding("recipient_display", A2UiBoundValue.LiteralString(proposal.recipientDisplay)),
                                    A2UiContextBinding("recipient_token", A2UiBoundValue.LiteralString(proposal.recipientToken)),
                                    A2UiContextBinding("amount_tiyin", A2UiBoundValue.LiteralNumber(proposal.amountTiyin)),
                                    A2UiContextBinding("due_day_of_month", A2UiBoundValue.LiteralNumber(proposal.dueDayOfMonth))
                                )
                            )
                        )
                    ),
                    A2UiComponentNode("cancel_lbl", A2UiComponentKind.Text(A2UiBoundValue.LiteralString("Отмена"), "body")),
                    A2UiComponentNode(
                        "cancel_btn",
                        A2UiComponentKind.Button(
                            child = "cancel_lbl",
                            primary = false,
                            action = A2UiAction("cancel_proposal")
                        )
                    ),
                    A2UiComponentNode("actions_row", A2UiComponentKind.Row(listOf("confirm_bill_btn", "cancel_btn"))),
                    A2UiComponentNode(
                        "card_col",
                        A2UiComponentKind.Column(
                            listOf("title", "summary", "bill_title_line", "bill_amount_line", "bill_due_line", "tier_line", "actions_divider", "actions_row")
                        )
                    )
                )

                listOf(
                    A2UiMessage.SurfaceUpdate(surfaceId, components),
                    A2UiMessage.DataModelUpdate(
                        surfaceId = surfaceId,
                        path = "/proposal",
                        contents = listOf(
                            A2UiDataEntry("summary", proposal.summaryRu),
                            A2UiDataEntry("title", "Счёт: ${proposal.title} (${proposal.category})"),
                            A2UiDataEntry("amount_display", amountDisplay),
                            A2UiDataEntry("due_day", "День оплаты: ${proposal.dueDayOfMonth}-го числа"),
                            A2UiDataEntry("tier", "Источник: $tierLabel")
                        )
                    ),
                    A2UiMessage.BeginRendering(surfaceId, root = "root", catalogId = CATALOG_ID)
                )
            }

            is CommandProposal.Disambiguation -> {
                val amountDisplay = Money.formatTiyinToUzs(proposal.amountTiyin)
                val tierLabel = formatTierLabel(proposal.tier)
                val components = mutableListOf(
                    A2UiComponentNode("root", A2UiComponentKind.Card(child = "card_col", tone = "accent")),
                    A2UiComponentNode("title", A2UiComponentKind.Text(A2UiBoundValue.Path("/proposal/heading"), "h3")),
                    A2UiComponentNode("amount_line", A2UiComponentKind.Text(A2UiBoundValue.Path("/proposal/amount_display"), "body")),
                    A2UiComponentNode("tier_line", A2UiComponentKind.Text(A2UiBoundValue.Path("/proposal/tier"), "caption")),
                    A2UiComponentNode("candidates_divider", A2UiComponentKind.Divider)
                )
                val colChildren = mutableListOf("title", "amount_line", "tier_line", "candidates_divider")

                proposal.candidates.forEachIndexed { idx, cand ->
                    val lblId = "cand_lbl_$idx"
                    val btnId = "cand_btn_$idx"
                    components.add(
                        A2UiComponentNode(
                            lblId,
                            A2UiComponentKind.Text(
                                A2UiBoundValue.LiteralString("${cand.displayName} (${cand.cardPanMasked})"),
                                "body"
                            )
                        )
                    )
                    val ctx = mutableListOf(
                        A2UiContextBinding("contact_id", A2UiBoundValue.LiteralString(cand.contactId)),
                        A2UiContextBinding("display_name", A2UiBoundValue.LiteralString(cand.displayName)),
                        A2UiContextBinding("amount_tiyin", A2UiBoundValue.LiteralNumber(proposal.amountTiyin))
                    )
                    if (!sourceCardId.isNullOrEmpty()) {
                        ctx.add(A2UiContextBinding("source_card_id", A2UiBoundValue.LiteralString(sourceCardId)))
                    }
                    if (rawCommandRu.isNotEmpty()) {
                        ctx.add(A2UiContextBinding("raw_command_ru", A2UiBoundValue.LiteralString(rawCommandRu)))
                    }
                    components.add(
                        A2UiComponentNode(
                            btnId,
                            A2UiComponentKind.Button(
                                child = lblId,
                                primary = idx == 0,
                                action = A2UiAction("select_contact", ctx)
                            )
                        )
                    )
                    colChildren.add(btnId)
                }

                components.add(A2UiComponentNode("cancel_lbl", A2UiComponentKind.Text(A2UiBoundValue.LiteralString("Отмена"), "body")))
                components.add(
                    A2UiComponentNode(
                        "cancel_btn",
                        A2UiComponentKind.Button("cancel_lbl", primary = false, action = A2UiAction("cancel_proposal"))
                    )
                )
                colChildren.add("cancel_btn")
                components.add(A2UiComponentNode("card_col", A2UiComponentKind.Column(colChildren)))

                listOf(
                    A2UiMessage.SurfaceUpdate(surfaceId, components),
                    A2UiMessage.DataModelUpdate(
                        surfaceId = surfaceId,
                        path = "/proposal",
                        contents = listOf(
                            A2UiDataEntry("heading", "Уточните получателя («${proposal.alias}»):"),
                            A2UiDataEntry("amount_display", "Сумма перевода: $amountDisplay"),
                            A2UiDataEntry("tier", "Источник: $tierLabel")
                        )
                    ),
                    A2UiMessage.BeginRendering(surfaceId, root = "root", catalogId = CATALOG_ID)
                )
            }

            is CommandProposal.SpendSummary -> {
                val formatted = Money.formatTiyinToUzs(proposal.totalAmountTiyin)
                val tierLabel = formatTierLabel(proposal.tier)
                val components = listOf(
                    A2UiComponentNode("root", A2UiComponentKind.Card(child = "card_col", tone = "accent")),
                    A2UiComponentNode("title", A2UiComponentKind.Text(A2UiBoundValue.LiteralString("Сводка расходов (UTC+5)"), "h3")),
                    A2UiComponentNode("amount_line", A2UiComponentKind.Text(A2UiBoundValue.Path("/proposal/amount_display"), "h2")),
                    A2UiComponentNode("summary", A2UiComponentKind.Text(A2UiBoundValue.Path("/proposal/summary"), "body")),
                    A2UiComponentNode("category_line", A2UiComponentKind.Text(A2UiBoundValue.Path("/proposal/category"), "caption")),
                    A2UiComponentNode("tier_line", A2UiComponentKind.Text(A2UiBoundValue.Path("/proposal/tier"), "caption")),
                    A2UiComponentNode(
                        "card_col",
                        A2UiComponentKind.Column(listOf("title", "amount_line", "summary", "category_line", "tier_line"))
                    )
                )
                listOf(
                    A2UiMessage.SurfaceUpdate(surfaceId, components),
                    A2UiMessage.DataModelUpdate(
                        surfaceId = surfaceId,
                        path = "/proposal",
                        contents = listOf(
                            A2UiDataEntry("amount_display", formatted),
                            A2UiDataEntry("summary", proposal.summaryRu),
                            A2UiDataEntry("category", "Категория: ${proposal.category}"),
                            A2UiDataEntry("tier", "Источник: $tierLabel")
                        )
                    ),
                    A2UiMessage.BeginRendering(surfaceId, root = "root", catalogId = CATALOG_ID)
                )
            }

            is CommandProposal.NeedsClarification -> {
                val components = listOf(
                    A2UiComponentNode("root", A2UiComponentKind.Card(child = "card_col", tone = "warning")),
                    A2UiComponentNode("title", A2UiComponentKind.Text(A2UiBoundValue.LiteralString("Уточните детали"), "h3")),
                    A2UiComponentNode("question", A2UiComponentKind.Text(A2UiBoundValue.Path("/proposal/question"), "body")),
                    A2UiComponentNode("card_col", A2UiComponentKind.Column(listOf("title", "question")))
                )
                listOf(
                    A2UiMessage.SurfaceUpdate(surfaceId, components),
                    A2UiMessage.DataModelUpdate(
                        surfaceId = surfaceId,
                        path = "/proposal",
                        contents = listOf(A2UiDataEntry("question", proposal.questionRu))
                    ),
                    A2UiMessage.BeginRendering(surfaceId, root = "root", catalogId = CATALOG_ID)
                )
            }
        }
    }

    fun fromChatItem(surfaceId: String, item: ChatItem): List<A2UiMessage> {
        val kindLabel = item.triggerKind ?: "Событие"
        val supportsPay = kindLabel == "BILL_DUE_SOON" || kindLabel == "NEW_BILL_DETECTED"

        val components = mutableListOf(
            A2UiComponentNode("root", A2UiComponentKind.Card(child = "card_col", tone = "default")),
            A2UiComponentNode("kind_lbl", A2UiComponentKind.Text(A2UiBoundValue.Path("/chat_item/trigger_kind"), "caption")),
            A2UiComponentNode("body_lbl", A2UiComponentKind.Text(A2UiBoundValue.Path("/chat_item/body"), "body")),
            A2UiComponentNode("actions_divider", A2UiComponentKind.Divider),
            A2UiComponentNode("later_lbl", A2UiComponentKind.Text(A2UiBoundValue.LiteralString("Позже"), "caption")),
            A2UiComponentNode(
                "snooze_btn",
                A2UiComponentKind.Button(
                    child = "later_lbl",
                    primary = false,
                    action = A2UiAction(
                        "chat_snooze",
                        listOf(A2UiContextBinding("chat_item_id", A2UiBoundValue.LiteralString(item.id)))
                    )
                )
            ),
            A2UiComponentNode("dismiss_lbl", A2UiComponentKind.Text(A2UiBoundValue.LiteralString("Скрыть"), "caption")),
            A2UiComponentNode(
                "dismiss_btn",
                A2UiComponentKind.Button(
                    child = "dismiss_lbl",
                    primary = false,
                    action = A2UiAction(
                        "chat_dismiss",
                        listOf(A2UiContextBinding("chat_item_id", A2UiBoundValue.LiteralString(item.id)))
                    )
                )
            ),
            A2UiComponentNode("suppress_lbl", A2UiComponentKind.Text(A2UiBoundValue.LiteralString("Не предлагать"), "caption")),
            A2UiComponentNode(
                "suppress_btn",
                A2UiComponentKind.Button(
                    child = "suppress_lbl",
                    primary = false,
                    action = A2UiAction(
                        "chat_suppress",
                        listOf(A2UiContextBinding("chat_item_id", A2UiBoundValue.LiteralString(item.id)))
                    )
                )
            )
        )

        val rowIds = mutableListOf<String>()
        if (supportsPay) {
            components.add(A2UiComponentNode("pay_lbl", A2UiComponentKind.Text(A2UiBoundValue.LiteralString("Оплатить"), "caption")))
            components.add(
                A2UiComponentNode(
                    "pay_btn",
                    A2UiComponentKind.Button(
                        child = "pay_lbl",
                        primary = true,
                        action = A2UiAction(
                            "chat_pay_now",
                            listOf(A2UiContextBinding("chat_item_id", A2UiBoundValue.LiteralString(item.id)))
                        )
                    )
                )
            )
            rowIds.add("pay_btn")
        }
        rowIds.add("snooze_btn")
        rowIds.add("dismiss_btn")
        rowIds.add("suppress_btn")

        components.add(A2UiComponentNode("actions_row", A2UiComponentKind.Row(rowIds)))
        components.add(
            A2UiComponentNode(
                "card_col",
                A2UiComponentKind.Column(listOf("kind_lbl", "body_lbl", "actions_divider", "actions_row"))
            )
        )

        return listOf(
            A2UiMessage.SurfaceUpdate(surfaceId, components),
            A2UiMessage.DataModelUpdate(
                surfaceId = surfaceId,
                path = "/chat_item",
                contents = listOf(
                    A2UiDataEntry("trigger_kind", kindLabel),
                    A2UiDataEntry("body", item.bodyText)
                )
            ),
            A2UiMessage.BeginRendering(surfaceId, root = "root", catalogId = CATALOG_ID)
        )
    }
}
