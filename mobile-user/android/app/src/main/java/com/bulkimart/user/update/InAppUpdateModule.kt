package com.Bulkimart.user.update

import android.app.Activity
import android.content.Intent
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.BaseActivityEventListener
import com.facebook.react.bridge.LifecycleEventListener
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.WritableMap
import com.facebook.react.module.annotations.ReactModule
import com.google.android.gms.common.ConnectionResult
import com.google.android.gms.common.GoogleApiAvailability
import com.google.android.play.core.appupdate.AppUpdateInfo
import com.google.android.play.core.appupdate.AppUpdateManager
import com.google.android.play.core.appupdate.AppUpdateManagerFactory
import com.google.android.play.core.appupdate.AppUpdateOptions
import com.google.android.play.core.install.InstallException
import com.google.android.play.core.install.InstallState
import com.google.android.play.core.install.InstallStateUpdatedListener
import com.google.android.play.core.install.model.ActivityResult
import com.google.android.play.core.install.model.AppUpdateType
import com.google.android.play.core.install.model.InstallStatus
import com.google.android.play.core.install.model.UpdateAvailability

/**
 * Native bridge for Google Play In-App Updates (Flexible & Immediate).
 *
 * Uses the official Play App Update SDK (`com.google.android.play:app-update-ktx`).
 * Non-Play Store installs (debug, sideloaded APKs) and devices without Play Services
 * fail gracefully via structured error codes without crashing or blocking the app.
 */
