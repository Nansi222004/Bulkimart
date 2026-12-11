package com.bulkimart.delivery.duty

import android.app.NotificationManager
import android.content.ComponentName
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import androidx.core.app.NotificationManagerCompat
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.module.annotations.ReactModule

/**
 * Phone settings the rider needs before going on duty (src/services/dutySetup.js, DutySetupSheet).
 * Location permissions are checked and asked from JavaScript (PermissionsAndroid); this module reads what
 * JavaScript cannot (draw over apps, battery optimisation, notifications) and opens the right settings pages.
 */
@ReactModule(name = DutySetupModule.NAME)
class DutySetupModule(private val reactContext: ReactApplicationContext) : ReactContextBaseJavaModule(reactContext) {
  companion object {
    const val NAME = "BulkimartDutySetup"

    // Phone makers whose own "Autostart" switch can stop the app from waking up for orders.
    private val AUTOSTART_PAGES = mapOf(
      "xiaomi" to listOf(
        ComponentName("com.miui.securitycenter", "com.miui.permcenter.autostart.AutoStartManagementActivity"),
      ),
      "oppo" to listOf(
        ComponentName("com.coloros.safecenter", "com.coloros.safecenter.permission.startup.StartupAppListActivity"),
        ComponentName("com.coloros.safecenter", "com.coloros.safecenter.startupapp.StartupAppListActivity"),
        ComponentName("com.oppo.safe", "com.oppo.safe.permission.startup.StartupAppListActivity"),
      ),
      "vivo" to listOf(
        ComponentName("com.vivo.permissionmanager", "com.vivo.permissionmanager.activity.BgStartUpManagerActivity"),
        ComponentName("com.iqoo.secure", "com.iqoo.secure.ui.phoneoptimize.BgStartUpManager"),
        ComponentName("com.iqoo.secure", "com.iqoo.secure.ui.phoneoptimize.AddWhiteListActivity"),
      ),
    ).let { it + ("redmi" to it.getValue("xiaomi")) + ("poco" to it.getValue("xiaomi")) + ("realme" to it.getValue("oppo")) + ("iqoo" to it.getValue("vivo")) }

    private fun maker() = Build.MANUFACTURER.orEmpty().lowercase()
  }

  override fun getName() = NAME

  @ReactMethod
  fun getStatus(promise: Promise) {
    val context = reactContext
    val power = context.getSystemService(PowerManager::class.java)
    val manager = context.getSystemService(NotificationManager::class.java)
    val map = Arguments.createMap().apply {
      putBoolean("overlay", Build.VERSION.SDK_INT < Build.VERSION_CODES.M || Settings.canDrawOverlays(context))
      putBoolean("battery", Build.VERSION.SDK_INT < Build.VERSION_CODES.M || power?.isIgnoringBatteryOptimizations(context.packageName) == true)
      putBoolean("notifications", NotificationManagerCompat.from(context).areNotificationsEnabled())
      putBoolean("fullScreen", Build.VERSION.SDK_INT < 34 || manager?.canUseFullScreenIntent() == true)
      putString("manufacturer", maker())
      putBoolean("autostart", AUTOSTART_PAGES.containsKey(maker()))
      putInt("sdk", Build.VERSION.SDK_INT)
    }
    promise.resolve(map)
  }

  @ReactMethod
  fun openOverlaySettings(promise: Promise) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) { promise.resolve(false); return }
    promise.resolve(open(Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, packageUri())) || openAppDetails())
  }

  /** The app's own settings page: on Android 12+ "App battery usage" → Unrestricted is one tap from there. */
  @ReactMethod
  fun openBatterySettings(promise: Promise) {
    promise.resolve(openAppDetails() || open(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)))
  }

  @ReactMethod
  fun openNotificationSettings(promise: Promise) {
    val intent = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, reactContext.packageName)
    } else null
    promise.resolve((intent != null && open(intent)) || openAppDetails())
  }

  /**
   * Android 14+ "Full screen notifications" page for this app. It is off by default for apps that are not phone or
   * alarm apps, and without it a new order cannot open over the lock screen (OfferLauncher.postFullScreen).
   */
  @ReactMethod
  fun openFullScreenSettings(promise: Promise) {
    if (Build.VERSION.SDK_INT < 34) { promise.resolve(openAppDetails()); return }
    promise.resolve(open(Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT, packageUri())) || openAppDetails())
  }

  @ReactMethod
  fun openAppSettings(promise: Promise) = promise.resolve(openAppDetails())

  /**
   * Settings.Secure.ANDROID_ID: stays the same for this app on this phone across reinstalls (it changes only on a
   * factory reset). Used as the device id for push registration and the referral same-phone check.
   */
  @ReactMethod
  fun getAndroidId(promise: Promise) {
    val id = runCatching { Settings.Secure.getString(reactApplicationContext.contentResolver, Settings.Secure.ANDROID_ID) }.getOrNull()
    promise.resolve(if (id.isNullOrBlank() || id == "9774d56d682e549c") null else id)
  }

  /** Resolves true when the maker's Autostart page opened, false when it fell back to the app's settings page. */
  @ReactMethod
  fun openAutostartSettings(promise: Promise) {
    val pages = AUTOSTART_PAGES[maker()].orEmpty()
    for (component in pages) {
      if (open(Intent().setComponent(component))) { promise.resolve(true); return }
    }
    openAppDetails()
    promise.resolve(false)
  }

  private fun packageUri() = Uri.parse("package:${reactContext.packageName}")

  private fun openAppDetails() = open(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, packageUri()))

  private fun open(intent: Intent): Boolean = try {
    reactContext.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    true
  } catch (_: Exception) {
    false
  }
}
