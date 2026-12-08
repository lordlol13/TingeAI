package uz.tingeai.argon.ui.screens

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.zIndex
import androidx.fragment.app.FragmentActivity
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import uniffi.argon_core.ArgonCore
import uniffi.argon_core.Card
import uniffi.argon_core.ChatActionOutcome
import uniffi.argon_core.ChatCardAction
import uniffi.argon_core.ChatItem
import uniffi.argon_core.HandoffInstruction
import uniffi.argon_core.IngestOutcome
import uniffi.argon_core.TransactionRecord
import uz.tingeai.argon.R
import uz.tingeai.argon.ui.components.CardStackCarousel
import uz.tingeai.argon.ui.components.FigmaAssetAvatar
import uz.tingeai.argon.ui.components.FigmaRecentTxRow
import uz.tingeai.argon.ui.components.formatTashkentDateTimeShort
import uz.tingeai.argon.ui.components.launchBiometricConfirmAndExecute
import uz.tingeai.argon.ui.components.parseUzsToTiyinChecked
import uz.tingeai.argon.ui.theme.CardThemeKind
import uz.tingeai.argon.util.Money

@Composable
internal fun WalletScreen(
    core: ArgonCore,
    cards: List<Card>,
    activeCardIndex: Int,
    totalBalanceTiyin: Long,
    monthlySpendTiyin: Long,
    transactions: List<TransactionRecord>,
    chatFeed: List<ChatItem>,
    showCardSpecificBalance: Boolean,
    hasOwnerVoiceProfile: Boolean,
    isDemoModeNoPin: Boolean = false,
    onRevealCardBalance: () -> Unit,
    onSelectCardIndex: (Int) -> Unit,
    onOpenPay: () -> Unit,
    onOpenTransactions: () -> Unit,
    onOpenAssistant: () -> Unit,
    onOpenAssistantWithText: (String, String) -> Unit,
    onOpenSettings: () -> Unit,
    onSmartHandoff: ((HandoffInstruction) -> Unit)? = null,
    onStateUpdated: () -> Unit,
    onBannerMessage: (String) -> Unit,
    onError: (String) -> Unit
) {
    val activeCard: Card? = cards.getOrNull(activeCardIndex)
    val activeTheme = CardThemeKind.fromIssuerName(activeCard?.issuerName)
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    val activity = context as? FragmentActivity

    var showDepositDialog by remember { mutableStateOf(false) }
    var depositSender by remember { mutableStateOf("Пополнение карты") }
    var depositAmountUzs by remember { mutableStateOf("250000") }

    var showQuickParseDialog by remember { mutableStateOf(false) }
    var quickParseText by remember {
        mutableStateOf("Оплата: 45 000 сум, карта *${activeCard?.cardLast4 ?: "4911"}, Корзинка")
    }

    val animatedPanelStart by animateColorAsState(
        targetValue = activeTheme.balanceGradientStart,
        animationSpec = tween(durationMillis = 550),
        label = "panelStart"
    )
    val animatedPanelEnd by animateColorAsState(
        targetValue = activeTheme.balanceGradientEnd,
        animationSpec = tween(durationMillis = 550),
        label = "panelEnd"
    )

    Box(modifier = Modifier.fillMaxSize()) {
        // 1. Top colored container
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .height(485.dp)
                .clip(RoundedCornerShape(bottomStart = 53.dp, bottomEnd = 53.dp))
                .background(
                    brush = Brush.horizontalGradient(
                        colors = listOf(animatedPanelStart, animatedPanelEnd)
                    )
                )
        ) {
            // Top Row: Profile Avatar -> Settings/Privacy & Voice Guard | Right: Transactions Search
            val openSettingsCd = stringResource(R.string.cd_open_settings)
            val searchTxCd = stringResource(R.string.cd_search_transactions)
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(top = 46.dp, start = 18.dp, end = 18.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Row(
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    modifier = Modifier
                        .clip(RoundedCornerShape(30.dp))
                        .semantics {
                            contentDescription = openSettingsCd
                            role = Role.Button
                        }
                        .clickable { onOpenSettings() }
                        .padding(end = 10.dp)
                ) {
                    Box {
                        FigmaAssetAvatar(
                            assetPath = "figma/profile_portrait.png",
                            size = 51.dp,
                            fallbackEmoji = "👤"
                        )
                        Box(
                            modifier = Modifier
                                .align(Alignment.BottomEnd)
                                .size(14.dp)
                                .clip(CircleShape)
                                .background(if (hasOwnerVoiceProfile) Color(0xFF22C55E) else Color(0xFF6536A5)),
                            contentAlignment = Alignment.Center
                        ) {
                            Text("⚙", fontSize = 8.sp, color = Color.White)
                        }
                    }
                    Column {
                        Row(
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Text(
                                text = stringResource(R.string.wallet_settings_title),
                                color = Color.White,
                                fontSize = 12.sp,
                                fontWeight = FontWeight.SemiBold
                            )
                            if (isDemoModeNoPin) {
                                Text(
                                    text = stringResource(R.string.demo_mode_badge),
                                    color = Color(0xFFFFF7ED),
                                    fontSize = 9.sp,
                                    fontWeight = FontWeight.Bold,
                                    modifier = Modifier
                                        .clip(RoundedCornerShape(6.dp))
                                        .background(Color(0xFFD97706).copy(alpha = 0.85f))
                                        .padding(horizontal = 5.dp, vertical = 1.dp)
                                )
                            }
                        }
                        Text(
                            text = if (hasOwnerVoiceProfile) {
                                stringResource(R.string.wallet_voice_owner_ready)
                            } else {
                                stringResource(R.string.wallet_settings_subtitle)
                            },
                            color = Color.White.copy(alpha = 0.78f),
                            fontSize = 11.sp
                        )
                    }
                }

                Box(
                    modifier = Modifier
                        .size(52.dp)
                        .clip(CircleShape)
                        .background(Color.White.copy(alpha = 0.08f))
                        .semantics {
                            contentDescription = searchTxCd
                            role = Role.Button
                        }
                        .clickable { onOpenTransactions() },
                    contentAlignment = Alignment.Center
                ) {
                    Text("🔍", fontSize = 20.sp, color = Color.White)
                }
            }

            // Balance hero block
            val totalBalanceLabel = stringResource(R.string.wallet_total_balance_demo)
            val depositCd = stringResource(R.string.cd_deposit)
            val quickParseCd = stringResource(R.string.cd_quick_parse)
            val payTransferCd = stringResource(R.string.cd_pay_transfer)
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(top = 102.dp),
                horizontalAlignment = Alignment.CenterHorizontally
            ) {
                AnimatedContent(
                    targetState = showCardSpecificBalance && activeCard != null,
                    label = "balanceTitle"
                ) { isCardRevealed ->
                    Text(
                        text = if (isCardRevealed && activeCard != null) {
                            "${activeTheme.title} •• ${activeCard.cardLast4}"
                        } else {
                            totalBalanceLabel
                        },
                        color = Color.White,
                        fontSize = 20.sp,
                        fontWeight = FontWeight.Normal
                    )
                }

                Spacer(modifier = Modifier.height(2.dp))

                AnimatedContent(
                    targetState = showCardSpecificBalance && activeCard != null,
                    label = "balanceAmount"
                ) { isCardRevealed ->
                    val amountStr = if (isCardRevealed && activeCard != null) {
                        Money.formatTiyinToUzs(activeCard.balanceTiyin)
                    } else {
                        Money.formatTiyinToUzs(totalBalanceTiyin)
                    }
                    Text(
                        text = amountStr,
                        color = Color.White,
                        fontSize = 40.sp,
                        fontWeight = FontWeight.Medium,
                        letterSpacing = (-0.9).sp,
                        textAlign = TextAlign.Center,
                        modifier = Modifier
                            .semantics { role = Role.Button }
                            .clickable { onRevealCardBalance() }
                    )
                }

                Spacer(modifier = Modifier.height(8.dp))

                // Real Monthly Spend Pill (no hardcoded fake percentages!)
                val monthlySpendLabel = stringResource(
                    R.string.wallet_monthly_spend,
                    Money.formatTiyinToUzs(monthlySpendTiyin)
                )
                Box(
                    modifier = Modifier
                        .clip(RoundedCornerShape(20.dp))
                        .background(Color.White.copy(alpha = 0.12f))
                        .semantics {
                            contentDescription = monthlySpendLabel
                            role = Role.Button
                        }
                        .clickable { onOpenTransactions() }
                        .padding(horizontal = 16.dp, vertical = 6.dp),
                    contentAlignment = Alignment.Center
                ) {
                    Text(
                        text = monthlySpendLabel,
                        color = Color.White,
                        fontSize = 13.sp,
                        fontWeight = FontWeight.Normal
                    )
                }

                Spacer(modifier = Modifier.height(14.dp))

                // Wired Quick Actions: Deposit, Quick Parse, Pay
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.Center,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Box(
                        modifier = Modifier
                            .size(44.dp)
                            .clip(CircleShape)
                            .background(Color.White.copy(alpha = 0.85f))
                            .semantics {
                                contentDescription = depositCd
                                role = Role.Button
                            }
                            .clickable(enabled = activeCard != null) { showDepositDialog = true },
                        contentAlignment = Alignment.Center
                    ) {
                        Text("↗", fontSize = 18.sp, color = Color(0xFF222A2A), fontWeight = FontWeight.Bold)
                    }

                    Spacer(modifier = Modifier.width(16.dp))

                    Box(
                        modifier = Modifier
                            .size(44.dp)
                            .clip(CircleShape)
                            .background(Color.White.copy(alpha = 0.85f))
                            .semantics {
                                contentDescription = quickParseCd
                                role = Role.Button
                            }
                            .clickable { showQuickParseDialog = true },
                        contentAlignment = Alignment.Center
                    ) {
                        Text("⛶", fontSize = 18.sp, color = Color(0xFF222A2A), fontWeight = FontWeight.Bold)
                    }

                    Spacer(modifier = Modifier.width(16.dp))

                    Box(
                        modifier = Modifier
                            .size(44.dp)
                            .clip(CircleShape)
                            .background(Color.White.copy(alpha = 0.85f))
                            .semantics {
                                contentDescription = payTransferCd
                                role = Role.Button
                            }
                            .clickable { onOpenPay() },
                        contentAlignment = Alignment.Center
                    ) {
                        Text("↘", fontSize = 18.sp, color = Color(0xFF222A2A), fontWeight = FontWeight.Bold)
                    }
                }
            }
        }

        // 2. Interactive 3D Card Stack
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .zIndex(25f)
                .offset { IntOffset(x = 0, y = 268.dp.roundToPx()) }
                .height(270.dp),
            contentAlignment = Alignment.TopCenter
        ) {
            CardStackCarousel(
                cards = cards,
                activeIndex = activeCardIndex,
                onSelectIndex = onSelectCardIndex
            )
        }

        // 3. Bottom white shelf: Proactive Assistant Alert + Recent Transactions
        Column(
            modifier = Modifier
                .fillMaxSize()
                .zIndex(2f)
                .padding(top = 490.dp, start = 18.dp, end = 18.dp, bottom = 96.dp)
        ) {
            val topAlert = chatFeed.firstOrNull()
            if (topAlert != null) {
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(bottom = 8.dp)
                        .clip(RoundedCornerShape(14.dp))
                        .background(Color(0xFFF3EFFA))
                        .padding(horizontal = 12.dp, vertical = 10.dp)
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text(
                            text = "✦ ${topAlert.bodyText}",
                            color = Color(0xFF3E1C72),
                            fontSize = 12.sp,
                            maxLines = 2,
                            modifier = Modifier
                                .weight(1f)
                                .clickable { onOpenAssistant() }
                        )
                        val payActionLabel = stringResource(R.string.wallet_pay_action)
                        val cardId = activeCard?.id
                        if (cardId != null && (topAlert.triggerKind == "BILL_DUE_SOON" || topAlert.triggerKind == "NEW_BILL_DETECTED")) {
                            Spacer(modifier = Modifier.width(8.dp))
                            Text(
                                text = payActionLabel,
                                color = Color(0xFF6536A5),
                                fontSize = 12.sp,
                                fontWeight = FontWeight.Bold,
                                modifier = Modifier
                                    .semantics {
                                        contentDescription = payActionLabel
                                        role = Role.Button
                                    }
                                    .clickable {
                                        scope.launch {
                                            try {
                                                val nowSec = System.currentTimeMillis() / 1000L
                                                val outcome = withContext(Dispatchers.IO) {
                                                    core.handleChatCardAction(
                                                        defaultCardId = cardId,
                                                        chatItemId = topAlert.id,
                                                        action = ChatCardAction.PAY_NOW,
                                                        nowTs = nowSec
                                                    )
                                                }
                                                if (outcome is ChatActionOutcome.PaymentReady) {
                                                    launchBiometricConfirmAndExecute(
                                                        activity = activity,
                                                        scope = scope,
                                                        core = core,
                                                        pending = outcome.pendingTx,
                                                        onSmartHandoff = onSmartHandoff,
                                                        onSuccess = { msg ->
                                                            onBannerMessage(msg)
                                                            onStateUpdated()
                                                        },
                                                        onError = onError
                                                    )
                                                } else {
                                                    onStateUpdated()
                                                }
                                            } catch (e: CancellationException) {
                                                throw e
                                            } catch (e: Exception) {
                                                onError(e.message ?: "Не удалось подготовить оплату")
                                            }
                                        }
                                    }
                            )
                        }
                    }
                }
            }

            val allTxLabel = stringResource(R.string.wallet_all)
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(vertical = 8.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(
                    text = stringResource(R.string.wallet_recent_transactions),
                    color = Color(0xFF222A2A),
                    fontSize = 21.sp,
                    fontWeight = FontWeight.Normal,
                    letterSpacing = (-0.6).sp
                )
                Text(
                    text = allTxLabel,
                    color = Color(0xFF858783),
                    fontSize = 16.sp,
                    fontWeight = FontWeight.Normal,
                    modifier = Modifier
                        .semantics {
                            contentDescription = allTxLabel
                            role = Role.Button
                        }
                        .clickable { onOpenTransactions() }
                )
            }

            val emptyTxText = stringResource(R.string.wallet_empty_transactions)
            LazyColumn(
                verticalArrangement = Arrangement.spacedBy(8.dp),
                modifier = Modifier.weight(1f)
            ) {
                if (transactions.isNotEmpty()) {
                    items(
                        items = transactions.take(4),
                        key = { it.id }
                    ) { tx ->
                        val isInflow = tx.direction.equals("INCOMING", ignoreCase = true) ||
                            tx.direction.equals("INFLOW", ignoreCase = true)
                        val amountStr = Money.formatSignedTiyin(tx.amountTiyin, isInflow)
                        FigmaRecentTxRow(
                            iconBg = if (isInflow) Color(0xFFEAF7EE) else Color(0xFFFBEEE8),
                            iconEmoji = if (isInflow) "💳" else "🛍️",
                            title = tx.merchantOrRecipient,
                            subtitle = "•• ${tx.cardLast4} • ${formatTashkentDateTimeShort(tx.occurredAt)}",
                            amount = amountStr,
                            isInflow = isInflow
                        )
                    }
                } else {
                    item(key = "wallet_empty_state") {
                        Text(
                            text = emptyTxText,
                            color = Color(0xFF858187),
                            fontSize = 13.sp,
                            modifier = Modifier.padding(vertical = 12.dp)
                        )
                    }
                }
            }
        }

        // 4. Floating Navigation Dock
        val tabWalletCd = stringResource(R.string.cd_tab_wallet)
        val tabTransactionsCd = stringResource(R.string.cd_tab_transactions)
        val tabAssistantCd = stringResource(R.string.cd_tab_assistant)
        val tabPayCd = stringResource(R.string.cd_tab_pay)
        Box(
            modifier = Modifier
                .align(Alignment.BottomCenter)
                .navigationBarsPadding()
                .padding(start = 16.dp, end = 16.dp, bottom = 16.dp)
                .fillMaxWidth()
                .widthIn(max = 360.dp)
                .height(73.dp)
                .shadow(elevation = 14.dp, shape = RoundedCornerShape(40.dp))
                .clip(RoundedCornerShape(40.dp))
                .background(Color(0xFFF0F2EA))
                .padding(horizontal = 14.dp),
            contentAlignment = Alignment.Center
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceAround,
                verticalAlignment = Alignment.CenterVertically
            ) {
                // Tab 1: Wallet
                Box(
                    modifier = Modifier
                        .size(43.dp)
                        .clip(RoundedCornerShape(18.dp))
                        .background(Color(0xFF222A2A))
                        .semantics {
                            contentDescription = tabWalletCd
                            role = Role.Tab
                            selected = true
                        },
                    contentAlignment = Alignment.Center
                ) {
                    Box(
                        modifier = Modifier
                            .width(22.dp)
                            .height(17.dp)
                            .clip(RoundedCornerShape(3.dp))
                            .background(Color.White)
                    )
                }

                // Tab 2: History (Transactions & Spend Analytics)
                Box(
                    modifier = Modifier
                        .size(48.dp)
                        .semantics {
                            contentDescription = tabTransactionsCd
                            role = Role.Button
                        }
                        .clickable { onOpenTransactions() },
                    contentAlignment = Alignment.Center
                ) {
                    Text("🕒", fontSize = 22.sp)
                }

                // Tab 3: AI Assistant & Scheduled Bills
                Box(
                    modifier = Modifier
                        .size(48.dp)
                        .semantics {
                            contentDescription = tabAssistantCd
                            role = Role.Button
                        }
                        .clickable { onOpenAssistant() },
                    contentAlignment = Alignment.Center
                ) {
                    Text("✦", fontSize = 28.sp, color = Color(0xFF6536A5), fontWeight = FontWeight.Bold)
                }

                // Tab 4: Pay / Transfer
                Box(
                    modifier = Modifier
                        .size(48.dp)
                        .semantics {
                            contentDescription = tabPayCd
                            role = Role.Button
                        }
                        .clickable { onOpenPay() },
                    contentAlignment = Alignment.Center
                ) {
                    Text("⇄", fontSize = 24.sp, color = Color(0xFF222A2A), fontWeight = FontWeight.Bold)
                }
            }
        }
    }

    // Deposit Dialog (Incoming Demo Transfer)
    if (showDepositDialog && activeCard != null) {
        AlertDialog(
            onDismissRequest = { showDepositDialog = false },
            title = { Text(stringResource(R.string.wallet_deposit_title, activeCard.cardLast4)) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text("Локальная демо-симуляция зачисления средств (без реального списания)", fontSize = 12.sp, color = Color.Gray)
                    OutlinedTextField(
                        value = depositSender,
                        onValueChange = { depositSender = it },
                        label = { Text("Источник / отправитель") },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth()
                    )
                    OutlinedTextField(
                        value = depositAmountUzs,
                        onValueChange = { depositAmountUzs = it.filter(Char::isDigit).take(10) },
                        label = { Text("Сумма (UZS / сум)") },
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth()
                    )
                }
            },
            confirmButton = {
                Button(
                    onClick = {
                        val amountTiyin = parseUzsToTiyinChecked(depositAmountUzs)
                        if (amountTiyin == null) {
                            onError("Введите корректную положительную сумму в сумах")
                            return@Button
                        }
                        showDepositDialog = false
                        val sender = depositSender.trim().ifEmpty { "Пополнение" }
                        val cardId = activeCard.id
                        scope.launch {
                            try {
                                val nowSec = System.currentTimeMillis() / 1000L
                                val receipt = withContext(Dispatchers.IO) {
                                    core.recordIncomingTransfer(cardId, sender, amountTiyin, nowSec)
                                }
                                onBannerMessage("Зачислено: ${Money.formatTiyinToUzs(receipt.amountTiyin)}")
                                onStateUpdated()
                            } catch (e: CancellationException) {
                                throw e
                            } catch (e: Exception) {
                                onError(e.message ?: "Ошибка пополнения")
                            }
                        }
                    }
                ) {
                    Text(stringResource(R.string.wallet_deposit_btn))
                }
            },
            dismissButton = {
                TextButton(onClick = { showDepositDialog = false }) { Text(stringResource(R.string.btn_cancel)) }
            }
        )
    }

    // Quick Parse / Share Receipt Dialog
    if (showQuickParseDialog) {
        AlertDialog(
            onDismissRequest = { showQuickParseDialog = false },
            title = { Text(stringResource(R.string.wallet_quick_parse_title)) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(
                        "Текст проходит через локальный детерминированный Tier 0 парсер без сети и без пробуждения LLM.",
                        fontSize = 12.sp,
                        color = Color.Gray
                    )
                    OutlinedTextField(
                        value = quickParseText,
                        onValueChange = { quickParseText = it },
                        label = { Text("Текст чека или сообщения") },
                        modifier = Modifier.fillMaxWidth()
                    )
                }
            },
            confirmButton = {
                Button(
                    colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF6536A5)),
                    onClick = {
                        val raw = quickParseText.trim()
                        if (raw.isEmpty()) return@Button
                        showQuickParseDialog = false
                        scope.launch {
                            try {
                                val nowSec = System.currentTimeMillis() / 1000L
                                val outcome = withContext(Dispatchers.IO) {
                                    core.ingestSharedText(raw, nowSec)
                                }
                                when (outcome) {
                                    is IngestOutcome.RecordedExpense -> {
                                        onBannerMessage("Операция распознана и добавлена в историю расходов")
                                        onStateUpdated()
                                    }
                                    is IngestOutcome.DuplicateIgnored -> {
                                        onBannerMessage("Эта операция уже была учтена ранее (дедупликация)")
                                    }
                                    is IngestOutcome.DetectedIncomingBill -> {
                                        onStateUpdated()
                                        onOpenAssistantWithText(raw, "SMS")
                                    }
                                    else -> onOpenAssistantWithText(raw, "SMS")
                                }
                            } catch (e: CancellationException) {
                                throw e
                            } catch (e: Exception) {
                                onError(e.message ?: "Ошибка разбора текста")
                            }
                        }
                    }
                ) {
                    Text(stringResource(R.string.wallet_quick_parse_btn), color = Color.White)
                }
            },
            dismissButton = {
                OutlinedButton(onClick = { showQuickParseDialog = false }) { Text(stringResource(R.string.btn_close)) }
            }
        )
    }
}
