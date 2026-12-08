package uz.tingeai.argon.ui.screens

import android.Manifest
import android.content.ComponentName
import android.content.Intent
import android.content.pm.PackageManager
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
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
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.ContextCompat
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import uniffi.argon_core.ArgonCore
import uniffi.argon_core.Card
import uniffi.argon_core.CardInspectionResult
import uniffi.argon_core.CoreInfo
import uniffi.argon_core.IngestOutcome
import uniffi.argon_core.ModelRecord
import uniffi.argon_core.NetworkEvent
import uniffi.argon_core.RailMode
import uniffi.argon_core.SpeakerProfileInfo
import uz.tingeai.argon.EngineHolder
import uz.tingeai.argon.R
import uz.tingeai.argon.llm.LocalModelManager
import uz.tingeai.argon.notifications.ArgonNotificationListenerService
import uz.tingeai.argon.security.AppLockManager
import uz.tingeai.argon.security.ConfirmationSigner
import uz.tingeai.argon.security.PinVerifyResult
import uz.tingeai.argon.ui.components.formatTashkentDateTimeShort
import uz.tingeai.argon.ui.components.parseUzsToTiyinChecked
import uz.tingeai.argon.util.Money
import uz.tingeai.argon.voice.AudioCapture
import uz.tingeai.argon.voice.SpeakerEmbedder
import java.io.File
import java.util.Locale
import java.util.concurrent.atomic.AtomicBoolean

private enum class PinDialogAction {
    SET,
    CHANGE,
    CLEAR
}

