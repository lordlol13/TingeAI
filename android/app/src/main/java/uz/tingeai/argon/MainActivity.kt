package uz.tingeai.argon

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import uz.tingeai.argon.security.ConfirmationSigner
import uniffi.argon_core.AuthProof
import uniffi.argon_core.Card
import uniffi.argon_core.CommandExecutionOutcome
import uniffi.argon_core.ContactRecord
import uniffi.argon_core.TransactionRecord
import uniffi.argon_core.TxOrigin
import uz.tingeai.argon.ui.components.CardStackCarousel
import uz.tingeai.argon.ui.theme.CardThemeKind
import uz.tingeai.argon.util.Money

enum class ActiveScreen {
    WALLET,
    PAY,
    TRANSACTIONS,
    ASSISTANT
}

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val core = EngineHolder.get(applicationContext)

        setContent {
            MaterialTheme {
                ArgonWalletApp(core = core)
            }
        }
    }
}

@Composable
fun ArgonWalletApp(core: uniffi.argon_core.ArgonCore) {
    var screen by remember { mutableStateOf(ActiveScreen.WALLET) }
    var cards by remember { mutableStateOf(core.listUserCards()) }
    var totalBalanceTiyin by remember { mutableLongStateOf(core.getTotalBalanceTiyin()) }
    var contacts by remember { mutableStateOf(core.listContacts()) }
    var transactions by remember { mutableStateOf(core.listRecentTransactions(50u)) }

    var activeCardIndex by remember {
        val defaultIdx = cards.indexOfFirst { it.isDefault }.coerceAtLeast(0)
        mutableIntStateOf(defaultIdx)
    }

    // При перелистывании карты показываем баланс ЭТОЙ карты на 2.5 секунды, затем возвращаем общий баланс
    var showCardSpecificBalance by remember { mutableStateOf(false) }
    var cardRevealTick by remember { mutableIntStateOf(0) }

    LaunchedEffect(cardRevealTick) {
        if (cardRevealTick > 0) {
            showCardSpecificBalance = true
            delay(2500L)
            showCardSpecificBalance = false
        }
    }

    fun refreshState() {
        cards = core.listUserCards()
        totalBalanceTiyin = core.getTotalBalanceTiyin()
        contacts = core.listContacts()
        transactions = core.listRecentTransactions(50u)
    }

    val activeCard: Card? = cards.getOrNull(activeCardIndex)
    val activeTheme = CardThemeKind.fromIssuerName(activeCard?.issuerName)

    // Плавный переход фонового градиента верхней панели баланса под активную карту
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
    val animatedAccentLabel by animateColorAsState(
        targetValue = activeTheme.accentLabelColor,
        animationSpec = tween(durationMillis = 550),
        label = "accentLabel"
    )

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(Color(0xFFF8F9F6))
    ) {
        when (screen) {
            ActiveScreen.WALLET -> {
                Box(modifier = Modifier.fillMaxSize()) {
                    // =========================================================================
                    // 1. ВЕРХНИЙ ЦВЕТНОЙ ЗАКРУГЛЁННЫЙ КОНТЕЙНЕР (Figma: h: 485dp, rounded-b-[53dp])
                    // =========================================================================
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(485.dp)
                            .clip(
                                RoundedCornerShape(
                                    bottomStart = 53.dp,
                                    bottomEnd = 53.dp
                                )
                            )
                            .background(
                                brush = Brush.horizontalGradient(
                                    colors = listOf(animatedPanelStart, animatedPanelEnd)
                                )
                            )
                    ) {
                        // Глазок камеры смартфона (Camera lens cut-out)
                        Box(
                            modifier = Modifier
                                .align(Alignment.TopCenter)
                                .padding(top = 10.dp)
                                .size(20.dp)
                                .clip(CircleShape)
                                .background(Color(0xFF090A09))
                        ) {
                            Box(
                                modifier = Modifier
                                    .align(Alignment.TopStart)
                                    .padding(start = 5.dp, top = 3.dp)
                                    .size(6.dp)
                                    .clip(CircleShape)
                                    .background(Color.White.copy(alpha = 0.35f))
                            )
                        }

                        // Верхний ряд: Аватарка профиля (слева) + Кнопка поиска (справа)
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(top = 46.dp, start = 18.dp, end = 18.dp),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            // Аватарка профиля из Figma (assets/figma/profile_portrait.png, 51×51 dp)
                            FigmaAssetAvatar(
                                assetPath = "figma/profile_portrait.png",
                                size = 51.dp,
                                fallbackEmoji = "👤"
                            )

                            // Кнопка поиска (52×52 px)
                            Box(
                                modifier = Modifier
                                    .size(52.dp)
                                    .clip(CircleShape)
                                    .background(Color.White.copy(alpha = 0.08f))
                                    .clickable { screen = ActiveScreen.TRANSACTIONS },
                                contentAlignment = Alignment.Center
                            ) {
                                Text("🔍", fontSize = 20.sp, color = Color.White)
                            }
                        }

                        // Блок баланса: "Balance" / Название карты + Сумма + Бейдж процентов
                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(top = 98.dp),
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
                                        "Balance"
                                    },
                                    color = Color.White,
                                    fontSize = 24.sp,
                                    fontWeight = FontWeight.Normal
                                )
                            }

                            Spacer(modifier = Modifier.height(2.dp))

                            // Главная сумма (54px), кликабельная для 2.5-секундного показа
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
                                    fontSize = 46.sp,
                                    fontWeight = FontWeight.Medium,
                                    letterSpacing = (-0.9).sp,
                                    textAlign = TextAlign.Center,
                                    modifier = Modifier.clickable { cardRevealTick += 1 }
                                )
                            }

                            Spacer(modifier = Modifier.height(8.dp))

                            // Бейдж месячного дохода: × 2.46% this month (белый цвет текста)
                            Box(
                                modifier = Modifier
                                    .width(162.dp)
                                    .height(30.dp)
                                    .clip(RoundedCornerShape(20.dp))
                                    .background(Color.White.copy(alpha = 0.09f)),
                                contentAlignment = Alignment.Center
                            ) {
                                Text(
                                    text = if (activeTheme == CardThemeKind.TEZ) "× 246K this month" else "× 2.46% this month",
                                    color = Color.White,
                                    fontSize = 15.sp,
                                    fontWeight = FontWeight.Normal
                                )
                            }

                            Spacer(modifier = Modifier.height(14.dp))

                            // Быстрые действия: 3 круглые кнопки (Figma node 49:424 / Image 1: ↗, QR, ↘)
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.Center,
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                // Кнопка 1: ↗ Deposit
                                Box(
                                    modifier = Modifier
                                        .size(44.dp)
                                        .clip(CircleShape)
                                        .background(Color.White.copy(alpha = 0.85f))
                                        .clickable { /* Deposit */ },
                                    contentAlignment = Alignment.Center
                                ) {
                                    Text("↗", fontSize = 18.sp, color = Color(0xFF222A2A), fontWeight = FontWeight.Bold)
                                }

                                Spacer(modifier = Modifier.width(16.dp))

                                // Кнопка 2: ⛶ QR Scanner
                                Box(
                                    modifier = Modifier
                                        .size(44.dp)
                                        .clip(CircleShape)
                                        .background(Color.White.copy(alpha = 0.85f))
                                        .clickable { /* QR Scanner */ },
                                    contentAlignment = Alignment.Center
                                ) {
                                    Text("⛶", fontSize = 18.sp, color = Color(0xFF222A2A), fontWeight = FontWeight.Bold)
                                }

                                Spacer(modifier = Modifier.width(16.dp))

                                // Кнопка 3: ↘ Withdraw / Transfer
                                Box(
                                    modifier = Modifier
                                        .size(44.dp)
                                        .clip(CircleShape)
                                        .background(Color.White.copy(alpha = 0.85f))
                                        .clickable { screen = ActiveScreen.PAY },
                                    contentAlignment = Alignment.Center
                                ) {
                                    Text("↘", fontSize = 18.sp, color = Color(0xFF222A2A), fontWeight = FontWeight.Bold)
                                }
                            }
                        }
                    }

                    // Интерактивная 3D-стопка банковских карт (zIndex 25f, выступает поверх нижней дуги 485dp)
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .zIndex(25f)
                            .offset(y = 268.dp)
                            .height(270.dp),
                        contentAlignment = Alignment.TopCenter
                    ) {
                        CardStackCarousel(
                            cards = cards,
                            activeIndex = activeCardIndex,
                            onSelectIndex = { newIdx ->
                                activeCardIndex = newIdx
                                cards.getOrNull(newIdx)?.let { selected ->
                                    core.setDefaultCard(selected.id)
                                    refreshState()
                                }
                                cardRevealTick += 1
                            }
                        )
                    }

                    // =========================================================================
                    // 2. НИЖНЯЯ БЕЛАЯ ПОЛКА (Figma Card shelf + Recent Transactions, zIndex 2f, позади карт)
                    // =========================================================================
                    Column(
                        modifier = Modifier
                            .fillMaxSize()
                            .zIndex(2f)
                            .padding(top = 490.dp, start = 18.dp, end = 18.dp, bottom = 96.dp)
                    ) {
                        // Заголовок Recent Transactions + View All
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(vertical = 10.dp),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Text(
                                text = "Recent Transactions",
                                color = Color(0xFF222A2A),
                                fontSize = 23.sp,
                                fontWeight = FontWeight.Normal,
                                letterSpacing = (-0.6).sp
                            )
                            Text(
                                text = "View All",
                                color = Color(0xFF858783),
                                fontSize = 18.sp,
                                fontWeight = FontWeight.Normal,
                                modifier = Modifier.clickable { screen = ActiveScreen.TRANSACTIONS }
                            )
                        }

                        // Список недавних транзакций из Figma:
                        // 1. Adobe Creative Cloud (-$9.99)
                        // 2. Stripe Payout ($187.50)
                        // 3. Office Supplies ($74.00)
                        LazyColumn(
                            verticalArrangement = Arrangement.spacedBy(8.dp),
                            modifier = Modifier.weight(1f)
                        ) {
                            item {
                                FigmaRecentTxRow(
                                    iconBg = Color(0xFFFBEEE8),
                                    iconEmoji = "🎨",
                                    title = "Adobe Creative Cloud",
                                    subtitle = "Today, 09:42",
                                    amount = "−−$9.99",
                                    isInflow = false
                                )
                            }
                            item {
                                FigmaRecentTxRow(
                                    iconBg = Color(0xFFEBEDEA),
                                    iconEmoji = "💳",
                                    title = "Stripe Payout",
                                    subtitle = "Today, 16:15",
                                    amount = "$ 187.50",
                                    isInflow = true
                                )
                            }
                            item {
                                FigmaRecentTxRow(
                                    iconBg = Color(0xFFEBEDEA),
                                    iconEmoji = "🪑",
                                    title = "Office Supplies",
                                    subtitle = "Today, 11:20",
                                    amount = "$ 74.00",
                                    isInflow = false
                                )
                            }
                        }
                    }

                    // =========================================================================
                    // 3. ПЛАВАЮЩИЙ НАВИГАЦИОННЫЙ ДОК (Figma: h: 73px, rounded-[40px], bg: #f0f2ea)
                    // =========================================================================
                    Box(
                        modifier = Modifier
                            .align(Alignment.BottomCenter)
                            .padding(bottom = 24.dp)
                            .width(360.dp)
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
                            // Таб 1: Wallet active (тёмный скругленный сквиркл)
                            Box(
                                modifier = Modifier
                                    .size(43.dp)
                                    .clip(RoundedCornerShape(18.dp))
                                    .background(Color(0xFF222A2A))
                                    .clickable { screen = ActiveScreen.WALLET },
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

                            // Таб 2: History (Transactions)
                            Box(
                                modifier = Modifier
                                    .size(48.dp)
                                    .clickable { screen = ActiveScreen.TRANSACTIONS },
                                contentAlignment = Alignment.Center
                            ) {
                                Text("🕒", fontSize = 22.sp)
                            }

                            // Таб 3: AI Assistant (фиолетовая искра)
                            Box(
                                modifier = Modifier
                                    .size(48.dp)
                                    .clickable { screen = ActiveScreen.ASSISTANT },
                                contentAlignment = Alignment.Center
                            ) {
                                Text("✦", fontSize = 28.sp, color = Color(0xFF6536A5), fontWeight = FontWeight.Bold)
                            }

                            // Таб 4: Pay / Transfer
                            Box(
                                modifier = Modifier
                                    .size(48.dp)
                                    .clickable { screen = ActiveScreen.PAY },
                                contentAlignment = Alignment.Center
                            ) {
                                Text("⇄", fontSize = 24.sp, color = Color(0xFF222A2A), fontWeight = FontWeight.Bold)
                            }
                        }
                    }

                    // Жестовая полоска внизу смартфона (Gesture bar: 138×5 px)
                    Box(
                        modifier = Modifier
                            .align(Alignment.BottomCenter)
                            .padding(bottom = 8.dp)
                            .width(138.dp)
                            .height(5.dp)
                            .clip(RoundedCornerShape(3.dp))
                            .background(Color(0xFF161817))
                    )
                }
            }

            // =========================================================================
            // 2. ЭКРАН PAY (Figma node 50:648)
            // =========================================================================
            ActiveScreen.PAY -> {
                FigmaPayScreen(
                    cards = cards,
                    activeCardIndex = activeCardIndex,
                    contacts = contacts,
                    onSelectCardIndex = { idx ->
                        activeCardIndex = idx
                        cards.getOrNull(idx)?.let { core.setDefaultCard(it.id) }
                        refreshState()
                    },
                    onBack = { screen = ActiveScreen.WALLET },
                    onSendTransfer = { cardId, contactId, amountTiyin, note ->
                        val nowTs = System.currentTimeMillis() / 1000L
                        val uzs = amountTiyin / 100L
                        val prop = core.createTransferProposalByContactId(
                            sourceCardId = cardId,
                            contactId = contactId,
                            amountTiyin = amountTiyin,
                            rawSourceText = "Перевод $uzs сум $note",
                            origin = TxOrigin.TEXT,
                            nowTs = nowTs
                        )
                        core.confirmAndExecuteTx(
                            pendingTxId = prop.id,
                            authProof = AuthProof.BiometricOrButtonConfirmed(
                                signedPayloadHash = prop.payloadHash,
                                keystoreSignatureHex = ConfirmationSigner.signPayloadHashHex(prop.payloadHash)
                            ),
                            nowTs = nowTs + 1
                        )
                        refreshState()
                        screen = ActiveScreen.WALLET
                    }
                )
            }

            // =========================================================================
            // 3. ЭКРАН TRANSACTIONS (Figma node 50:542)
            // =========================================================================
            ActiveScreen.TRANSACTIONS -> {
                FigmaTransactionsScreen(
                    cards = cards,
                    transactions = transactions,
                    accentColor = activeTheme.balanceGradientEnd,
                    onBack = { screen = ActiveScreen.WALLET }
                )
            }

            // =========================================================================
            // 4. ЭКРАН ASSISTANT (Tier 0 Russian NLP Engine)
            // =========================================================================
            ActiveScreen.ASSISTANT -> {
                FigmaAssistantScreen(
                    core = core,
                    activeCard = activeCard,
                    onStateUpdated = { refreshState() },
                    onBack = { screen = ActiveScreen.WALLET }
                )
            }
        }
    }
}

