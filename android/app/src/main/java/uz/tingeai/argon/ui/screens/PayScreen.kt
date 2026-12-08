package uz.tingeai.argon.ui.screens

import androidx.compose.foundation.background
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
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import uniffi.argon_core.ArgonCore
import uniffi.argon_core.Card
import uniffi.argon_core.ContactRecord
import uniffi.argon_core.RailMode
import uz.tingeai.argon.R
import uz.tingeai.argon.payments.VerifiedBankRegistry
import uz.tingeai.argon.ui.components.FigmaAssetAvatar
import uz.tingeai.argon.ui.components.parseUzsToTiyinChecked
import uz.tingeai.argon.util.Money

@Composable
internal fun PayScreen(
    core: ArgonCore,
    cards: List<Card>,
    activeCardIndex: Int,
    contacts: List<ContactRecord>,
    railMode: RailMode = RailMode.SMART_HANDOFF,
    onSelectCardIndex: (Int) -> Unit,
    onBack: () -> Unit,
    onSendTransfer: (String, String, Long, String, String?) -> Unit,
    onStateUpdated: () -> Unit,
    onBannerMessage: (String) -> Unit,
    onError: (String) -> Unit
) {
    val currentCard = cards.getOrNull(activeCardIndex)
    val backCd = stringResource(R.string.cd_back)
    val manageContactsCd = stringResource(R.string.cd_manage_contacts)
    val switchCardCd = stringResource(R.string.cd_switch_card)
    val backspaceCd = stringResource(R.string.cd_backspace)
    val deleteContactCd = stringResource(R.string.cd_delete_contact)

    if (currentCard == null) {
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
                    .statusBarsPadding()
                    .navigationBarsPadding()
            ) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(60.dp)
                        .padding(horizontal = 25.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(
                        text = "‹",
                        fontSize = 28.sp,
                        color = Color(0xFF101010),
                        fontWeight = FontWeight.Light,
                        modifier = Modifier
                            .semantics {
                                contentDescription = backCd
                                role = Role.Button
                            }
                            .clickable { onBack() }
                    )
                    Text(
                        text = stringResource(R.string.pay_title),
                        fontSize = 15.sp,
                        color = Color(0xFF101010),
                        fontWeight = FontWeight.Normal
                    )
                    Text(text = "", fontSize = 20.sp)
                }
                Box(
                    modifier = Modifier.fillMaxSize(),
                    contentAlignment = Alignment.Center
                ) {
                    Text(
                        text = stringResource(R.string.pay_add_card_prompt),
                        fontSize = 15.sp,
                        color = Color(0xFF3E3A47),
                        fontWeight = FontWeight.Medium
                    )
                }
            }
        }
        return
    }
    val scope = rememberCoroutineScope()
    var selectedContactIdx by remember(contacts.size) {
        mutableIntStateOf(0.coerceAtMost((contacts.size - 1).coerceAtLeast(0)))
    }
    val recipient = contacts.getOrNull(selectedContactIdx)
    var amountUzsDigits by remember { mutableStateOf("50000") }
    var note by remember { mutableStateOf("") }
    var selectedBankChoice by remember { mutableStateOf<String?>(null) }
    var showNoteEditor by remember { mutableStateOf(false) }
    var showContactsManager by remember { mutableStateOf(false) }

    val amountTiyin = parseUzsToTiyinChecked(amountUzsDigits) ?: 0L
    val isInsufficient = amountTiyin > currentCard.balanceTiyin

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
                .statusBarsPadding()
                .navigationBarsPadding()
        ) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(60.dp)
                    .padding(horizontal = 25.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(
                    text = "‹",
                    fontSize = 28.sp,
                    color = Color(0xFF101010),
                    fontWeight = FontWeight.Light,
                    modifier = Modifier
                        .semantics {
                            contentDescription = backCd
                            role = Role.Button
                        }
                        .clickable { onBack() }
                )
                Text(
                    text = stringResource(R.string.pay_title),
                    fontSize = 15.sp,
                    color = Color(0xFF101010),
                    fontWeight = FontWeight.Normal
                )
                Text(
                    text = "👥",
                    fontSize = 20.sp,
                    color = Color(0xFF101010),
                    modifier = Modifier
                        .semantics {
                            contentDescription = manageContactsCd
                            role = Role.Button
                        }
                        .clickable { showContactsManager = true }
                )
            }

            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .weight(1f, fill = false)
                    .padding(horizontal = 12.dp, vertical = 4.dp)
                    .clip(RoundedCornerShape(40.dp))
                    .background(Color.White)
                    .padding(horizontal = 20.dp, vertical = 20.dp)
            ) {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .verticalScroll(rememberScrollState()),
                    horizontalAlignment = Alignment.CenterHorizontally
                ) {
                    Box(
                        modifier = Modifier
                            .clip(RoundedCornerShape(100.dp))
                            .background(Color(0xFF151515))
                            .semantics {
                                contentDescription = switchCardCd
                                role = Role.Button
                            }
                            .clickable {
                                if (cards.isNotEmpty()) {
                                    onSelectCardIndex((activeCardIndex + 1) % cards.size)
                                }
                            }
                            .padding(horizontal = 15.dp, vertical = 8.dp)
                    ) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            Text("💳", fontSize = 12.sp)
                            Text(
                                text = "${currentCard.issuerName ?: "Card"} •••• ${currentCard.cardLast4}",
                                color = Color.White,
                                fontSize = 12.sp,
                                fontWeight = FontWeight.Medium
                            )
                            Text("⌵", color = Color.White, fontSize = 11.sp)
                        }
                    }

                    Spacer(modifier = Modifier.height(16.dp))

                    val changeRecipientLabel = stringResource(R.string.pay_change_recipient)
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
                                    fallbackEmoji = "👤",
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
                                text = changeRecipientLabel,
                                fontSize = 14.sp,
                                color = Color(0xFF6536A5),
                                fontWeight = FontWeight.Medium,
                                modifier = Modifier
                                    .semantics {
                                        contentDescription = changeRecipientLabel
                                        role = Role.Button
                                    }
                                    .clickable {
                                        if (contacts.isNotEmpty()) {
                                            selectedContactIdx = (selectedContactIdx + 1) % contacts.size
                                        }
                                    }
                            )
                        }
                    } else {
                        Text(
                            text = stringResource(R.string.pay_no_contacts),
                            fontSize = 13.sp,
                            color = Color(0xFF858187),
                            modifier = Modifier
                                .semantics {
                                    contentDescription = manageContactsCd
                                    role = Role.Button
                                }
                                .clickable { showContactsManager = true }
                        )
                    }

                    Spacer(modifier = Modifier.height(18.dp))

                    // Real UZS display & active card balance
                    Text(
                        text = Money.formatTiyinToUzs(amountTiyin),
                        fontSize = 36.sp,
                        fontWeight = FontWeight.SemiBold,
                        letterSpacing = (-1).sp,
                        color = if (isInsufficient) Color(0xFFB91C1C) else Color(0xFF101010)
                    )
                    Text(
                        text = if (isInsufficient) {
                            stringResource(
                                R.string.pay_insufficient_funds,
                                Money.formatTiyinToUzs(currentCard.balanceTiyin)
                            )
                        } else {
                            stringResource(
                                R.string.pay_card_balance,
                                Money.formatTiyinToUzs(currentCard.balanceTiyin)
                            )
                        },
                        fontSize = 13.sp,
                        color = if (isInsufficient) Color(0xFFB91C1C) else Color(0xFF858187),
                        fontWeight = FontWeight.Normal
                    )

                    Spacer(modifier = Modifier.height(12.dp))

                    // Quick UZS preset chips
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .horizontalScroll(rememberScrollState()),
                        horizontalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        listOf("25000", "50000", "100000", "250000").forEach { preset ->
                            val label = "${preset.toLong() / 1000}к"
                            Box(
                                modifier = Modifier
                                    .clip(RoundedCornerShape(16.dp))
                                    .background(if (amountUzsDigits == preset) Color(0xFFEDE5FA) else Color(0xFFF8F7F9))
                                    .semantics {
                                        contentDescription = label
                                        role = Role.Button
                                    }
                                    .clickable { amountUzsDigits = preset }
                                    .padding(horizontal = 12.dp, vertical = 6.dp)
                            ) {
                                Text(
                                    text = label,
                                    fontSize = 12.sp,
                                    color = if (amountUzsDigits == preset) Color(0xFF6536A5) else Color(0xFF101010),
                                    fontWeight = FontWeight.Medium
                                )
                            }
                        }
                    }

                    Spacer(modifier = Modifier.height(12.dp))

                    // Clickable / Editable Note
                    val addCommentLabel = stringResource(R.string.pay_add_comment)
                    if (showNoteEditor) {
                        OutlinedTextField(
                            value = note,
                            onValueChange = { note = it },
                            label = { Text(stringResource(R.string.pay_comment_label)) },
                            singleLine = true,
                            trailingIcon = {
                                TextButton(onClick = { showNoteEditor = false }) {
                                    Text(stringResource(R.string.btn_ok))
                                }
                            },
                            modifier = Modifier.fillMaxWidth()
                        )
                    } else {
                        Box(
                            modifier = Modifier
                                .fillMaxWidth()
                                .height(48.dp)
                                .clip(RoundedCornerShape(18.dp))
                                .background(Color(0xFFF8F7F9))
                                .semantics {
                                    contentDescription = addCommentLabel
                                    role = Role.Button
                                }
                                .clickable { showNoteEditor = true }
                                .padding(horizontal = 16.dp),
                            contentAlignment = Alignment.CenterStart
                        ) {
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(8.dp)
                            ) {
                                Text("💬", fontSize = 14.sp)
                                Text(
                                    text = if (note.isEmpty()) addCommentLabel else note,
                                    color = if (note.isEmpty()) Color(0xFF858187) else Color(0xFF101010),
                                    fontSize = 14.sp
                                )
                            }
                        }
                    }

                    Spacer(modifier = Modifier.height(12.dp))

                    val keys = listOf(
                        listOf("1", "2", "3"),
                        listOf("4", "5", "6"),
                        listOf("7", "8", "9"),
                        listOf("000", "0", "⌫")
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
                                    val keyCd = if (key == "⌫") backspaceCd else stringResource(R.string.cd_pin_digit, key)
                                    Box(
                                        modifier = Modifier
                                            .weight(1f)
                                            .height(44.dp)
                                            .clip(RoundedCornerShape(16.dp))
                                            .background(
                                                if (key == "⌫") Color.Transparent else Color(0xFFF8F7F9)
                                            )
                                            .semantics {
                                                contentDescription = keyCd
                                                role = Role.Button
                                            }
                                            .clickable {
                                                if (key == "⌫") {
                                                    if (amountUzsDigits.isNotEmpty()) {
                                                        amountUzsDigits = amountUzsDigits.dropLast(1)
                                                    }
                                                } else if (amountUzsDigits.length + key.length <= 10) {
                                                    val next = (amountUzsDigits + key).trimStart('0')
                                                    amountUzsDigits = next.ifEmpty { "" }
                                                }
                                            },
                                        contentAlignment = Alignment.Center
                                    ) {
                                        Text(
                                            text = key,
                                            fontSize = if (key == "000") 16.sp else 22.sp,
                                            color = Color(0xFF101010),
                                            fontWeight = FontWeight.Normal
                                        )
                                    }
                                }
                            }
                        }
                    }

                    Spacer(modifier = Modifier.height(14.dp))

                    if (railMode == RailMode.SMART_HANDOFF) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .horizontalScroll(rememberScrollState()),
                            horizontalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            val bankChoices = listOf<Pair<String?, String>>(
                                null to "Авто"
                            ) + VerifiedBankRegistry.allBanks.map { it.displayName to it.displayName }
                            bankChoices.forEach { (value, label) ->
                                val isSelected = selectedBankChoice == value
                                Box(
                                    modifier = Modifier
                                        .clip(RoundedCornerShape(16.dp))
                                        .background(if (isSelected) Color(0xFF151515) else Color(0xFFF4F1FA))
                                        .semantics {
                                            contentDescription = label
                                            role = Role.Button
                                        }
                                        .clickable { selectedBankChoice = value }
                                        .padding(horizontal = 12.dp, vertical = 6.dp)
                                ) {
                                    Text(
                                        text = label,
                                        fontSize = 12.sp,
                                        color = if (isSelected) Color.White else Color(0xFF3E3A47),
                                        fontWeight = FontWeight.Medium
                                    )
                                }
                            }
                        }
                        Spacer(modifier = Modifier.height(10.dp))
                    }

                    val canSend = recipient != null && amountTiyin > 0L && !isInsufficient
                    val sendLabel = if (recipient != null) {
                        stringResource(R.string.pay_send_amount, Money.formatTiyinToUzs(amountTiyin))
                    } else {
                        stringResource(R.string.pay_select_recipient)
                    }
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(52.dp)
                            .clip(RoundedCornerShape(100.dp))
                            .background(if (canSend) Color(0xFF151515) else Color(0xFFBDB9C2))
                            .semantics {
                                contentDescription = sendLabel
                                role = Role.Button
                            }
                            .clickable(enabled = canSend) {
                                if (recipient != null && amountTiyin > 0L) {
                                    val resolvedTargetBank = selectedBankChoice
                                        ?: VerifiedBankRegistry.findByNameOrPackage(currentCard.issuerName)?.displayName
                                    onSendTransfer(currentCard.id, recipient.id, amountTiyin, note, resolvedTargetBank)
                                }
                            },
                        contentAlignment = Alignment.Center
                    ) {
                        Text(
                            text = sendLabel,
                            color = Color.White,
                            fontSize = 15.sp,
                            fontWeight = FontWeight.Medium
                        )
                    }
                }
            }
        }
    }

    // Contacts Management Modal
    if (showContactsManager) {
        var newName by remember { mutableStateOf("") }
        var newPan by remember { mutableStateOf("") }
        var newAliases by remember { mutableStateOf("") }

        AlertDialog(
            onDismissRequest = { showContactsManager = false },
            title = { Text(stringResource(R.string.pay_contacts_title)) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    LazyColumn(
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(150.dp),
                        verticalArrangement = Arrangement.spacedBy(6.dp)
                    ) {
                        items(contacts, key = { it.id }) { c ->
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clip(RoundedCornerShape(10.dp))
                                    .background(Color(0xFFF6F4F9))
                                    .padding(horizontal = 10.dp, vertical = 8.dp),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Column(modifier = Modifier.weight(1f)) {
                                    Text(c.displayName, fontWeight = FontWeight.SemiBold, fontSize = 13.sp)
                                    Text(
                                        "${c.cardPanMasked} (${c.aliasesRu.take(3).joinToString()})",
                                        fontSize = 11.sp,
                                        color = Color.Gray
                                    )
                                }
                                Text(
                                    text = "✕",
                                    color = Color(0xFFB91C1C),
                                    fontWeight = FontWeight.Bold,
                                    modifier = Modifier
                                        .semantics {
                                            contentDescription = "$deleteContactCd ${c.displayName}"
                                            role = Role.Button
                                        }
                                        .clickable {
                                            scope.launch {
                                                try {
                                                    withContext(Dispatchers.IO) {
                                                        core.deleteContact(c.id)
                                                    }
                                                    onStateUpdated()
                                                } catch (e: CancellationException) {
                                                    throw e
                                                } catch (e: Exception) {
                                                    onError(e.message ?: "Не удалось удалить контакт")
                                                }
                                            }
                                        }
                                        .padding(4.dp)
                                )
                            }
                        }
                    }

                    OutlinedTextField(
                        value = newName,
                        onValueChange = { newName = it },
                        label = { Text("Имя (напр. Азиз)") },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth()
                    )
                    OutlinedTextField(
                        value = newPan,
                        onValueChange = { newPan = it },
                        label = { Text("Номер карты (16 цифр, Luhn)") },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth()
                    )
                    OutlinedTextField(
                        value = newAliases,
                        onValueChange = { newAliases = it },
                        label = { Text("Алиасы через запятую") },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth()
                    )
                }
            },
            confirmButton = {
                Button(
                    colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF6536A5)),
                    onClick = {
                        val name = newName.trim()
                        val pan = newPan.trim()
                        if (name.isEmpty() || pan.isEmpty()) {
                            onError("Укажите имя и номер карты получателя")
                            return@Button
                        }
                        val aliases = newAliases
                            .split(',')
                            .map { it.trim() }
                            .filter { it.isNotEmpty() }
                            .ifEmpty { listOf(name.lowercase()) }
                        scope.launch {
                            try {
                                val nowSec = System.currentTimeMillis() / 1000L
                                val suffix = pan.filter(Char::isDigit).takeLast(4).ifEmpty { "card" }
                                withContext(Dispatchers.IO) {
                                    core.addContactWithAliases(
                                        displayName = name,
                                        rawCardPan = pan,
                                        cardToken = "tok_${suffix}_${nowSec}",
                                        aliasesRu = aliases,
                                        nowTs = nowSec
                                    )
                                }
                                newName = ""
                                newPan = ""
                                newAliases = ""
                                onBannerMessage("Контакт «$name» добавлен (PAN замаскирован)")
                                onStateUpdated()
                            } catch (e: CancellationException) {
                                throw e
                            } catch (e: Exception) {
                                onError(e.message ?: "Проверьте номер карты (Луна)")
                            }
                        }
                    }
                ) {
                    Text(stringResource(R.string.btn_add), color = Color.White)
                }
            },
            dismissButton = {
                OutlinedButton(onClick = { showContactsManager = false }) { Text(stringResource(R.string.btn_close)) }
            }
        )
    }
}
