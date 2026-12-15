package com.bulkimart.seller.alert

import android.app.KeyguardManager
import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import com.bulkimart.seller.MainActivity

/**
 * Opens the seller app by itself for a new Quick order while it is minimised or closed (same idea as the delivery
 * app's OfferLauncher), so the seller sees the order pop-up with Accept / Reject and the countdown.
 *
 * Why: with the app closed the order rang only through its notification, and Android silences a notification's
 * sound as soon as the notification shade is pulled down. Inside the app the ring is our own player
 * (OrderAlertModule.start), which keeps ringing until the order is accepted, rejected, cancelled or out of time.
 *
 * - Screen on and unlocked, "Display over other apps" allowed: the app comes to the front straight away.
 * - Phone locked: the order notification carries a full-screen intent (like an incoming call), which opens the
 *   app over the lock screen (MainActivity shows itself there for this visit only).
 * - Neither allowed: the ringing notification as before; tapping it opens the same pop-up.
 */
object QuickOrderLauncher {
  const val EXTRA_POPUP = "quickOrderPopup"
  const val EXTRA_RING_UNTIL = "quickOrderRingUntil"
  const val EXTRA_TITLE = "quickOrderTitle"
  const val EXTRA_BODY = "quickOrderBody"
  const val EXTRA_ORDER_TYPE = "quickOrderType"

  /** The activity intent for one order, with what the pop-up needs before the order itself loads. */
  fun intent(context: Context, data: Map<String, String>): Intent = Intent(context, MainActivity::class.java)
    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_REORDER_TO_FRONT or Intent.FLAG_ACTIVITY_SINGLE_TOP)
    .putExtra(QuickOrderMessagingService.EXTRA_ORDER_ID, data["orderId"])
    .putExtra(EXTRA_POPUP, true)
    .putExtra(EXTRA_RING_UNTIL, data["ringUntil"] ?: "")
    .putExtra(EXTRA_TITLE, data["title"] ?: "")
    .putExtra(EXTRA_BODY, data["body"] ?: "")
    .putExtra(EXTRA_ORDER_TYPE, data["orderType"] ?: "grocery")

  /** Brings the app to the front when Android allows it right now; false = the notification has to do it. */
  fun open(context: Context, data: Map<String, String>): Boolean {
    val keyguard = context.getSystemService(Context.KEYGUARD_SERVICE) as? KeyguardManager
    val power = context.getSystemService(Context.POWER_SERVICE) as? PowerManager
    val locked = keyguard?.isKeyguardLocked == true || power?.isInteractive == false
    if (locked || !canOverlay(context)) return false
    return try { context.startActivity(intent(context, data)); true } catch (_: Exception) { false }
  }

  fun canOverlay(context: Context): Boolean = Build.VERSION.SDK_INT < Build.VERSION_CODES.M || Settings.canDrawOverlays(context)

  /** Android 14+ may withhold full-screen notifications; without them a locked phone only shows the notification. */
  fun canFullScreen(context: Context): Boolean {
    if (Build.VERSION.SDK_INT < 34) return true
    return context.getSystemService(NotificationManager::class.java)?.canUseFullScreenIntent() ?: false
  }

  fun overlaySettings(context: Context): Intent =
    Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:${context.packageName}"))

  fun fullScreenSettings(context: Context): Intent =
    if (Build.VERSION.SDK_INT >= 34) Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT, Uri.parse("package:${context.packageName}"))
    else Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:${context.packageName}"))
}
