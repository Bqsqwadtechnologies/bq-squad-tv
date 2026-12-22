package com.bqsqwad.tv.data.wallet

import android.content.Context
import kotlinx.coroutines.CoroutineScope

/** Amazon Appstore version (Fire TV and Fire tablets): top-ups use Amazon In-App Purchasing. */
fun createStoreBilling(
    context: Context,
    repository: WalletRepository,
    scope: CoroutineScope,
    onMessage: (String) -> Unit,
    onWalletUpdated: () -> Unit,
): StoreBilling = AmazonBillingManager(context, repository, scope, onMessage, onWalletUpdated)
