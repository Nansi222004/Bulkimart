package com.bulkimart.delivery.duty

import android.content.Context

/**
 * What the on-duty service needs to carry on after Android restarts it, and what the offer receiver checks
 * ("is the rider on duty?"). App-private storage; the app has allowBackup=false. Cleared when duty ends.
 */
object DutyPrefs {
  private const val FILE = "rider_duty"
  private const val KEY_URL = "presence_url"
  private const val KEY_TOKEN = "token"

  fun save(context: Context, presenceUrl: String, token: String) {
    context.getSharedPreferences(FILE, Context.MODE_PRIVATE).edit()
      .putString(KEY_URL, presenceUrl).putString(KEY_TOKEN, token).apply()
  }

  /** (presenceUrl, token) while on duty, else null. */
  fun read(context: Context): Pair<String, String>? {
    val prefs = context.getSharedPreferences(FILE, Context.MODE_PRIVATE)
    val url = prefs.getString(KEY_URL, null).orEmpty()
    val token = prefs.getString(KEY_TOKEN, null).orEmpty()
    return if (url.startsWith("https://") && token.isNotEmpty()) url to token else null
  }

  fun isOnDuty(context: Context) = read(context) != null

  fun clear(context: Context) {
    context.getSharedPreferences(FILE, Context.MODE_PRIVATE).edit().clear().apply()
  }
}