/**
 * Строка транзакции на главном экране Wallet (Adobe, Stripe, Office Supplies)
 */
@Composable
fun FigmaRecentTxRow(
    iconBg: Color,
    iconEmoji: String,
    title: String,
    subtitle: String,
    amount: String,
    isInflow: Boolean
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .height(55.dp),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically
    ) {
        Row(
            horizontalArrangement = Arrangement.spacedBy(9.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Box(
                modifier = Modifier
                    .size(38.dp)
                    .clip(CircleShape)
                    .background(iconBg),
                contentAlignment = Alignment.Center
            ) {
                Text(iconEmoji, fontSize = 18.sp)
            }

            Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
                Text(
                    text = title,
                    color = Color(0xFF222A2A),
                    fontSize = 18.sp,
                    fontWeight = FontWeight.Normal,
                    letterSpacing = (-0.4).sp
                )
                Text(
                    text = subtitle,
                    color = Color(0xFF222A2A).copy(alpha = 0.7f),
                    fontSize = 12.sp,
                    fontWeight = FontWeight.Normal
                )
            }
        }

        Text(
            text = amount,
            color = if (isInflow) Color(0xFF222A2A) else Color(0xFF222A2A),
            fontSize = 18.sp,
            fontWeight = FontWeight.Normal
        )
    }
}

