package uz.tingeai.argon.ui

import android.content.Context
import androidx.fragment.app.FragmentActivity
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import uniffi.argon_core.ArgonCore
import uniffi.argon_core.Card
import uniffi.argon_core.CategorySpendSummary
import uniffi.argon_core.ChatItem
import uniffi.argon_core.ContactRecord
import uniffi.argon_core.HandoffInstruction
import uniffi.argon_core.RailMode
import uniffi.argon_core.RecurringBill
import uniffi.argon_core.SpeakerProfileInfo
import uniffi.argon_core.TransactionRecord
import uniffi.argon_core.TxOrigin
import uz.tingeai.argon.ActiveScreen
import uz.tingeai.argon.EngineHolder
import uz.tingeai.argon.payments.PaymentHandoffLauncher
import uz.tingeai.argon.payments.SmartHandoffResult
import uz.tingeai.argon.payments.VerifiedBankApp
import uz.tingeai.argon.readFullWalletSnapshotSync
import uz.tingeai.argon.security.AppLockManager
import uz.tingeai.argon.ui.components.InitialWalletSnapshot
import uz.tingeai.argon.ui.components.launchBiometricConfirmAndExecute
import uz.tingeai.argon.util.Money

enum class AppLockState {
    LOADING,
    PIN_REQUIRED,
    PIN_SETUP_PROMPT,
    UNLOCKED_PIN,
    UNLOCKED_DEMO
}

data class WalletUiState(
    val isInitialized: Boolean = false,
    val startupError: String? = null,
    val lockState: AppLockState = AppLockState.LOADING,
    val isPinSet: Boolean = false,
    val activeScreen: ActiveScreen = ActiveScreen.WALLET,
    val cards: List<Card> = emptyList(),
    val activeCardIndex: Int = 0,
    val totalBalanceTiyin: Long = 0L,
    val contacts: List<ContactRecord> = emptyList(),
    val transactions: List<TransactionRecord> = emptyList(),
    val monthlySpend: List<CategorySpendSummary> = emptyList(),
    val chatFeed: List<ChatItem> = emptyList(),
    val recurringBills: List<RecurringBill> = emptyList(),
    val speakerProfile: SpeakerProfileInfo? = null,
    val railMode: RailMode = RailMode.SMART_HANDOFF,
    val pendingBankPicker: SmartHandoffResult.NeedsBankPicker? = null,
    val showCardSpecificBalance: Boolean = false,
    val assistantDraftText: String? = null,
    val assistantDraftChannel: String? = null,
    val assistantOpenCounter: Int = 0,
    val bannerMessage: String? = null,
    val errorMessage: String? = null
) {
    val activeCard: Card?
        get() = cards.getOrNull(activeCardIndex)

    val totalMonthlySpendTiyin: Long
        get() = monthlySpend.sumOf { it.totalAmountTiyin }

    val isDemoModeNoPin: Boolean
        get() = !isPinSet
}

class WalletViewModel : ViewModel() {
    private val _uiState = MutableStateFlow(WalletUiState())
    val uiState: StateFlow<WalletUiState> = _uiState.asStateFlow()

    private val dbMutex = Mutex()
    @Volatile
    private var core: ArgonCore? = EngineHolder.currentOrNull()
    private var initStarted = false
    private var vaultEventsStarted = false

    private var refreshJob: Job? = null
    private var cardSwitchJob: Job? = null
    private var revealBalanceJob: Job? = null
    private var bannerDismissJob: Job? = null

    fun coreOrNull(): ArgonCore? = core

    fun initialize(context: Context) {
        if (initStarted && _uiState.value.isInitialized && core != null) {
            return
        }
        initStarted = true
        runInitialization(context.applicationContext)
    }

    fun retryInitialization(context: Context) {
        initStarted = true
        runInitialization(context.applicationContext)
    }

