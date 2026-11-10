package uz.tingeai.argon

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.os.Bundle
import android.speech.RecognizerIntent
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricPrompt
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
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
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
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
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.zIndex
import androidx.core.content.ContextCompat
import androidx.fragment.app.FragmentActivity
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import uniffi.argon_core.AuthProof
import uniffi.argon_core.Card
import uniffi.argon_core.CommandProposal
import uniffi.argon_core.ContactRecord
import uniffi.argon_core.LlmRuntimeStats
import uniffi.argon_core.LlmStatus
import uniffi.argon_core.ParseTier
import uniffi.argon_core.PendingTransaction
import uniffi.argon_core.TransactionRecord
import uniffi.argon_core.TxOrigin
import uniffi.argon_core.VoiceConfirmationDecision
import uz.tingeai.argon.llm.LocalModelManager
import uz.tingeai.argon.llm.ModelDownloadState
import uz.tingeai.argon.notifications.ShareReceiverActivity
import uz.tingeai.argon.security.ConfirmationSigner
import uz.tingeai.argon.ui.components.CardStackCarousel
import uz.tingeai.argon.ui.theme.CardThemeKind
import uz.tingeai.argon.util.Money

enum class ActiveScreen {
    WALLET,
    PAY,
    TRANSACTIONS,
    ASSISTANT
}

enum class AssistantInputSource(val labelRu: String, val channelTag: String, val defaultSender: String) {
    COMMAND("Голос / Команда", "VOICE", ""),
    SMS("SMS", "SMS", "Hududgaz"),
    TELEGRAM("Telegram", "Telegram", "Мама"),
    WHATSAPP("WhatsApp", "WhatsApp", "Брат Рустам")
}

class MainActivity : FragmentActivity() {
    private val sharedDraftTextState = mutableStateOf<String?>(null)
    private val sharedChannelState = mutableStateOf<String?>("SMS")
    private val openAssistantTickState = mutableIntStateOf(0)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val core = EngineHolder.get(applicationContext)
        handleIncomingShareIntent(intent)