/**
 * Экран Pay (Figma node 50:648):
 * Розово-сиреневый фон, навигационная шапка, белая панель со скруглением 40dp,
 * селектор карты, карточка Matteo Ricci, сумма $2,101.70, блок Note, 4×3 цифровая клавиатура, кнопка Send.
 */
@Composable
fun FigmaPayScreen(
    cards: List<Card>,
    activeCardIndex: Int,
    contacts: List<ContactRecord>,
    onSelectCardIndex: (Int) -> Unit,
    onBack: () -> Unit,
    onSendTransfer: (String, String, Long, String) -> Unit
) {
    val currentCard = cards.getOrNull(activeCardIndex) ?: return
    var selectedContactIdx by remember { mutableIntStateOf(0) }
    val recipient = contacts.getOrNull(selectedContactIdx)
    var amountDigits by remember { mutableStateOf("210170") } // $2,101.70
    var note by remember { mutableStateOf("") }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(
                brush = Brush.horizontalGradient(
                    colors = listOf(Color(0xFFF1ECF8), Color(0xFFD9C6ED), Color(0xFFC3A1E5))
                )
            )
    ) {
        Column(modifier = Modifier.fillMaxSize()) {
            // Навигационная шапка Pay
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(92.dp)
                    .padding(top = 30.dp, start = 25.dp, end = 25.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(
                    text = "‹",
                    fontSize = 28.sp,
                    color = Color(0xFF101010),
                    fontWeight = FontWeight.Light,
                    modifier = Modifier.clickable { onBack() }
                )
                Text(
                    text = "Pay",
                    fontSize = 15.sp,
                    color = Color(0xFF101010),
                    fontWeight = FontWeight.Normal
                )
                Text(
                    text = "👥",
                    fontSize = 20.sp,
                    color = Color(0xFF101010)
                )
            }

            // Белая панель платежа (rounded-[40px], h: 740px)
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 12.dp)
                    .clip(RoundedCornerShape(40.dp))
                    .background(Color.White)
                    .padding(horizontal = 20.dp, vertical = 24.dp)
            ) {
                Column(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalAlignment = Alignment.CenterHorizontally
                ) {
                    // Селектор карты (Mastercard •••• 2872 ⌵)
                    Box(
                        modifier = Modifier
                            .clip(RoundedCornerShape(100.dp))
                            .background(Color(0xFF151515))
                            .clickable { onSelectCardIndex((activeCardIndex + 1) % cards.size) }
                            .padding(horizontal = 15.dp, vertical = 8.dp)
                    ) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            Text("🔴🟡", fontSize = 12.sp)
                            Text(
                                text = "•••• ${currentCard.cardLast4}",
                                color = Color.White,
                                fontSize = 12.sp,
                                fontWeight = FontWeight.Medium
                            )
                            Text("⌵", color = Color.White, fontSize = 11.sp)
                        }
                    }

                    Spacer(modifier = Modifier.height(20.dp))

                    // Получатель: Matteo Ricci + Change
                    if (recipient != null) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .height(52.dp),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Row(
                                horizontalArrangement = Arrangement.spacedBy(12.dp),
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                FigmaAssetAvatar(
                                    assetPath = "figma/portrait_merchant_sprite.png",
                                    size = 42.dp,
                                    fallbackEmoji = "🧔🏻‍♂️",
                                    cropFractionX = 0.04f,
                                    cropFractionY = 0.65f,
                                    cropWidthFraction = 0.28f,
                                    cropHeightFraction = 0.30f
                                )
                                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                    Text(
                                        text = recipient.displayName,
                                        fontSize = 15.sp,
                                        color = Color(0xFF101010),
                                        fontWeight = FontWeight.Normal
                                    )
                                    Text(
                                        text = recipient.cardPanMasked,
                                        fontSize = 12.sp,
                                        color = Color(0xFF101010).copy(alpha = 0.7f)
                                    )
                                }
                            }
                            Text(
                                text = "Change",
                                fontSize = 15.sp,
                                color = Color(0xFF858187),
                                fontWeight = FontWeight.Normal,
                                modifier = Modifier.clickable {
                                    selectedContactIdx = (selectedContactIdx + 1) % contacts.size
                                }
                            )
                        }
                    }

                    Spacer(modifier = Modifier.height(28.dp))

                    // Крупная сумма ($2,101.70)
                    val centsVal = amountDigits.toLongOrNull() ?: 0L
                    val dollarsVal = centsVal / 100.0
                    Text(
                        text = "$${String.format("%.2f", dollarsVal)}",
                        fontSize = 54.sp,
                        fontWeight = FontWeight.Medium,
                        letterSpacing = (-2).sp,
                        color = Color(0xFF101010)
                    )
                    Text(
                        text = "Balance: $126,887.09",
                        fontSize = 14.sp,
                        color = Color(0xFF858187),
                        fontWeight = FontWeight.Normal
                    )

                    Spacer(modifier = Modifier.height(20.dp))

                    // Поле Note
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(52.dp)
                            .clip(RoundedCornerShape(18.dp))
                            .background(Color(0xFFF8F7F9))
                            .padding(horizontal = 16.dp),
                        contentAlignment = Alignment.CenterStart
                    ) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            Text("💬", fontSize = 14.sp)
                            Text(
                                text = if (note.isEmpty()) "Note" else note,
                                color = if (note.isEmpty()) Color(0xFF858187) else Color(0xFF101010),
                                fontSize = 14.sp
                            )
                        }
                    }

                    Spacer(modifier = Modifier.height(16.dp))

                    // Цифровая клавиатура 4×3 из Figma
                    val keys = listOf(
                        listOf("1", "2", "3"),
                        listOf("4", "5", "6"),
                        listOf("7", "8", "9"),
                        listOf("", "0", "⌫")
                    )

                    Column(
                        modifier = Modifier.fillMaxWidth(),
                        verticalArrangement = Arrangement.spacedBy(6.dp)
                    ) {
                        keys.forEach { rowKeys ->
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.spacedBy(6.dp)
                            ) {
                                rowKeys.forEach { key ->
                                    Box(
                                        modifier = Modifier
                                            .weight(1f)
                                            .height(46.dp)
                                            .clip(RoundedCornerShape(18.dp))
                                            .background(
                                                if (key.isEmpty() || key == "⌫") Color.Transparent else Color(0xFFF8F7F9)
                                            )
                                            .clickable(enabled = key.isNotEmpty()) {
                                                if (key == "⌫") {
                                                    if (amountDigits.isNotEmpty()) {
                                                        amountDigits = amountDigits.dropLast(1)
                                                    }
                                                } else {
                                                    if (amountDigits.length < 8) {
                                                        amountDigits += key
                                                    }
                                                }
                                            },
                                        contentAlignment = Alignment.Center
                                    ) {
                                        Text(
                                            text = key,
                                            fontSize = 23.sp,
                                            color = Color(0xFF101010),
                                            fontWeight = FontWeight.Normal
                                        )
                                    }
                                }
                            }
                        }
                    }

                    Spacer(modifier = Modifier.height(16.dp))

                    // Чёрная кнопка Send
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(54.dp)
                            .clip(RoundedCornerShape(100.dp))
                            .background(Color(0xFF151515))
                            .clickable {
                                if (recipient != null && centsVal > 0L) {
                                    onSendTransfer(currentCard.id, recipient.id, centsVal * 10000L, note)
                                }
                            },
                        contentAlignment = Alignment.Center
                    ) {
                        Text(
                            text = "Send",
                            color = Color.White,
                            fontSize = 15.sp,
                            fontWeight = FontWeight.Normal
                        )
                    }
                }
            }
        }
    }
}

