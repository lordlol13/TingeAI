package uz.tingeai.argon.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import uz.tingeai.argon.R
import uz.tingeai.argon.payments.SmartHandoffResult
import uz.tingeai.argon.payments.VerifiedBankApp
import uz.tingeai.argon.util.Money

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun BankPickerSheet(
    pickerState: SmartHandoffResult.NeedsBankPicker,
    onSelectBank: (VerifiedBankApp) -> Unit,
    onOpenPlayStore: (String) -> Unit,
    onDismiss: () -> Unit
) {
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    val amountFormatted = "${Money.formatWithSpaces(pickerState.request.amountUzs)} UZS"

    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = sheetState,
        containerColor = Color.White
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .padding(horizontal = 20.dp, vertical = 8.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp)
        ) {
            Text(
                text = stringResource(R.string.bank_picker_title),
                fontSize = 18.sp,
                fontWeight = FontWeight.Bold,
                color = Color(0xFF101010)
            )
            Text(
                text = stringResource(R.string.bank_picker_subtitle, amountFormatted),
                fontSize = 13.sp,
                fontWeight = FontWeight.Medium,
                color = Color(0xFF1B5E20)
            )
            pickerState.targetBankApp?.let { missingBank ->
                Text(
                    text = stringResource(R.string.bank_picker_target_missing, missingBank.displayName),
                    fontSize = 12.sp,
                    color = Color(0xFF5D5964)
                )
            }

            if (pickerState.installedBanks.isEmpty()) {
                Text(
                    text = stringResource(R.string.bank_picker_none_installed),
                    fontSize = 13.sp,
                    color = Color(0xFF858187),
                    modifier = Modifier.padding(vertical = 8.dp)
                )
            } else {
                pickerState.installedBanks.forEach { bank ->
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(14.dp))
                            .background(Color(0xFFF6F5FA))
                            .semantics { role = Role.Button }
                            .clickable { onSelectBank(bank) }
                            .padding(horizontal = 14.dp, vertical = 12.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                text = bank.displayName,
                                fontSize = 15.sp,
                                fontWeight = FontWeight.SemiBold,
                                color = Color(0xFF101010)
                            )
                            Text(
                                text = bank.packageName,
                                fontSize = 11.sp,
                                color = Color(0xFF858187)
                            )
                        }
                        Text(
                            text = stringResource(R.string.bank_picker_open_app),
                            fontSize = 13.sp,
                            fontWeight = FontWeight.SemiBold,
                            color = Color(0xFF6536A5)
                        )
                    }
                }
            }

            pickerState.playStorePackageName?.let { playPkg ->
                val targetName = pickerState.targetBankApp?.displayName ?: playPkg
                OutlinedButton(
                    onClick = { onOpenPlayStore(playPkg) },
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Text(
                        text = stringResource(R.string.bank_picker_google_play, targetName),
                        fontSize = 13.sp,
                        color = Color(0xFF6536A5)
                    )
                }
            }

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.End
            ) {
                TextButton(onClick = onDismiss) {
                    Text(stringResource(R.string.btn_close))
                }
            }
            Spacer(modifier = Modifier.height(8.dp))
        }
    }
}
