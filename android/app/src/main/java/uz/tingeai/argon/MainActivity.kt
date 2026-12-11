package uz.tingeai.argon

import android.content.Context
import android.content.Intent
import android.os.Bundle
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.annotation.VisibleForTesting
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
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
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
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.fragment.app.FragmentActivity
import androidx.lifecycle.ViewModelProvider
import uniffi.argon_core.ArgonCore
import uniffi.argon_core.RailMode
import uz.tingeai.argon.notifications.ShareReceiverActivity
import uz.tingeai.argon.ui.AppLockState
import uz.tingeai.argon.ui.WalletUiState
import uz.tingeai.argon.ui.WalletViewModel
import uz.tingeai.argon.ui.components.BankPickerSheet
import uz.tingeai.argon.ui.components.InitialWalletSnapshot
import uz.tingeai.argon.ui.components.SwipeDismissMode
import uz.tingeai.argon.ui.components.SwipeToDismissContainer
import uz.tingeai.argon.ui.screens.AssistantScreen
import uz.tingeai.argon.ui.screens.PayScreen
import uz.tingeai.argon.ui.screens.PinLockMode
import uz.tingeai.argon.ui.screens.PinLockScreen
import uz.tingeai.argon.ui.screens.SettingsPrivacyScreen
import uz.tingeai.argon.ui.screens.TransactionsScreen
import uz.tingeai.argon.ui.screens.WalletScreen
import uz.tingeai.argon.ui.theme.CardThemeKind
import uz.tingeai.argon.ui.web.TiyinWebScreen

enum class ActiveScreen {
    WALLET,
    PAY,
    TRANSACTIONS,
    ASSISTANT,
    SETTINGS
}

internal fun readFullWalletSnapshotSync(core: ArgonCore): InitialWalletSnapshot {
    val nowMs = System.currentTimeMillis()
    val nowTs = nowMs / 1000L
    runCatching { core.expireStalePendingTransfers(nowMs) }
    val cards = core.listUserCards()
    val defaultCardId = cards.firstOrNull { it.isDefault }?.id ?: cards.firstOrNull()?.id
    if (defaultCardId != null) {
        runCatching { core.evaluateDeterministicTriggers(defaultCardId, nowTs) }
    }
    return InitialWalletSnapshot(
        cards = cards,
        totalBalanceTiyin = core.getTotalBalanceTiyin(),
        contacts = core.listContacts(),
        transactions = core.listRecentTransactions(50u),
        monthlySpend = core.getMonthlySpendByCategory(nowTs),
        chatFeed = core.getActiveChatFeed(nowTs),
        recurringBills = core.listRecurringBills(),
        speakerProfile = core.speakerProfileInfo(),
        railMode = runCatching { core.getRailMode() }.getOrDefault(RailMode.SMART_HANDOFF)
    )
}

class MainActivity : FragmentActivity() {
    private lateinit var viewModel: WalletViewModel

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        viewModel = ViewModelProvider(this)[WalletViewModel::class.java]
        handleIncomingShareIntent(intent)

        // Неблокирующее сохранение времени запуска через apply()
        val prefs = getPreferences(Context.MODE_PRIVATE)
        prefs.edit().putLong("last_app_launch_ts", System.currentTimeMillis()).apply()

        viewModel.initialize(applicationContext)

        setContent {
            MaterialTheme {
                val uiState by viewModel.uiState.collectAsState()
                val core = viewModel.coreOrNull()
                var useNativeFallback by remember { mutableStateOf(false) }

                if (!uiState.isInitialized || core == null) {
                    StartupSplashLoadingScreen(
                        errorMessage = uiState.startupError,
                        onRetry = { viewModel.retryInitialization(applicationContext) }
                    )
                } else {
                    when (uiState.lockState) {
                        AppLockState.LOADING -> {
                            StartupSplashLoadingScreen(
                                errorMessage = uiState.startupError,
                                onRetry = { viewModel.retryInitialization(applicationContext) }
                            )
                        }

                        AppLockState.PIN_REQUIRED,
                        AppLockState.PIN_SETUP_PROMPT,
                        AppLockState.UNLOCKED_PIN,
                        AppLockState.UNLOCKED_DEMO -> {
                            if (useNativeFallback) {
                                ArgonWalletApp(
                                    core = core,
                                    viewModel = viewModel,
                                    uiState = uiState
                                )
                            } else {
                                TiyinWebScreen(
                                    core = core,
                                    activity = this@MainActivity,
                                    pendingSharedDraft = uiState.assistantDraftText,
                                    pendingSharedChannel = uiState.assistantDraftChannel,
                                    onConsumeSharedDraft = { viewModel.consumeAssistantDraft() },
                                    onFallbackToNative = { useNativeFallback = true }
                                )
                            }
                        }
                    }
                }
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
            val channel =
                intent.getStringExtra(ShareReceiverActivity.EXTRA_SHARED_SOURCE_CHANNEL) ?: "SMS"
            viewModel.openAssistantWithDraft(text, channel)
        }
    }

