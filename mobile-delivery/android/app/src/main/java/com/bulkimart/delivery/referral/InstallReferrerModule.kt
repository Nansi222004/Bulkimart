package com.bulkimart.delivery.referral

import com.android.installreferrer.api.InstallReferrerClient
import com.android.installreferrer.api.InstallReferrerStateListener
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.module.annotations.ReactModule
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Reads the Google Play install referrer: the "referrer" part of the Play Store link this app was installed from.
 * A Refer & Earn share link ends in &referrer=ref%3DCODE (backend referral.service shareFor), so this returns "ref=CODE"
 * and the sign-up screen fills in the friend's code (src/services/installReferrer.js).
 *
 * Resolves the raw referrer string, or null when there is none: installed from an APK file or another store,
 * Play Store too old, or the Play service unreachable. Never rejects: a missing code just means the field stays empty.
 * No permission needed. Google keeps the referrer for 90 days after install.
 */
@ReactModule(name = InstallReferrerModule.NAME)
class InstallReferrerModule(context: ReactApplicationContext) : ReactContextBaseJavaModule(context) {
  override fun getName() = NAME

  @ReactMethod
  fun getReferrer(promise: Promise) {
    val settled = AtomicBoolean(false)
    fun finish(client: InstallReferrerClient?, value: String?) {
      if (!settled.compareAndSet(false, true)) return
      try { client?.endConnection() } catch (_: Exception) {}
      promise.resolve(value)
    }
    val client = try { InstallReferrerClient.newBuilder(reactApplicationContext).build() } catch (_: Exception) { null }
    if (client == null) { finish(null, null); return }
    try {
      client.startConnection(object : InstallReferrerStateListener {
        override fun onInstallReferrerSetupFinished(responseCode: Int) {
          val value = if (responseCode == InstallReferrerClient.InstallReferrerResponse.OK) {
            try { client.installReferrer.installReferrer } catch (_: Exception) { null }
          } else null
          finish(client, value)
        }
        override fun onInstallReferrerServiceDisconnected() { finish(client, null) }
      })
    } catch (_: Exception) { finish(client, null) }
  }

  companion object { const val NAME = "BulkimartInstallReferrer" }
}