@ReactModule(name = InAppUpdateModule.NAME)
class InAppUpdateModule(private val reactContext: ReactApplicationContext) :
  ReactContextBaseJavaModule(reactContext), LifecycleEventListener {

  companion object {
    const val NAME = "BulkimartInAppUpdate"
    const val EVENT_STATE = "BulkimartInAppUpdate:state"
    private const val UPDATE_REQUEST_CODE = 47031
  }

  private val appUpdateManager: AppUpdateManager by lazy {
    AppUpdateManagerFactory.create(reactContext.applicationContext)
  }

  private var pendingUpdatePromise: Promise? = null
  private var pendingUpdateType: Int? = null
  private var listenerRegistered = false

  private val installStateListener = InstallStateUpdatedListener { state: InstallState ->
    val status = state.installStatus()
    val bytesDownloaded = state.bytesDownloaded()
    val totalBytes = state.totalBytesToDownload()
    val progress = if (totalBytes > 0L) {
      ((bytesDownloaded.toDouble() / totalBytes.toDouble()) * 100.0).coerceIn(0.0, 100.0)
    } else {
      if (status == InstallStatus.DOWNLOADED || status == InstallStatus.INSTALLED) 100.0 else 0.0
    }

    val payload = Arguments.createMap().apply {
      putInt("status", status)
      putString("statusName", installStatusName(status))
      putDouble("bytesDownloaded", bytesDownloaded.toDouble())
      putDouble("totalBytesToDownload", totalBytes.toDouble())
      putDouble("progress", progress)
      putInt("installErrorCode", state.installErrorCode())
    }
    emit(EVENT_STATE, payload)

    if (status == InstallStatus.INSTALLED || status == InstallStatus.FAILED || status == InstallStatus.CANCELED) {
      unregisterInstallListener()
    }
  }

  private val activityListener = object : BaseActivityEventListener() {
    override fun onActivityResult(activity: Activity, requestCode: Int, resultCode: Int, data: Intent?) {
      if (requestCode != UPDATE_REQUEST_CODE) return
      val promise = pendingUpdatePromise ?: return
      val updateType = pendingUpdateType
      pendingUpdatePromise = null
      pendingUpdateType = null

      when (resultCode) {
        Activity.RESULT_OK -> {
          promise.resolve(
            Arguments.createMap().apply {
              putString("outcome", "accepted")
              putInt("updateType", updateType ?: -1)
            },
          )
        }
        Activity.RESULT_CANCELED -> {
          if (updateType == AppUpdateType.FLEXIBLE) {
            unregisterInstallListener()
          }
          promise.resolve(
            Arguments.createMap().apply {
              putString("outcome", "canceled")
              putInt("updateType", updateType ?: -1)
            },
          )
        }
        ActivityResult.RESULT_IN_APP_UPDATE_FAILED -> {
          unregisterInstallListener()
          promise.reject("E_UPDATE_FAILED", "Google Play In-App Update flow failed.")
        }
        else -> {
          promise.resolve(
            Arguments.createMap().apply {
              putString("outcome", "unknown")
              putInt("resultCode", resultCode)
              putInt("updateType", updateType ?: -1)
            },
          )
        }
      }
    }
  }

  init {
    reactContext.addActivityEventListener(activityListener)
    reactContext.addLifecycleEventListener(this)
  }

  override fun getName(): String = NAME

  private fun playServicesReady(): Boolean =
    GoogleApiAvailability.getInstance().isGooglePlayServicesAvailable(reactContext) == ConnectionResult.SUCCESS

  @ReactMethod
  fun checkForUpdate(promise: Promise) {
    if (!playServicesReady()) {
      promise.resolve(
        Arguments.createMap().apply {
          putBoolean("supported", false)
          putString("reason", "PLAY_SERVICES_UNAVAILABLE")
          putInt("updateAvailability", UpdateAvailability.UNKNOWN)
          putInt("installStatus", InstallStatus.UNKNOWN)
          putBoolean("immediateAllowed", false)
          putBoolean("flexibleAllowed", false)
        },
      )
      return
    }

    appUpdateManager.appUpdateInfo
      .addOnSuccessListener { info ->
        promise.resolve(serializeAppUpdateInfo(info))
      }
      .addOnFailureListener { error ->
        val code = (error as? InstallException)?.errorCode
        val result = Arguments.createMap().apply {
          putBoolean("supported", false)
          putString("reason", installErrorReason(code))
          if (code != null) putInt("installErrorCode", code)
          putString("errorMessage", error.message ?: "Unable to query Google Play for updates.")
          putInt("updateAvailability", UpdateAvailability.UNKNOWN)
          putInt("installStatus", InstallStatus.UNKNOWN)
          putBoolean("immediateAllowed", false)
          putBoolean("flexibleAllowed", false)
        }
        promise.resolve(result)
      }
  }

  @ReactMethod
  fun startUpdate(updateType: String, promise: Promise) {
    val activity = reactContext.currentActivity
    if (activity == null) {
      promise.reject("E_NO_ACTIVITY", "The app is not in the foreground.")
      return
    }
    if (!playServicesReady()) {
      promise.reject("E_PLAY_SERVICES_UNAVAILABLE", "Google Play Services is not available.")
      return
    }
    if (pendingUpdatePromise != null) {
      promise.reject("E_IN_PROGRESS", "An update flow is already in progress.")
      return
    }

    val resolvedType = when (updateType.lowercase()) {
      "immediate" -> AppUpdateType.IMMEDIATE
      "flexible" -> AppUpdateType.FLEXIBLE
      else -> {
        promise.reject("E_INVALID_TYPE", "Unsupported updateType: $updateType")
        return
      }
    }

    appUpdateManager.appUpdateInfo
      .addOnSuccessListener { info ->
        val availability = info.updateAvailability()
        val canStart = availability == UpdateAvailability.UPDATE_AVAILABLE ||
          availability == UpdateAvailability.DEVELOPER_TRIGGERED_UPDATE_IN_PROGRESS

        if (!canStart) {
          promise.reject("E_NO_UPDATE", "No update is currently available to start.")
          return@addOnSuccessListener
        }

        val options = AppUpdateOptions.defaultOptions(resolvedType)
        if (!info.isUpdateTypeAllowed(options)) {
          promise.reject("E_TYPE_NOT_ALLOWED", "Update type '$updateType' is not allowed for this update.")
          return@addOnSuccessListener
        }

        if (resolvedType == AppUpdateType.FLEXIBLE) {
          registerInstallListener()
        }

        pendingUpdatePromise = promise
        pendingUpdateType = resolvedType

        try {
          val started = appUpdateManager.startUpdateFlowForResult(
            info,
            activity,
            options,
            UPDATE_REQUEST_CODE,
          )
          if (!started) {
            pendingUpdatePromise = null
            pendingUpdateType = null
            if (resolvedType == AppUpdateType.FLEXIBLE) unregisterInstallListener()
            promise.reject("E_START_FAILED", "Google Play could not launch the update flow.")
          }
        } catch (e: Exception) {
          pendingUpdatePromise = null
          pendingUpdateType = null
          if (resolvedType == AppUpdateType.FLEXIBLE) unregisterInstallListener()
          promise.reject("E_START_FAILED", e.message ?: "Failed to launch Google Play update flow.", e)
        }
      }
      .addOnFailureListener { error ->
        val code = (error as? InstallException)?.errorCode
        promise.reject(installErrorReason(code), error.message ?: "Failed to check update before starting.")
      }
  }

  @ReactMethod
  fun completeUpdate(promise: Promise) {
    if (!playServicesReady()) {
      promise.reject("E_PLAY_SERVICES_UNAVAILABLE", "Google Play Services is not available.")
      return
    }
    appUpdateManager.completeUpdate()
      .addOnSuccessListener { promise.resolve(true) }
      .addOnFailureListener { error ->
        val code = (error as? InstallException)?.errorCode
        promise.reject(installErrorReason(code), error.message ?: "Failed to complete the update.")
      }
  }

  // Required by NativeEventEmitter / DeviceEventEmitter consumers.
  @ReactMethod
  fun addListener(eventName: String) = Unit

  @ReactMethod
  fun removeListeners(count: Double) = Unit

  private fun serializeAppUpdateInfo(info: AppUpdateInfo): WritableMap {
    val immediateAllowed = info.isUpdateTypeAllowed(AppUpdateOptions.defaultOptions(AppUpdateType.IMMEDIATE))
    val flexibleAllowed = info.isUpdateTypeAllowed(AppUpdateOptions.defaultOptions(AppUpdateType.FLEXIBLE))
    val staleness = info.clientVersionStalenessDays()
    val status = info.installStatus()
    val totalBytes = info.totalBytesToDownload()
    val downloadedBytes = info.bytesDownloaded()

    return Arguments.createMap().apply {
      putBoolean("supported", true)
      putInt("updateAvailability", info.updateAvailability())
      putString("updateAvailabilityName", availabilityName(info.updateAvailability()))
      putInt("availableVersionCode", info.availableVersionCode())
      putInt("updatePriority", info.updatePriority())
      if (staleness != null) {
        putInt("clientVersionStalenessDays", staleness)
      } else {
        putNull("clientVersionStalenessDays")
      }
      putBoolean("immediateAllowed", immediateAllowed)
      putBoolean("flexibleAllowed", flexibleAllowed)
      putInt("installStatus", status)
      putString("installStatusName", installStatusName(status))
      putDouble("bytesDownloaded", downloadedBytes.toDouble())
      putDouble("totalBytesToDownload", totalBytes.toDouble())
    }
  }

  private fun registerInstallListener() {
    if (listenerRegistered) return
    appUpdateManager.registerListener(installStateListener)
    listenerRegistered = true
  }

  private fun unregisterInstallListener() {
    if (!listenerRegistered) return
    try {
      appUpdateManager.unregisterListener(installStateListener)
    } catch (_: Exception) {
      // Ignore if already unregistered.
    }
    listenerRegistered = false
  }

  private fun emit(event: String, payload: WritableMap?) {
    if (reactContext.hasActiveReactInstance()) {
      reactContext.emitDeviceEvent(event, payload)
    }
  }

  private fun availabilityName(value: Int): String = when (value) {
    UpdateAvailability.UPDATE_NOT_AVAILABLE -> "UPDATE_NOT_AVAILABLE"
    UpdateAvailability.UPDATE_AVAILABLE -> "UPDATE_AVAILABLE"
    UpdateAvailability.DEVELOPER_TRIGGERED_UPDATE_IN_PROGRESS -> "DEVELOPER_TRIGGERED_UPDATE_IN_PROGRESS"
    else -> "UNKNOWN"
  }

  private fun installStatusName(value: Int): String = when (value) {
    InstallStatus.PENDING -> "PENDING"
    InstallStatus.DOWNLOADING -> "DOWNLOADING"
    InstallStatus.DOWNLOADED -> "DOWNLOADED"
    InstallStatus.INSTALLING -> "INSTALLING"
    InstallStatus.INSTALLED -> "INSTALLED"
    InstallStatus.FAILED -> "FAILED"
    InstallStatus.CANCELED -> "CANCELED"
    else -> "UNKNOWN"
  }

  private fun installErrorReason(code: Int?): String = when (code) {
    -10 -> "ERROR_APP_NOT_OWNED"
    -9 -> "ERROR_PLAY_STORE_NOT_FOUND"
    -7 -> "ERROR_INSTALL_UNAVAILABLE"
    -6 -> "ERROR_INSTALL_NOT_ALLOWED"
    -5 -> "ERROR_INSTALL_IN_PROGRESS"
    -4 -> "ERROR_INVALID_REQUEST"
    -3 -> "ERROR_API_NOT_AVAILABLE"
    -2 -> "ERROR_UNKNOWN"
    else -> "E_PLAY_UPDATE_ERROR"
  }

  override fun onHostResume() = Unit

  override fun onHostPause() = Unit

  override fun onHostDestroy() {
    unregisterInstallListener()
  }

  override fun invalidate() {
    unregisterInstallListener()
    pendingUpdatePromise = null
    pendingUpdateType = null
    reactContext.removeActivityEventListener(activityListener)
    reactContext.removeLifecycleEventListener(this)
    super.invalidate()
  }
}
