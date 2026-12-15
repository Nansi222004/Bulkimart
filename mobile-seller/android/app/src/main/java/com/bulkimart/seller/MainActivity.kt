package com.bulkimart.seller

import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.view.WindowManager
import com.bulkimart.seller.alert.QuickOrderLauncher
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
  override fun getMainComponentName(): String = "BulkimartSeller"

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    handleQuickOrder(intent)
  }

  /** A tapped Quick order alert reopens this (singleTask) activity; keep its order id readable from JS. */
  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    setIntent(intent)
    handleQuickOrder(intent)
  }

  /**
   * Opened for a new Quick order (alert/QuickOrderLauncher.kt): show over the lock screen and turn the screen on,
   * so the seller sees the pop-up without unlocking. Only for this visit; normal opens stay behind the lock screen.
   * The extra itself stays: JS reads it once (OrderAlertModule.takeLaunchOrder).
   */
  private fun handleQuickOrder(intent: Intent?) {
    if (intent?.getBooleanExtra(QuickOrderLauncher.EXTRA_POPUP, false) != true) return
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

  /**
   * Returns the instance of the [ReactActivityDelegate]. We use [DefaultReactActivityDelegate]
   * which allows you to enable New Architecture with a single boolean flags [fabricEnabled]
   */
  override fun createReactActivityDelegate(): ReactActivityDelegate =
      DefaultReactActivityDelegate(this, mainComponentName, fabricEnabled)
}
