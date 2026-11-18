package expo.modules.miniplayeredge

import android.content.Context
import android.graphics.Rect
import android.os.Build
import android.view.View
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.views.ExpoView

/** A transparent, non-interactive region; never installs a global Back handler. */
class MiniPlayerEdgeView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  var exclusionActive = false
    set(value) {
      if (field == value) return
      field = value
      updateExclusion()
    }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    updateExclusion()
  }

  override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) {
    super.onLayout(changed, left, top, right, bottom)
    updateExclusion()
  }

  override fun onVisibilityAggregated(isVisible: Boolean) {
    super.onVisibilityAggregated(isVisible)
    updateExclusion()
  }

  override fun onWindowVisibilityChanged(visibility: Int) {
    super.onWindowVisibilityChanged(visibility)
    updateExclusion()
  }

  override fun onDetachedFromWindow() {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      systemGestureExclusionRects = emptyList()
    }
    super.onDetachedFromWindow()
  }

  private fun updateExclusion() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return
    systemGestureExclusionRects =
      if (exclusionActive && isAttachedToWindow && isShown && windowVisibility == View.VISIBLE && width > 0 && height > 0) {
        listOf(Rect(0, 0, width, height))
      } else {
        emptyList()
      }
  }
}
