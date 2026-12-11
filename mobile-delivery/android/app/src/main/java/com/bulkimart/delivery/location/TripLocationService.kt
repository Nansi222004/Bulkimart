package com.bulkimart.delivery.location

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.location.Location
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import androidx.core.app.NotificationCompat
import com.bulkimart.delivery.MainActivity
import com.bulkimart.delivery.R
import com.bulkimart.delivery.duty.AppVisibility
import com.bulkimart.delivery.duty.DutyPrefs
import com.bulkimart.delivery.duty.FloatingBubble
import com.google.android.gms.location.FusedLocationProviderClient
import com.google.android.gms.location.LocationCallback
import com.google.android.gms.location.LocationRequest
import com.google.android.gms.location.LocationResult
import com.google.android.gms.location.LocationServices
import com.google.android.gms.location.Priority
import java.net.HttpURLConnection
import java.net.URL
import java.util.Locale
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/**
 * The rider's on-duty service: one foreground service (type "location") with one ongoing notification.
 *
 * - **On duty** ([ACTION_DUTY_START]): "You're on duty". Sends the rider's position to /api/delivery/presence
 *   about every [PRESENCE_INTERVAL_MS], so the server keeps offering orders and parcels near them while the app
 *   is minimised, and shows the floating bubble ([FloatingBubble]) whenever the app is not on screen.
 * - **On a trip** ([ACTION_START]): also sends each fix (at most every [TRIP_INTERVAL_MS]) to the trip's own
 *   location endpoint, so the customer sees the vehicle move. [ACTION_STOP] ends only the trip part.
 *
 * Started by the app while it is on screen ([TripLocationModule]). It stops when the rider goes off duty and has
 * no trip, when the server says the session or duty ended (401/403, or presence answers onDuty:false), when a
 * trip endpoint says the trip is over (401/403/404/409/410: only the trip part stops), or after the safety limits.
 * If Android kills it while on duty it restarts (START_STICKY) from [DutyPrefs] — that restart is in the
 * background, so it works only with "Allow all the time" location; without it the service just ends.
 */
class TripLocationService : Service() {
  companion object {
    const val CHANNEL_ID = "trip_location"
    const val DUTY_CHANNEL_ID = "rider_on_duty"
    private const val NOTIFICATION_ID = 7301
    const val ACTION_START = "com.bulkimart.delivery.TRIP_LOCATION_START"
    const val ACTION_STOP = "com.bulkimart.delivery.TRIP_LOCATION_STOP"
    const val ACTION_DUTY_START = "com.bulkimart.delivery.DUTY_START"
    const val ACTION_DUTY_STOP = "com.bulkimart.delivery.DUTY_STOP"
    const val EXTRA_URL = "url"
    const val EXTRA_METHOD = "method"
    const val EXTRA_TOKEN = "token"
    const val EXTRA_TITLE = "title"
    const val EXTRA_TEXT = "text"
    private const val TRIP_INTERVAL_MS = 5_000L
    private const val PRESENCE_INTERVAL_MS = 60_000L
    private const val DUTY_FIX_INTERVAL_MS = 30_000L
    private const val MAX_TRIP_MS = 6 * 60 * 60 * 1000L
    private const val MAX_DUTY_MS = 16 * 60 * 60 * 1000L
    private val TRIP_STOP_CODES = setOf(401, 403, 404, 409, 410)
    private val DUTY_STOP_CODES = setOf(401, 403)

    /** True while a trip's location is being shared (read by the app to avoid sending twice). */
    @Volatile var running = false
      private set

    /** True while the rider is on duty in this service. */
    @Volatile var dutyRunning = false
      private set

    @Volatile private var instance: TripLocationService? = null

    /** Called by [AppVisibility] when the app comes on screen or leaves it. */
    fun onAppVisibilityChanged() {
      instance?.let { s -> s.main.post { s.updateBubble() } }
    }

    fun ensureChannel(context: Context) {
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
      val manager = context.getSystemService(NotificationManager::class.java) ?: return
      if (manager.getNotificationChannel(CHANNEL_ID) == null) {
        manager.createNotificationChannel(
          NotificationChannel(CHANNEL_ID, "Trip location sharing", NotificationManager.IMPORTANCE_LOW).apply {
            description = "Shown while your live location is shared with the customer during a delivery."
            setShowBadge(false)
          },
        )
      }
      if (manager.getNotificationChannel(DUTY_CHANNEL_ID) == null) {
        manager.createNotificationChannel(
          NotificationChannel(DUTY_CHANNEL_ID, "On duty", NotificationManager.IMPORTANCE_LOW).apply {
            description = "Shown while you are on duty, so new orders reach you with the app closed."
            setShowBadge(false)
          },
        )
      }
    }
  }

