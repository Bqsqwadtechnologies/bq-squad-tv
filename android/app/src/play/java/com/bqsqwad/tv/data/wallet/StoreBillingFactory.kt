package com.bqsqwad.tv.data.wallet

import android.content.Context
import kotlinx.coroutines.CoroutineScope

/** Google Play version: top-ups use Google Play Billing. */
fun createStoreBilling(
    context: Context,
    repository: WalletRepository,
    scope: CoroutineScope,
    onMessage: (String) -> Unit,
    onWalletUpdated: () -> Unit,
): StoreBilling = PlayBillingManager(context, repository, scope, onMessage, onWalletUpdated)