/**
 * Экран Transactions (Figma node 50:542):
 * Навигация, селектор карты, сгруппированные карточки: Today, Yesterday, 19 November.
 */
@Composable
fun FigmaTransactionsScreen(
    cards: List<Card>,
    transactions: List<TransactionRecord>,
    accentColor: Color,
    onBack: () -> Unit
) {
    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(
                brush = Brush.horizontalGradient(
                    colors = listOf(Color(0xFFF1ECF8), Color(0xFFD9C6ED), Color(0xFFC3A1E5))
                )
            )
    ) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(horizontal = 20.dp)
        ) {
            // Навигационная шапка
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(92.dp)
                    .padding(top = 30.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(
                    text = "‹",
                    fontSize = 28.sp,
                    color = Color(0xFF101010),
                    fontWeight = FontWeight.Light,
                    modifier = Modifier.clickable { onBack() }
                )
                Text(
                    text = "Transactions",
                    fontSize = 15.sp,
                    color = Color(0xFF101010),
                    fontWeight = FontWeight.Normal
                )
                Text("🔍", fontSize = 20.sp, color = Color(0xFF101010))
            }

            // Селектор карты
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(60.dp),
                contentAlignment = Alignment.Center
            ) {
                Box(
                    modifier = Modifier
                        .clip(RoundedCornerShape(100.dp))
                        .background(Color(0xFF151515))
                        .padding(horizontal = 15.dp, vertical = 8.dp)
                ) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        Text("🔴🟡", fontSize = 12.sp)
                        Text(
                            text = "•••• 2872",
                            color = Color.White,
                            fontSize = 12.sp,
                            fontWeight = FontWeight.Medium
                        )
                        Text("⌵", color = Color.White, fontSize = 11.sp)
                    }
                }
            }

            // Список с датами
            LazyColumn(
                verticalArrangement = Arrangement.spacedBy(14.dp),
                modifier = Modifier.weight(1f)
            ) {
                item {
                    Text(
                        text = "Today",
                        color = Color(0xFF858187),
                        fontSize = 15.sp,
                        fontWeight = FontWeight.Normal,
                        textAlign = TextAlign.Center,
                        modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp)
                    )
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        FigmaTxHistoryCard("👩🏻", "Eva Novak", "Received", "+$5,710.20", isInflow = true, spriteX = 0.04f, spriteY = 0.04f)
                        FigmaTxHistoryCard("🔶", "Binance", "Received", "+$714.00", isInflow = true, spriteX = 0.36f, spriteY = 0.04f)
                    }
                }

                item {
                    Text(
                        text = "Yesterday",
                        color = Color(0xFF858187),
                        fontSize = 15.sp,
                        fontWeight = FontWeight.Normal,
                        textAlign = TextAlign.Center,
                        modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp)
                    )
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        FigmaTxHistoryCard("🧔🏻", "Henrik Jansen", "Received", "+$428.00", isInflow = true, spriteX = 0.68f, spriteY = 0.04f)
                        FigmaTxHistoryCard("🎬", "Multiplex", "Paid", "-$124.55", isInflow = false, spriteX = 0.04f, spriteY = 0.35f)
                        FigmaTxHistoryCard("👟", "Nike", "Paid", "-$328.96", isInflow = false, spriteX = 0.36f, spriteY = 0.35f)
                    }
                }

                item {
                    Text(
                        text = "19 November",
                        color = Color(0xFF858187),
                        fontSize = 15.sp,
                        fontWeight = FontWeight.Normal,
                        textAlign = TextAlign.Center,
                        modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp)
                    )
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        FigmaTxHistoryCard("🧔🏻‍♂️", "Matteo Ricci", "Received", "+$548.00", isInflow = true, spriteX = 0.04f, spriteY = 0.65f)
                        FigmaTxHistoryCard("📺", "Megogo", "Received", "-$847.20", isInflow = false, spriteX = 0.36f, spriteY = 0.65f)
                    }
                }
            }
        }
    }
}