    override fun onStop() {
        super.onStop()
        onBackgroundStop()
    }

    @VisibleForTesting
    internal fun onBackgroundStop() {
        if (!isChangingConfigurations) {
            // Выгружаем веса локальной LLM и нативные ONNX/Sherpa-сессии при уходе приложения в фон.
            EngineHolder.releaseNativeMemory()
            if (::viewModel.isInitialized) {
                viewModel.lockAppIfPinSet()
            }
        }
    }

    @Suppress("DEPRECATION")
    override fun onTrimMemory(level: Int) {
        super.onTrimMemory(level)
        if (level >= TRIM_MEMORY_RUNNING_LOW) {
            EngineHolder.releaseNativeMemory()
        }
    }
}

/**
 * Экран плавной загрузки при холодном старте приложения.
 * Отображается, пока ArgonCore и зашифрованная БД инициализируются на Dispatchers.IO.
 */
@Composable
fun StartupSplashLoadingScreen(
    errorMessage: String? = null,
    onRetry: (() -> Unit)? = null
) {
    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(
                brush = Brush.linearGradient(
                    colors = listOf(Color(0xFF7000FF), Color(0xFF5D00D6))
                )
            ),
        contentAlignment = Alignment.Center
    ) {
        Column(
            modifier = Modifier.padding(horizontal = 24.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.Center
        ) {
            Text(
                text = stringResource(R.string.app_name),
                color = Color.White,
                fontSize = 40.sp,
                fontWeight = FontWeight.ExtraBold,
                letterSpacing = (-1.5).sp
            )
            Spacer(modifier = Modifier.height(8.dp))
            Text(
                text = stringResource(R.string.splash_subtitle),
                color = Color(0xFFBC83F0),
                fontSize = 15.sp,
                fontWeight = FontWeight.Normal
            )
            Spacer(modifier = Modifier.height(32.dp))
            if (errorMessage != null) {
                Text(
                    text = errorMessage,
                    color = Color(0xFFFFD6D6),
                    fontSize = 13.sp,
                    textAlign = TextAlign.Center
                )
                if (onRetry != null) {
                    Spacer(modifier = Modifier.height(16.dp))
                    Button(
                        onClick = onRetry,
                        colors = ButtonDefaults.buttonColors(containerColor = Color.White)
                    ) {
                        Text(
                            text = stringResource(R.string.btn_retry),
                            color = Color(0xFF5D00D6),
                            fontWeight = FontWeight.SemiBold
                        )
                    }
                }
            } else {
                CircularProgressIndicator(
                    color = Color(0xFFBC83F0),
                    strokeWidth = 3.dp,
                    modifier = Modifier.size(36.dp)
                )
            }
        }
    }
}

