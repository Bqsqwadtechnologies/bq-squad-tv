package com.bqsqwad.tv.data.wallet

import android.app.Activity
import android.content.Context
import com.android.billingclient.api.BillingClient
import com.android.billingclient.api.BillingClientStateListener
import com.android.billingclient.api.BillingFlowParams
import com.android.billingclient.api.BillingResult
import com.android.billingclient.api.PendingPurchasesParams
import com.android.billingclient.api.ProductDetails
import com.android.billingclient.api.Purchase
import com.android.billingclient.api.QueryProductDetailsParams
import com.android.billingclient.api.QueryPurchasesParams
import com.google.firebase.auth.FirebaseAuth
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch

class PlayBillingManager(
    context: Context,
    private val repository: WalletRepository,
    private val scope: CoroutineScope,
    private val onMessage: (String) -> Unit,
    private val onWalletUpdated: () -> Unit,
) : StoreBilling {
    override val storeName = "Google Play"

    private val client =
        BillingClient
            .newBuilder(context)
            .setListener(::onPurchasesUpdated)
            .enablePendingPurchases(PendingPurchasesParams.newBuilder().enableOneTimeProducts().build())
            .build()
    private var details: Map<String, ProductDetails> = emptyMap()

    override fun connect(onReady: () -> Unit) {
        if (client.isReady) {
            onReady()
            return
        }
        client.startConnection(
            object : BillingClientStateListener {
                override fun onBillingSetupFinished(result: BillingResult) {
                    if (result.responseCode == BillingClient.BillingResponseCode.OK) {
                        mainHandler.post { runCatching { onReady() } }
                    } else {
                        postMessage("Google Play Billing is unavailable: " + result.debugMessage)
                    }
                }

                override fun onBillingServiceDisconnected() {
                    postMessage("Google Play connection lost. Reopen Wallet to retry.")
                }
            },
        )
    }

    override fun loadProducts(onLoaded: (List<StoreOffer>) -> Unit) {
        // Everything here runs off the main thread, so any failure must be caught: an uncaught
        // exception (for example an empty product list, which Play Billing rejects) used to
        // crash the app as soon as the wallet opened.
        scope.launch(Dispatchers.IO) {
            val offers =
                runCatching { repository.products() }.getOrElse {
                    postMessage(it.localizedMessage ?: "Could not load wallet products.")
                    return@launch
                }
            if (offers.isEmpty()) {
                postLoaded(onLoaded, emptyList())
                return@launch
            }
            if (!client.isReady) {
                postMessage("Google Play is still connecting. Reopen Wallet to see top-ups.")
                return@launch
            }
            runCatching {
                val params =
                    QueryProductDetailsParams
                        .newBuilder()
                        .setProductList(
                            offers.map {
                                QueryProductDetailsParams.Product
                                    .newBuilder()
                                    .setProductId(it.productId)
                                    .setProductType(BillingClient.ProductType.INAPP)
                                    .build()
                            },
                        ).build()
                client.queryProductDetailsAsync(params) { billingResult, queryResult ->
                    runCatching {
                        if (billingResult.responseCode != BillingClient.BillingResponseCode.OK) {
                            postMessage("Could not load top-up products: " + billingResult.debugMessage)
                        } else {
                            details = queryResult.productDetailsList.orEmpty().associateBy { it.productId }
                            postLoaded(
                                onLoaded,
                                offers.mapNotNull { offer ->
                                    details[offer.productId]?.let {
                                        StoreOffer(
                                            productId = offer.productId,
                                            title = offer.title,
                                            credits = offer.credits,
                                            description = offer.description,
                                            price = it.oneTimePurchaseOfferDetails?.formattedPrice,
                                        )
                                    }
                                },
                            )
                        }
                    }.onFailure { postMessage("Could not load top-up products. Try again later.") }
                }
            }.onFailure { postMessage("Could not load top-up products. Try again later.") }
        }
    }

    private val mainHandler = android.os.Handler(android.os.Looper.getMainLooper())

    private fun postMessage(text: String) {
        mainHandler.post { runCatching { onMessage(text) } }
    }

    private fun postLoaded(
        onLoaded: (List<StoreOffer>) -> Unit,
        list: List<StoreOffer>,
    ) {
        mainHandler.post { runCatching { onLoaded(list) } }
    }

    override fun purchase(
        activity: Activity,
        productId: String,
    ) {
        val product =
            details[productId] ?: run {
                postMessage("This top-up is not available in Google Play.")
                return
            }
        val params =
            BillingFlowParams.ProductDetailsParams
                .newBuilder()
                .setProductDetails(product)
                .build()
        val uid = FirebaseAuth.getInstance().currentUser?.uid
        if (uid.isNullOrBlank()) {
            postMessage("Sign in before purchasing wallet credits.")
            return
        }
        val obfuscatedAccountId =
            java.security.MessageDigest
                .getInstance("SHA-256")
                .digest(uid.toByteArray(Charsets.UTF_8))
                .joinToString("") { byte -> "%02x".format(byte.toInt() and 0xff) }
        val flowParams =
            BillingFlowParams
                .newBuilder()
                .setProductDetailsParamsList(listOf(params))
                .setObfuscatedAccountId(obfuscatedAccountId)
                .build()
        val result =
            runCatching { client.launchBillingFlow(activity, flowParams) }.getOrElse {
                postMessage("Google Play couldn't open the payment screen. Try again.")
                return
            }
        if (result.responseCode != BillingClient.BillingResponseCode.OK) {
            postMessage(result.debugMessage)
        }
    }

    override fun restore() {
        if (!client.isReady) return
        client.queryPurchasesAsync(
            QueryPurchasesParams.newBuilder().setProductType(BillingClient.ProductType.INAPP).build(),
        ) { result, purchases ->
            if (result.responseCode == BillingClient.BillingResponseCode.OK) {
                purchases.forEach { runCatching { processPurchase(it) } }
            } else {
                postMessage("Could not check previous purchases: " + result.debugMessage)
            }
        }
    }

    private fun onPurchasesUpdated(
        result: BillingResult,
        purchases: MutableList<Purchase>?,
    ) {
        when (result.responseCode) {
            BillingClient.BillingResponseCode.OK -> purchases.orEmpty().forEach { runCatching { processPurchase(it) } }
            BillingClient.BillingResponseCode.USER_CANCELED -> postMessage("Purchase cancelled.")
            BillingClient.BillingResponseCode.ITEM_ALREADY_OWNED -> restore()
            else -> postMessage("Purchase not completed: " + result.debugMessage)
        }
    }

    private fun processPurchase(purchase: Purchase) {
        when (purchase.purchaseState) {
            Purchase.PurchaseState.PENDING -> postMessage("Your payment is pending. Credits will appear after Google confirms payment.")
            Purchase.PurchaseState.UNSPECIFIED_STATE -> postMessage("Google Play returned an unverified purchase state.")
            Purchase.PurchaseState.PURCHASED -> {
                val productId = purchase.products.firstOrNull() ?: return
                scope.launch(Dispatchers.IO) {
                    runCatching { repository.verify(productId, purchase.purchaseToken, purchase.orderId) }
                        .onSuccess { verification ->
                            if (verification.processed) {
                                // The server consumes the purchase after its idempotent
                                // wallet/ledger transaction; do not consume it a second time here.
                                postMessage(
                                    if (verification.credited) {
                                        "Wallet credited successfully."
                                    } else {
                                        "This purchase was already credited to your wallet."
                                    },
                                )
                                mainHandler.post { runCatching { onWalletUpdated() } }
                            } else {
                                postMessage(verification.message ?: "The server has not confirmed this purchase.")
                            }
                        }.onFailure { postMessage("Purchase verification failed. Do not repurchase yet. " + (it.localizedMessage ?: "")) }
                }
            }
        }
    }

    override fun close() {
        runCatching { if (client.isReady) client.endConnection() }
    }
}