@Composable
internal fun SettingsPrivacyScreen(
    core: ArgonCore,
    cards: List<Card>,
    speakerProfile: SpeakerProfileInfo?,
    railMode: RailMode = RailMode.SMART_HANDOFF,
    onSetRailMode: (RailMode) -> Unit = {},
    isPinSet: Boolean = false,
    onPinStatusChanged: () -> Unit = {},
    onLockNow: () -> Unit = {},
    onStateUpdated: () -> Unit,
    onBannerMessage: (String) -> Unit,
    onError: (String) -> Unit,
    onBack: () -> Unit
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()

    var coreInfo by remember { mutableStateOf<CoreInfo?>(null) }
    var networkEvents by remember { mutableStateOf<List<NetworkEvent>>(emptyList()) }
    var registeredModels by remember { mutableStateOf<List<ModelRecord>>(emptyList()) }
    var listenerEnabled by remember { mutableStateOf(false) }

    // App Lock (6-digit PIN) dialog state
    var pinDialogAction by remember { mutableStateOf<PinDialogAction?>(null) }
    var currentPinInput by remember { mutableStateOf("") }
    var newPinInput by remember { mutableStateOf("") }
    var confirmPinInput by remember { mutableStateOf("") }
    var pinDialogError by remember { mutableStateOf<String?>(null) }

    // Card creator state
    var showAddCardDialog by remember { mutableStateOf(false) }
    var newCardPan by remember { mutableStateOf("") }
    var newCardBalanceUzs by remember { mutableStateOf("1000000") }
    var panInspection by remember { mutableStateOf<CardInspectionResult?>(null) }

    // Speaker enrollment state (matches Rust DEFAULT_ENROLLMENT_SAMPLES_REQUIRED = 5)
    var enrollSamplesCollected by remember { mutableIntStateOf(0) }
    var enrollSamplesRequired by remember { mutableIntStateOf(5) }
    var isRecordingEnroll by remember { mutableStateOf(false) }
    var enforceOwnerVoice by remember { mutableStateOf(speakerProfile != null) }
    var speakerStatusText by remember { mutableStateOf<String?>(null) }
    val pttFlag = remember { AtomicBoolean(false) }

    // Wipe confirmation
    var showWipeConfirm by remember { mutableStateOf(false) }

    fun refreshPrivacyMetadata() {
        scope.launch {
            try {
                val (info, events, models, isListener) = withContext(Dispatchers.IO) {
                    val flatListeners = Settings.Secure.getString(
                        context.contentResolver,
                        "enabled_notification_listeners"
                    ).orEmpty()
                    val svcName = ComponentName(context, ArgonNotificationListenerService::class.java).flattenToString()
                    PrivacyBundle(
                        info = core.coreInfo(),
                        events = core.listNetworkEvents(30u),
                        models = core.listModels(),
                        listenerActive = flatListeners.contains(svcName)
                    )
                }
                coreInfo = info
                networkEvents = events
                registeredModels = models
                listenerEnabled = isListener
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                onError(e.message ?: "Ошибка чтения метаданных безопасности")
            }
        }
    }

    LaunchedEffect(Unit) {
        refreshPrivacyMetadata()
    }

    LaunchedEffect(newCardPan) {
        if (newCardPan.filter(Char::isDigit).length >= 6) {
            try {
                panInspection = withContext(Dispatchers.IO) { core.inspectCard(newCardPan) }
            } catch (_: Exception) {
                panInspection = null
            }
        } else {
            panInspection = null
        }
    }

    fun recordVoiceSampleAndAdd() {
        pttFlag.set(true)
        isRecordingEnroll = true
        speakerStatusText = "Запись сэмпла ${enrollSamplesCollected + 1}/$enrollSamplesRequired... Говорите фразу (напр. «Узум, скинь папе»)"
        scope.launch {
            try {
                val nowSec = System.currentTimeMillis() / 1000L
                val st = withContext(Dispatchers.IO) {
                    var stateOut: uniffi.argon_core.SpeakerEnrollmentState? = null
                    AudioCapture(maxDurationSeconds = 4).capturePushToTalkInMemory(
                        shouldContinueRecording = { pttFlag.get() },
                        onAudioReady = { pcm ->
                            val emb = SpeakerEmbedder.extractEmbeddingInMemory(pcm)
                            stateOut = core.speakerEnrollAddSample(emb, SpeakerEmbedder.DEFAULT_MODEL_ID, nowSec)
                        }
                    )
                    stateOut ?: throw IllegalStateException("Речь не зафиксирована (говорите ближе к микрофону)")
                }
                enrollSamplesCollected = st.samplesCollected.toInt()
                enrollSamplesRequired = st.samplesRequired.toInt()
                if (st.samplesCollected >= st.samplesRequired) {
                    val prof = withContext(Dispatchers.IO) { core.speakerEnrollFinish(nowSec) }
                    speakerStatusText = "Профиль владельца сохранён (${prof.samples} сэмплов, порог ${String.format(Locale.US, "%.2f", prof.threshold)})"
                    enrollSamplesCollected = 0
                    onBannerMessage("Голосовой профиль владельца создан")
                    onStateUpdated()
                } else {
                    speakerStatusText = "Сэмпл ${st.samplesCollected}/${st.samplesRequired} принят — запишите следующий"
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                onError(e.message ?: "Ошибка записи голосового сэмпла")
                speakerStatusText = null
            } finally {
                pttFlag.set(false)
                isRecordingEnroll = false
            }
        }
    }

    val enrollMicLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.RequestPermission()
    ) { granted ->
        if (granted) {
            recordVoiceSampleAndAdd()
        } else {
            onError("Необходимо разрешение RECORD_AUDIO для настройки голоса владельца")
        }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(Color(0xFFF6F5FA))
            .statusBarsPadding()
            .navigationBarsPadding()
            .verticalScroll(rememberScrollState())
            .padding(20.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp)
    ) {
        val backCd = stringResource(R.string.cd_back)
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text(
                text = stringResource(R.string.btn_back),
                fontWeight = FontWeight.SemiBold,
                modifier = Modifier
                    .semantics {
                        contentDescription = backCd
                        role = Role.Button
                    }
                    .clickable { onBack() }
            )
            Text(
                text = stringResource(R.string.settings_title),
                fontSize = 18.sp,
                fontWeight = FontWeight.Bold
            )
            Spacer(modifier = Modifier.padding(horizontal = 24.dp))
        }

        // 1. Vault Overview Card
        coreInfo?.let { info ->
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(16.dp))
                    .background(Color.White)
                    .padding(14.dp)
            ) {
                Text(stringResource(R.string.settings_vault_title), fontWeight = FontWeight.Bold, fontSize = 14.sp)
                Text(
                    "Версия: ${info.version} • Схема SQLCipher v${info.schemaVersion} • Experimental: ${info.experimentalEnabled}",
                    fontSize = 12.sp,
                    color = Color.Gray
                )
                Text(
                    stringResource(R.string.settings_vault_desc),
                    fontSize = 11.sp,
                    color = Color(0xFF6536A5),
                    modifier = Modifier.padding(top = 4.dp)
                )
            }
        }

        // 1a. Payment Rail Mode Toggle (Demo Mock vs Smart Bank Handoff)
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(16.dp))
                .background(Color.White)
                .padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            Text(
                text = stringResource(R.string.settings_rail_mode_title),
                fontWeight = FontWeight.Bold,
                fontSize = 14.sp
            )
            Text(
                text = if (railMode == RailMode.DEMO) {
                    stringResource(R.string.settings_rail_mode_demo_desc)
                } else {
                    stringResource(R.string.settings_rail_mode_smart_desc)
                },
                fontSize = 12.sp,
                color = Color(0xFF5D5964)
            )
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                val isDemo = railMode == RailMode.DEMO
                val isSmart = railMode == RailMode.SMART_HANDOFF
                Box(
                    modifier = Modifier
                        .weight(1f)
                        .clip(RoundedCornerShape(12.dp))
                        .background(if (isDemo) Color(0xFF6536A5) else Color(0xFFF6F5FA))
                        .semantics { role = Role.RadioButton }
                        .clickable { onSetRailMode(RailMode.DEMO) }
                        .padding(horizontal = 10.dp, vertical = 10.dp),
                    contentAlignment = Alignment.Center
                ) {
                    Text(
                        text = stringResource(R.string.settings_rail_mode_demo),
                        fontSize = 12.sp,
                        fontWeight = FontWeight.SemiBold,
                        color = if (isDemo) Color.White else Color(0xFF222A2A)
                    )
                }
                Box(
                    modifier = Modifier
                        .weight(1f)
                        .clip(RoundedCornerShape(12.dp))
                        .background(if (isSmart) Color(0xFF6536A5) else Color(0xFFF6F5FA))
                        .semantics { role = Role.RadioButton }
                        .clickable { onSetRailMode(RailMode.SMART_HANDOFF) }
                        .padding(horizontal = 10.dp, vertical = 10.dp),
                    contentAlignment = Alignment.Center
                ) {
                    Text(
                        text = stringResource(R.string.settings_rail_mode_smart),
                        fontSize = 12.sp,
                        fontWeight = FontWeight.SemiBold,
                        color = if (isSmart) Color.White else Color(0xFF222A2A)
                    )
                }
            }
        }

        // 1b. App Lock (6-digit PIN) Settings Card
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(16.dp))
                .background(Color.White)
                .padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(
                    text = stringResource(R.string.settings_app_lock_title),
                    fontWeight = FontWeight.Bold,
                    fontSize = 14.sp,
                    modifier = Modifier.weight(1f)
                )
                if (!isPinSet) {
                    Text(
                        text = stringResource(R.string.demo_mode_badge),
                        color = Color(0xFF92400E),
                        fontSize = 10.sp,
                        fontWeight = FontWeight.Bold,
                        modifier = Modifier
                            .clip(RoundedCornerShape(8.dp))
                            .background(Color(0xFFFEF3C7))
                            .padding(horizontal = 8.dp, vertical = 2.dp)
                    )
                }
            }
            Text(
                text = if (isPinSet) {
                    stringResource(R.string.settings_app_lock_enabled)
                } else {
                    stringResource(R.string.settings_app_lock_disabled)
                },
                fontSize = 12.sp,
                color = if (isPinSet) Color(0xFF1B5E20) else Color(0xFF92400E)
            )
            Row(
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                modifier = Modifier.horizontalScroll(rememberScrollState())
            ) {
                if (!isPinSet) {
                    Button(
                        colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF6536A5)),
                        onClick = {
                            currentPinInput = ""
                            newPinInput = ""
                            confirmPinInput = ""
                            pinDialogError = null
                            pinDialogAction = PinDialogAction.SET
                        }
                    ) {
                        Text(stringResource(R.string.settings_app_lock_set_btn), fontSize = 12.sp, color = Color.White)
                    }
                } else {
                    Button(
                        colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF6536A5)),
                        onClick = {
                            currentPinInput = ""
                            newPinInput = ""
                            confirmPinInput = ""
                            pinDialogError = null
                            pinDialogAction = PinDialogAction.CHANGE
                        }
                    ) {
                        Text(stringResource(R.string.settings_app_lock_change_btn), fontSize = 12.sp, color = Color.White)
                    }
                    OutlinedButton(onClick = onLockNow) {
                        Text(stringResource(R.string.settings_app_lock_now_btn), fontSize = 12.sp)
                    }
                    OutlinedButton(
                        onClick = {
                            currentPinInput = ""
                            newPinInput = ""
                            confirmPinInput = ""
                            pinDialogError = null
                            pinDialogAction = PinDialogAction.CLEAR
                        }
                    ) {
                        Text(
                            stringResource(R.string.settings_app_lock_clear_btn),
                            fontSize = 12.sp,
                            color = Color(0xFFB91C1C)
                        )
                    }
                }
            }
        }

        // 2. Cards Management
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(16.dp))
                .background(Color.White)
                .padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(
                    stringResource(R.string.settings_cards_header, cards.size),
                    fontWeight = FontWeight.Bold,
                    fontSize = 14.sp
                )
                Button(
                    onClick = { showAddCardDialog = true },
                    colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF6536A5))
                ) {
                    Text(stringResource(R.string.settings_add_card_btn), fontSize = 12.sp, color = Color.White)
                }
            }
            cards.forEach { card ->
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(12.dp))
                        .background(Color(0xFFF8F7FB))
                        .padding(horizontal = 12.dp, vertical = 10.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text(
                            text = "${card.issuerName ?: card.network.name} ${card.panMasked}${if (card.isDefault) " ★" else ""}",
                            fontWeight = FontWeight.Medium,
                            fontSize = 13.sp
                        )
                        Text(
                            text = Money.formatTiyinToUzs(card.balanceTiyin),
                            fontSize = 12.sp,
                            color = Color.Gray
                        )
                    }
                    if (cards.size > 1) {
                        TextButton(
                            onClick = {
                                scope.launch {
                                    try {
                                        withContext(Dispatchers.IO) {
                                            core.deleteUserCard(card.id)
                                        }
                                        onBannerMessage("Карта ••${card.cardLast4} удалена")
                                        onStateUpdated()
                                    } catch (e: CancellationException) {
                                        throw e
                                    } catch (e: Exception) {
                                        onError(e.message ?: "Ошибка удаления карты")
                                    }
                                }
                            }
                        ) {
                            Text(stringResource(R.string.btn_delete), color = Color(0xFFB91C1C), fontSize = 12.sp)
                        }
                    }
                }
            }
        }

        // 3. Speaker Verification (F8)
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(16.dp))
                .background(Color.White)
                .padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            Text(stringResource(R.string.settings_speaker_title), fontWeight = FontWeight.Bold, fontSize = 14.sp)
            if (!SpeakerEmbedder.IS_NEURAL_ONNX_MODEL) {
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(10.dp))
                        .background(Color(0xFFFEF3C7))
                        .border(1.dp, Color(0xFFF59E0B), RoundedCornerShape(10.dp))
                        .padding(horizontal = 10.dp, vertical = 8.dp)
                ) {
                    Text(
                        text = stringResource(R.string.settings_speaker_heuristic_badge),
                        fontSize = 11.sp,
                        fontWeight = FontWeight.Medium,
                        color = Color(0xFF92400E)
                    )
                }
            }
            Text(
                stringResource(R.string.settings_speaker_disclaimer),
                fontSize = 11.sp,
                color = Color(0xFF92400E)
            )
            if (speakerProfile != null) {
                Text(
                    "Профиль активен: модель ${speakerProfile.modelId}, dim=${speakerProfile.dim}, сэмплов=${speakerProfile.samples}",
                    fontSize = 12.sp,
                    color = Color(0xFF1B5E20)
                )
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text("Проверять владельца при голосовых командах", fontSize = 12.sp, modifier = Modifier.weight(1f))
                    Switch(
                        checked = enforceOwnerVoice,
                        onCheckedChange = { checked ->
                            enforceOwnerVoice = checked
                            scope.launch {
                                try {
                                    withContext(Dispatchers.IO) {
                                        core.speakerSetEnforceOwner(checked)
                                    }
                                    onStateUpdated()
                                } catch (e: CancellationException) {
                                    throw e
                                } catch (e: Exception) {
                                    onError(e.message ?: "Ошибка переключения фильтра")
                                }
                            }
                        }
                    )
                }
            } else {
                Text("Голосовой профиль не создан (аудио хранится только в RAM, никогда на диске).", fontSize = 12.sp, color = Color.Gray)
            }
            speakerStatusText?.let { msg ->
                Text(msg, fontSize = 12.sp, color = Color(0xFF6536A5))
            }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Button(
                    colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF151515)),
                    onClick = {
                        if (isRecordingEnroll) {
                            pttFlag.set(false)
                        } else {
                            val hasMic = ContextCompat.checkSelfPermission(
                                context,
                                Manifest.permission.RECORD_AUDIO
                            ) == PackageManager.PERMISSION_GRANTED
                            if (hasMic) {
                                recordVoiceSampleAndAdd()
                            } else {
                                enrollMicLauncher.launch(Manifest.permission.RECORD_AUDIO)
                            }
                        }
                    }
                ) {
                    Text(
                        text = when {
                            isRecordingEnroll -> "⏹ Стоп записи"
                            speakerProfile != null -> "🎙 Перезаписать"
                            else -> "🎙 Записать сэмпл (${enrollSamplesCollected + 1}/$enrollSamplesRequired)"
                        },
                        fontSize = 12.sp,
                        color = Color.White
                    )
                }
                if (speakerProfile != null) {
                    OutlinedButton(
                        onClick = {
                            scope.launch {
                                try {
                                    withContext(Dispatchers.IO) {
                                        core.speakerDeleteProfile()
                                    }
                                    speakerStatusText = "Профиль удалён"
                                    onBannerMessage("Голосовой профиль владельца удалён")
                                    onStateUpdated()
                                } catch (e: CancellationException) {
                                    throw e
                                } catch (e: Exception) {
                                    onError(e.message ?: "Ошибка удаления профиля")
                                }
                            }
                        }
                    ) {
                        Text("Удалить профиль", fontSize = 12.sp, color = Color(0xFFB91C1C))
                    }
                }
            }
        }

        // 4. Bank Notification Listener & Demo Tester
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(16.dp))
                .background(Color.White)
                .padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            Text(stringResource(R.string.settings_notif_title), fontWeight = FontWeight.Bold, fontSize = 14.sp)
            Text(
                text = if (listenerEnabled) {
                    "Статус: Включён (без READ_SMS, только allowlist пакетов банков)"
                } else {
                    "Статус: Выключен — включите доступ для автоучёта чеков или используйте Share"
                },
                fontSize = 12.sp,
                color = if (listenerEnabled) Color(0xFF1B5E20) else Color(0xFF92400E)
            )
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedButton(
                    onClick = {
                        try {
                            context.startActivity(Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS))
                        } catch (e: Exception) {
                            onError("Не удалось открыть системные настройки уведомлений")
                        }
                    }
                ) {
                    Text(stringResource(R.string.settings_os_settings_btn), fontSize = 12.sp)
                }
                Button(
                    colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF6536A5)),
                    onClick = {
                        scope.launch {
                            try {
                                val nowSec = System.currentTimeMillis() / 1000L
                                val last4 = cards.firstOrNull()?.cardLast4 ?: "4911"
                                val outcome = withContext(Dispatchers.IO) {
                                    core.ingestNotificationWithTitle(
                                        sourcePackage = "uz.uzumbank.mobile",
                                        title = "Uzum Bank",
                                        rawText = "Покупка: 38 000 сум, карта *${last4}, Havas",
                                        timestamp = nowSec
                                    )
                                }
                                when (outcome) {
                                    is IngestOutcome.RecordedExpense -> onBannerMessage("Демо-чек Uzum 38 000 сум учтён через Tier 0!")
                                    is IngestOutcome.DuplicateIgnored -> onBannerMessage("Дубликат уведомления отфильтрован")
                                    else -> onBannerMessage("Уведомление обработано: $outcome")
                                }
                                EngineHolder.notifyVaultUpdated()
                                onStateUpdated()
                            } catch (e: CancellationException) {
                                throw e
                            } catch (e: Exception) {
                                onError(e.message ?: "Ошибка теста уведомления")
                            }
                        }
                    }
                ) {
                    Text(stringResource(R.string.settings_demo_sms_btn), fontSize = 12.sp, color = Color.White)
                }
            }
        }

        // 5. Privacy Audit Log & Models
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(16.dp))
                .background(Color.White)
                .padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            Text(stringResource(R.string.settings_network_title), fontWeight = FontWeight.Bold, fontSize = 14.sp)
            if (registeredModels.isEmpty()) {
                Text("Модели в реестре БД: нет (загрузка только по нажатию)", fontSize = 12.sp, color = Color.Gray)
            } else {
                registeredModels.forEach { m ->
                    Text(
                        "• ${m.id} (${m.license}) • ${m.sizeBytes / (1024 * 1024)} МиБ • SHA256 ${m.sha256.take(12)}...",
                        fontSize = 11.sp,
                        color = Color(0xFF222A2A)
                    )
                }
            }
            Text("Сетевые запросы (${networkEvents.size}):", fontWeight = FontWeight.SemiBold, fontSize = 12.sp)
            if (networkEvents.isEmpty()) {
                Text("Сетевых обращений из приложения не зафиксировано (0 байт).", fontSize = 11.sp, color = Color(0xFF1B5E20))
            } else {
                networkEvents.take(10).forEach { ev ->
                    Text(
                        "• ${ev.host} [${ev.purpose}] • ${ev.bytes / 1024} КиБ • ${formatTashkentDateTimeShort(ev.ts)}",
                        fontSize = 11.sp,
                        color = Color.DarkGray
                    )
                }
            }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedButton(
                    onClick = {
                        scope.launch {
                            try {
                                withContext(Dispatchers.IO) {
                                    core.llmUnload()
                                    core.deleteAllModels()
                                    LocalModelManager.resolveLocalModelFile(context)?.delete()
                                    val modelsDir = File(context.filesDir, "models")
                                    modelsDir.listFiles()?.forEach { it.delete() }
                                }
                                refreshPrivacyMetadata()
                                onBannerMessage("Локальные файлы моделей удалены")
                            } catch (e: CancellationException) {
                                throw e
                            } catch (e: Exception) {
                                onError(e.message ?: "Ошибка удаления моделей")
                            }
                        }
                    }
                ) {
                    Text(stringResource(R.string.settings_delete_models_btn), fontSize = 12.sp)
                }
                OutlinedButton(
                    onClick = { showWipeConfirm = true }
                ) {
                    Text(stringResource(R.string.settings_wipe_all_btn), fontSize = 12.sp, color = Color(0xFFB91C1C))
                }
            }
        }
    }

    // App Lock PIN Management Dialog
    pinDialogAction?.let { action ->
        val mismatchMsg = stringResource(R.string.pin_mismatch_error)
        val wrongPinMsg = stringResource(R.string.pin_wrong_error)
        AlertDialog(
            onDismissRequest = { pinDialogAction = null },
            title = {
                Text(
                    when (action) {
                        PinDialogAction.SET -> stringResource(R.string.settings_app_lock_dialog_set)
                        PinDialogAction.CHANGE -> stringResource(R.string.settings_app_lock_dialog_change)
                        PinDialogAction.CLEAR -> stringResource(R.string.settings_app_lock_dialog_clear)
                    }
                )
            },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    if (action == PinDialogAction.CHANGE || action == PinDialogAction.CLEAR) {
                        OutlinedTextField(
                            value = currentPinInput,
                            onValueChange = {
                                currentPinInput = it.filter(Char::isDigit).take(AppLockManager.PIN_LENGTH)
                                pinDialogError = null
                            },
                            label = { Text(stringResource(R.string.settings_app_lock_current_pin)) },
                            visualTransformation = PasswordVisualTransformation(),
                            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.NumberPassword),
                            singleLine = true,
                            modifier = Modifier.fillMaxWidth()
                        )
                    }
                    if (action == PinDialogAction.SET || action == PinDialogAction.CHANGE) {
                        OutlinedTextField(
                            value = newPinInput,
                            onValueChange = {
                                newPinInput = it.filter(Char::isDigit).take(AppLockManager.PIN_LENGTH)
                                pinDialogError = null
                            },
                            label = { Text(stringResource(R.string.settings_app_lock_new_pin)) },
                            visualTransformation = PasswordVisualTransformation(),
                            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.NumberPassword),
                            singleLine = true,
                            modifier = Modifier.fillMaxWidth()
                        )
                        OutlinedTextField(
                            value = confirmPinInput,
                            onValueChange = {
                                confirmPinInput = it.filter(Char::isDigit).take(AppLockManager.PIN_LENGTH)
                                pinDialogError = null
                            },
                            label = { Text(stringResource(R.string.settings_app_lock_confirm_pin)) },
                            visualTransformation = PasswordVisualTransformation(),
                            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.NumberPassword),
                            singleLine = true,
                            modifier = Modifier.fillMaxWidth()
                        )
                    }
                    pinDialogError?.let { err ->
                        Text(err, color = Color(0xFFB91C1C), fontSize = 12.sp)
                    }
                }
            },
            confirmButton = {
                Button(
                    colors = ButtonDefaults.buttonColors(
                        containerColor = if (action == PinDialogAction.CLEAR) Color(0xFFB91C1C) else Color(0xFF6536A5)
                    ),
                    onClick = {
                        scope.launch {
                            try {
                                if (action == PinDialogAction.CHANGE || action == PinDialogAction.CLEAR) {
                                    if (!AppLockManager.validatePinFormat(currentPinInput)) {
                                        pinDialogError = "Введите ровно 6 цифр текущего PIN"
                                        return@launch
                                    }
                                    val verify = withContext(Dispatchers.Default) {
                                        AppLockManager.verifyPin(context, currentPinInput)
                                    }
                                    when (verify) {
                                        is PinVerifyResult.Success -> Unit
                                        is PinVerifyResult.LockedOut -> {
                                            val sec = ((verify.lockoutRemainingMs + 999L) / 1000L).coerceAtLeast(1L)
                                            pinDialogError = "Слишком много попыток. Подождите $sec сек."
                                            return@launch
                                        }
                                        else -> {
                                            pinDialogError = wrongPinMsg
                                            return@launch
                                        }
                                    }
                                }

                                if (action == PinDialogAction.SET || action == PinDialogAction.CHANGE) {
                                    if (!AppLockManager.validatePinFormat(newPinInput)) {
                                        pinDialogError = "Новый PIN должен состоять ровно из 6 цифр"
                                        return@launch
                                    }
                                    if (newPinInput != confirmPinInput) {
                                        pinDialogError = mismatchMsg
                                        return@launch
                                    }
                                    withContext(Dispatchers.IO) {
                                        AppLockManager.setPin(context, newPinInput)
                                    }
                                    pinDialogAction = null
                                    onPinStatusChanged()
                                    onBannerMessage("6-значный локальный PIN сохранён")
                                } else {
                                    withContext(Dispatchers.IO) {
                                        AppLockManager.clearPin(context)
                                        AppLockManager.setDemoModeSkipped(context, true)
                                    }
                                    pinDialogAction = null
                                    onPinStatusChanged()
                                    onBannerMessage("PIN-код отключён (активен Демо-режим)")
                                }
                            } catch (e: CancellationException) {
                                throw e
                            } catch (e: Exception) {
                                pinDialogError = e.message ?: "Ошибка обновления PIN"
                            }
                        }
                    }
                ) {
                    Text(
                        text = if (action == PinDialogAction.CLEAR) {
                            stringResource(R.string.settings_app_lock_clear_btn)
                        } else {
                            stringResource(R.string.btn_save)
                        },
                        color = Color.White
                    )
                }
            },
            dismissButton = {
                TextButton(onClick = { pinDialogAction = null }) {
                    Text(stringResource(R.string.btn_cancel))
                }
            }
        )
    }

    if (showAddCardDialog) {
        AlertDialog(
            onDismissRequest = { showAddCardDialog = false },
            title = { Text("Добавить карту (маскируется до записи)") },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedTextField(
                        value = newCardPan,
                        onValueChange = { newCardPan = it },
                        label = { Text("Номер карты (16 цифр, Luhn)") },
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth()
                    )
                    panInspection?.let { insp ->
                        Text(
                            text = "${insp.issuerName ?: insp.network.name} • ${insp.panMaskedPreview} • Luhn: ${if (insp.isLuhnValid) "✓" else "✗"}",
                            fontSize = 12.sp,
                            color = if (insp.isLuhnValid) Color(0xFF1B5E20) else Color(0xFFB91C1C)
                        )
                    }
                    OutlinedTextField(
                        value = newCardBalanceUzs,
                        onValueChange = { newCardBalanceUzs = it.filter(Char::isDigit).take(10) },
                        label = { Text("Демо-баланс (UZS / сум)") },
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth()
                    )
                }
            },
            confirmButton = {
                Button(
                    onClick = {
                        val balTiyin = parseUzsToTiyinChecked(newCardBalanceUzs) ?: 0L
                        val pan = newCardPan.trim()
                        scope.launch {
                            try {
                                val nowSec = System.currentTimeMillis() / 1000L
                                val added = withContext(Dispatchers.IO) {
                                    core.addUserCard(pan, balTiyin, false, nowSec)
                                }
                                showAddCardDialog = false
                                newCardPan = ""
                                onBannerMessage("Карта ••${added.cardLast4} (${added.network.name}) добавлена")
                                onStateUpdated()
                            } catch (e: CancellationException) {
                                throw e
                            } catch (e: Exception) {
                                onError(e.message ?: "Некорректный номер карты")
                            }
                        }
                    }
                ) {
                    Text(stringResource(R.string.btn_save))
                }
            },
            dismissButton = {
                TextButton(onClick = { showAddCardDialog = false }) { Text(stringResource(R.string.btn_cancel)) }
            }
        )
    }

    if (showWipeConfirm) {
        AlertDialog(
            onDismissRequest = { showWipeConfirm = false },
            title = { Text(stringResource(R.string.settings_wipe_confirm_title)) },
            text = {
                Text("Будут удалены карты, контакты, история операций, автонапоминания, журнал сети и голосовой профиль из SQLCipher.")
            },
            confirmButton = {
                Button(
                    colors = ButtonDefaults.buttonColors(containerColor = Color(0xFFB91C1C)),
                    onClick = {
                        showWipeConfirm = false
                        scope.launch {
                            try {
                                withContext(Dispatchers.IO) {
                                    core.wipeAllData()
                                    ConfirmationSigner.ensureRegisteredWithCore(core)
                                }
                                onBannerMessage("Хранилище полностью очищено")
                                refreshPrivacyMetadata()
                                onStateUpdated()
                            } catch (e: CancellationException) {
                                throw e
                            } catch (e: Exception) {
                                onError(e.message ?: "Ошибка очистки данных")
                            }
                        }
                    }
                ) {
                    Text(stringResource(R.string.settings_wipe_confirm_btn), color = Color.White)
                }
            },
            dismissButton = {
                TextButton(onClick = { showWipeConfirm = false }) { Text(stringResource(R.string.btn_cancel)) }
            }
        )
    }
}

private data class PrivacyBundle(
    val info: CoreInfo,
    val events: List<NetworkEvent>,
    val models: List<ModelRecord>,
    val listenerActive: Boolean
)
