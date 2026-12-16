package com.bqsqwad.tv.domain.auth

import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PasswordRulesTest {
    @Test
    fun acceptsStrongPassword() {
        assertTrue(PasswordRules.meetsAll("Movie#Night9"))
        assertNull(PasswordRules.firstUnmet("Movie#Night9"))
    }

    @Test
    fun namesFirstUnmetRule() {
        assertTrue(PasswordRules.firstUnmet("Ab1!")!!.contains("8 characters"))
        assertTrue(PasswordRules.firstUnmet("abcdefg1!")!!.contains("capital"))
        assertTrue(PasswordRules.firstUnmet("Abcdefgh1")!!.contains("symbol"))
        assertFalse(PasswordRules.meetsAll(" Abcdefg1!"))
    }
}
