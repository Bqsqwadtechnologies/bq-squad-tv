package com.bqsqwad.tv.ui.screens
import android.content.Context
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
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
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.Checkbox
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.credentials.CredentialManager
import androidx.credentials.GetCredentialRequest
import androidx.credentials.exceptions.GetCredentialCancellationException
import androidx.credentials.exceptions.GetCredentialException
import androidx.credentials.exceptions.NoCredentialException
import com.bqsqwad.tv.data.auth.AuthRepository
import com.bqsqwad.tv.domain.auth.PasswordRules
import com.bqsqwad.tv.ui.ErrorMessages
import com.bqsqwad.tv.ui.components.PosterWall
import com.bqsqwad.tv.ui.theme.BqSqwadTvTheme
import com.google.android.libraries.identity.googleid.GetGoogleIdOption
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential
import kotlinx.coroutines.launch

@Composable
fun SignInScreen(onAuthenticated: () -> Unit) {
    val context = LocalContext.current
    val uriHandler = LocalUriHandler.current
    val repository = remember { AuthRepository() }
    val scope = rememberCoroutineScope()
    var email by remember { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    var verificationCode by remember { mutableStateOf("") }
    var createAccount by remember { mutableStateOf(false) }
    var verificationPending by remember { mutableStateOf(false) }
    var legalAcceptancePending by remember { mutableStateOf(false) }
    var legalConsentChecked by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var message by remember { mutableStateOf<String?>(null) }
    var googleClientId by remember { mutableStateOf(repository.cachedGoogleWebClientId()) }
    var googleConfigLoading by remember { mutableStateOf(googleClientId.isBlank()) }
    var googleConfigError by remember { mutableStateOf(false) }

    fun loadGoogleConfig() {
        scope.launch {
            googleConfigLoading = true
            googleConfigError = false
            runCatching { repository.googleWebClientId() }
                .onSuccess { googleClientId = it }
                .onFailure {
                    googleConfigError = true
                    googleClientId = ""
                }
            googleConfigLoading = false
        }
    }

    LaunchedEffect(Unit) { if (googleClientId.isBlank()) loadGoogleConfig() }

    suspend fun continueAfterLegalCheck() {
        // A slow check never keeps the viewer stuck on "Please wait".
        val needsLegal =
            kotlinx.coroutines.withTimeoutOrNull(8_000) { runCatching { repository.needsLegalAcceptance() }.getOrNull() } ?: false
        if (needsLegal) {
            legalAcceptancePending = true
            legalConsentChecked = false
        } else {
            onAuthenticated()
        }
    }

    // Cinematic poster wall behind the form; the form sits on a frosted dark panel.
    Box(
        modifier =
            Modifier
                .fillMaxSize()
                .background(Color(0xFF020617)),
    ) {
        PosterWall(modifier = Modifier.fillMaxSize())
        BqSqwadTvTheme(darkTheme = true) {
            Column(
                modifier =
                    Modifier
                        .fillMaxSize()
                        .verticalScroll(rememberScrollState())
                        .padding(horizontal = 18.dp, vertical = 24.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Spacer(modifier = Modifier.height(96.dp))
                Image(
                    painter = painterResource(com.bqsqwad.tv.R.drawable.bq_sqwad_tv_mark),
                    contentDescription = "BQ SQWAD TV logo",
                    modifier = Modifier.size(104.dp),
                )
                Text(
                    text = "Movies, series and live TV in one place",
                    style = MaterialTheme.typography.bodyMedium,
                    color = Color.White.copy(alpha = 0.82f),
                    fontWeight = FontWeight.SemiBold,
                )
                Spacer(modifier = Modifier.height(18.dp))
                Surface(
                    shape = RoundedCornerShape(28.dp),
                    color = Color(0xE0030B2A),
                    border = BorderStroke(1.dp, Color.White.copy(alpha = 0.10f)),
                    shadowElevation = 18.dp,
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Column(modifier = Modifier.padding(20.dp)) {
                        // Clear choice between signing in and creating a new account.
                        androidx.compose.material3.TabRow(selectedTabIndex = if (createAccount) 1 else 0) {
                            androidx.compose.material3.Tab(
                                selected = !createAccount,
                                enabled = !verificationPending && !busy,
                                onClick = {
                                    createAccount = false
                                    legalConsentChecked = false
                                    message = null
                                },
                                text = { Text("Sign in") },
                            )
                            androidx.compose.material3.Tab(
                                selected = createAccount,
                                enabled = !verificationPending && !busy,
                                onClick = {
                                    createAccount = true
                                    legalConsentChecked = false
                                    message = null
                                },
                                text = { Text("Create account") },
                            )
                        }
                        Spacer(modifier = Modifier.height(16.dp))
                        Text(
                            text = if (createAccount) "Create your account" else "Welcome back",
                            style = MaterialTheme.typography.titleLarge,
                        )
                        Text(
                            text =
                                if (createAccount) {
                                    "New to BQ SQWAD TV? Sign up with Google or with your email and a password."
                                } else {
                                    "Sign in with Google or your email. No account yet? Tap Create account."
                                },
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        Spacer(modifier = Modifier.height(14.dp))
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            TextButton(onClick = { uriHandler.openUri("https://tv.bqsqwad.com/legal/terms") }) { Text("Terms of service") }
                            TextButton(onClick = { uriHandler.openUri("https://tv.bqsqwad.com/legal/privacy-policy") }) {
                                Text("Privacy notice")
                            }
                        }
                        OutlinedTextField(
                            value = email,
                            onValueChange = { email = it },
                            label = { Text("Email address") },
                            singleLine = true,
                            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email),
                            modifier = Modifier.fillMaxWidth(),
                            enabled = !verificationPending,
                        )
                        Spacer(modifier = Modifier.height(8.dp))
                        OutlinedTextField(
                            value = password,
                            onValueChange = { password = it },
                            label = { Text("Password") },
                            singleLine = true,
                            visualTransformation = PasswordVisualTransformation(),
                            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
                            modifier = Modifier.fillMaxWidth(),
                            enabled = !verificationPending,
                        )
                        if (createAccount && !verificationPending) {
                            Spacer(modifier = Modifier.height(6.dp))
                            Text(
                                text =
                                    if (PasswordRules.meetsAll(password)) {
                                        "Your password meets all the requirements."
                                    } else {
                                        "Make sure your password meets all of these requirements:"
                                    },
                                style = MaterialTheme.typography.bodyMedium,
                                color =
                                    if (PasswordRules.meetsAll(password)) {
                                        androidx.compose.ui.graphics
                                            .Color(0xFF2E9E5B)
                                    } else {
                                        MaterialTheme.colorScheme.onSurface
                                    },
                            )
                            Spacer(modifier = Modifier.height(4.dp))
                            Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                PasswordRules.all.forEach { rule ->
                                    val met = rule.test(password)
                                    Text(
                                        text = (if (met) "✓  " else "○  ") + rule.label,
                                        style = MaterialTheme.typography.bodySmall,
                                        color =
                                            if (met) {
                                                androidx.compose.ui.graphics
                                                    .Color(0xFF2E9E5B)
                                            } else {
                                                MaterialTheme.colorScheme.onSurfaceVariant
                                            },
                                    )
                                }
                            }
                        }
                        Spacer(modifier = Modifier.height(10.dp))
                        if (googleClientId.isNotBlank()) {
                            OutlinedButton(
                                enabled = !busy && !verificationPending && (!createAccount || legalConsentChecked),
                                onClick = {
                                    scope.launch {
                                        busy = true
                                        message = null
                                        try {
                                            if (createAccount) {
                                                require(legalConsentChecked) { "Read and accept the Terms and Privacy Policy first." }
                                                // Only a warm-up; never hold the viewer up on it.
                                                kotlinx.coroutines.withTimeoutOrNull(5_000) {
                                                    runCatching { repository.ensurePublicLegalPagesPublished() }
                                                }
                                            }
                                            googleSignIn(context, repository, googleClientId)
                                            if (createAccount) {
                                                // Recorded in the background if slow; the app asks again later if it didn't save.
                                                kotlinx.coroutines.withTimeoutOrNull(8_000) {
                                                    runCatching { repository.acceptLegalPages() }
                                                }
                                                onAuthenticated()
                                            } else {
                                                continueAfterLegalCheck()
                                            }
                                        } catch (error: Exception) {
                                            message = error.message?.takeIf { it.isNotBlank() } ?: ErrorMessages.SIGN_IN_FAILED
                                        } finally {
                                            busy = false
                                        }
                                    }
                                },
                                modifier = Modifier.fillMaxWidth(),
                            ) {
                                Image(
                                    painter = painterResource(com.bqsqwad.tv.R.drawable.ic_google_logo),
                                    contentDescription = null,
                                    modifier = Modifier.size(20.dp),
                                )
                                Spacer(modifier = Modifier.width(10.dp))
                                Text(
                                    if (busy) {
                                        "Signing in with Google…"
                                    } else if (createAccount) {
                                        "Sign up with Google"
                                    } else {
                                        "Continue with Google"
                                    },
                                )
                            }
                        } else {
                            OutlinedButton(
                                enabled = false,
                                onClick = {},
                                modifier = Modifier.fillMaxWidth(),
                            ) {
                                Image(
                                    painter = painterResource(com.bqsqwad.tv.R.drawable.ic_google_logo),
                                    contentDescription = null,
                                    modifier = Modifier.size(20.dp),
                                )
                                Spacer(modifier = Modifier.width(10.dp))
                                Text(if (googleConfigLoading) "Google sign-in loading…" else "Google sign-in not configured")
                            }
                            if (googleConfigError || (!googleConfigLoading && googleClientId.isBlank())) {
                                TextButton(onClick = { loadGoogleConfig() }, enabled = !googleConfigLoading) {
                                    Text(if (googleConfigLoading) "Checking…" else "Google sign-in unavailable. Tap to retry.")
                                }
                            }
                        }
                        Spacer(modifier = Modifier.height(12.dp))
                        Button(
                            enabled =
                                !busy &&
                                    email.contains("@") &&
                                    password.length >= 6 &&
                                    !verificationPending &&
                                    (!createAccount || legalConsentChecked),
                            onClick = {
                                scope.launch {
                                    busy = true
                                    message = null
                                    try {
                                        if (createAccount) {
                                            require(legalConsentChecked) { "Read and accept the Terms and Privacy Policy first." }
                                            if (!PasswordRules.meetsAll(password)) {
                                                throw IllegalArgumentException(
                                                    "Your password doesn't meet the requirements yet. " +
                                                        (PasswordRules.firstUnmet(password) ?: ""),
                                                )
                                            }
                                            repository.ensurePublicLegalPagesPublished()
                                        }
                                        val result = repository.signInEmail(email, password, createAccount)
                                        if (result.emailVerified) {
                                            if (createAccount) {
                                                repository.acceptLegalPages()
                                                onAuthenticated()
                                            } else {
                                                continueAfterLegalCheck()
                                            }
                                        } else {
                                            verificationPending = true
                                            message =
                                                if (result.verificationEmailSent) {
                                                    "Enter the six-digit code sent to your email."
                                                } else {
                                                    "Enter the six-digit code sent to your email, or request a new one."
                                                }
                                        }
                                    } catch (error: IllegalArgumentException) {
                                        message = error.message ?: ErrorMessages.SIGN_IN_FAILED
                                    } catch (error: Exception) {
                                        message =
                                            error.message?.takeIf { it.isNotBlank() && it.length < 200 }
                                                ?: ErrorMessages.SIGN_IN_FAILED
                                    } finally {
                                        busy = false
                                    }
                                }
                            },
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            Text(
                                if (busy) {
                                    "Please wait…"
                                } else if (createAccount) {
                                    "Create account"
                                } else {
                                    "Sign in"
                                },
                            )
                        }
                        TextButton(
                            enabled = !verificationPending,
                            onClick = {
                                createAccount = !createAccount
                                legalConsentChecked = false
                                message = null
                            },
                        ) {
                            Text(if (createAccount) "Already have an account? Sign in" else "New here? Create an account")
                        }
                        if (createAccount) {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Checkbox(checked = legalConsentChecked, onCheckedChange = { legalConsentChecked = it }, enabled = !busy)
                                Text(
                                    "I have read and accept the Terms of service and Privacy Policy.",
                                    style = MaterialTheme.typography.bodySmall,
                                )
                            }
                        }
                        if (legalAcceptancePending) {
                            Spacer(modifier = Modifier.height(12.dp))
                            Text("Please review the updated service terms before continuing.", style = MaterialTheme.typography.bodyMedium)
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                TextButton(onClick = { uriHandler.openUri("https://tv.bqsqwad.com/legal/terms") }) { Text("Terms") }
                                TextButton(onClick = { uriHandler.openUri("https://tv.bqsqwad.com/legal/privacy-policy") }) {
                                    Text("Privacy Policy")
                                }
                            }
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Checkbox(checked = legalConsentChecked, onCheckedChange = { legalConsentChecked = it }, enabled = !busy)
                                Text("I have reviewed and accept the current versions.", style = MaterialTheme.typography.bodySmall)
                            }
                            Button(
                                enabled = !busy && legalConsentChecked,
                                onClick = {
                                    scope.launch {
                                        busy = true
                                        message = null
                                        try {
                                            repository.acceptLegalPages()
                                            legalAcceptancePending = false
                                            onAuthenticated()
                                        } catch (error: Exception) {
                                            message = error.message ?: "Your acceptance could not be saved."
                                        } finally {
                                            busy = false
                                        }
                                    }
                                },
                                modifier = Modifier.fillMaxWidth(),
                            ) { Text(if (busy) "Saving…" else "Accept and continue") }
                        }
                        TextButton(
                            enabled = !busy && email.contains("@") && !verificationPending,
                            onClick = {
                                scope.launch {
                                    busy = true
                                    message = null
                                    try {
                                        repository.sendPasswordReset(email)
                                        message = "If the address is registered, a password-reset email has been requested."
                                    } catch (error: Exception) {
                                        message = ErrorMessages.PASSWORD_RESET_FAILED
                                    } finally {
                                        busy = false
                                    }
                                }
                            },
                        ) {
                            Text("Forgot password?")
                        }

                        if (verificationPending) {
                            Spacer(modifier = Modifier.height(12.dp))
                            OutlinedTextField(
                                value = verificationCode,
                                onValueChange = { value ->
                                    verificationCode = value.filter(Char::isDigit).take(6)
                                },
                                label = { Text("Six-digit email code") },
                                singleLine = true,
                                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                                modifier = Modifier.fillMaxWidth(),
                            )
                            Button(
                                enabled = !busy && verificationCode.length == 6,
                                onClick = {
                                    scope.launch {
                                        busy = true
                                        message = null
                                        try {
                                            if (repository.verifyEmailCode(verificationCode)) {
                                                verificationPending = false
                                                if (createAccount) {
                                                    repository.acceptLegalPages()
                                                    onAuthenticated()
                                                } else {
                                                    continueAfterLegalCheck()
                                                }
                                            } else {
                                                message = "The code could not be verified. Request another code."
                                            }
                                        } catch (error: Exception) {
                                            message = error.message?.takeIf { it.isNotBlank() } ?: ErrorMessages.VERIFICATION_FAILED
                                        } finally {
                                            busy = false
                                        }
                                    }
                                },
                                modifier = Modifier.fillMaxWidth(),
                            ) {
                                Text(if (busy) "Verifying…" else "Verify email")
                            }
                            TextButton(
                                enabled = !busy,
                                onClick = {
                                    scope.launch {
                                        busy = true
                                        message = null
                                        try {
                                            val alreadyVerified = repository.resendEmailVerification()
                                            if (alreadyVerified) {
                                                verificationPending = false
                                                onAuthenticated()
                                            } else {
                                                message = "A new verification code has been requested."
                                            }
                                        } catch (error: Exception) {
                                            message = ErrorMessages.VERIFICATION_FAILED
                                        } finally {
                                            busy = false
                                        }
                                    }
                                },
                            ) {
                                Text("Resend code")
                            }
                        }

                        message?.let { Text(it, color = MaterialTheme.colorScheme.error) }
                    }
                }
            }
        }
    }
}

