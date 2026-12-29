package com.bqsqwad.tv.domain.auth

/**
 * Password rules for new accounts. The website uses the same list (src/lib/password-rules.ts),
 * so keep both in step.
 */
data class PasswordRule(
    val id: String,
    val label: String,
    val test: (String) -> Boolean,
)

object PasswordRules {
    val all: List<PasswordRule> =
        listOf(
            PasswordRule("length", "At least 8 characters") { it.length >= 8 },
            PasswordRule("upper", "One capital letter (A–Z)") { p -> p.any { it in 'A'..'Z' } },
            PasswordRule("lower", "One small letter (a–z)") { p -> p.any { it in 'a'..'z' } },
            PasswordRule("number", "One number (0–9)") { p -> p.any { it in '0'..'9' } },
            PasswordRule("symbol", "One symbol, such as ! @ # $ %") { p ->
                p.any { !(it in 'A'..'Z' || it in 'a'..'z' || it in '0'..'9' || it.isWhitespace()) }
            },
            PasswordRule("spaces", "No spaces at the start or end") { it.isNotEmpty() && it.trim() == it },
        )

    fun meetsAll(password: String): Boolean = all.all { it.test(password) }

    fun firstUnmet(password: String): String? =
        all.firstOrNull { !it.test(password) }?.let { "Password needs: " + it.label.lowercase() + "." }
}
