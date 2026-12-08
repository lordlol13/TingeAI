package uz.tingeai.argon.ui.screens

import androidx.biometric.BiometricManager
import androidx.biometric.BiometricPrompt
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
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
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
import androidx.core.content.ContextCompat
import androidx.fragment.app.FragmentActivity
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import uz.tingeai.argon.R
import uz.tingeai.argon.security.AppLockManager
import uz.tingeai.argon.security.PinVerifyResult

enum class PinLockMode {
    UNLOCK,
    SETUP
}

@Composable
internal fun PinLockScreen(
    mode: PinLockMode,
    onUnlocked: () -> Unit,
    onPinCreated: () -> Unit,
    onSkipDemoMode: () -> Unit
) {
    val context = LocalContext.current
    val activity = context as? FragmentActivity
    val scope = rememberCoroutineScope()

    var enteredDigits by remember(mode) { mutableStateOf("") }
    var firstSetupPin by remember(mode) { mutableStateOf<String?>(null) }
    var isProcessing by remember { mutableStateOf(false) }
    var errorMessage by remember(mode) { mutableStateOf<String?>(null) }
    var lockoutRemainingMs by remember(mode) { mutableLongStateOf(0L) }

    val canUseBiometrics = remember(activity, mode) {
        if (mode != PinLockMode.UNLOCK || activity == null) {
            false
        } else {
            val status = BiometricManager.from(activity).canAuthenticate(
                BiometricManager.Authenticators.BIOMETRIC_STRONG or
                    BiometricManager.Authenticators.DEVICE_CREDENTIAL
            )
            status == BiometricManager.BIOMETRIC_SUCCESS
        }
    }

    LaunchedEffect(mode) {
        if (mode == PinLockMode.UNLOCK) {
            lockoutRemainingMs = withContext(Dispatchers.IO) {
                AppLockManager.getLockoutRemainingMs(context)
            }
        }
    }

    LaunchedEffect(lockoutRemainingMs) {
        if (lockoutRemainingMs > 0L) {
            delay(1000L)
            lockoutRemainingMs = withContext(Dispatchers.IO) {
                AppLockManager.getLockoutRemainingMs(context)
            }
        }
    }

    val mismatchErrorStr = stringResource(R.string.pin_mismatch_error)
    val wrongPinErrorStr = stringResource(R.string.pin_wrong_error)
    val bioTitle = stringResource(R.string.pin_biometric_prompt_title)
    val bioSubtitle = stringResource(R.string.pin_biometric_prompt_subtitle)

    fun launchBiometricUnlock() {
        val host = activity ?: return
        val executor = ContextCompat.getMainExecutor(host)
        val prompt = BiometricPrompt(
            host,
            executor,
            object : BiometricPrompt.AuthenticationCallback() {
                override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
                    scope.launch {
                        withContext(Dispatchers.IO) {
                            AppLockManager.resetLockoutOnBiometricSuccess(context)
                        }
                        onUnlocked()
                    }
                }

                override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
                    if (errorCode != BiometricPrompt.ERROR_USER_CANCELED &&
                        errorCode != BiometricPrompt.ERROR_NEGATIVE_BUTTON
                    ) {
                        errorMessage = errString.toString()
                    }
                }
            }
        )
        val promptInfo = BiometricPrompt.PromptInfo.Builder()
            .setTitle(bioTitle)
            .setSubtitle(bioSubtitle)
            .setAllowedAuthenticators(
                BiometricManager.Authenticators.BIOMETRIC_STRONG or
                    BiometricManager.Authenticators.DEVICE_CREDENTIAL
            )
            .build()
        prompt.authenticate(promptInfo)
    }

    fun handleCompletePin(pin: String) {
        if (isProcessing) return
        isProcessing = true
        errorMessage = null

        when (mode) {
            PinLockMode.UNLOCK -> {
                scope.launch {
                    try {
                        val result = withContext(Dispatchers.Default) {
                            AppLockManager.verifyPin(context, pin)
                        }
                        when (result) {
                            is PinVerifyResult.Success,
                            is PinVerifyResult.NotConfigured -> {
                                enteredDigits = ""
                                onUnlocked()
                            }
                            is PinVerifyResult.WrongPin -> {
                                enteredDigits = ""
                                lockoutRemainingMs = result.lockoutRemainingMs
                                errorMessage = if (result.lockoutRemainingMs > 0L) {
                                    null
                                } else {
                                    "$wrongPinErrorStr (${result.remainingBeforeLockout})"
                                }
                            }
                            is PinVerifyResult.LockedOut -> {
                                enteredDigits = ""
                                lockoutRemainingMs = result.lockoutRemainingMs
                            }
                            is PinVerifyResult.InvalidFormat -> {
                                enteredDigits = ""
                                errorMessage = result.reason
                            }
                        }
                    } catch (e: CancellationException) {
                        throw e
                    } catch (e: Exception) {
                        enteredDigits = ""
                        errorMessage = e.message ?: wrongPinErrorStr
                    } finally {
                        isProcessing = false
                    }
                }
            }

            PinLockMode.SETUP -> {
                val first = firstSetupPin
                if (first == null) {
                    firstSetupPin = pin
                    enteredDigits = ""
                    isProcessing = false
                } else if (first != pin) {
                    firstSetupPin = null
                    enteredDigits = ""
                    errorMessage = mismatchErrorStr
                    isProcessing = false
                } else {
                    scope.launch {
                        try {
                            withContext(Dispatchers.IO) {
                                AppLockManager.setPin(context, pin)
                            }
                            enteredDigits = ""
                            firstSetupPin = null
                            onPinCreated()
                        } catch (e: CancellationException) {
                            throw e
                        } catch (e: Exception) {
                            firstSetupPin = null
                            enteredDigits = ""
                            errorMessage = e.message ?: mismatchErrorStr
                        } finally {
                            isProcessing = false
                        }
                    }
                }
            }
        }
    }

    val isLockedOut = mode == PinLockMode.UNLOCK && lockoutRemainingMs > 0L
    val lockoutSecs = ((lockoutRemainingMs + 999L) / 1000L).toInt().coerceAtLeast(1)

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(
                brush = Brush.verticalGradient(
                    colors = listOf(Color(0xFF7000FF), Color(0xFF4B00B5), Color(0xFF1D1036))
                )
            )
            .statusBarsPadding()
            .navigationBarsPadding()
            .padding(horizontal = 24.dp, vertical = 20.dp),
        contentAlignment = Alignment.Center
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .widthIn(max = 360.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(14.dp)
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                Text(
                    text = stringResource(R.string.app_name),
                    color = Color.White,
                    fontSize = 30.sp,
                    fontWeight = FontWeight.ExtraBold,
                    letterSpacing = (-1).sp
                )
                if (mode == PinLockMode.SETUP) {
                    Text(
                        text = stringResource(R.string.demo_mode_badge),
                        color = Color(0xFFFFF7ED),
                        fontSize = 11.sp,
                        fontWeight = FontWeight.Bold,
                        modifier = Modifier
                            .clip(RoundedCornerShape(8.dp))
                            .background(Color(0xFFD97706))
                            .padding(horizontal = 8.dp, vertical = 3.dp)
                    )
                }
            }

            Text(
                text = if (mode == PinLockMode.UNLOCK) {
                    stringResource(R.string.pin_unlock_title)
                } else {
                    stringResource(R.string.pin_setup_title)
                },
                color = Color.White,
                fontSize = 20.sp,
                fontWeight = FontWeight.SemiBold,
                textAlign = TextAlign.Center
            )

            Text(
                text = when {
                    mode == PinLockMode.UNLOCK -> stringResource(R.string.pin_unlock_subtitle)
                    firstSetupPin == null -> stringResource(R.string.pin_setup_subtitle)
                    else -> stringResource(R.string.pin_confirm_subtitle)
                },
                color = Color.White.copy(alpha = 0.82f),
                fontSize = 13.sp,
                textAlign = TextAlign.Center
            )

            Spacer(modifier = Modifier.height(6.dp))

            // 6-dot PIN progress indicator
            Row(
                horizontalArrangement = Arrangement.spacedBy(14.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                repeat(AppLockManager.PIN_LENGTH) { idx ->
                    val filled = idx < enteredDigits.length
                    Box(
                        modifier = Modifier
                            .size(16.dp)
                            .clip(CircleShape)
                            .background(
                                when {
                                    errorMessage != null || isLockedOut -> Color(0xFFFCA5A5).copy(alpha = 0.45f)
                                    filled -> Color.White
                                    else -> Color.White.copy(alpha = 0.22f)
                                }
                            )
                            .border(
                                width = 1.dp,
                                color = Color.White.copy(alpha = 0.7f),
                                shape = CircleShape
                            )
                    )
                }
            }

            // Status / error message area
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(36.dp),
                contentAlignment = Alignment.Center
            ) {
                val activeError = when {
                    isLockedOut -> stringResource(R.string.pin_locked_out, lockoutSecs)
                    errorMessage != null -> errorMessage
                    else -> null
                }
                if (activeError != null) {
                    Text(
                        text = activeError,
                        color = Color(0xFFFFD6D6),
                        fontSize = 12.sp,
                        fontWeight = FontWeight.Medium,
                        textAlign = TextAlign.Center
                    )
                }
            }

            // 3x4 PIN Keypad
            val backspaceCd = stringResource(R.string.cd_backspace)
            val biometricCd = stringResource(R.string.cd_pin_biometric)
            val resetLabel = stringResource(R.string.pin_reset_input)

            val rows = listOf(
                listOf("1", "2", "3"),
                listOf("4", "5", "6"),
                listOf("7", "8", "9"),
                listOf(if (canUseBiometrics) "BIO" else "CLR", "0", "⌫")
            )

            Column(
                modifier = Modifier.fillMaxWidth(),
                verticalArrangement = Arrangement.spacedBy(12.dp)
            ) {
                rows.forEach { rowKeys ->
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceEvenly,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        rowKeys.forEach { key ->
                            val isSpecial = key == "BIO" || key == "CLR" || key == "⌫"
                            val keyCd = when (key) {
                                "BIO" -> biometricCd
                                "CLR" -> resetLabel
                                "⌫" -> backspaceCd
                                else -> stringResource(R.string.cd_pin_digit, key)
                            }
                            val keyEnabled = !isProcessing && (key == "BIO" || !isLockedOut)
                            Box(
                                modifier = Modifier
                                    .size(72.dp)
                                    .clip(CircleShape)
                                    .background(
                                        if (isSpecial) Color.White.copy(alpha = 0.10f)
                                        else Color.White.copy(alpha = 0.18f)
                                    )
                                    .semantics {
                                        contentDescription = keyCd
                                        role = Role.Button
                                    }
                                    .clickable(enabled = keyEnabled) {
                                        when (key) {
                                            "BIO" -> launchBiometricUnlock()
                                            "CLR" -> {
                                                enteredDigits = ""
                                                firstSetupPin = null
                                                errorMessage = null
                                            }
                                            "⌫" -> {
                                                if (enteredDigits.isNotEmpty()) {
                                                    enteredDigits = enteredDigits.dropLast(1)
                                                }
                                            }
                                            else -> {
                                                if (enteredDigits.length < AppLockManager.PIN_LENGTH) {
                                                    errorMessage = null
                                                    val next = enteredDigits + key
                                                    enteredDigits = next
                                                    if (next.length == AppLockManager.PIN_LENGTH) {
                                                        handleCompletePin(next)
                                                    }
                                                }
                                            }
                                        }
                                    },
                                contentAlignment = Alignment.Center
                            ) {
                                Text(
                                    text = when (key) {
                                        "BIO" -> "🔒"
                                        "CLR" -> "C"
                                        else -> key
                                    },
                                    color = if (keyEnabled) Color.White else Color.White.copy(alpha = 0.35f),
                                    fontSize = if (key == "CLR") 18.sp else 26.sp,
                                    fontWeight = FontWeight.Medium
                                )
                            }
                        }
                    }
                }
            }

            Spacer(modifier = Modifier.height(6.dp))

            if (mode == PinLockMode.UNLOCK && canUseBiometrics) {
                OutlinedButton(
                    onClick = { launchBiometricUnlock() },
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Text(
                        text = stringResource(R.string.pin_biometric_btn),
                        color = Color.White,
                        fontWeight = FontWeight.Medium
                    )
                }
            }

            if (mode == PinLockMode.SETUP) {
                TextButton(
                    enabled = !isProcessing,
                    onClick = {
                        scope.launch {
                            withContext(Dispatchers.IO) {
                                AppLockManager.setDemoModeSkipped(context, true)
                            }
                            onSkipDemoMode()
                        }
                    }
                ) {
                    Text(
                        text = stringResource(R.string.pin_skip_demo),
                        color = Color(0xFFE9D5FF),
                        fontSize = 14.sp,
                        fontWeight = FontWeight.Medium
                    )
                }
            }
        }
    }
}