private suspend fun googleSignIn(
    context: Context,
    repository: AuthRepository,
    clientId: String,
) {
    require(clientId.isNotBlank()) { "Google sign-in is unavailable. Try again later." }
    val optionBuilder = GetGoogleIdOption.Builder()
    optionBuilder.setServerClientId(clientId)
    optionBuilder.setFilterByAuthorizedAccounts(false)
    val option = optionBuilder.build()
    val requestBuilder = GetCredentialRequest.Builder()
    requestBuilder.addCredentialOption(option)
    val request = requestBuilder.build()
    val credentialManager = CredentialManager.create(context)
    val result =
        try {
            credentialManager.getCredential(context, request)
        } catch (error: GetCredentialCancellationException) {
            throw IllegalStateException("Google sign-in was cancelled.")
        } catch (error: NoCredentialException) {
            throw IllegalStateException(
                "Google sign-in couldn't start. Add a Google account to this phone in Settings, " +
                    "or if you already have one, this copy of the app isn't registered with Google yet. " +
                    "Use email and password for now.",
            )
        } catch (error: GetCredentialException) {
            val detail = error.errorMessage?.toString()?.take(80)
            throw IllegalStateException(
                "Google sign-in couldn't be completed" + (if (detail.isNullOrBlank()) "." else " ($detail)."),
            )
        }
    val token =
        GoogleIdTokenCredential
            .createFrom(result.credential.data)
            .idToken
    repository.signInGoogle(token)
}
