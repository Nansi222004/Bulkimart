package com.bulkimart.delivery.location

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import androidx.core.content.ContextCompat
import com.bulkimart.delivery.duty.DutyPrefs
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableMap
import com.facebook.react.module.annotations.ReactModule

/**
 * Starts and stops [TripLocationService] from the app (src/services/tripLocation.js).
 *
 * [start] must be called while the app is on screen: Android refuses to start a location service from the
 * background. It resolves true when the service is sharing, false when it could not start (no location
 * permission, or the app was not in the foreground); the app then keeps sending from JavaScript instead.
 */
@ReactModule(name = TripLocationModule.NAME)
class TripLocationModule(private val reactContext: ReactApplicationContext) : ReactContextBaseJavaModule(reactContext) {
  companion object { const val NAME = "BulkimartTripLocation" }

  override fun getName() = NAME

  @ReactMethod
  fun start(options: ReadableMap, promise: Promise) {
    val granted = ContextCompat.checkSelfPermission(reactContext, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
      || ContextCompat.checkSelfPermission(reactContext, Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED
    if (!granted) { promise.resolve(false); return }
    val intent = Intent(reactContext, TripLocationService::class.java).apply {
      action = TripLocationService.ACTION_START
      putExtra(TripLocationService.EXTRA_URL, options.getString("url"))
      putExtra(TripLocationService.EXTRA_METHOD, options.getString("method"))
      putExtra(TripLocationService.EXTRA_TOKEN, options.getString("token"))
      if (options.hasKey("title")) putExtra(TripLocationService.EXTRA_TITLE, options.getString("title"))
      if (options.hasKey("text")) putExtra(TripLocationService.EXTRA_TEXT, options.getString("text"))
    }
    try {
      ContextCompat.startForegroundService(reactContext, intent)
      promise.resolve(true)
    } catch (_: Exception) {
      promise.resolve(false)
    }
  }

  @ReactMethod
  fun stop() {
    if (!TripLocationService.running) return
    try {
      reactContext.startService(Intent(reactContext, TripLocationService::class.java).apply { action = TripLocationService.ACTION_STOP })
    } catch (_: Exception) {
      reactContext.stopService(Intent(reactContext, TripLocationService::class.java))
    }
  }

  @ReactMethod
  fun isRunning(promise: Promise) = promise.resolve(TripLocationService.running)

  /**
   * On duty: the ongoing "You're on duty" notification, location to /api/delivery/presence every minute, and the
   * floating bubble while the app is minimised. Same rule as [start]: call it while the app is on screen.
   */
  @ReactMethod
  fun startDuty(options: ReadableMap, promise: Promise) {
    val granted = ContextCompat.checkSelfPermission(reactContext, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
      || ContextCompat.checkSelfPermission(reactContext, Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED
    if (!granted) { promise.resolve(false); return }
    val intent = Intent(reactContext, TripLocationService::class.java).apply {
      action = TripLocationService.ACTION_DUTY_START
      putExtra(TripLocationService.EXTRA_URL, options.getString("url"))
      putExtra(TripLocationService.EXTRA_TOKEN, options.getString("token"))
    }
    try {
      ContextCompat.startForegroundService(reactContext, intent)
      promise.resolve(true)
    } catch (_: Exception) {
      promise.resolve(false)
    }
  }

  @ReactMethod
  fun stopDuty() {
    // Also clears the saved duty even if the service is not running (e.g. killed and not restarted).
    DutyPrefs.clear(reactContext)
    if (!TripLocationService.dutyRunning) return
    try {
      reactContext.startService(Intent(reactContext, TripLocationService::class.java).apply { action = TripLocationService.ACTION_DUTY_STOP })
    } catch (_: Exception) {
      if (!TripLocationService.running) reactContext.stopService(Intent(reactContext, TripLocationService::class.java))
    }
  }

  @ReactMethod
  fun isOnDuty(promise: Promise) = promise.resolve(TripLocationService.dutyRunning)
}
