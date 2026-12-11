package com.bulkimart.delivery

import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.view.WindowManager
import com.bulkimart.delivery.duty.OfferLauncher
import com.facebook.react.ReactActivity
import com.facebook.react.ReactActivityDelegate
import com.facebook.react.defaults.DefaultNewArchitectureEntryPoint.fabricEnabled
import com.facebook.react.defaults.DefaultReactActivityDelegate

class MainActivity : ReactActivity() {
  private var shownOverLockScreen = false

  /**
   * Returns the name of the main component registered from JavaScript. This is used to schedule
   * rendering of the component.
   */
  override fun getMainComponentName(): String = "BulkimartDelivery"

  /**
   * Returns the instance of the [ReactActivityDelegate]. We use [DefaultReactActivityDelegate]
   * which allows you to enable New Architecture with a single boolean flags [fabricEnabled]
   */
  override fun createReactActivityDelegate(): ReactActivityDelegate =
      DefaultReactActivityDelegate(this, mainComponentName, fabricEnabled)

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    handleOffer(intent)
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    setIntent(intent)
    handleOffer(intent)
  }

  /**
   * Opened for a new offer (duty/OfferLauncher.kt): show over the lock screen and turn the screen on, so the
   * rider sees Accept / Reject without unlocking. Only for this visit; normal opens stay behind the lock screen.
   */
  private fun handleOffer(intent: Intent?) {
    if (intent == null || !intent.getBooleanExtra(OfferLauncher.EXTRA_OFFER, false)) return
    intent.removeExtra(OfferLauncher.EXTRA_OFFER)
    OfferLauncher.cancel(this)
    setOverLockScreen(true)
  }

  override fun onStop() {
    super.onStop()
    if (shownOverLockScreen) setOverLockScreen(false)
  }

  private fun setOverLockScreen(on: Boolean) {
    shownOverLockScreen = on
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
      setShowWhenLocked(on)
      setTurnScreenOn(on)
    } else {
      @Suppress("DEPRECATION")
      val flags = WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON
      if (on) window.addFlags(flags) else window.clearFlags(flags)
    }
  }
}