  private lateinit var fused: FusedLocationProviderClient
  private lateinit var bubble: FloatingBubble
  private val main = Handler(Looper.getMainLooper())
  private val sender = Executors.newSingleThreadExecutor()
  private val sendingTrip = AtomicBoolean(false)
  private val sendingPresence = AtomicBoolean(false)
  private var updatesMode = 0 // 0 = off, 1 = duty (balanced), 2 = trip (high accuracy)
  @Volatile private var tripUrl: String = ""
  @Volatile private var tripMethod: String = "PUT"
  @Volatile private var dutyUrl: String = ""
  @Volatile private var token: String = ""
  @Volatile private var lastTripSentAt = 0L
  @Volatile private var lastPresenceSentAt = 0L
  private var tripStartedAt = 0L
  private var dutyStartedAt = 0L
  private var tripTitle = ""
  private var tripText = ""

  private val callback = object : LocationCallback() {
    override fun onLocationResult(result: LocationResult) {
      result.lastLocation?.let { onFix(it) }
    }
  }

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onCreate() {
    super.onCreate()
    fused = LocationServices.getFusedLocationProviderClient(this)
    bubble = FloatingBubble(this)
    ensureChannel(this)
    instance = this
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    when (intent?.action) {
      null -> {
        // Restarted by Android after it killed the service: only duty can be restored (trips need the app).
        val saved = DutyPrefs.read(this)
        if (saved == null) { finishAll(); return START_NOT_STICKY }
        dutyUrl = saved.first; token = saved.second; dutyStartedAt = System.currentTimeMillis()
      }
      ACTION_DUTY_START -> {
        val url = intent.getStringExtra(EXTRA_URL).orEmpty()
        val bearer = intent.getStringExtra(EXTRA_TOKEN).orEmpty()
        if (!url.startsWith("https://") || bearer.isEmpty()) return keepOrFinish()
        if (dutyUrl.isEmpty()) { dutyStartedAt = System.currentTimeMillis(); lastPresenceSentAt = 0L }
        dutyUrl = url; token = bearer
        DutyPrefs.save(this, url, bearer)
      }
      ACTION_DUTY_STOP -> {
        endDuty()
        return keepOrFinish()
      }
      ACTION_START -> {
        val url = intent.getStringExtra(EXTRA_URL).orEmpty()
        val bearer = intent.getStringExtra(EXTRA_TOKEN).orEmpty()
        if (!url.startsWith("https://") || bearer.isEmpty()) return keepOrFinish()
        if (url != tripUrl) { tripStartedAt = System.currentTimeMillis(); lastTripSentAt = 0L }
        tripUrl = url; token = bearer
        tripMethod = if (intent.getStringExtra(EXTRA_METHOD) == "POST") "POST" else "PUT"
        tripTitle = intent.getStringExtra(EXTRA_TITLE) ?: "Sharing your live location"
        tripText = intent.getStringExtra(EXTRA_TEXT) ?: "The customer can see you on the map until this trip ends."
      }
      ACTION_STOP -> {
        endTrip()
        return keepOrFinish()
      }
      else -> return keepOrFinish()
    }
    if (!goForeground()) { finishAll(); return START_NOT_STICKY }
    if (!applyUpdates()) { finishAll(); return START_NOT_STICKY }
    running = tripUrl.isNotEmpty()
    dutyRunning = dutyUrl.isNotEmpty()
    updateBubble()
    return if (dutyRunning) START_STICKY else START_NOT_STICKY
  }

  /** After a stop action: keep running for whatever is left, or end the service. */
  private fun keepOrFinish(): Int {
    if (tripUrl.isEmpty() && dutyUrl.isEmpty()) { finishAll(); return START_NOT_STICKY }
    // startForegroundService needs startForeground every time, even for a stop request.
    if (!goForeground() || !applyUpdates()) { finishAll(); return START_NOT_STICKY }
    running = tripUrl.isNotEmpty(); dutyRunning = dutyUrl.isNotEmpty()
    updateBubble()
    return if (dutyRunning) START_STICKY else START_NOT_STICKY
  }