    private fun runInitialization(appContext: Context) {
        _uiState.update { it.copy(startupError = null) }
        viewModelScope.launch(Dispatchers.IO) {
            try {
                val engine = EngineHolder.get(appContext)
                val snapshot = dbMutex.withLock {
                    readFullWalletSnapshotSync(engine)
                }
                val pinSet = AppLockManager.isPinSet(appContext)
                val demoSkipped = AppLockManager.isDemoModeSkipped(appContext)
                val resolvedLockState = when {
                    pinSet -> AppLockState.PIN_REQUIRED
                    demoSkipped -> AppLockState.UNLOCKED_DEMO
                    else -> AppLockState.PIN_SETUP_PROMPT
                }
                core = engine
                val defaultIdx = snapshot.cards.indexOfFirst { it.isDefault }.coerceAtLeast(0)
                _uiState.update { state ->
                    state.copy(
                        isInitialized = true,
                        startupError = null,
                        lockState = if (state.lockState == AppLockState.LOADING) resolvedLockState else state.lockState,
                        isPinSet = pinSet,
                        cards = snapshot.cards,
                        activeCardIndex = defaultIdx,
                        totalBalanceTiyin = snapshot.totalBalanceTiyin,
                        contacts = snapshot.contacts,
                        transactions = snapshot.transactions,
                        monthlySpend = snapshot.monthlySpend,
                        chatFeed = snapshot.chatFeed,
                        recurringBills = snapshot.recurringBills,
                        speakerProfile = snapshot.speakerProfile,
                        railMode = snapshot.railMode
                    )
                }
                startVaultEventSubscription()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                initStarted = false
                _uiState.update {
                    it.copy(
                        startupError = e.message ?: "Ошибка инициализации зашифрованного хранилища"
                    )
                }
            }
        }
    }

    private fun startVaultEventSubscription() {
        if (vaultEventsStarted) return
        vaultEventsStarted = true
        viewModelScope.launch {
            EngineHolder.vaultEvents.collect {
                refreshState()
            }
        }
        viewModelScope.launch {
            EngineHolder.reconcileEvents.collect { ev ->
                showBanner("Перевод ${Money.formatWithSpaces(ev.amountUzs)} UZS подтверждён (${ev.bank})")
                refreshState()
            }
        }
    }

    fun onPinUnlocked() {
        _uiState.update { it.copy(lockState = AppLockState.UNLOCKED_PIN, isPinSet = true) }
    }

    fun onPinSetupCompleted() {
        _uiState.update { it.copy(lockState = AppLockState.UNLOCKED_PIN, isPinSet = true) }
    }

    fun onSkipDemoMode() {
        _uiState.update { it.copy(lockState = AppLockState.UNLOCKED_DEMO, isPinSet = false) }
    }

    fun onPinStatusChanged(context: Context) {
        val appCtx = context.applicationContext
        viewModelScope.launch(Dispatchers.IO) {
            val pinSet = AppLockManager.isPinSet(appCtx)
            _uiState.update { state ->
                val updatedLock = when {
                    pinSet && state.lockState == AppLockState.UNLOCKED_DEMO -> AppLockState.UNLOCKED_PIN
                    !pinSet && state.lockState == AppLockState.UNLOCKED_PIN -> AppLockState.UNLOCKED_DEMO
                    else -> state.lockState
                }
                state.copy(isPinSet = pinSet, lockState = updatedLock)
            }
        }
    }

    fun lockAppIfPinSet() {
        if (_uiState.value.isPinSet) {
            _uiState.update { it.copy(lockState = AppLockState.PIN_REQUIRED) }
        }
    }

    fun navigateTo(screen: ActiveScreen) {
        _uiState.update { it.copy(activeScreen = screen) }
    }

    fun openAssistantWithDraft(draft: String, channel: String?) {
        _uiState.update { state ->
            state.copy(
                assistantDraftText = draft,
                assistantDraftChannel = channel,
                assistantOpenCounter = state.assistantOpenCounter + 1,
                activeScreen = ActiveScreen.ASSISTANT
            )
        }
    }

    fun consumeAssistantDraft() {
        _uiState.update { state ->
            state.copy(
                assistantDraftText = null,
                assistantDraftChannel = null,
            )
        }
    }

    fun revealCardBalance() {
        revealBalanceJob?.cancel()
        revealBalanceJob = viewModelScope.launch {
            _uiState.update { it.copy(showCardSpecificBalance = true) }
            delay(2500L)
            _uiState.update { it.copy(showCardSpecificBalance = false) }
        }
    }

