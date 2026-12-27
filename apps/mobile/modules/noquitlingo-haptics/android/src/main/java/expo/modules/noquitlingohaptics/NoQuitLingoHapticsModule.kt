package expo.modules.noquitlingohaptics

import android.content.Context
import android.media.AudioAttributes
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.VibrationAttributes
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.provider.Settings
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class NoQuitLingoHapticsModule : Module() {
  private val pulseThread = HandlerThread("NoQuitLingoHapticCutoff")
  private val pulseHandler by lazy {
    pulseThread.start()
    Handler(pulseThread.looper)
  }
  @Volatile private var stopPulse: Runnable? = null

  override fun definition() = ModuleDefinition {
    Name("NoQuitLingoHaptics")

    AsyncFunction("pulseAsync") { durationMs: Int ->
      val context = appContext.reactContext ?: return@AsyncFunction
      if (appContext.currentActivity == null) return@AsyncFunction
      if (
        Settings.System.getInt(
          context.contentResolver,
          Settings.System.HAPTIC_FEEDBACK_ENABLED,
          1
        ) == 0
      ) return@AsyncFunction

      val vibrator = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        (context.getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as? VibratorManager)
          ?.defaultVibrator
      } else {
        @Suppress("DEPRECATION")
        context.getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
      }
      if (vibrator == null || !vibrator.hasVibrator()) return@AsyncFunction

      // Tune duration from JS without another native rebuild. Keep this API
      // bounded to short ticks, with no click/long-buzz fallback.
      val duration = durationMs.coerceIn(1, 50).toLong()
      val audioAttributes = AudioAttributes.Builder()
        .setUsage(AudioAttributes.USAGE_ASSISTANCE_SONIFICATION)
        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
        .build()

      val handler = pulseHandler
      stopPulse?.let { handler.removeCallbacks(it) }
      val stop = object : Runnable {
        override fun run() {
          if (stopPulse !== this) return
          stopPulse = null
          runCatching { vibrator.cancel() }
        }
      }
      stopPulse = stop
      // Request an explicit stop independently of the vibrator's duration
      // handling. Keep the cutoff off the busy UI thread and arm it before
      // starting the pulse, so a slow native call cannot postpone the timer.
      handler.postDelayed(stop, duration)

      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        // Some motors cannot scale amplitude; on those, duration is our knob.
        val amplitude = if (vibrator.hasAmplitudeControl()) 30 else VibrationEffect.DEFAULT_AMPLITUDE
        val effect = VibrationEffect.createOneShot(duration, amplitude)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
          vibrator.vibrate(
            effect,
            VibrationAttributes.Builder().setUsage(VibrationAttributes.USAGE_TOUCH).build()
          )
        } else {
          @Suppress("DEPRECATION")
          vibrator.vibrate(effect, audioAttributes)
        }
      } else {
        @Suppress("DEPRECATION")
        vibrator.vibrate(duration, audioAttributes)
      }
    }

    OnDestroy {
      if (pulseThread.isAlive) {
        pulseHandler.removeCallbacksAndMessages(null)
        stopPulse?.run()
        pulseThread.quitSafely()
      }
    }
  }
}