  private fun goForeground(): Boolean = try {
    val notification = buildNotification()
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION)
    } else {
      startForeground(NOTIFICATION_ID, notification)
    }
    true
  } catch (_: Exception) {
    // Not allowed now (started from the background without "Allow all the time", or no location permission).
    false
  }

  /** Trip: precise fixes every few seconds. Duty only: a lighter fix every half minute. */
  private fun applyUpdates(): Boolean {
    val wanted = if (tripUrl.isNotEmpty()) 2 else if (dutyUrl.isNotEmpty()) 1 else 0
    if (wanted == updatesMode) return true
    if (updatesMode != 0) { fused.removeLocationUpdates(callback); updatesMode = 0 }
    if (wanted == 0) return true
    return try {
      val request = if (wanted == 2) {
        LocationRequest.Builder(Priority.PRIORITY_HIGH_ACCURACY, TRIP_INTERVAL_MS)
          .setMinUpdateIntervalMillis(TRIP_INTERVAL_MS)
          .setMinUpdateDistanceMeters(10f)
          .build()
      } else {
        LocationRequest.Builder(Priority.PRIORITY_BALANCED_POWER_ACCURACY, DUTY_FIX_INTERVAL_MS)
          .setMinUpdateIntervalMillis(DUTY_FIX_INTERVAL_MS / 2)
          .build()
      }
      fused.requestLocationUpdates(request, callback, Looper.getMainLooper())
      updatesMode = wanted
      true
    } catch (_: SecurityException) {
      false
    }
  }

  private fun onFix(location: Location) {
    val now = System.currentTimeMillis()
    if (tripUrl.isNotEmpty() && now - tripStartedAt > MAX_TRIP_MS) { endTrip(); keepOrFinish(); return }
    if (dutyUrl.isNotEmpty() && now - dutyStartedAt > MAX_DUTY_MS) { endDuty(); keepOrFinish(); return }
    val body = String.format(
      Locale.US, "{\"lat\":%.6f,\"lng\":%.6f,\"accuracy\":%d,\"source\":\"gps\"}",
      location.latitude, location.longitude, location.accuracy.toInt(),
    )
    val bearer = token
    val trip = tripUrl
    if (trip.isNotEmpty() && now - lastTripSentAt >= TRIP_INTERVAL_MS && sendingTrip.compareAndSet(false, true)) {
      lastTripSentAt = now
      val verb = tripMethod
      sender.execute {
        try {
          val (code, _) = send(trip, verb, bearer, body)
          // Only for the trip that is still current (the app may have switched trips meanwhile).
          if (code in TRIP_STOP_CODES && trip == tripUrl) main.post { endTrip(); keepOrFinish() }
        } catch (_: Exception) {
          // No signal or a slow server: the next fix tries again.
        } finally { sendingTrip.set(false) }
      }
    }
    val duty = dutyUrl
    if (duty.isNotEmpty() && now - lastPresenceSentAt >= PRESENCE_INTERVAL_MS && sendingPresence.compareAndSet(false, true)) {
      lastPresenceSentAt = now
      sender.execute {
        try {
          val (code, reply) = send(duty, "PUT", bearer, body)
          // Signed out, no longer approved, or taken off duty on the server (e.g. by an admin).
          if ((code in DUTY_STOP_CODES || reply.contains("\"onDuty\":false")) && duty == dutyUrl) main.post { endDuty(); keepOrFinish() }
        } catch (_: Exception) {
          // Try again on a later fix.
        } finally { sendingPresence.set(false) }
      }
    }
  }

  private fun send(target: String, verb: String, bearer: String, body: String): Pair<Int, String> {
    val connection = URL(target).openConnection() as HttpURLConnection
    return try {
      connection.requestMethod = verb
      connection.connectTimeout = 10_000
      connection.readTimeout = 10_000
      connection.doOutput = true
      connection.setRequestProperty("Content-Type", "application/json")
      connection.setRequestProperty("Accept", "application/json")
      connection.setRequestProperty("Authorization", "Bearer $bearer")
      connection.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
      val code = connection.responseCode
      val reply = (if (code >= 400) connection.errorStream else connection.inputStream)
        ?.use { String(it.readBytes(), Charsets.UTF_8).take(2000) }.orEmpty()
      code to reply
    } finally {
      connection.disconnect()
    }
  }

  private fun buildNotification(): Notification {
    val open = packageManager.getLaunchIntentForPackage(packageName) ?: Intent(this, MainActivity::class.java)
    val tap = PendingIntent.getActivity(this, 0, open, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
    val onTrip = tripUrl.isNotEmpty()
    return NotificationCompat.Builder(this, if (onTrip) CHANNEL_ID else DUTY_CHANNEL_ID)
      .setSmallIcon(R.drawable.ic_stat_trip_location)
      .setContentTitle(if (onTrip) tripTitle else "BulkiMart Delivery – You're on duty")
      .setContentText(if (onTrip) tripText else "New orders will reach you even when the app is closed. Go off duty in the app to stop.")
      .setContentIntent(tap)
      .setOngoing(true)
      .setOnlyAlertOnce(true)
      .setCategory(if (onTrip) NotificationCompat.CATEGORY_NAVIGATION else NotificationCompat.CATEGORY_SERVICE)
      .setPriority(NotificationCompat.PRIORITY_LOW)
      .build()
  }

  /** The bubble shows only while on duty and the app is not on screen (and "Draw over apps" is allowed). */
  private fun updateBubble() {
    if (dutyUrl.isNotEmpty() && !AppVisibility.visible) bubble.show() else bubble.hide()
  }

  private fun endTrip() {
    tripUrl = ""
    running = false
  }

  private fun endDuty() {
    dutyUrl = ""
    dutyRunning = false
    DutyPrefs.clear(this)
    bubble.hide()
  }

  private fun finishAll() {
    endTrip()
    endDuty()
    if (updatesMode != 0) { fused.removeLocationUpdates(callback); updatesMode = 0 }
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) stopForeground(STOP_FOREGROUND_REMOVE) else @Suppress("DEPRECATION") stopForeground(true)
    stopSelf()
  }

  override fun onDestroy() {
    running = false
    dutyRunning = false
    instance = null
    bubble.hide()
    if (updatesMode != 0) { fused.removeLocationUpdates(callback); updatesMode = 0 }
    sender.shutdownNow()
    super.onDestroy()
  }
}