@Composable
fun FigmaTxHistoryCard(
    avatarEmoji: String,
    title: String,
    status: String,
    amount: String,
    isInflow: Boolean,
    spriteX: Float = 0f,
    spriteY: Float = 0f
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .height(74.dp)
            .clip(RoundedCornerShape(17.dp))
            .background(Color.White)
            .padding(horizontal = 16.dp),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically
    ) {
        Row(
            horizontalArrangement = Arrangement.spacedBy(12.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            FigmaAssetAvatar(
                assetPath = "figma/portrait_merchant_sprite.png",
                size = 42.dp,
                fallbackEmoji = avatarEmoji,
                cropFractionX = spriteX,
                cropFractionY = spriteY,
                cropWidthFraction = 0.28f,
                cropHeightFraction = 0.30f
            )
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Text(
                    text = title,
                    fontSize = 15.sp,
                    color = Color(0xFF101010),
                    fontWeight = FontWeight.Normal
                )
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp)
                ) {
                    Text(status, fontSize = 14.sp, color = Color(0xFF858187))
                    Text("⏰", fontSize = 11.sp)
                }
            }
        }
        Text(
            text = amount,
            fontSize = 18.sp,
            fontWeight = FontWeight.Normal,
            color = if (isInflow) Color(0xFF6536A5) else Color(0xFFA40E20)
        )
    }
}

