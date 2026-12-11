package com.bulkimart.delivery.duty

import android.app.Activity
import android.app.Application
import android.os.Bundle
import com.bulkimart.delivery.location.TripLocationService

/**
 * Whether any of the app's screens is visible. Registered once in MainApplication. The on-duty service uses it
 * to show the floating bubble only while the app is minimised, and the offer receiver to leave an offer to the
 * app's own pop-up when the rider is already looking at the app.
 */
object AppVisibility : Application.ActivityLifecycleCallbacks {
  private var started = 0

  @Volatile var visible = false
    private set

  override fun onActivityStarted(activity: Activity) {
    started += 1
    if (!visible) { visible = true; TripLocationService.onAppVisibilityChanged() }
  }

  override fun onActivityStopped(activity: Activity) {
    started = (started - 1).coerceAtLeast(0)
    if (started == 0 && visible) { visible = false; TripLocationService.onAppVisibilityChanged() }
  }

  override fun onActivityCreated(activity: Activity, savedInstanceState: Bundle?) {}
  override fun onActivityResumed(activity: Activity) {}
  override fun onActivityPaused(activity: Activity) {}
  override fun onActivitySaveInstanceState(activity: Activity, outState: Bundle) {}
  override fun onActivityDestroyed(activity: Activity) {}
}
