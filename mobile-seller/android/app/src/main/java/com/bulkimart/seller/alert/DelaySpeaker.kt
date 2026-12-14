package com.bulkimart.seller.alert

import android.content.Context
import android.media.AudioAttributes
import android.os.Handler
import android.os.Looper
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import java.util.Locale

/**
 * Says "Order … is delayed" aloud with Android's own text-to-speech engine (no extra library), for a Quick order
 * the seller accepted but has not packed in time (backend services/quickOrderDelay.service.js).
 *
 * Used by QuickOrderMessagingService (app closed / in the background) and OrderAlertModule.speak (app open).
 * Speech starts a moment after the ring so the two do not talk over each other, follows the ring volume
 * (USAGE_NOTIFICATION_RINGTONE, so silent mode is respected), and the engine is released after speaking.
 * Indian English first; the phone's default voice when that is not installed.
 */
object DelaySpeaker {
  private const val DELAY_MS = 2500L
  private const val GIVE_UP_MS = 30_000L
  private val main = Handler(Looper.getMainLooper())
  private var tts: TextToSpeech? = null

  fun speak(context: Context, text: String?, afterRing: Boolean = true) {
    val words = text?.trim().orEmpty()
    if (words.isEmpty()) return
    main.postDelayed({ start(context.applicationContext, words) }, if (afterRing) DELAY_MS else 0L)
  }

  private fun start(context: Context, words: String) {
    release()
    var engine: TextToSpeech? = null
    engine = TextToSpeech(context) { status ->
      val current = engine ?: return@TextToSpeech
      if (status != TextToSpeech.SUCCESS) { release(); return@TextToSpeech }
      val indian = Locale("en", "IN")
      if (current.isLanguageAvailable(indian) >= TextToSpeech.LANG_AVAILABLE) current.language = indian
      current.setAudioAttributes(AudioAttributes.Builder()
        .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
        .build())
      current.setSpeechRate(0.9f)
      current.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
        override fun onStart(utteranceId: String?) {}
        override fun onDone(utteranceId: String?) { if (utteranceId == "delay-2") main.post { release() } }
        @Deprecated("Deprecated in Java")
        override fun onError(utteranceId: String?) { main.post { release() } }
      })
      // Said twice, like a shop announcement, so it is caught over counter noise.
      current.speak(words, TextToSpeech.QUEUE_FLUSH, null, "delay-1")
      current.playSilentUtterance(700, TextToSpeech.QUEUE_ADD, "pause")
      current.speak(words, TextToSpeech.QUEUE_ADD, null, "delay-2")
    }
    tts = engine
    main.postDelayed({ if (tts === engine) release() }, GIVE_UP_MS)
  }

  private fun release() {
    tts?.let {
      try { it.stop() } catch (_: Exception) { }
      try { it.shutdown() } catch (_: Exception) { }
    }
    tts = null
  }
}
