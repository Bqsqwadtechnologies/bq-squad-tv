package com.bqsqwad.tv.data.wallet

import android.app.Activity

/** A wallet top-up pack with the price the store will charge this viewer. */
data class StoreOffer(
    val productId: String,
    val title: String,
    val credits: Int,
    val description: String?,
    val price: String?,
)

/**
 * Wallet top-ups through the app store the app was installed from: Google Play Billing in the
 * Google Play version, Amazon In-App Purchasing in the Amazon Appstore version.
 * Packs come from the server; the store sets the price; the server verifies every purchase
 * with the store before it credits the wallet.
 */
interface StoreBilling {
    /** "Google Play" or "Amazon Appstore", for labels. */
    val storeName: String

    fun connect(onReady: () -> Unit)

    fun loadProducts(onLoaded: (List<StoreOffer>) -> Unit)

    fun purchase(
        activity: Activity,
        productId: String,
    )

    fun restore()

    fun close()
}
