package com.bulkimart.seller.alert

import android.app.ActivityManager
import android.app.Notification
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import androidx.core.app.NotificationCompat
import com.bulkimart.seller.MainActivity
import com.bulkimart.seller.R
import com.google.firebase.messaging.RemoteMessage
import io.invertase.firebase.messaging.ReactNativeFirebaseMessagingService

/**
 * Repeating ring for a new Quick Commerce order while the app is closed or in the background (QA #51).
 *
 * The backend sends these as DATA messages to app builds that register the 'seller_quick_ring_v2' capability
 * (backend/services/fcm.service.js). A data message reaches this service even when the app was swiped away, so the
 * app builds the alert itself: high priority, FLAG_INSISTENT (the channel's sound repeats), and a timeout at the
 * acceptance deadline `ringUntil`. It stops as soon as:
 *  - the seller accepts, rejects, or the order is cancelled → backend sends 'quick_order_ring_stop' (below);
 *  - the seller accepts in the app → OrderAlertModule.stopOrder;
 *  - the 5-minute deadline passes → setTimeoutAfter.
 * With the app minimised the app is also brought to the front (QuickOrderLauncher), and a locked phone opens it
 * through the notification's full-screen intent; the pop-up's own ring then replaces this notification's sound,
 * which Android would silence when the notification shade is pulled down.
 * While the app is open the in-app pop-up rings instead (PushManager / orderAlert.js), so this only forwards the
 * message to JavaScript as before. Every other message is handled exactly as before by React Native Firebase.
 */
class QuickOrderMessagingService : ReactNativeFirebaseMessagingService() {
  override fun onMessageReceived(remoteMessage: RemoteMessage) {
    val data = remoteMessage.data
    when (data["alert"]) {
      "quick_order_ring" -> if (!appInForeground()) showQuickOrder(this, data)
      "quick_order_ring_stop" -> data["orderId"]?.let { cancelQuickOrder(this, it) }
      // An accepted Quick order is late: ring once and say so aloud (the open app does this in PushManager).
      "quick_order_delayed" -> if (!appInForeground()) {
        showDelayedOrder(this, data)
        DelaySpeaker.speak(this, data["speak"] ?: data["title"])
      }
    }
    super.onMessageReceived(remoteMessage)
  }

  private fun appInForeground(): Boolean {
    val state = ActivityManager.RunningAppProcessInfo()
    ActivityManager.getMyMemoryState(state)
    return state.importance <= ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND
  }

  companion object {
    const val EXTRA_ORDER_ID = "quickOrderId"
    private const val NOTIFICATION_ID = 7301
    private fun tag(orderId: String) = "quick-order-$orderId"

    fun showQuickOrder(context: Context, data: Map<String, String>) {
      val orderId = data["orderId"] ?: return
      val until = data["ringUntil"]?.toLongOrNull()
      val remaining = until?.let { it - System.currentTimeMillis() }
      if (remaining != null && remaining <= 0) return // deadline already passed: nothing to ring for
      OrderAlertModule.ensureChannel(context)
      // Tapping (or a locked phone's full-screen intent) opens the order pop-up, which then rings in the app.
      val open = QuickOrderLauncher.intent(context, data)
      val tap = PendingIntent.getActivity(context, orderId.hashCode(), open,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
      val builder = NotificationCompat.Builder(context, OrderAlertModule.CHANNEL_ID)
        .setSmallIcon(R.mipmap.ic_launcher)
        .setContentTitle(data["title"]?.takeIf { it.isNotBlank() } ?: "New Quick order received!")
        .setContentText(data["body"]?.takeIf { it.isNotBlank() } ?: "Accept this order within 5 minutes.")
        .setPriority(NotificationCompat.PRIORITY_MAX)
        .setCategory(NotificationCompat.CATEGORY_CALL)
        .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
        .setContentIntent(tap)
        // Tapping opens the order but keeps ringing until the order is accepted or cancelled, or the deadline.
        .setAutoCancel(false)
        .setOngoing(false)
        .setOnlyAlertOnce(false)
      if (QuickOrderLauncher.canFullScreen(context)) builder.setFullScreenIntent(tap, true)
      if (remaining != null) builder.setTimeoutAfter(remaining)
      val notification = builder.build().apply { flags = flags or Notification.FLAG_INSISTENT }
      try {
        context.getSystemService(NotificationManager::class.java)?.notify(tag(orderId), NOTIFICATION_ID, notification)
      } catch (_: SecurityException) { /* notification permission revoked */ }
      // Unlocked phone with "Display over other apps": open the pop-up now. Its in-app ring takes over from this
      // notification, so pulling the notification shade down no longer silences the order.
      QuickOrderLauncher.open(context, data)
    }

    /** "Order … is delayed": rings once on the Quick orders channel (not insistent) and opens the order on tap. */
    fun showDelayedOrder(context: Context, data: Map<String, String>) {
      val orderId = data["orderId"] ?: return
      OrderAlertModule.ensureChannel(context)
      val open = Intent(context, MainActivity::class.java)
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        .putExtra(EXTRA_ORDER_ID, orderId)
      val tap = PendingIntent.getActivity(context, ("delay-$orderId").hashCode(), open,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
      val notification = NotificationCompat.Builder(context, OrderAlertModule.CHANNEL_ID)
        .setSmallIcon(R.mipmap.ic_launcher)
        .setContentTitle(data["title"]?.takeIf { it.isNotBlank() } ?: "Quick order is delayed")
        .setContentText(data["body"]?.takeIf { it.isNotBlank() } ?: "Pack it and mark it Ready for pickup.")
        .setPriority(NotificationCompat.PRIORITY_MAX)
        .setCategory(NotificationCompat.CATEGORY_REMINDER)
        .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
        .setContentIntent(tap)
        .setAutoCancel(true)
        .build()
      try {
        context.getSystemService(NotificationManager::class.java)?.notify("quick-delay-$orderId", NOTIFICATION_ID, notification)
      } catch (_: SecurityException) { /* notification permission revoked */ }
    }

    fun cancelQuickOrder(context: Context, orderId: String) {
      try { context.getSystemService(NotificationManager::class.java)?.cancel(tag(orderId), NOTIFICATION_ID) } catch (_: Exception) { }
    }
  }
}
