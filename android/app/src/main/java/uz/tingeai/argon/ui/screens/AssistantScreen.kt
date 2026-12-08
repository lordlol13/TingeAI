package uz.tingeai.argon.ui.screens

import android.Manifest
import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.pm.PackageManager
import android.speech.RecognizerIntent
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
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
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
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.ContextCompat
import androidx.fragment.app.FragmentActivity
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import uniffi.argon_core.ArgonCore
import uniffi.argon_core.AuthProof
import uniffi.argon_core.Card
import uniffi.argon_core.ChatActionOutcome
import uniffi.argon_core.ChatCardAction
import uniffi.argon_core.ChatItem
import uniffi.argon_core.CommandProposal
import uniffi.argon_core.ConfirmTransferOutcome
import uniffi.argon_core.HandoffInstruction
import uniffi.argon_core.LlmRuntimeStats
import uniffi.argon_core.LlmStatus
import uniffi.argon_core.PendingTransaction
import uniffi.argon_core.RecurringBill
import uniffi.argon_core.SpeakerDecision
import uniffi.argon_core.SpeakerProfileInfo
import uniffi.argon_core.TxOrigin
import uniffi.argon_core.VoiceConfirmationDecision
import uz.tingeai.argon.R
import uz.tingeai.argon.llm.LocalModelManager
import uz.tingeai.argon.llm.ModelDownloadState
import uz.tingeai.argon.ui.a2ui.A2UiProposalMapper
import uz.tingeai.argon.ui.a2ui.A2UiSurfaceStore
import uz.tingeai.argon.ui.a2ui.A2UiSurfaceView
import uz.tingeai.argon.ui.components.SwipeDismissMode
import uz.tingeai.argon.ui.components.SwipeToDismissContainer
import uz.tingeai.argon.ui.components.formatTashkentDateTimeShort
import uz.tingeai.argon.ui.components.launchBiometricConfirmAndExecute
import uz.tingeai.argon.util.Money
import uz.tingeai.argon.voice.AudioCapture
import uz.tingeai.argon.voice.SpeakerEmbedder
import java.util.Locale
import java.util.concurrent.atomic.AtomicBoolean

enum class AssistantInputSource(val labelRu: String, val channelTag: String, val defaultSender: String) {
    COMMAND("Голос / Команда", "VOICE", ""),
    SMS("SMS", "SMS", "Hududgaz"),
    TELEGRAM("Telegram", "Telegram", "Мама"),
    WHATSAPP("WhatsApp", "WhatsApp", "Брат Рустам")
}

