package com.bulkimart.seller.download

import android.app.DownloadManager
import android.content.Context
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.os.Handler
import android.os.Looper
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.module.annotations.ReactModule

/**
 * Saves a report (a short-lived signed CSV link from our API) straight into the phone's Downloads folder with
 * Android's DownloadManager, inside the app. Before, the link was opened in the browser, and some phones'
 * security apps (Motorola "Potentially risky website") stopped it, while the app still said it had worked.
 *
 * download(url, fileName) resolves with the file name once the file is saved, and rejects with FAILED (the server
 * refused or the network dropped), TIMEOUT, or UNSUPPORTED on Android 9 and older, where writing to the public
 * Downloads folder needs a storage permission the app does not ask for (the screen then falls back to the browser).
 * The system shows its own "download complete" notification; tapping it opens the file.
 */
@ReactModule(name = ReportDownloadModule.NAME)
class ReportDownloadModule(private val context: ReactApplicationContext) : ReactContextBaseJavaModule(context) {
  companion object {
    const val NAME = "BulkimartReportDownload"
    private const val POLL_MS = 500L
    private const val LIMIT_MS = 90_000L
  }

  override fun getName() = NAME

  @ReactMethod
  fun download(url: String, fileName: String, promise: Promise) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) { promise.reject("UNSUPPORTED", "Android 9 or older"); return }
    val safeName = fileName.replace(Regex("[^A-Za-z0-9._-]"), "_").ifBlank { "bulkimart-report.csv" }
    val manager = context.getSystemService(Context.DOWNLOAD_SERVICE) as DownloadManager
    val id = try {
      manager.enqueue(
        DownloadManager.Request(Uri.parse(url))
          .setTitle(safeName)
          .setDescription("Bulkimart report")
          .setMimeType("text/csv")
          .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
          .setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, safeName),
      )
    } catch (e: Exception) {
      promise.reject("FAILED", e.message ?: "Could not start the download", e)
      return
    }
    val handler = Handler(Looper.getMainLooper())
    val started = System.currentTimeMillis()
    val check = object : Runnable {
      override fun run() {
        val status = manager.query(DownloadManager.Query().setFilterById(id))?.use { c ->
          if (c.moveToFirst()) c.getInt(c.getColumnIndexOrThrow(DownloadManager.COLUMN_STATUS)) else DownloadManager.STATUS_FAILED
        } ?: DownloadManager.STATUS_FAILED
        when {
          status == DownloadManager.STATUS_SUCCESSFUL -> promise.resolve(safeName)
          status == DownloadManager.STATUS_FAILED -> { manager.remove(id); promise.reject("FAILED", "The report could not be downloaded") }
          System.currentTimeMillis() - started > LIMIT_MS -> { manager.remove(id); promise.reject("TIMEOUT", "The download took too long") }
          else -> handler.postDelayed(this, POLL_MS)
        }
      }
    }
    handler.postDelayed(check, POLL_MS)
  }
}