        setContent {
            MaterialTheme {
                ArgonWalletApp(
                    core = core,
                    sharedDraftText = sharedDraftTextState.value,
                    sharedChannel = sharedChannelState.value,
                    openAssistantTick = openAssistantTickState.intValue
                )
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleIncomingShareIntent(intent)
    }

    private fun handleIncomingShareIntent(intent: Intent?) {
        val text = intent?.getStringExtra(ShareReceiverActivity.EXTRA_SHARED_MESSAGE_TEXT)?.trim()
        if (!text.isNullOrEmpty()) {
            sharedDraftTextState.value = text
            sharedChannelState.value =
                intent.getStringExtra(ShareReceiverActivity.EXTRA_SHARED_SOURCE_CHANNEL) ?: "SMS"
            openAssistantTickState.intValue += 1
        }
    }

    override fun onStop() {
        super.onStop()
        // Освобождаем весовую память и KV-кэш LLM при уходе приложения в фон (мобильный бюджет ОЗУ).
        EngineHolder.unloadLlmIfLoaded()
    }

    @Suppress("DEPRECATION")
    override fun onTrimMemory(level: Int) {
        super.onTrimMemory(level)
        if (level >= TRIM_MEMORY_RUNNING_LOW) {
            EngineHolder.unloadLlmIfLoaded()
        }
    }
}

@Composable
fun ArgonWalletApp(
    core: uniffi.argon_core.ArgonCore,
    sharedDraftText: String? = null,
    sharedChannel: String? = null,
    openAssistantTick: Int = 0
) {
    var screen by remember { mutableStateOf(ActiveScreen.WALLET) }
    var cards by remember { mutableStateOf(core.listUserCards()) }
    var totalBalanceTiyin by remember { mutableLongStateOf(core.getTotalBalanceTiyin()) }
    var contacts by remember { mutableStateOf(core.listContacts()) }
    var transactions by remember { mutableStateOf(core.listRecentTransactions(50u)) }

    LaunchedEffect(openAssistantTick) {
        if (openAssistantTick > 0) {
            screen = ActiveScreen.ASSISTANT
        }
    }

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
                    initialSharedText = sharedDraftText,
                    initialSharedChannel = sharedChannel,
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
 * Русскоязычный AI-ассистент TingeAI (Tier 0 -> локальная Qwen3-1.7B GGUF через llama.cpp).
 * Всегда требует явного подтверждения пользователя кнопкой «Оплатить» / биометрией
 * перед любым переводом или сохранением расписания автоплатежа.
 */
@Composable
fun FigmaAssistantScreen(
    core: uniffi.argon_core.ArgonCore,
    activeCard: Card?,
    initialSharedText: String? = null,
    initialSharedChannel: String? = null,
    onStateUpdated: () -> Unit,
    onBack: () -> Unit
) {
    val context = LocalContext.current
    val activity = context as? FragmentActivity
    val scope = rememberCoroutineScope()

    var inputSource by remember {
        mutableStateOf(
            when (initialSharedChannel) {
                "Telegram" -> AssistantInputSource.TELEGRAM
                "WhatsApp" -> AssistantInputSource.WHATSAPP
                "SMS" -> if (!initialSharedText.isNullOrEmpty()) AssistantInputSource.SMS else AssistantInputSource.COMMAND
                else -> AssistantInputSource.COMMAND
            }
        )
    }
    var senderLabel by remember(initialSharedChannel) {
        mutableStateOf(
            when (initialSharedChannel) {
                "Telegram" -> "Мама"
                "WhatsApp" -> "Брат Рустам"
                "SMS" -> "Hududgaz"
                else -> ""
            }
        )
    }
    var inputText by remember(initialSharedText) {
        mutableStateOf(initialSharedText ?: "Узум, скинь папе 50 тысяч сум")
    }

    var llmStatus by remember { mutableStateOf(core.llmStatus()) }
    var llmStats by remember { mutableStateOf<LlmRuntimeStats?>(core.llmStats()) }
    var downloadState by remember { mutableStateOf<ModelDownloadState>(ModelDownloadState.Idle) }
    var modelFilePresent by remember { mutableStateOf(LocalModelManager.resolveLocalModelFile(context) != null) }
    var isRunningInference by remember { mutableStateOf(false) }

    var proposal by remember { mutableStateOf<CommandProposal?>(null) }
    var infoBanner by remember { mutableStateOf<String?>(null) }
    var errorMessage by remember { mutableStateOf<String?>(null) }
    var voiceConfirmTarget by remember { mutableStateOf<PendingTransaction?>(null) }
    var voiceConfirmDraft by remember { mutableStateOf("") }

    fun runAnalyze(overrideText: String? = null, forceCommandSource: Boolean = false) {
        val cardId = activeCard?.id ?: return
        val effectiveText = overrideText ?: inputText
        val effectiveSource = if (forceCommandSource) AssistantInputSource.COMMAND else inputSource
        errorMessage = null
        infoBanner = null
        proposal = null
        isRunningInference = true
        scope.launch {
            try {
                val result = withContext(Dispatchers.IO) {
                    val nowTs = System.currentTimeMillis() / 1000L
                    if (effectiveSource == AssistantInputSource.COMMAND) {
                        if (core.llmStatus() is LlmStatus.Ready) {
                            core.proposeCommandWithLlmRu(cardId, effectiveText, TxOrigin.VOICE, nowTs)
                        } else {
                            core.proposeCommandRu(cardId, effectiveText, TxOrigin.VOICE, nowTs)
                        }
                    } else {
                        core.analyzeMessageWithLlmRu(
                            sourceCardId = cardId,
                            channel = effectiveSource.channelTag,
                            senderLabel = senderLabel,
                            messageText = effectiveText,
                            nowTs = nowTs
                        )
                    }
                }
                proposal = result
                llmStats = core.llmStats()
            } catch (e: Exception) {
                errorMessage = e.message ?: "Ошибка разбора команды"
            } finally {
                isRunningInference = false
            }
        }
    }

    fun handleVoiceConfirmationPhrase(pending: PendingTransaction, spoken: String) {
        try {
            val nowTs = System.currentTimeMillis() / 1000L
            when (core.evaluateVoiceConfirmationPhraseRu(spoken)) {
                VoiceConfirmationDecision.CONFIRMED -> {
                    val receipt = core.confirmAndExecuteTx(
                        pendingTxId = pending.id,
                        authProof = AuthProof.VoiceConfirmed(signedPayloadHash = pending.payloadHash),
                        nowTs = nowTs
                    )
                    proposal = null
                    infoBanner = "Голосом подтверждено: ${Money.formatTiyinToUzs(receipt.amountTiyin)} -> ${pending.recipientDisplay}"
                    errorMessage = null
                    onStateUpdated()
                }
                VoiceConfirmationDecision.CANCELLED -> {
                    core.cancelPendingTx(pending.id)
                    proposal = null
                    infoBanner = "Платёж отменён по голосовой команде"
                }
                VoiceConfirmationDecision.UNCLEAR -> {
                    errorMessage = "Не удалось однозначно распознать подтверждение. Скажите «Да, оплатить» или нажмите кнопку «Оплатить»."
                }
            }
        } catch (e: Exception) {
            errorMessage = e.message ?: "Ошибка голосового подтверждения"
        }
    }

    val voiceCommandLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.StartActivityForResult()
    ) { res ->
        if (res.resultCode == Activity.RESULT_OK) {
            val matches = res.data?.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS)
            val heard = matches?.firstOrNull()?.trim().orEmpty()
            if (heard.isNotEmpty()) {
                inputSource = AssistantInputSource.COMMAND
                inputText = heard
                runAnalyze(overrideText = heard, forceCommandSource = true)
            }
        }
    }

