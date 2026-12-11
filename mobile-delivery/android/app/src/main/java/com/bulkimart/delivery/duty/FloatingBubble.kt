package com.bulkimart.delivery.duty

import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.graphics.PixelFormat
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.provider.Settings
import android.view.Gravity
import android.view.MotionEvent
import android.view.WindowManager
import android.widget.ImageView
import com.bulkimart.delivery.MainActivity
import com.bulkimart.delivery.R
import kotlin.math.abs

/**
 * The small round logo shown over other apps while the rider is on duty and the app is minimised.
 * Tap: opens the app. Drag: moves it; on release it snaps to the nearer side of the screen.
 *
 * Needs "Display over other apps" (Settings.canDrawOverlays). Without it nothing is shown. It is also what lets
 * Android 15+ open the app by itself for a new offer: an app may start a screen from the background only while
 * one of its overlay windows is visible.
 */
class FloatingBubble(private val context: Context) {
  private val windowManager = context.getSystemService(Context.WINDOW_SERVICE) as WindowManager
  private var view: ImageView? = null
  private var params: WindowManager.LayoutParams? = null

  private fun dp(value: Int) = (value * context.resources.displayMetrics.density).toInt()

  @SuppressLint("ClickableViewAccessibility")
  fun show() {
    if (view != null) return
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && !Settings.canDrawOverlays(context)) return
    val size = dp(58)
    val layout = WindowManager.LayoutParams(
      size, size,
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
      else @Suppress("DEPRECATION") WindowManager.LayoutParams.TYPE_PHONE,
      WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS,
      PixelFormat.TRANSLUCENT,
    ).apply {
      gravity = Gravity.TOP or Gravity.START
      x = context.resources.displayMetrics.widthPixels - size - dp(8)
      y = context.resources.displayMetrics.heightPixels / 3
    }
    val bubble = ImageView(context).apply {
      setImageResource(R.mipmap.ic_launcher_round)
      scaleType = ImageView.ScaleType.CENTER_CROP
      setPadding(dp(3), dp(3), dp(3), dp(3))
      background = GradientDrawable().apply { shape = GradientDrawable.OVAL; setColor(0xFFFFFFFF.toInt()); setStroke(dp(2), 0xFF08B9E8.toInt()) }
      elevation = dp(6).toFloat()
      contentDescription = "Open BulkiMart Delivery"
    }
    var downX = 0f; var downY = 0f; var startX = 0; var startY = 0; var moved = false
    bubble.setOnTouchListener { v, event ->
      val p = params ?: return@setOnTouchListener false
      when (event.action) {
        MotionEvent.ACTION_DOWN -> { downX = event.rawX; downY = event.rawY; startX = p.x; startY = p.y; moved = false; true }
        MotionEvent.ACTION_MOVE -> {
          val dx = event.rawX - downX; val dy = event.rawY - downY
          if (abs(dx) > dp(6) || abs(dy) > dp(6)) moved = true
          if (moved) { p.x = startX + dx.toInt(); p.y = startY + dy.toInt(); safeUpdate(v, p) }
          true
        }
        MotionEvent.ACTION_UP -> {
          if (!moved) { v.performClick(); openApp() } else {
            val width = context.resources.displayMetrics.widthPixels
            p.x = if (p.x + size / 2 < width / 2) dp(8) else width - size - dp(8)
            p.y = p.y.coerceIn(dp(24), context.resources.displayMetrics.heightPixels - size - dp(48))
            safeUpdate(v, p)
          }
          true
        }
        else -> false
      }
    }
    try {
      windowManager.addView(bubble, layout)
      view = bubble; params = layout
    } catch (_: Exception) {
      // Overlay permission was just turned off, or the system refused: no bubble this time.
    }
  }

  fun hide() {
    val v = view ?: return
    view = null; params = null
    try { windowManager.removeView(v) } catch (_: Exception) { /* already gone */ }
  }

  private fun safeUpdate(v: android.view.View, p: WindowManager.LayoutParams) {
    try { windowManager.updateViewLayout(v, p) } catch (_: Exception) { /* removed meanwhile */ }
  }

  private fun openApp() {
    val intent = Intent(context, MainActivity::class.java)
      .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_REORDER_TO_FRONT or Intent.FLAG_ACTIVITY_SINGLE_TOP)
    try { context.startActivity(intent) } catch (_: Exception) { /* nothing to open into */ }
  }
}
