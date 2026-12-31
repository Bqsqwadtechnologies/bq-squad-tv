package com.bqsqwad.tv.data.wallet

import android.app.Activity
import android.content.Context
import com.amazon.device.iap.PurchasingListener
import com.amazon.device.iap.PurchasingService
import com.amazon.device.iap.model.FulfillmentResult
import com.amazon.device.iap.model.Product
import com.amazon.device.iap.model.ProductDataResponse
import com.amazon.device.iap.model.ProductType
import com.amazon.device.iap.model.PurchaseResponse
import com.amazon.device.iap.model.PurchaseUpdatesResponse
import com.amazon.device.iap.model.Receipt
import com.amazon.device.iap.model.UserDataResponse
import com.google.firebase.auth.FirebaseAuth
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * Wallet top-ups on Fire TV and Fire tablets through Amazon In-App Purchasing.
 * Each pack is a consumable item in the Amazon Developer Console with the same SKU as the
 * Google Play product. The server checks every receipt with Amazon's Receipt Verification
 * Service before crediting the wallet; only then does the app tell Amazon it was fulfilled.
 */
class AmazonBillingManager(
    private val context: Context,
    private val repository: WalletRepository,
    private val scope: CoroutineScope,
    private val onMessage: (String) -> Unit,
    private val onWalletUpdated: () -> Unit,
) : StoreBilling {
    override val storeName = "Amazon Appstore"

    private var amazonUserId: String? = null
    private var offers: List<PlayProductOffer> = emptyList()
    private var products: Map<String, Product> = emptyMap()
    private var onReady: (() -> Unit)? = null
    private var onLoaded: ((List<StoreOffer>) -> Unit)? = null
    private var registered = false

    private val listener =
        object : PurchasingListener {
            override fun onUserDataResponse(response: UserDataResponse) {
                if (response.requestStatus == UserDataResponse.RequestStatus.SUCCESSFUL) {
                    amazonUserId = response.userData?.userId
                    onReady?.invoke()
                    onReady = null
                } else {
                    onMessage("Amazon payments are unavailable. Make sure you're signed in to your Amazon account on this device.")
                }
            }

            override fun onProductDataResponse(response: ProductDataResponse) {
                if (response.requestStatus != ProductDataResponse.RequestStatus.SUCCESSFUL) {
                    onMessage("Could not load top-up packs from Amazon. Try again later.")
                    return
                }
                products = response.productData.orEmpty()
                onLoaded?.invoke(
                    offers.mapNotNull { offer ->
                        products[offer.productId]?.let {
                            StoreOffer(offer.productId, offer.title, offer.credits, offer.description, it.price)
                        }
                    },
                )
            }

            override fun onPurchaseResponse(response: PurchaseResponse) {
                when (response.requestStatus) {
                    PurchaseResponse.RequestStatus.SUCCESSFUL -> {
                        response.userData?.userId?.let { amazonUserId = it }
                        response.receipt?.let(::processReceipt)
                    }
                    PurchaseResponse.RequestStatus.ALREADY_PURCHASED -> restore()
                    PurchaseResponse.RequestStatus.INVALID_SKU -> onMessage("This top-up is not available on Amazon.")
                    PurchaseResponse.RequestStatus.PENDING ->
                        onMessage("Your payment is pending. Credits will appear after Amazon confirms it.")
                    else -> onMessage("Purchase not completed.")
                }
            }

            override fun onPurchaseUpdatesResponse(response: PurchaseUpdatesResponse) {
                if (response.requestStatus != PurchaseUpdatesResponse.RequestStatus.SUCCESSFUL) return
                response.userData?.userId?.let { amazonUserId = it }
                response.receipts.orEmpty().forEach(::processReceipt)
                if (response.hasMore()) PurchasingService.getPurchaseUpdates(false)
            }
        }

    override fun connect(onReady: () -> Unit) {
        if (!registered) {
            PurchasingService.registerListener(context.applicationContext, listener)
            registered = true
        }
        if (amazonUserId != null) {
            onReady()
            return
        }
        this.onReady = onReady
        PurchasingService.getUserData()
    }

    override fun loadProducts(onLoaded: (List<StoreOffer>) -> Unit) {
        this.onLoaded = onLoaded
        scope.launch {
            runCatching { withContext(Dispatchers.IO) { repository.products() } }
                .onSuccess { list ->
                    offers = list
                    if (list.isNotEmpty()) PurchasingService.getProductData(list.map { it.productId }.toSet())
                }.onFailure { onMessage(it.localizedMessage ?: "Could not load wallet products.") }
        }
    }

    override fun purchase(
        activity: Activity,
        productId: String,
    ) {
        if (FirebaseAuth.getInstance().currentUser == null) {
            onMessage("Sign in before purchasing wallet credits.")
            return
        }
        if (!products.containsKey(productId)) {
            onMessage("This top-up is not available on Amazon.")
            return
        }
        PurchasingService.purchase(productId)
    }

    override fun restore() {
        PurchasingService.getPurchaseUpdates(false)
    }

    override fun close() {
        onLoaded = null
        onReady = null
    }

    private fun processReceipt(receipt: Receipt) {
        if (receipt.isCanceled || receipt.productType != ProductType.CONSUMABLE) return
        val userId = amazonUserId
        if (userId.isNullOrBlank()) {
            onMessage("Amazon didn't confirm your account. Reopen Wallet to finish this purchase.")
            return
        }
        scope.launch {
            runCatching { withContext(Dispatchers.IO) { repository.verifyAmazon(receipt.sku, receipt.receiptId, userId) } }
                .onSuccess { result ->
                    if (result.processed) {
                        // Tell Amazon only after the wallet is credited, so a failure can be retried.
                        PurchasingService.notifyFulfillment(receipt.receiptId, FulfillmentResult.FULFILLED)
                        onMessage(
                            if (result.credited) {
                                "Wallet credited successfully."
                            } else {
                                "This purchase was already credited to your wallet."
                            },
                        )
                        onWalletUpdated()
                    } else {
                        onMessage(result.message ?: "The server has not confirmed this purchase.")
                    }
                }.onFailure {
                    onMessage(
                        "Purchase check failed. Don't buy again yet; reopen Wallet to retry. " +
                            (it.localizedMessage ?: ""),
                    )
                }
        }
    }
}