    val voiceConfirmLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.StartActivityForResult()
    ) { res ->
        val target = voiceConfirmTarget ?: return@rememberLauncherForActivityResult
        if (res.resultCode == Activity.RESULT_OK) {
            val matches = res.data?.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS)
            val heard = matches?.firstOrNull()?.trim().orEmpty()
            if (heard.isNotEmpty()) {
                voiceConfirmTarget = null
                handleVoiceConfirmationPhrase(target, heard)
            }
        }
    }

    LaunchedEffect(Unit) {
        llmStatus = core.llmStatus()
        llmStats = core.llmStats()
        modelFilePresent = LocalModelManager.resolveLocalModelFile(context) != null
    }

    fun executeConfirmedPendingTx(pending: PendingTransaction) {
        val runImmediate = {
            executeConfirmedPendingTxImmediate(
                core = core,
                pending = pending,
                onSuccess = { msg ->
                    proposal = null
                    infoBanner = msg
                    errorMessage = null
                    onStateUpdated()
                },
                onErr = { err -> errorMessage = err }
            )
        }

        if (pending.requiresBiometric && activity != null) {
            val canBio = BiometricManager.from(activity)
                .canAuthenticate(BiometricManager.Authenticators.BIOMETRIC_STRONG or BiometricManager.Authenticators.DEVICE_CREDENTIAL)
            if (canBio == BiometricManager.BIOMETRIC_SUCCESS) {
                val executor = ContextCompat.getMainExecutor(activity)
                val prompt = BiometricPrompt(
                    activity,
                    executor,
                    object : BiometricPrompt.AuthenticationCallback() {
                        override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
                            runImmediate()
                        }

                        override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
                            errorMessage = "Подтверждение отменено: $errString"
                        }
                    }
                )
                val promptInfo = BiometricPrompt.PromptInfo.Builder()
                    .setTitle("Подтвердите платёж в Tinge")
                    .setSubtitle("${pending.recipientDisplay} — ${Money.formatTiyinToUzs(pending.amountTiyin)}")
                    .setAllowedAuthenticators(
                        BiometricManager.Authenticators.BIOMETRIC_STRONG or
                            BiometricManager.Authenticators.DEVICE_CREDENTIAL
                    )
                    .build()
                prompt.authenticate(promptInfo)
                return
            }
        }
        runImmediate()
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(20.dp)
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
                text = "Ассистент Tinge",
                fontSize = 18.sp,
                fontWeight = FontWeight.Bold
            )
            Spacer(modifier = Modifier.width(48.dp))
        }

        Spacer(modifier = Modifier.height(14.dp))

        // Панель локальной LLM Qwen3-1.7B Q4_K_M + метрики памяти/задержки
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(16.dp))
                .background(Color.White)
                .border(1.dp, Color(0xFFE7E3EE), RoundedCornerShape(16.dp))
                .padding(14.dp)
        ) {
            Text(
                text = when (val st = llmStatus) {
                    is LlmStatus.Ready -> "Локальная модель Qwen3-1.7B готова (${st.modelId})"
                    is LlmStatus.Loading -> "Загрузка весов Qwen3-1.7B в память..."
                    is LlmStatus.Failed -> "Ошибка LLM: ${st.reason}"
                    is LlmStatus.NotLoaded -> if (modelFilePresent) {
                        "Модель Qwen3-1.7B (1.28 ГБ) скачана, не в ОЗУ"
                    } else {
                        "Модель Qwen3-1.7B (1.28 ГБ) не скачана (работает Tier 0)"
                    }
                },
                fontSize = 13.sp,
                fontWeight = FontWeight.SemiBold,
                color = Color(0xFF222A2A)
            )

            llmStats?.let { st ->
                val rssMb = st.lastRssBytes.toDouble() / (1024.0 * 1024.0)
                Text(
                    text = "KV: ${st.kvCacheType} | n_ctx=${st.nCtx} | Префикс=${st.prefixTokensCached} ток. | Задержка=${st.lastTotalMs} мс | RAM=${"%.0f".format(rssMb)} МиБ",
                    fontSize = 11.sp,
                    color = Color(0xFF6536A5),
                    modifier = Modifier.padding(top = 4.dp)
                )
            }

            when (val ds = downloadState) {
                is ModelDownloadState.Downloading -> {
                    val progress = if (ds.totalBytes > 0) (ds.downloadedBytes.toFloat() / ds.totalBytes.toFloat()).coerceIn(0f, 1f) else 0f
                    Spacer(modifier = Modifier.height(8.dp))
                    LinearProgressIndicator(progress = { progress }, modifier = Modifier.fillMaxWidth())
                    Text(
                        text = "Скачивание GGUF: ${ds.downloadedBytes / (1024 * 1024)} / ${ds.totalBytes / (1024 * 1024)} МиБ",
                        fontSize = 11.sp,
                        color = Color.Gray
                    )
                }
                is ModelDownloadState.Verifying -> {
                    Text("Проверка SHA-256 контрольной суммы...", fontSize = 12.sp, color = Color(0xFF6536A5))
                }
                is ModelDownloadState.Error -> {
                    Text(ds.message, fontSize = 12.sp, color = Color(0xFF991B1B))
                }
                else -> {}
            }

            Spacer(modifier = Modifier.height(10.dp))
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                if (modelFilePresent) {
                    if (llmStatus is LlmStatus.Ready) {
                        OutlinedButton(
                            onClick = {
                                core.llmUnload()
                                llmStatus = core.llmStatus()
                                llmStats = core.llmStats()
                            }
                        ) {
                            Text("Выгрузить ОЗУ", fontSize = 12.sp)
                        }
                    } else {
                        Button(
                            onClick = {
                                scope.launch {
                                    llmStatus = LlmStatus.Loading
                                    val res = LocalModelManager.loadModelIfPresent(context, core)
                                    llmStatus = core.llmStatus()
                                    llmStats = core.llmStats()
                                    if (res.isFailure) {
                                        errorMessage = res.exceptionOrNull()?.message
                                    }
                                }
                            },
                            colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF6536A5))
                        ) {
                            Text("Загрузить Qwen3-1.7B", fontSize = 12.sp, color = Color.White)
                        }
                    }
                } else {
                    Button(
                        enabled = downloadState !is ModelDownloadState.Downloading && downloadState !is ModelDownloadState.Verifying,
                        onClick = {
                            scope.launch {
                                val dl = LocalModelManager.downloadAndVerifyLlm(context, core) { st ->
                                    downloadState = st
                                }
                                if (dl.isSuccess) {
                                    modelFilePresent = true
                                    LocalModelManager.loadModelIfPresent(context, core)
                                    llmStatus = core.llmStatus()
                                    llmStats = core.llmStats()
                                }
                            }
                        },
                        colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF6536A5))
                    ) {
                        Text("Скачать Qwen3-1.7B (1.28 ГБ)", fontSize = 12.sp, color = Color.White)
                    }
                }
            }
        }

        Spacer(modifier = Modifier.height(14.dp))

        // Выбор источника данных (Голос/Команда, SMS, Telegram, WhatsApp — только источник данных)
        Text("Источник сообщения:", fontSize = 13.sp, color = Color.Gray)
        Spacer(modifier = Modifier.height(6.dp))
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .horizontalScroll(rememberScrollState()),
            horizontalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            AssistantInputSource.entries.forEach { src ->
                val selected = inputSource == src
                Box(
                    modifier = Modifier
                        .clip(RoundedCornerShape(20.dp))
                        .background(if (selected) Color(0xFF151515) else Color.White)
                        .border(1.dp, Color(0xFFDAD5E3), RoundedCornerShape(20.dp))
                        .clickable {
                            inputSource = src
                            if (src != AssistantInputSource.COMMAND && senderLabel.isEmpty()) {
                                senderLabel = src.defaultSender
                            }
                        }
                        .padding(horizontal = 14.dp, vertical = 8.dp)
                ) {
                    Text(
                        text = src.labelRu,
                        fontSize = 12.sp,
                        color = if (selected) Color.White else Color(0xFF222A2A),
                        fontWeight = FontWeight.Medium
                    )
                }
            }
        }

        Spacer(modifier = Modifier.height(10.dp))

        Text("Быстрые сценарии (RU):", fontSize = 13.sp, color = Color.Gray)
        Spacer(modifier = Modifier.height(6.dp))
        val presets = listOf(
            Triple(AssistantInputSource.COMMAND, "", "Узум, скинь папе 50 тысяч сум"),
            Triple(AssistantInputSource.COMMAND, "", "Переведи брату Рустаму сто тысяч сум"),
            Triple(AssistantInputSource.SMS, "Hududgaz", "Задолженность за газ 84 000 сум до 20 числа, л/с 44551"),
            Triple(AssistantInputSource.TELEGRAM, "Мама", "Сынок, переведи мне пожалуйста 150 000 сум на продукты"),
            Triple(AssistantInputSource.COMMAND, "", "Настрой автоплатёж за свет 120 000 сум 15 числа каждый месяц"),
            Triple(AssistantInputSource.COMMAND, "", "Переведи папе 50 000 или 100 000 сум")
        )
        presets.forEach { (src, snd, text) ->
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(vertical = 3.dp)
                    .clip(RoundedCornerShape(12.dp))
                    .background(Color.White)
                    .clickable {
                        inputSource = src
                        senderLabel = snd
                        inputText = text
                    }
                    .padding(10.dp)
            ) {
                val prefix = if (src == AssistantInputSource.COMMAND) "" else "[${src.labelRu} $snd]: "
                Text("$prefix«$text»", fontSize = 12.sp, color = Color(0xFF6536A5))
            }
        }

        Spacer(modifier = Modifier.height(12.dp))

        if (inputSource != AssistantInputSource.COMMAND) {
            OutlinedTextField(
                value = senderLabel,
                onValueChange = { senderLabel = it },
                label = { Text("Отправитель (${inputSource.labelRu})") },
                modifier = Modifier.fillMaxWidth()
            )
            Spacer(modifier = Modifier.height(8.dp))
        }

        OutlinedTextField(
            value = inputText,
            onValueChange = { inputText = it },
            label = { Text("Команда или текст сообщения") },
            modifier = Modifier.fillMaxWidth()
        )

        Spacer(modifier = Modifier.height(12.dp))

        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            Button(
                enabled = !isRunningInference && activeCard != null,
                onClick = { runAnalyze() },
                colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF151515)),
                shape = RoundedCornerShape(100.dp),
                modifier = Modifier
                    .weight(1f)
                    .height(50.dp)
            ) {
                if (isRunningInference) {
                    CircularProgressIndicator(
                        color = Color.White,
                        modifier = Modifier.size(20.dp),
                        strokeWidth = 2.dp
                    )
                } else {
                    Text("Распознать", color = Color.White)
                }
            }
            OutlinedButton(
                enabled = !isRunningInference && activeCard != null,
                onClick = {
                    val speechIntent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
                        putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                        putExtra(RecognizerIntent.EXTRA_LANGUAGE, "ru-RU")
                        putExtra(RecognizerIntent.EXTRA_PROMPT, "Узум, скинь папе 50 000 сум")
                    }
                    try {
                        voiceCommandLauncher.launch(speechIntent)
                    } catch (_: ActivityNotFoundException) {
                        errorMessage = "Системный голосовой ввод недоступен на этом устройстве — введите текст или выберите сценарий."
                    }
                },
                shape = RoundedCornerShape(100.dp),
                modifier = Modifier.height(50.dp)
            ) {
                Text("🎤 Голос", color = Color(0xFF6536A5))
            }
        }

        Spacer(modifier = Modifier.height(14.dp))

        infoBanner?.let { okMsg ->
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(16.dp))
                    .background(Color(0xFFEBFBEE))
                    .padding(14.dp)
            ) {
                Text("✅ $okMsg", fontWeight = FontWeight.SemiBold, color = Color(0xFF1B5E20))
            }
            Spacer(modifier = Modifier.height(10.dp))
        }

        proposal?.let { p ->
            when (p) {
                is CommandProposal.PaymentProposed -> {
                    val tx = p.pendingTx
                    val tierLabel = when (val t = p.tier) {
                        is ParseTier.Tier0 -> "Tier 0 (правила)"
                        is ParseTier.Tier1 -> "${t.modelId} • ${t.latencyMs} мс"
                    }
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(16.dp))
                            .background(Color(0xFFEBFBEE))
                            .padding(16.dp)
                    ) {
                        Text("Требуется подтверждение", fontWeight = FontWeight.Bold, color = Color(0xFF1B5E20))
                        Text(p.summaryRu, fontSize = 14.sp, modifier = Modifier.padding(top = 4.dp))
                        Text(
                            "Сумма: ${Money.formatTiyinToUzs(tx.amountTiyin)} • Источник: $tierLabel",
                            fontSize = 12.sp,
                            color = Color(0xFF2E7D32)
                        )
                        Spacer(modifier = Modifier.height(10.dp))
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            Button(
                                onClick = { executeConfirmedPendingTx(tx) },
                                colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF1B5E20))
                            ) {
                                Text("Оплатить ${Money.formatTiyinToUzs(tx.amountTiyin)}", color = Color.White)
                            }
                            if (!tx.requiresBiometric) {
                                OutlinedButton(
                                    onClick = {
                                        voiceConfirmTarget = tx
                                        voiceConfirmDraft = ""
                                        val speechIntent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
                                            putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                                            putExtra(RecognizerIntent.EXTRA_LANGUAGE, "ru-RU")
                                            putExtra(RecognizerIntent.EXTRA_PROMPT, "Скажите «Да, оплатить» или «Отмена»")
                                        }
                                        try {
                                            voiceConfirmLauncher.launch(speechIntent)
                                        } catch (_: ActivityNotFoundException) {
                                            // Диалог голосового подтверждения откроется как fallback, если системный STT не установлен
                                        }
                                    }
                                ) {
                                    Text("🎤 Голосом", fontSize = 12.sp)
                                }
                            }
                            OutlinedButton(
                                onClick = {
                                    core.cancelPendingTx(tx.id)
                                    proposal = null
                                }
                            ) {
                                Text("Отмена")
                            }
                        }
                    }
                }
                is CommandProposal.BillScheduleProposed -> {
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(16.dp))
                            .background(Color(0xFFEEF2FF))
                            .padding(16.dp)
                    ) {
                        Text("Предложение автоплатежа", fontWeight = FontWeight.Bold, color = Color(0xFF1E3A8A))
                        Text(p.summaryRu, fontSize = 13.sp, modifier = Modifier.padding(top = 4.dp))
                        Spacer(modifier = Modifier.height(10.dp))
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            Button(
                                onClick = {
                                    val nowTs = System.currentTimeMillis() / 1000L
                                    core.confirmScheduleBillProposal(
                                        title = p.title,
                                        category = p.category,
                                        recipientDisplay = p.recipientDisplay,
                                        recipientToken = p.recipientToken,
                                        expectedAmountTiyin = p.amountTiyin,
                                        dueDayOfMonth = p.dueDayOfMonth,
                                        nextDueAt = nowTs + 86_400L * 30L
                                    )
                                    proposal = null
                                    infoBanner = "Регулярный платёж «${p.title}» (${p.dueDayOfMonth}-го числа) сохранён."
                                    onStateUpdated()
                                },
                                colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF1E3A8A))
                            ) {
                                Text("Подтвердить автоплатёж", color = Color.White)
                            }
                            OutlinedButton(onClick = { proposal = null }) {
                                Text("Отмена")
                            }
                        }
                    }
                }
                is CommandProposal.Disambiguation -> {
                    val cardId = activeCard?.id
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(16.dp))
                            .background(Color(0xFFF3E8FF))
                            .padding(16.dp)
                    ) {
                        Text("Уточните получателя («${p.alias}»):", fontWeight = FontWeight.Bold, color = Color(0xFF581C87))
                        Spacer(modifier = Modifier.height(8.dp))
                        p.candidates.forEach { cand ->
                            OutlinedButton(
                                modifier = Modifier.fillMaxWidth().padding(vertical = 3.dp),
                                onClick = {
                                    if (cardId != null) {
                                        val nowTs = System.currentTimeMillis() / 1000L
                                        val pending = core.createTransferProposalByContactId(
                                            sourceCardId = cardId,
                                            contactId = cand.contactId,
                                            amountTiyin = p.amountTiyin,
                                            rawSourceText = inputText,
                                            origin = TxOrigin.TEXT,
                                            nowTs = nowTs
                                        )
                                        proposal = CommandProposal.PaymentProposed(
                                            pendingTx = pending,
                                            summaryRu = "Подготовлен перевод ${Money.formatTiyinToUzs(p.amountTiyin)} для «${cand.displayName}»",
                                            tier = p.tier
                                        )
                                    }
                                }
                            ) {
                                Text("${cand.displayName} (${cand.cardPanMasked})")
                            }
                        }
                    }
                }
                is CommandProposal.SpendSummary -> {
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(16.dp))
                            .background(Color(0xFFF3E8FF))
                            .padding(16.dp)
                    ) {
                        Text(p.summaryRu, color = Color(0xFF581C87), fontWeight = FontWeight.Medium)
                    }
                }
                is CommandProposal.NeedsClarification -> {
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(16.dp))
                            .background(Color(0xFFFEF3C7))
                            .padding(16.dp)
                    ) {
                        Text("Уточните детали: ${p.questionRu}", color = Color(0xFF92400E))
                    }
                }
            }
        }

        errorMessage?.let { err ->
            Text(err, color = Color.Red, modifier = Modifier.padding(top = 8.dp))
        }
    }

    voiceConfirmTarget?.let { target ->
        AlertDialog(
            onDismissRequest = { voiceConfirmTarget = null },
            title = { Text("Голосовое подтверждение") },
            text = {
                Column {
                    Text(
                        "Перевод ${Money.formatTiyinToUzs(target.amountTiyin)} -> ${target.recipientDisplay}.\n" +
                            "Введите или продиктуйте фразу подтверждения (например: «Да, оплатить»):",
                        fontSize = 13.sp
                    )
                    Spacer(modifier = Modifier.height(8.dp))
                    OutlinedTextField(
                        value = voiceConfirmDraft,
                        onValueChange = { voiceConfirmDraft = it },
                        label = { Text("Фраза на русском") },
                        modifier = Modifier.fillMaxWidth()
                    )
                }
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        val phrase = voiceConfirmDraft.trim()
                        voiceConfirmTarget = null
                        if (phrase.isNotEmpty()) {
                            handleVoiceConfirmationPhrase(target, phrase)
                        }
                    }
                ) {
                    Text("Подтвердить")
                }
            },
            dismissButton = {
                TextButton(onClick = { voiceConfirmTarget = null }) {
                    Text("Отмена")
                }
            }
        )
    }
}

private fun executeConfirmedPendingTxImmediate(
    core: uniffi.argon_core.ArgonCore,
    pending: PendingTransaction,
    onSuccess: (String) -> Unit,
    onErr: (String) -> Unit
) {
    try {
        val nowTs = System.currentTimeMillis() / 1000L
        val sigHex = ConfirmationSigner.signPayloadHashHex(pending.payloadHash)
        val receipt = core.confirmAndExecuteTx(
            pendingTxId = pending.id,
            authProof = AuthProof.BiometricOrButtonConfirmed(
                signedPayloadHash = pending.payloadHash,
                keystoreSignatureHex = sigHex
            ),
            nowTs = nowTs
        )
        onSuccess("Перевод выполнен: ${Money.formatTiyinToUzs(receipt.amountTiyin)} -> ${pending.recipientDisplay}")
    } catch (e: Exception) {
        onErr(e.message ?: "Ошибка подтверждения")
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