/**
 * Модальный ассистент TingeAI (Tier 0 Russian Voice / Text NLP Engine)
 */
@Composable
fun FigmaAssistantScreen(
    core: uniffi.argon_core.ArgonCore,
    activeCard: Card?,
    onStateUpdated: () -> Unit,
    onBack: () -> Unit
) {
    var inputText by remember { mutableStateOf("Узум, скинь папе 50 тысяч сум") }
    var executionOutcome by remember { mutableStateOf<CommandExecutionOutcome?>(null) }
    var errorMessage by remember { mutableStateOf<String?>(null) }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .padding(24.dp)
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text(
                text = "← Назад",
                fontWeight = FontWeight.SemiBold,
                modifier = Modifier.clickable { onBack() }
            )
            Text(
                text = "TingeAI Assistant",
                fontSize = 18.sp,
                fontWeight = FontWeight.Bold
            )
            Spacer(modifier = Modifier.width(48.dp))
        }

        Spacer(modifier = Modifier.height(24.dp))

        Text(
            text = "Быстрые голосовые и текстовые команды (Tier 0):",
            fontSize = 14.sp,
            color = Color.Gray
        )

        Spacer(modifier = Modifier.height(10.dp))

        listOf(
            "Узум, скинь папе 50 тысяч сум",
            "переведи маттео 150000 сум",
            "сколько денег на капиталбанке?",
            "сколько я потратил в этом месяце?"
        ).forEach { preset ->
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(vertical = 4.dp)
                    .clip(RoundedCornerShape(12.dp))
                    .background(Color.White)
                    .clickable { inputText = preset }
                    .padding(12.dp)
            ) {
                Text("«$preset»", fontSize = 13.sp, color = Color(0xFF6536A5))
            }
        }

        Spacer(modifier = Modifier.height(16.dp))

        OutlinedTextField(
            value = inputText,
            onValueChange = { inputText = it },
            label = { Text("Команда на русском") },
            modifier = Modifier.fillMaxWidth()
        )

        Spacer(modifier = Modifier.height(12.dp))

        Button(
            onClick = {
                errorMessage = null
                executionOutcome = null
                try {
                    val nowTs = System.currentTimeMillis() / 1000L
                    val outcome = core.executeVoiceOrTextCommand(
                        rawTranscription = inputText,
                        origin = TxOrigin.VOICE,
                        nowTs = nowTs
                    )
                    executionOutcome = outcome
                    onStateUpdated()
                } catch (e: Exception) {
                    errorMessage = e.message ?: "Ошибка выполнения команды"
                }
            },
            colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF151515)),
            shape = RoundedCornerShape(100.dp),
            modifier = Modifier
                .fillMaxWidth()
                .height(50.dp)
        ) {
            Text("Выполнить через ArgonCore", color = Color.White)
        }

        Spacer(modifier = Modifier.height(16.dp))

        executionOutcome?.let { outcome ->
            when (outcome) {
                is CommandExecutionOutcome.PendingPayment -> {
                    val p = outcome.proposal
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(16.dp))
                            .background(Color(0xFFEBFBEE))
                            .padding(16.dp)
                    ) {
                        Column {
                            Text("✅ Платёж подготовлен!", fontWeight = FontWeight.Bold, color = Color(0xFF1B5E20))
                            Text("Сумма: ${Money.formatTiyinToUzs(p.amountTiyin)}")
                            Text("Назначение: ${p.rawSourceText}")
                            Spacer(modifier = Modifier.height(8.dp))
                            Button(
                                onClick = {
                                    val nowTs = System.currentTimeMillis() / 1000L
                                    core.confirmAndExecuteTx(
                                        pendingTxId = p.id,
                                        authProof = AuthProof.BiometricOrButtonConfirmed(
                                            signedPayloadHash = p.payloadHash,
                                            keystoreSignatureHex = ConfirmationSigner.signPayloadHashHex(p.payloadHash)
                                        ),
                                        nowTs = nowTs
                                    )
                                    onStateUpdated()
                                    onBack()
                                },
                                colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF1B5E20))
                            ) {
                                Text("Подтвердить биометрией / кнопкой")
                            }
                        }
                    }
                }
                is CommandExecutionOutcome.InfoQueryAnswer -> {
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(16.dp))
                            .background(Color(0xFFF3E8FF))
                            .padding(16.dp)
                    ) {
                        Text(outcome.answerText, color = Color(0xFF581C87), fontWeight = FontWeight.Medium)
                    }
                }
                is CommandExecutionOutcome.ClarificationRequired -> {
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(16.dp))
                            .background(Color(0xFFFEF3C7))
                            .padding(16.dp)
                    ) {
                        Text("Уточнение: ${outcome.promptQuestion}", color = Color(0xFF92400E))
                    }
                }
                is CommandExecutionOutcome.ExecutionFailed -> {
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(16.dp))
                            .background(Color(0xFFFEE2E2))
                            .padding(16.dp)
                    ) {
                        Text("Ошибка: ${outcome.reason}", color = Color(0xFF991B1B))
                    }
                }
            }
        }

            errorMessage?.let { err ->
                Text(err, color = Color.Red, modifier = Modifier.padding(top = 8.dp))
            }
        }
    }
}