@Composable
private fun ArgonWalletApp(
    core: ArgonCore,
    viewModel: WalletViewModel,
    uiState: WalletUiState
) {
    val context = LocalContext.current
    val activity = context as? FragmentActivity

    BackHandler(enabled = uiState.activeScreen != ActiveScreen.WALLET) {
        viewModel.navigateTo(ActiveScreen.WALLET)
    }

    val activeCard = uiState.activeCard
    val activeTheme = CardThemeKind.fromIssuerName(activeCard?.issuerName)

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(Color(0xFFF8F9F6))
    ) {
        when (uiState.activeScreen) {
            ActiveScreen.WALLET -> {
                WalletScreen(
                    core = core,
                    cards = uiState.cards,
                    activeCardIndex = uiState.activeCardIndex,
                    totalBalanceTiyin = uiState.totalBalanceTiyin,
                    monthlySpendTiyin = uiState.totalMonthlySpendTiyin,
                    transactions = uiState.transactions,
                    chatFeed = uiState.chatFeed,
                    showCardSpecificBalance = uiState.showCardSpecificBalance,
                    hasOwnerVoiceProfile = uiState.speakerProfile != null,
                    isDemoModeNoPin = uiState.isDemoModeNoPin,
                    onRevealCardBalance = { viewModel.revealCardBalance() },
                    onSelectCardIndex = { newIdx -> viewModel.selectCard(newIdx, revealBalance = true) },
                    onOpenPay = { viewModel.navigateTo(ActiveScreen.PAY) },
                    onOpenTransactions = { viewModel.navigateTo(ActiveScreen.TRANSACTIONS) },
                    onOpenAssistant = { viewModel.navigateTo(ActiveScreen.ASSISTANT) },
                    onOpenAssistantWithText = { draft, channel ->
                        viewModel.openAssistantWithDraft(draft, channel)
                    },
                    onOpenSettings = { viewModel.navigateTo(ActiveScreen.SETTINGS) },
                    onSmartHandoff = { instr -> viewModel.handleSmartHandoffInstruction(context, instr) },
                    onStateUpdated = { viewModel.refreshState() },
                    onBannerMessage = { viewModel.showBanner(it) },
                    onError = { viewModel.showError(it) }
                )
            }

            ActiveScreen.PAY -> {
                PayScreen(
                    core = core,
                    cards = uiState.cards,
                    activeCardIndex = uiState.activeCardIndex,
                    contacts = uiState.contacts,
                    railMode = uiState.railMode,
                    onSelectCardIndex = { newIdx -> viewModel.selectCard(newIdx, revealBalance = false) },
                    onBack = { viewModel.navigateTo(ActiveScreen.WALLET) },
                    onSendTransfer = { fromCardId, recipientId, amountTiyin, description, targetBank ->
                        viewModel.sendTransfer(
                            activity = activity,
                            fromCardId = fromCardId,
                            recipientId = recipientId,
                            amountTiyin = amountTiyin,
                            description = description,
                            targetBank = targetBank
                        )
                    },
                    onStateUpdated = { viewModel.refreshState() },
                    onBannerMessage = { viewModel.showBanner(it) },
                    onError = { viewModel.showError(it) }
                )
            }

            ActiveScreen.TRANSACTIONS -> {
                TransactionsScreen(
                    core = core,
                    cards = uiState.cards,
                    activeCardIndex = uiState.activeCardIndex,
                    transactions = uiState.transactions,
                    monthlySpend = uiState.monthlySpend,
                    accentColor = activeTheme.balanceGradientStart,
                    onBack = { viewModel.navigateTo(ActiveScreen.WALLET) }
                )
            }

            ActiveScreen.ASSISTANT -> {
                AssistantScreen(
                    core = core,
                    activeCard = activeCard,
                    chatFeed = uiState.chatFeed,
                    recurringBills = uiState.recurringBills,
                    speakerProfile = uiState.speakerProfile,
                    initialSharedText = uiState.assistantDraftText,
                    initialSharedChannel = uiState.assistantDraftChannel,
                    openAssistantTick = uiState.assistantOpenCounter,
                    onSmartHandoff = { instr -> viewModel.handleSmartHandoffInstruction(context, instr) },
                    onStateUpdated = { viewModel.refreshState() },
                    onOpenSettings = { viewModel.navigateTo(ActiveScreen.SETTINGS) },
                    onBack = { viewModel.navigateTo(ActiveScreen.WALLET) }
                )
            }

            ActiveScreen.SETTINGS -> {
                SettingsPrivacyScreen(
                    core = core,
                    cards = uiState.cards,
                    speakerProfile = uiState.speakerProfile,
                    railMode = uiState.railMode,
                    onSetRailMode = { mode -> viewModel.setRailMode(mode) },
                    isPinSet = uiState.isPinSet,
                    onPinStatusChanged = { viewModel.onPinStatusChanged(context) },
                    onLockNow = { viewModel.lockAppIfPinSet() },
                    onStateUpdated = { viewModel.refreshState() },
                    onBannerMessage = { viewModel.showBanner(it) },
                    onError = { viewModel.showError(it) },
                    onBack = { viewModel.navigateTo(ActiveScreen.WALLET) }
                )
            }
        }

        val banner = uiState.bannerMessage
        if (banner != null) {
            val closeBannerCd = stringResource(R.string.cd_close_banner)
            SwipeToDismissContainer(
                dismissKey = banner,
                mode = SwipeDismissMode.VERTICAL_UP,
                onDismiss = { viewModel.dismissBanner() },
                modifier = Modifier
                    .align(Alignment.TopCenter)
                    .statusBarsPadding()
                    .padding(horizontal = 16.dp, vertical = 10.dp)
            ) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .shadow(8.dp, RoundedCornerShape(16.dp))
                        .clip(RoundedCornerShape(16.dp))
                        .background(Color(0xFF15171A))
                        .semantics {
                            contentDescription = "$banner. $closeBannerCd"
                            role = Role.Button
                        }
                        .clickable { viewModel.dismissBanner() }
                        .padding(horizontal = 16.dp, vertical = 12.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(
                        text = banner,
                        color = Color.White,
                        fontSize = 13.sp,
                        fontWeight = FontWeight.Medium,
                        modifier = Modifier.weight(1f)
                    )
                    Text(
                        text = "✕",
                        color = Color(0xFFA7B3B3),
                        fontSize = 14.sp,
                        modifier = Modifier.padding(start = 10.dp)
                    )
                }
            }
        }

        val dialogErr = uiState.errorMessage
        if (dialogErr != null) {
            AlertDialog(
                onDismissRequest = { viewModel.dismissError() },
                title = { Text(stringResource(R.string.error_dialog_title)) },
                text = { Text(dialogErr) },
                confirmButton = {
                    TextButton(onClick = { viewModel.dismissError() }) {
                        Text(stringResource(R.string.btn_ok))
                    }
                }
            )
        }

        uiState.pendingBankPicker?.let { pickerState ->
            BankPickerSheet(
                pickerState = pickerState,
                onSelectBank = { bank -> viewModel.onSelectBankFromPicker(context, bank) },
                onOpenPlayStore = { pkg -> viewModel.onOpenPlayStoreFromPicker(context, pkg) },
                onDismiss = { viewModel.dismissBankPicker() }
            )
        }
    }
}
