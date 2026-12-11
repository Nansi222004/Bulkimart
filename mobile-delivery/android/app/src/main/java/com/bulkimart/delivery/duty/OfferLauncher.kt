package com.bulkimart.delivery.duty

import android.app.KeyguardManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import com.bulkimart.delivery.MainActivity
import com.bulkimart.delivery.R

/**
 * Opens the app by itself when a new offer arrives while the rider is on duty and the app is minimised.
 *
 * It listens to the same Firebase broadcast as @react-native-firebase (an app may have several receivers for it),
 * so it runs natively at once, without waiting for JavaScript. The app then shows its usual offer pop-up with
 * Accept / Reject, the countdown and the ring (src/components/OfferModal.js).
 *
 * - Screen on and unlocked, "Draw over apps" allowed: the app comes to the front straight away.
 * - Phone locked, or no "Draw over apps": a full-screen notification (like an incoming call) opens the offer over
 *   the lock screen. It is silent; the offer push itself already rings on the "New order offers" channel.
 */
class OfferLaunchReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    val extras = intent.extras ?: return
    val audience = extras.getString("audience") ?: return
    val event = extras.getString("event") ?: return
    if (audience !in RIDER_AUDIENCES || event !in OFFER_EVENTS) return
    if (!DutyPrefs.isOnDuty(context) || AppVisibility.visible) return
    OfferLauncher.open(context)
  }

  companion object {
    private val RIDER_AUDIENCES = setOf("rider", "delivery")
    // backend/services/fcm.service.js RIDER_RING_EVENTS (offers and a rider chosen for an order) + return pickups.
    private val OFFER_EVENTS = setOf("RIDER_PING", "RIDER_REQUESTED", "PARCEL_OFFER", "RIDER_ASSIGNED", "RETURN_PICKUP_OFFERED")
  }
}

object OfferLauncher {
  const val EXTRA_OFFER = "bulkimart_offer"
  const val SCREEN_CHANNEL_ID = "rider_offer_screen_v1"
  const val SCREEN_NOTIFICATION_ID = 7302

  fun open(context: Context) {
    val launch = Intent(context, MainActivity::class.java)
      .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_REORDER_TO_FRONT or Intent.FLAG_ACTIVITY_SINGLE_TOP)
      .putExtra(EXTRA_OFFER, true)
    val keyguard = context.getSystemService(Context.KEYGUARD_SERVICE) as? KeyguardManager
    val power = context.getSystemService(Context.POWER_SERVICE) as? PowerManager
    val locked = keyguard?.isKeyguardLocked == true || power?.isInteractive == false
    val canOverlay = Build.VERSION.SDK_INT < Build.VERSION_CODES.M || Settings.canDrawOverlays(context)
    if (!locked && canOverlay) {
      try { context.startActivity(launch); return } catch (_: Exception) { /* fall back to the notification */ }
    }
    postFullScreen(context, launch)
  }

  private fun postFullScreen(context: Context, launch: Intent) {
    val manager = context.getSystemService(NotificationManager::class.java) ?: return
    // Without the full-screen permission (Android 14+ may withhold it) this would only repeat the offer push.
    if (Build.VERSION.SDK_INT >= 34 && !manager.canUseFullScreenIntent()) return
    if (!NotificationManagerCompat.from(context).areNotificationsEnabled()) return
    ensureChannel(context)
    val pending = PendingIntent.getActivity(context, 7302, launch, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
    val notification = NotificationCompat.Builder(context, SCREEN_CHANNEL_ID)
      .setSmallIcon(R.drawable.ic_stat_trip_location)
      .setContentTitle("New order for you")
      .setContentText("Open to see the order and accept it before the time runs out.")
      .setCategory(NotificationCompat.CATEGORY_CALL)
      .setPriority(NotificationCompat.PRIORITY_MAX)
      .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
      .setContentIntent(pending)
      .setFullScreenIntent(pending, true)
      .setAutoCancel(true)
      .setTimeoutAfter(90_000)
      .build()
    try { manager.notify(SCREEN_NOTIFICATION_ID, notification) } catch (_: SecurityException) { /* notifications off */ }
  }

  fun cancel(context: Context) {
    context.getSystemService(NotificationManager::class.java)?.cancel(SCREEN_NOTIFICATION_ID)
  }

  private fun ensureChannel(context: Context) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val manager = context.getSystemService(NotificationManager::class.java) ?: return
    if (manager.getNotificationChannel(SCREEN_CHANNEL_ID) != null) return
    manager.createNotificationChannel(
      NotificationChannel(SCREEN_CHANNEL_ID, "New order screen", NotificationManager.IMPORTANCE_HIGH).apply {
        description = "Opens a new order over the lock screen. Silent: the order alert itself rings."
        setSound(null, null)
        enableVibration(false)
        lockscreenVisibility = android.app.Notification.VISIBILITY_PUBLIC
      },
    )
  }
}