    fun showBanner(message: String) {
        bannerDismissJob?.cancel()
        _uiState.update { it.copy(bannerMessage = message) }
        bannerDismissJob = viewModelScope.launch {
            delay(4000L)
            _uiState.update { it.copy(bannerMessage = null) }
        }
    }

    fun dismissBanner() {
        bannerDismissJob?.cancel()
        _uiState.update { it.copy(bannerMessage = null) }
    }

    fun showError(message: String) {
        _uiState.update { it.copy(errorMessage = message) }
    }

    fun dismissError() {
        _uiState.update { it.copy(errorMessage = null) }
    }

    private fun applySnapshot(snapshot: InitialWalletSnapshot) {
        _uiState.update { state ->
            val nextIdx = if (snapshot.cards.isNotEmpty() && state.activeCardIndex !in snapshot.cards.indices) {
                snapshot.cards.indexOfFirst { it.isDefault }.coerceAtLeast(0)
            } else {
                state.activeCardIndex.coerceIn(0, (snapshot.cards.size - 1).coerceAtLeast(0))
            }
            state.copy(
                cards = snapshot.cards,
                activeCardIndex = nextIdx,
                totalBalanceTiyin = snapshot.totalBalanceTiyin,
                contacts = snapshot.contacts,
                transactions = snapshot.transactions,
                monthlySpend = snapshot.monthlySpend,
                chatFeed = snapshot.chatFeed,
                recurringBills = snapshot.recurringBills,
                speakerProfile = snapshot.speakerProfile,
                railMode = snapshot.railMode
            )
        }
    }

    fun setRailMode(mode: RailMode) {
        val engine = core ?: return
        viewModelScope.launch(Dispatchers.IO) {
            try {
                dbMutex.withLock {
                    engine.setRailMode(mode)
                }
                _uiState.update { it.copy(railMode = mode) }
                val label = when (mode) {
                    RailMode.DEMO -> "Режим переводов: Демо-режим (Mock)"
                    RailMode.SMART_HANDOFF -> "Режим переводов: Реальный перевод (Через банк)"
                }
                showBanner(label)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                showError(e.message ?: "Не удалось переключить режим переводов")
            }
        }
    }

    fun handleSmartHandoffInstruction(context: Context, instruction: HandoffInstruction) {
        when (val result = PaymentHandoffLauncher.executeSmartHandoffFromInstruction(context, instruction)) {
            is SmartHandoffResult.LaunchedBankApp -> {
                showBanner(result.confirmationMessage)
                refreshState()
                navigateTo(ActiveScreen.WALLET)
            }
            is SmartHandoffResult.NeedsBankPicker -> {
                showBanner(result.confirmationMessage)
                _uiState.update { it.copy(pendingBankPicker = result) }
                refreshState()
            }
            is SmartHandoffResult.Failed -> {
                showError(result.reason)
            }
        }
    }

    fun onSelectBankFromPicker(context: Context, bank: VerifiedBankApp) {
        val picker = _uiState.value.pendingBankPicker ?: return
        val engine = core
        _uiState.update { it.copy(pendingBankPicker = null) }
        viewModelScope.launch(Dispatchers.IO) {
            val updatedRequest = if (engine != null) {
                runCatching {
                    dbMutex.withLock {
                        engine.updateHandoffTargetBank(picker.request.pendingTxId, bank.displayName)
                    }
                }.getOrNull()?.let { updatedInstr ->
                    picker.request.copy(
                        targetBank = updatedInstr.targetBank,
                        deepLinkUri = updatedInstr.deepLinkUri,
                        fallbackUrl = updatedInstr.fallbackUrl,
                        packageName = updatedInstr.packageName
                    )
                } ?: picker.request
            } else {
                picker.request
            }
            withContext(Dispatchers.Main) {
                when (val launchRes = PaymentHandoffLauncher.launchSelectedBankFromPicker(context, bank, updatedRequest)) {
                    is SmartHandoffResult.LaunchedBankApp -> {
                        showBanner(launchRes.confirmationMessage)
                        refreshState()
                        navigateTo(ActiveScreen.WALLET)
                    }
                    is SmartHandoffResult.NeedsBankPicker -> {
                        _uiState.update { it.copy(pendingBankPicker = launchRes) }
                    }
                    is SmartHandoffResult.Failed -> {
                        showError(launchRes.reason)
                    }
                }
            }
        }
    }