@Composable
internal fun AssistantScreen(
    core: ArgonCore,
    activeCard: Card?,
    chatFeed: List<ChatItem>,
    recurringBills: List<RecurringBill>,
    speakerProfile: SpeakerProfileInfo?,
    initialSharedText: String? = null,
    initialSharedChannel: String? = null,
    openAssistantTick: Int = 0,
    onSmartHandoff: ((HandoffInstruction) -> Unit)? = null,
    onStateUpdated: () -> Unit,
    onOpenSettings: () -> Unit,
    onBack: () -> Unit
) {
    val context = LocalContext.current
    val activity = context as? FragmentActivity
    val scope = rememberCoroutineScope()

    fun resolveSource(channel: String?, text: String?): AssistantInputSource = when (channel) {
        "Telegram" -> AssistantInputSource.TELEGRAM
        "WhatsApp" -> AssistantInputSource.WHATSAPP
        "SMS" -> if (!text.isNullOrEmpty()) AssistantInputSource.SMS else AssistantInputSource.COMMAND
        else -> AssistantInputSource.COMMAND
    }

    fun resolveSender(channel: String?): String = when (channel) {
        "Telegram" -> "Мама"
        "WhatsApp" -> "Брат Рустам"
        "SMS" -> "Hududgaz"
        else -> ""
    }

    var inputSource by remember {
        mutableStateOf(resolveSource(initialSharedChannel, initialSharedText))
    }
    var senderLabel by remember {
        mutableStateOf(resolveSender(initialSharedChannel))
    }
    var inputText by remember {
        mutableStateOf(initialSharedText ?: "Узум, скинь папе 50 тысяч сум")
    }
    // SECURITY: Track whether current inputText came strictly from speech recognition.
    // Typed text, preset chips, and shared drafts MUST use TxOrigin.TEXT so they can
    // never bypass biometric confirmation via the voice-origin confirmation limit.
    var lastInputWasVoice by remember { mutableStateOf(false) }

    LaunchedEffect(openAssistantTick, initialSharedChannel, initialSharedText) {
        if (openAssistantTick > 0) {
            inputSource = resolveSource(initialSharedChannel, initialSharedText)
            senderLabel = resolveSender(initialSharedChannel)
            if (!initialSharedText.isNullOrEmpty()) {
                inputText = initialSharedText
            }
            lastInputWasVoice = false
        }
    }

    var llmStatus by remember { mutableStateOf<LlmStatus>(LlmStatus.NotLoaded) }
    var llmStats by remember { mutableStateOf<LlmRuntimeStats?>(null) }
    var downloadState by remember { mutableStateOf<ModelDownloadState>(ModelDownloadState.Idle) }
    var modelFilePresent by remember { mutableStateOf(false) }
    var isRunningInference by remember { mutableStateOf(false) }

    var proposal by remember { mutableStateOf<CommandProposal?>(null) }
    var infoBanner by remember { mutableStateOf<String?>(null) }
    var errorMessage by remember { mutableStateOf<String?>(null) }
    var voiceConfirmTarget by remember { mutableStateOf<PendingTransaction?>(null) }
    var voiceConfirmDraft by remember { mutableStateOf("") }

    // Push-to-talk owner voice check state (F8)
    var isRecordingSpeakerCheck by remember { mutableStateOf(false) }
    var speakerCheckBanner by remember { mutableStateOf<String?>(null) }
    val pttActiveFlag = remember { AtomicBoolean(false) }

    fun runAnalyze(
        overrideText: String? = null,
        forceCommandSource: Boolean = false,
        fromVoiceRecognition: Boolean = false
    ) {
        val cardId = activeCard?.id ?: return
        val effectiveText = overrideText ?: inputText
        val effectiveSource = if (forceCommandSource) AssistantInputSource.COMMAND else inputSource
        val effectiveOrigin = if (fromVoiceRecognition || lastInputWasVoice) TxOrigin.VOICE else TxOrigin.TEXT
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
                            core.proposeCommandWithLlmRu(cardId, effectiveText, effectiveOrigin, nowTs)
                        } else {
                            core.proposeCommandRu(cardId, effectiveText, effectiveOrigin, nowTs)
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
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                errorMessage = e.message ?: "Ошибка разбора команды"
            } finally {
                isRunningInference = false
            }
        }
    }

    fun startSpeakerVerifyPtt() {
        pttActiveFlag.set(true)
        isRecordingSpeakerCheck = true
        speakerCheckBanner = "Говорите 1.5–4 сек для проверки голоса владельца..."
        errorMessage = null
        scope.launch {
            try {
                val decision = withContext(Dispatchers.IO) {
                    var resultDecision: SpeakerDecision = SpeakerDecision.NoProfile
                    AudioCapture(maxDurationSeconds = 5).capturePushToTalkInMemory(
                        shouldContinueRecording = { pttActiveFlag.get() },
                        onAudioReady = { pcm ->
                            val emb = SpeakerEmbedder.extractEmbeddingInMemory(pcm)
                            resultDecision = core.speakerVerify(emb, SpeakerEmbedder.DEFAULT_MODEL_ID)
                        }
                    )
                    resultDecision
                }
                speakerCheckBanner = when (decision) {
                    is SpeakerDecision.Owner ->
                        "Голос владельца подтверждён (score=${String.format(Locale.US, "%.2f", decision.score)})"
                    is SpeakerDecision.NotOwner ->
                        "Голос не распознан как владелец (score=${String.format(Locale.US, "%.2f", decision.score)})"
                    is SpeakerDecision.NoProfile -> "Профиль голоса не настроен — задайте в Настройках"
                    is SpeakerDecision.ModelMismatch -> "Модель эмбеддинга изменилась — перезапишите профиль"
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                errorMessage = e.message ?: "Ошибка записи или проверки голоса"
            } finally {
                pttActiveFlag.set(false)
                isRecordingSpeakerCheck = false
            }
        }
    }

    val micPermissionLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.RequestPermission()
    ) { granted ->
        if (granted) {
            startSpeakerVerifyPtt()
        } else {
            errorMessage = "Разрешение на микрофон не выдано"
        }
    }

    fun handleVoiceConfirmationPhrase(pending: PendingTransaction, spoken: String) {
        scope.launch {
            try {
                val nowTs = System.currentTimeMillis() / 1000L
                val decision = withContext(Dispatchers.IO) {
                    core.evaluateVoiceConfirmationPhraseRu(spoken)
                }
                when (decision) {
                    VoiceConfirmationDecision.CONFIRMED -> {
                        val outcome = withContext(Dispatchers.IO) {
                            core.confirmTransfer(
                                pendingTxId = pending.id,
                                targetBank = null,
                                authProof = AuthProof.VoiceConfirmed(signedPayloadHash = pending.payloadHash),
                                nowMs = System.currentTimeMillis()
                            )
                        }
                        proposal = null
                        errorMessage = null
                        when (outcome) {
                            is ConfirmTransferOutcome.DemoExecuted -> {
                                infoBanner = "Голосом подтверждено: ${Money.formatTiyinToUzs(outcome.receipt.amountTiyin)} -> ${pending.recipientDisplay}"
                                onStateUpdated()
                            }
                            is ConfirmTransferOutcome.SmartHandoff -> {
                                onSmartHandoff?.invoke(outcome.instruction)
                                onStateUpdated()
                            }
                        }
                    }
                    VoiceConfirmationDecision.CANCELLED -> {
                        withContext(Dispatchers.IO) {
                            core.cancelPendingTx(pending.id)
                        }
                        proposal = null
                        infoBanner = "Платёж отменён по голосовой команде"
                    }
                    VoiceConfirmationDecision.UNCLEAR -> {
                        errorMessage = "Не удалось однозначно распознать подтверждение. Скажите «Да, оплатить» или нажмите кнопку «Оплатить»."
                    }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                errorMessage = e.message ?: "Ошибка голосового подтверждения"
            }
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
                lastInputWasVoice = true
                runAnalyze(
                    overrideText = heard,
                    forceCommandSource = true,
                    fromVoiceRecognition = true
                )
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
        val (status, stats, present) = withContext(Dispatchers.IO) {
            Triple(
                core.llmStatus(),
                core.llmStats(),
                LocalModelManager.resolveLocalModelFile(context) != null
            )
        }
        llmStatus = status
        llmStats = stats
        modelFilePresent = present
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .statusBarsPadding()
            .navigationBarsPadding()
            .verticalScroll(rememberScrollState())
            .padding(20.dp)
    ) {
        val backDesc = stringResource(R.string.cd_back)
        val settingsDesc = stringResource(R.string.cd_open_settings)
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
                        contentDescription = backDesc
                        role = Role.Button
                    }
                    .clickable { onBack() }
            )
            Text(
                text = stringResource(R.string.assistant_title),
                fontSize = 18.sp,
                fontWeight = FontWeight.Bold
            )
            Text(
                text = "⚙",
                fontSize = 18.sp,
                modifier = Modifier
                    .semantics {
                        contentDescription = settingsDesc
                        role = Role.Button
                    }
                    .clickable { onOpenSettings() }
            )
        }

        Spacer(modifier = Modifier.height(12.dp))

        // Local Qwen3-1.7B Status & Runtime Metrics Panel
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
                    text = "KV: ${st.kvCacheType} | n_ctx=${st.nCtx} | Префикс=${st.prefixTokensCached} ток. | Задержка=${st.lastTotalMs} мс | RAM=${String.format(Locale.US, "%.0f", rssMb)} МиБ",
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
            Row(
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                modifier = Modifier.horizontalScroll(rememberScrollState())
            ) {
                if (modelFilePresent) {
                    if (llmStatus is LlmStatus.Ready) {
                        OutlinedButton(
                            onClick = {
                                scope.launch {
                                    try {
                                        val (status, stats) = withContext(Dispatchers.IO) {
                                            core.llmUnload()
                                            core.llmStatus() to core.llmStats()
                                        }
                                        llmStatus = status
                                        llmStats = stats
                                    } catch (e: CancellationException) {
                                        throw e
                                    } catch (e: Exception) {
                                        errorMessage = e.message ?: "Ошибка выгрузки модели"
                                    }
                                }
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

                if (speakerProfile != null) {
                    OutlinedButton(
                        onClick = {
                            if (isRecordingSpeakerCheck) {
                                pttActiveFlag.set(false)
                            } else {
                                val hasMic = ContextCompat.checkSelfPermission(
                                    context,
                                    Manifest.permission.RECORD_AUDIO
                                ) == PackageManager.PERMISSION_GRANTED
                                if (hasMic) {
                                    startSpeakerVerifyPtt()
                                } else {
                                    micPermissionLauncher.launch(Manifest.permission.RECORD_AUDIO)
                                }
                            }
                        }
                    ) {
                        Text(
                            text = if (isRecordingSpeakerCheck) "⏹ Стоп проверки" else "🎙 Проверить голос владельца",
                            fontSize = 12.sp
                        )
                    }
                }
            }
            speakerCheckBanner?.let { msg ->
                Text(
                    text = msg,
                    fontSize = 11.sp,
                    color = Color(0xFF1E3A8A),
                    modifier = Modifier.padding(top = 6.dp)
                )
            }
        }

        Spacer(modifier = Modifier.height(14.dp))

        // Data source selector
        Text(stringResource(R.string.assistant_source_label), fontSize = 13.sp, color = Color.Gray)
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
                        .semantics {
                            contentDescription = src.labelRu
                            role = Role.Button
                        }
                        .clickable {
                            inputSource = src
                            lastInputWasVoice = false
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

        Text(stringResource(R.string.assistant_presets_label), fontSize = 13.sp, color = Color.Gray)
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
            val prefix = if (src == AssistantInputSource.COMMAND) "" else "[${src.labelRu} $snd]: "
            val presetLabel = "$prefix«$text»"
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(vertical = 3.dp)
                    .clip(RoundedCornerShape(12.dp))
                    .background(Color.White)
                    .semantics {
                        contentDescription = presetLabel
                        role = Role.Button
                    }
                    .clickable {
                        inputSource = src
                        senderLabel = snd
                        inputText = text
                        lastInputWasVoice = false
                    }
                    .padding(10.dp)
            ) {
                Text(presetLabel, fontSize = 12.sp, color = Color(0xFF6536A5))
            }
        }

        Spacer(modifier = Modifier.height(12.dp))

        if (inputSource != AssistantInputSource.COMMAND) {
            OutlinedTextField(
                value = senderLabel,
                onValueChange = {
                    senderLabel = it
                    lastInputWasVoice = false
                },
                label = { Text("Отправитель (${inputSource.labelRu})") },
                modifier = Modifier.fillMaxWidth()
            )
            Spacer(modifier = Modifier.height(8.dp))
        }

        OutlinedTextField(
            value = inputText,
            onValueChange = {
                inputText = it
                lastInputWasVoice = false
            },
            label = { Text(stringResource(R.string.assistant_input_label)) },
            modifier = Modifier.fillMaxWidth()
        )

        Spacer(modifier = Modifier.height(12.dp))

        val voiceInputDesc = stringResource(R.string.cd_voice_input)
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
                    Text(stringResource(R.string.assistant_recognize), color = Color.White)
                }
            }
            OutlinedButton(
                enabled = !isRunningInference && activeCard != null,
                onClick = {
                    val speechIntent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
                        putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                        putExtra(RecognizerIntent.EXTRA_LANGUAGE, "ru-RU")
                        putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true)
                        putExtra(RecognizerIntent.EXTRA_PROMPT, "Узум, скинь папе 50 000 сум")
                    }
                    try {
                        voiceCommandLauncher.launch(speechIntent)
                    } catch (_: ActivityNotFoundException) {
                        errorMessage = "Системный голосовой ввод недоступен на этом устройстве — введите текст или выберите сценарий."
                    }
                },
                shape = RoundedCornerShape(100.dp),
                modifier = Modifier
                    .height(50.dp)
                    .semantics {
                        contentDescription = voiceInputDesc
                        role = Role.Button
                    }
            ) {
                Text(stringResource(R.string.assistant_voice_btn), color = Color(0xFF6536A5))
            }
        }

        Text(
            text = stringResource(R.string.assistant_stt_privacy_note),
            fontSize = 11.sp,
            color = Color(0xFF6B6575),
            modifier = Modifier.padding(top = 6.dp)
        )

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

        val proposalStore = remember(proposal, activeCard?.id) {
            proposal?.let { currentProposal ->
                A2UiSurfaceStore().apply {
                    applyMessages(
                        A2UiProposalMapper.fromCommandProposal(
                            surfaceId = "assistant_proposal",
                            proposal = currentProposal,
                            sourceCardId = activeCard?.id,
                            rawCommandRu = inputText
                        )
                    )
                }
            }
        }

        if (proposalStore != null) {
            A2UiSurfaceView(
                store = proposalStore,
                surfaceId = "assistant_proposal",
                onUserAction = { action ->
                    when (action.name) {
                        "confirm_payment" -> {
                            val tx = (proposal as? CommandProposal.PaymentProposed)?.pendingTx
                            if (tx != null) {
                                launchBiometricConfirmAndExecute(
                                    activity = activity,
                                    scope = scope,
                                    core = core,
                                    pending = tx,
                                    onSmartHandoff = onSmartHandoff,
                                    onSuccess = { msg ->
                                        proposal = null
                                        infoBanner = msg
                                        errorMessage = null
                                        onStateUpdated()
                                    },
                                    onError = { err -> errorMessage = err }
                                )
                            }
                        }
                        "voice_confirm_payment" -> {
                            val tx = (proposal as? CommandProposal.PaymentProposed)?.pendingTx
                            if (tx != null && !tx.requiresBiometric) {
                                voiceConfirmTarget = tx
                                voiceConfirmDraft = ""
                                val speechIntent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
                                    putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                                    putExtra(RecognizerIntent.EXTRA_LANGUAGE, "ru-RU")
                                    putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true)
                                    putExtra(RecognizerIntent.EXTRA_PROMPT, "Скажите «Да, оплатить» или «Отмена»")
                                }
                                try {
                                    voiceConfirmLauncher.launch(speechIntent)
                                } catch (_: ActivityNotFoundException) {
                                    // Fallback dialog already opened
                                }
                            }
                        }
                        "cancel_payment" -> {
                            val pendingId = action.context["pending_tx_id"]?.toString()
                                ?: (proposal as? CommandProposal.PaymentProposed)?.pendingTx?.id
                            if (!pendingId.isNullOrEmpty()) {
                                scope.launch {
                                    try {
                                        withContext(Dispatchers.IO) {
                                            core.cancelPendingTx(pendingId)
                                        }
                                        proposal = null
                                    } catch (e: CancellationException) {
                                        throw e
                                    } catch (e: Exception) {
                                        errorMessage = e.message ?: "Ошибка отмены платежа"
                                    }
                                }
                            } else {
                                proposal = null
                            }
                        }
                        "cancel_proposal" -> {
                            proposal = null
                        }
                        "select_contact" -> {
                            val cardId = activeCard?.id ?: action.context["source_card_id"]?.toString()
                            val contactId = action.context["contact_id"]?.toString()
                            val displayName = action.context["display_name"]?.toString() ?: "получатель"
                            val amountTiyin = (action.context["amount_tiyin"] as? Number)?.toLong()
                                ?: (proposal as? CommandProposal.Disambiguation)?.amountTiyin
                            val currentTier = (proposal as? CommandProposal.Disambiguation)?.tier
                                ?: uniffi.argon_core.ParseTier.Tier0
                            if (cardId != null && !contactId.isNullOrEmpty() && amountTiyin != null) {
                                scope.launch {
                                    try {
                                        val nowTs = System.currentTimeMillis() / 1000L
                                        val pending = withContext(Dispatchers.IO) {
                                            core.createTransferProposalByContactId(
                                                sourceCardId = cardId,
                                                contactId = contactId,
                                                amountTiyin = amountTiyin,
                                                rawSourceText = inputText,
                                                origin = TxOrigin.TEXT,
                                                nowTs = nowTs
                                            )
                                        }
                                        proposal = CommandProposal.PaymentProposed(
                                            pendingTx = pending,
                                            summaryRu = "Подготовлен перевод ${Money.formatTiyinToUzs(amountTiyin)} для «$displayName»",
                                            tier = currentTier
                                        )
                                        errorMessage = null
                                    } catch (e: CancellationException) {
                                        throw e
                                    } catch (e: Exception) {
                                        errorMessage = e.message ?: "Ошибка подготовки перевода"
                                    }
                                }
                            }
                        }
                        "confirm_bill_schedule" -> {
                            val p = proposal as? CommandProposal.BillScheduleProposed
                            if (p != null) {
                                scope.launch {
                                    try {
                                        val nowTs = System.currentTimeMillis() / 1000L
                                        withContext(Dispatchers.IO) {
                                            val nextDueAt = core.computeNextDueAt(p.dueDayOfMonth, nowTs)
                                            core.confirmScheduleBillProposal(
                                                title = p.title,
                                                category = p.category,
                                                recipientDisplay = p.recipientDisplay,
                                                recipientToken = p.recipientToken,
                                                expectedAmountTiyin = p.amountTiyin,
                                                dueDayOfMonth = p.dueDayOfMonth,
                                                nextDueAt = nextDueAt
                                            )
                                        }
                                        proposal = null
                                        infoBanner = "Регулярный платёж «${p.title}» (${p.dueDayOfMonth}-го числа) сохранён."
                                        errorMessage = null
                                        onStateUpdated()
                                    } catch (e: CancellationException) {
                                        throw e
                                    } catch (e: Exception) {
                                        errorMessage = e.message ?: "Ошибка сохранения автоплатежа"
                                    }
                                }
                            }
                        }
                    }
                }
            )
        }

        errorMessage?.let { err ->
            Text(err, color = Color.Red, modifier = Modifier.padding(top = 8.dp))
        }

        Spacer(modifier = Modifier.height(18.dp))

        // Proactive Triggers & Assistant Feed (F5)
        val refreshLabel = stringResource(R.string.assistant_refresh)
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text(
                text = stringResource(R.string.assistant_proactive_header, chatFeed.size),
                fontSize = 14.sp,
                fontWeight = FontWeight.SemiBold,
                color = Color(0xFF222A2A)
            )
            Text(
                text = refreshLabel,
                fontSize = 12.sp,
                color = Color(0xFF6536A5),
                fontWeight = FontWeight.Medium,
                modifier = Modifier
                    .semantics {
                        contentDescription = refreshLabel
                        role = Role.Button
                    }
                    .clickable {
                        scope.launch {
                            try {
                                val nowSec = System.currentTimeMillis() / 1000L
                                withContext(Dispatchers.IO) {
                                    val cardId = activeCard?.id ?: core.listUserCards().firstOrNull()?.id
                                    if (cardId != null) {
                                        core.evaluateDeterministicTriggers(cardId, nowSec)
                                    }
                                }
                                onStateUpdated()
                            } catch (e: CancellationException) {
                                throw e
                            } catch (e: Exception) {
                                errorMessage = e.message ?: "Ошибка проверки триггеров"
                            }
                        }
                    }
            )
        }
        Spacer(modifier = Modifier.height(8.dp))
        if (chatFeed.isEmpty()) {
            Text(
                text = "Активных напоминаний о счетах и аномалиях трат сейчас нет.",
                fontSize = 12.sp,
                color = Color.Gray
            )
        } else {
            chatFeed.forEach { item ->
                key(item.id) {
                    val chatSurfaceId = "chat_${item.id}"
                    val itemStore = remember(item.id, item.bodyText, item.triggerKind) {
                        A2UiSurfaceStore().apply {
                            applyMessages(A2UiProposalMapper.fromChatItem(chatSurfaceId, item))
                        }
                    }
                    SwipeToDismissContainer(
                        dismissKey = item.id,
                        mode = SwipeDismissMode.HORIZONTAL_BOTH,
                        onDismiss = {
                            scope.launch {
                                try {
                                    val nowSec = System.currentTimeMillis() / 1000L
                                    withContext(Dispatchers.IO) {
                                        val targetCardId = activeCard?.id ?: core.listUserCards().firstOrNull()?.id
                                        if (targetCardId != null) {
                                            core.handleChatCardAction(targetCardId, item.id, ChatCardAction.REMIND_LATER, nowSec)
                                        }
                                    }
                                    onStateUpdated()
                                } catch (e: CancellationException) {
                                    throw e
                                } catch (e: Exception) {
                                    errorMessage = e.message ?: "Ошибка скрытия карточки"
                                }
                            }
                        },
                        modifier = Modifier.padding(vertical = 4.dp)
                    ) {
                        A2UiSurfaceView(
                            store = itemStore,
                            surfaceId = chatSurfaceId,
                            onUserAction = { action ->
                                val targetCardId = activeCard?.id ?: return@A2UiSurfaceView
                                when (action.name) {
                                    "chat_pay_now" -> {
                                        scope.launch {
                                            try {
                                                val nowSec = System.currentTimeMillis() / 1000L
                                                val outcome = withContext(Dispatchers.IO) {
                                                    core.handleChatCardAction(
                                                        defaultCardId = targetCardId,
                                                        chatItemId = item.id,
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
                                                            infoBanner = msg
                                                            onStateUpdated()
                                                        },
                                                        onError = { err -> errorMessage = err }
                                                    )
                                                }
                                            } catch (e: CancellationException) {
                                                throw e
                                            } catch (e: Exception) {
                                                errorMessage = e.message ?: "Ошибка оплаты счёта"
                                            }
                                        }
                                    }
                                    "chat_snooze", "chat_dismiss" -> {
                                        scope.launch {
                                            try {
                                                val nowSec = System.currentTimeMillis() / 1000L
                                                withContext(Dispatchers.IO) {
                                                    core.handleChatCardAction(targetCardId, item.id, ChatCardAction.REMIND_LATER, nowSec)
                                                }
                                                onStateUpdated()
                                            } catch (e: CancellationException) {
                                                throw e
                                            } catch (e: Exception) {
                                                errorMessage = e.message ?: "Ошибка откладывания"
                                            }
                                        }
                                    }
                                    "chat_suppress" -> {
                                        scope.launch {
                                            try {
                                                val nowSec = System.currentTimeMillis() / 1000L
                                                withContext(Dispatchers.IO) {
                                                    core.handleChatCardAction(targetCardId, item.id, ChatCardAction.SUPPRESS_SIMILAR, nowSec)
                                                }
                                                onStateUpdated()
                                            } catch (e: CancellationException) {
                                                throw e
                                            } catch (e: Exception) {
                                                errorMessage = e.message ?: "Ошибка скрытия"
                                            }
                                        }
                                    }
                                }
                            }
                        )
                    }
                }
            }
        }

        Spacer(modifier = Modifier.height(16.dp))

        // Scheduled Recurring Bills (F5)
        Text(
            text = stringResource(R.string.assistant_recurring_header, recurringBills.size),
            fontSize = 14.sp,
            fontWeight = FontWeight.SemiBold,
            color = Color(0xFF222A2A)
        )
        Spacer(modifier = Modifier.height(6.dp))
        if (recurringBills.isEmpty()) {
            Text(
                text = "Автонапоминания не настроены. Скажите: «Настрой автоплатёж за свет 120 000 сум 15 числа каждый месяц».",
                fontSize = 12.sp,
                color = Color.Gray
            )
        } else {
            recurringBills.forEach { bill ->
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(vertical = 4.dp)
                        .clip(RoundedCornerShape(12.dp))
                        .background(Color.White)
                        .padding(horizontal = 12.dp, vertical = 10.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text("${bill.title} (${bill.dueDayOfMonth}-го числа)", fontWeight = FontWeight.Medium, fontSize = 13.sp)
                        Text(
                            "${Money.formatTiyinToUzs(bill.expectedAmountTiyin)} • след: ${formatTashkentDateTimeShort(bill.nextDueAt)}",
                            fontSize = 11.sp,
                            color = Color.Gray
                        )
                    }
                    TextButton(
                        onClick = {
                            scope.launch {
                                try {
                                    withContext(Dispatchers.IO) {
                                        core.deleteRecurringBill(bill.id)
                                    }
                                    onStateUpdated()
                                } catch (e: CancellationException) {
                                    throw e
                                } catch (e: Exception) {
                                    errorMessage = e.message ?: "Ошибка удаления счёта"
                                }
                            }
                        }
                    ) {
                        Text(stringResource(R.string.btn_delete), color = Color(0xFFB91C1C), fontSize = 12.sp)
                    }
                }
            }
        }

        Spacer(modifier = Modifier.height(24.dp))
    }

    voiceConfirmTarget?.let { target ->
        AlertDialog(
            onDismissRequest = { voiceConfirmTarget = null },
            title = { Text(stringResource(R.string.assistant_voice_confirm_title)) },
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
                    Text(stringResource(R.string.btn_cancel))
                }
            }
        )
    }
}