/**
 * Загружает PNG-ассет из `android/app/src/main/assets/figma/...` (с опциональным кропом из спрайт-листа).
 */
@Composable
fun FigmaAssetAvatar(
    assetPath: String,
    size: Dp,
    fallbackEmoji: String,
    cropFractionX: Float = 0f,
    cropFractionY: Float = 0f,
    cropWidthFraction: Float = 1f,
    cropHeightFraction: Float = 1f
) {
    val context = LocalContext.current
    val bitmap: Bitmap? = remember(assetPath, cropFractionX, cropFractionY) {
        try {
            context.assets.open(assetPath).use { stream ->
                val full = BitmapFactory.decodeStream(stream) ?: return@use null
                if (cropWidthFraction < 0.99f || cropHeightFraction < 0.99f) {
                    val x = (full.width * cropFractionX).toInt().coerceIn(0, full.width - 1)
                    val y = (full.height * cropFractionY).toInt().coerceIn(0, full.height - 1)
                    val w = (full.width * cropWidthFraction).toInt().coerceIn(1, full.width - x)
                    val h = (full.height * cropHeightFraction).toInt().coerceIn(1, full.height - y)
                    Bitmap.createBitmap(full, x, y, w, h)
                } else {
                    full
                }
            }
        } catch (_: Exception) {
            null
        }
    }

    if (bitmap != null) {
        Image(
            bitmap = bitmap.asImageBitmap(),
            contentDescription = assetPath,
            contentScale = ContentScale.Crop,
            modifier = Modifier
                .size(size)
                .clip(CircleShape)
        )
    } else {
        Box(
            modifier = Modifier
                .size(size)
                .clip(CircleShape)
                .background(Color.White.copy(alpha = 0.25f)),
            contentAlignment = Alignment.Center
        ) {
            Text(fallbackEmoji, fontSize = (size.value * 0.45f).sp)
        }
    }
}