    fun onOpenPlayStoreFromPicker(context: Context, packageName: String) {
        _uiState.update { it.copy(pendingBankPicker = null) }
        val opened = PaymentHandoffLauncher.openPlayStoreForBank(context, packageName)
        if (!opened) {
            showError("Не удалось открыть Google Play для $packageName")
        }
    }

    fun dismissBankPicker() {
        _uiState.update { it.copy(pendingBankPicker = null) }
    }

    fun refreshState() {
        val engine = core ?: return
        refreshJob?.cancel()
        refreshJob = viewModelScope.launch(Dispatchers.IO) {
            try {
                val snapshot = dbMutex.withLock {
                    readFullWalletSnapshotSync(engine)
                }
                applySnapshot(snapshot)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _uiState.update {
                    it.copy(errorMessage = e.message ?: "Ошибка обновления данных")
                }
            }
        }
    }

    /**
     * Оптимизированное переключение активной карты:
     * выполняет только `setDefaultCard` + `listUserCards` на Dispatchers.IO вместо
     * полного перечитывания 9 таблиц (`readFullWalletSnapshotSync`) при каждом свайпе.
     */
    fun selectCard(newIdx: Int, revealBalance: Boolean) {
        val currentCards = _uiState.value.cards
        val selected = currentCards.getOrNull(newIdx) ?: return
        _uiState.update { it.copy(activeCardIndex = newIdx) }
        if (revealBalance) {
            revealCardBalance()
        }

        val engine = core ?: return
        cardSwitchJob?.cancel()
        cardSwitchJob = viewModelScope.launch(Dispatchers.IO) {
            try {
                val updatedCards = dbMutex.withLock {
                    engine.setDefaultCard(selected.id)
                    engine.listUserCards()
                }
                _uiState.update { state ->
                    val resolvedIdx = updatedCards.indexOfFirst { it.id == selected.id }
                        .takeIf { it >= 0 }
                        ?: state.activeCardIndex.coerceIn(0, (updatedCards.size - 1).coerceAtLeast(0))
                    state.copy(
                        cards = updatedCards,
                        activeCardIndex = resolvedIdx
                    )
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _uiState.update {
                    it.copy(errorMessage = e.message ?: "Ошибка выбора карты")
                }
            }
        }
    }

    fun sendTransfer(
        activity: FragmentActivity?,
        fromCardId: String,
        recipientId: String,
        amountTiyin: Long,
        description: String,
        targetBank: String? = null
    ) {
        val engine = core ?: return
        viewModelScope.launch(Dispatchers.IO) {
            try {
                val pending = dbMutex.withLock {
                    engine.createTransferProposalByContactId(
                        sourceCardId = fromCardId,
                        contactId = recipientId,
                        amountTiyin = amountTiyin,
                        rawSourceText = description.ifBlank { "Перевод из Pay" },
                        origin = TxOrigin.TEXT,
                        nowTs = System.currentTimeMillis() / 1000L
                    )
                }
                withContext(Dispatchers.Main) {
                    launchBiometricConfirmAndExecute(
                        activity = activity,
                        scope = viewModelScope,
                        core = engine,
                        pending = pending,
                        targetBank = targetBank,
                        onSmartHandoff = { instruction ->
                            if (activity != null) {
                                handleSmartHandoffInstruction(activity, instruction)
                            } else {
                                showBanner("Перевод подготовлен для ${instruction.targetBank.ifBlank { "банка" }}")
                            }
                        },
                        onSuccess = { msg ->
                            showBanner(msg)
                            refreshState()
                            navigateTo(ActiveScreen.WALLET)
                        },
                        onError = { err ->
                            showError(err)
                        }
                    )
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                showError(e.message ?: "Ошибка создания перевода")
            }
        }
    }
}
