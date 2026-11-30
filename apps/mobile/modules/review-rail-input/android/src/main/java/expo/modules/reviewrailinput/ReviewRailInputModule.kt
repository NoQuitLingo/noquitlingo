package expo.modules.reviewrailinput

import android.content.Context
import android.os.Build
import android.view.InputDevice
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.views.ExpoView

class ReviewRailInputModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("ReviewRailInput")
    // Fabric queues scroll commands for its next frame. Request a real drawing
    // deadline on contact, independently of that queue, even after a long idle.
    AsyncFunction("wake") {
      appContext.currentActivity?.window?.decorView?.invalidate()
      Unit
    }.runOnQueue(Queues.MAIN)
    View(ReviewRailInputView::class) {
      Prop("tracking") { view: ReviewRailInputView, tracking: Boolean ->
        view.track(tracking)
      }
    }
  }
}

/** RNGH owns the stream at the root. Opt out of frame-batched MOVE delivery
 * only between down and up/cancel on the index; keep normal list scrolling buffered. */
class ReviewRailInputView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  private var tracking = false

  private val keepFrames = object : Runnable {
    override fun run() {
      if (!tracking) return
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.VANILLA_ICE_CREAM) {
        requestedFrameRate = REQUESTED_FRAME_RATE_CATEGORY_HIGH
      }
      // Keep the display out of idle pacing without filling its render queue.
      // Actual letter changes invalidate immediately, independent of this pulse.
      invalidate()
      postDelayed(this, 40L)
    }
  }

  fun track(active: Boolean) {
    if (tracking == active) return
    tracking = active
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
      requestUnbufferedDispatch(if (active) InputDevice.SOURCE_CLASS_POINTER else InputDevice.SOURCE_CLASS_NONE)
    }
    if (active) {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.VANILLA_ICE_CREAM) {
        requestedFrameRate = REQUESTED_FRAME_RATE_CATEGORY_HIGH
      }
      invalidate()
      // A tap needs only its own frame; there is no hold to keep responsive.
      postDelayed(keepFrames, 120L)
    } else {
      removeCallbacks(keepFrames)
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.VANILLA_ICE_CREAM) {
        requestedFrameRate = REQUESTED_FRAME_RATE_CATEGORY_NO_PREFERENCE
      }
    }
  }

  override fun onWindowFocusChanged(hasWindowFocus: Boolean) {
    super.onWindowFocusChanged(hasWindowFocus)
    if (!hasWindowFocus) track(false)
  }

  override fun onDetachedFromWindow() {
    track(false)
    super.onDetachedFromWindow()
  }
}
