package com.bulkimart.seller.location

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.location.Location
import android.location.LocationManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import androidx.core.content.ContextCompat
import androidx.core.location.LocationManagerCompat
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.module.annotations.ReactModule
import com.google.android.gms.common.ConnectionResult
import com.google.android.gms.common.GoogleApiAvailability
import com.google.android.gms.location.CurrentLocationRequest
import com.google.android.gms.location.LocationServices
import com.google.android.gms.location.Priority
import com.google.android.gms.tasks.CancellationTokenSource
import java.util.concurrent.atomic.AtomicBoolean

/**
 * One location fix for "Use my current location" (seller registration and Store location).
 *
 * Uses Google's fused provider through FusedLocationProviderClient.getCurrentLocation — the API made for a single
 * fix: GPS + Wi-Fi + cell towers, a hard time limit, and it cleans up after itself. The community geolocation
 * library's Play Services path ignores the timeout, gives up on the first "location not available" signal indoors
 * and leaves location updates running, so the store pin is no longer read through it.
 *
 * Errors (promise reject codes): DENIED (no permission), OFF (phone Location switched off), NO_PLAY_SERVICES,
 * TIMEOUT (no fix in time and no recent one), FAILED.
 */
@ReactModule(name = StoreLocationModule.NAME)
class StoreLocationModule(private val reactContext: ReactApplicationContext) : ReactContextBaseJavaModule(reactContext) {
  override fun getName() = NAME

  @ReactMethod
  fun getCurrentPosition(highAccuracy: Boolean, timeoutMs: Double, promise: Promise) {
    val context = reactContext.applicationContext
    if (ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_FINE_LOCATION) != PackageManager.PERMISSION_GRANTED &&
      ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_COARSE_LOCATION) != PackageManager.PERMISSION_GRANTED) {
      promise.reject("DENIED", "Location permission is not granted"); return
    }
    val manager = context.getSystemService(Context.LOCATION_SERVICE) as? LocationManager
    if (manager == null || !LocationManagerCompat.isLocationEnabled(manager)) {
      promise.reject("OFF", "Location is switched off on this phone"); return
    }
    if (GoogleApiAvailability.getInstance().isGooglePlayServicesAvailable(context) != ConnectionResult.SUCCESS) {
      promise.reject("NO_PLAY_SERVICES", "Google Play services is unavailable"); return
    }

    val client = LocationServices.getFusedLocationProviderClient(context)
    val duration = timeoutMs.toLong().coerceIn(3000L, 60000L)
    val request = CurrentLocationRequest.Builder()
      .setPriority(if (highAccuracy) Priority.PRIORITY_HIGH_ACCURACY else Priority.PRIORITY_BALANCED_POWER_ACCURACY)
      .setDurationMillis(duration)
      .setMaxUpdateAgeMillis(MAX_AGE_MS)
      .build()
    val cancel = CancellationTokenSource()
    val settled = AtomicBoolean(false)
    val handler = Handler(Looper.getMainLooper())

    fun finishWithLastKnown(code: String, message: String) {
      // No fresh fix in time: a fix from the last two minutes is still good enough to pin a store.
      try {
        client.lastLocation
          .addOnSuccessListener { last ->
            if (last != null && System.currentTimeMillis() - last.time <= LAST_KNOWN_MS) promise.resolve(toMap(last))
            else promise.reject(code, message)
          }
          .addOnFailureListener { promise.reject(code, message) }
      } catch (e: SecurityException) { promise.reject("DENIED", "Location permission is not granted") }
    }

    // Safety net in case Play services never answers.
    handler.postDelayed({
      if (settled.compareAndSet(false, true)) { cancel.cancel(); finishWithLastKnown("TIMEOUT", "No location fix in time") }
    }, duration + 2000L)

    try {
      client.getCurrentLocation(request, cancel.token)
        .addOnSuccessListener { location ->
          if (!settled.compareAndSet(false, true)) return@addOnSuccessListener
          handler.removeCallbacksAndMessages(null)
          if (location != null) promise.resolve(toMap(location)) else finishWithLastKnown("TIMEOUT", "No location fix in time")
        }
        .addOnFailureListener { e ->
          if (!settled.compareAndSet(false, true)) return@addOnFailureListener
          handler.removeCallbacksAndMessages(null)
          finishWithLastKnown("FAILED", e.message ?: "Could not get the location")
        }
    } catch (e: SecurityException) {
      if (settled.compareAndSet(false, true)) { handler.removeCallbacksAndMessages(null); promise.reject("DENIED", "Location permission is not granted") }
    }
  }

  /** Opens the phone's Location settings so the seller can switch Location on. */
  @ReactMethod
  fun openLocationSettings() {
    try {
      reactContext.startActivity(Intent(Settings.ACTION_LOCATION_SOURCE_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    } catch (_: Exception) { /* no settings screen */ }
  }

  /**
   * Settings.Secure.ANDROID_ID: the same for this app on this phone across reinstalls (changes only on a factory reset).
   * Used as the device id for push registration and the referral same-phone check.
   */
  @ReactMethod
  fun getAndroidId(promise: Promise) {
    val id = runCatching { Settings.Secure.getString(reactApplicationContext.contentResolver, Settings.Secure.ANDROID_ID) }.getOrNull()
    promise.resolve(if (id.isNullOrBlank() || id == "9774d56d682e549c") null else id)
  }

  private fun toMap(location: Location) = Arguments.createMap().apply {
    putDouble("latitude", location.latitude)
    putDouble("longitude", location.longitude)
    putDouble("accuracy", location.accuracy.toDouble())
    putDouble("timestamp", location.time.toDouble())
  }

  companion object {
    const val NAME = "BulkimartStoreLocation"
    private const val MAX_AGE_MS = 30_000L
    private const val LAST_KNOWN_MS = 120_000L
  }
}
