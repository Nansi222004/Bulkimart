package com.bulkimart.seller.alert

import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.media.MediaPlayer
import android.net.Uri
import android.os.Build
import android.provider.Settings
import com.bulkimart.seller.R
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.module.annotations.ReactModule

/**
 * Ringing for new QUICK COMMERCE orders in the seller app (same design as the delivery app's offer ring).
 *
 * - [ensureChannel] creates the "Quick Commerce orders" notification channel (called at app start). The backend sends
 *   new Quick Commerce orders to channel [CHANNEL_ID] (backend/services/fcm.service.js::ringsSeller), so with the
 *   app closed Android shows a pop-up and plays res/raw/order_alert. Shop All orders keep the default channel.
 * - [start] / [stop] loop the same sound while the in-app "new order" pop-up is open; [stop] also clears those
 *   notifications from the tray.
 *
 * The sound follows the phone's ring volume (USAGE_NOTIFICATION_RINGTONE), so silent mode is respected.
 */
@ReactModule(name = OrderAlertModule.NAME)
class OrderAlertModule(private val reactContext: ReactApplicationContext) : ReactContextBaseJavaModule(reactContext) {
  private var player: MediaPlayer? = null

  override fun getName() = NAME

  @ReactMethod
  fun start() {
    if (player != null) return
    try {
      player = MediaPlayer().apply {
        setAudioAttributes(ringAttributes())
        setDataSource(reactContext, soundUri(reactContext))
        isLooping = true
        prepare()
        start()
      }
    } catch (_: Exception) {
      release()
    }
  }

  @ReactMethod
  fun stop() {
    release()
    clearOfferNotifications(reactContext)
  }

  /** Says the text aloud ("Order … is delayed"); afterRing waits a moment for the ring to finish first. */
  @ReactMethod
  fun speak(text: String, afterRing: Boolean) {
    DelaySpeaker.speak(reactContext, text, afterRing)
  }

  /** Stops the closed-app alert for one Quick order (accepted or cancelled while the seller is in the app). */
  @ReactMethod
  fun stopOrder(orderId: String) {
    QuickOrderMessagingService.cancelQuickOrder(reactContext, orderId)
  }

  /** The order a tapped Quick order alert should open (once), or null. Read on start and on resume. */
  @ReactMethod
  fun takeLaunchOrderId(promise: Promise) {
    val intent = reactContext.currentActivity?.intent
    val id = intent?.getStringExtra(QuickOrderMessagingService.EXTRA_ORDER_ID)
    intent?.removeExtra(QuickOrderMessagingService.EXTRA_ORDER_ID)
    promise.resolve(id)
  }

  /** Opens Android's settings page for the Quick Commerce orders channel (sound / volume with the app closed). */
  @ReactMethod
  fun openChannelSettings() {
    val intent = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      Intent(Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS)
        .putExtra(Settings.EXTRA_APP_PACKAGE, reactContext.packageName)
        .putExtra(Settings.EXTRA_CHANNEL_ID, CHANNEL_ID)
    } else {
      Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:${reactContext.packageName}"))
    }
    reactContext.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
  }

  override fun invalidate() {
    release()
    super.invalidate()
  }

  private fun release() {
    player?.let {
      try { if (it.isPlaying) it.stop() } catch (_: Exception) { /* already stopped */ }
      it.release()
    }
    player = null
  }

  companion object {
    const val NAME = "BulkimartOrderAlert"
    // Changing the sound later needs a NEW id: Android never updates an existing channel's sound.
    const val CHANNEL_ID = "seller_quick_orders_v1"

    private fun ringAttributes(): AudioAttributes = AudioAttributes.Builder()
      .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
      .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
      .build()

    private fun soundUri(context: Context): Uri =
      Uri.parse("android.resource://${context.packageName}/${R.raw.order_alert}")

    fun ensureChannel(context: Context) {
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
      val manager = context.getSystemService(NotificationManager::class.java) ?: return
      if (manager.getNotificationChannel(CHANNEL_ID) != null) return
      val channel = NotificationChannel(CHANNEL_ID, "Quick Commerce orders", NotificationManager.IMPORTANCE_HIGH).apply {
        description = "Rings when a new Quick Commerce order arrives"
        setSound(soundUri(context), ringAttributes())
        enableVibration(true)
        vibrationPattern = longArrayOf(0, 600, 400, 600, 400, 600)
        lockscreenVisibility = android.app.Notification.VISIBILITY_PUBLIC
      }
      manager.createNotificationChannel(channel)
    }

    fun clearOfferNotifications(context: Context) {
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
      val manager = context.getSystemService(NotificationManager::class.java) ?: return
      try {
        manager.activeNotifications
          .filter { it.notification.channelId == CHANNEL_ID }
          .forEach { manager.cancel(it.tag, it.id) }
      } catch (_: Exception) { /* nothing to clear */ }
    }
  }
}
