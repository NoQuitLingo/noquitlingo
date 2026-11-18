package expo.modules.localdictionaries

import android.content.Context
import android.view.ActionMode
import android.view.Menu
import android.view.MenuItem
import android.view.MotionEvent
import android.view.VelocityTracker
import android.view.View
import android.view.ViewConfiguration
import android.webkit.WebView
import android.widget.OverScroller
import android.widget.ScrollView
import kotlin.math.abs
import kotlin.math.roundToInt

internal data class DictionaryScrollPosition(val outer: Int, val inner: Int)

/** Consume one delta once: preceding app content first going down, the entry
 * first going back up. Both ranges are viewport bounds, not publisher layout. */
internal fun dictionaryScrollPosition(delta: Int, outer: Int, outerMax: Int, inner: Int, innerMax: Int): DictionaryScrollPosition {
  val parent = outer.coerceIn(0, outerMax.coerceAtLeast(0))
  val child = inner.coerceIn(0, innerMax.coerceAtLeast(0))
  if (delta >= 0) {
    val before = minOf(delta, (outerMax - parent).coerceAtLeast(0))
    return DictionaryScrollPosition(parent + before, (child.toLong() + delta - before).coerceAtMost(innerMax.toLong().coerceAtLeast(0)).toInt())
  }
  val after = maxOf(delta, -child)
  return DictionaryScrollPosition((parent.toLong() + delta - after).coerceAtLeast(0).toInt(), child + after)
}

/** The entry stays a bounded WebView inside the lookup's RN ScrollView.
 * Body-started vertical gestures consume the preceding explanation, then the
 * document, including their fling. Taps, horizontal content, pinch and native
 * selection remain WebView gestures. No publisher script participates. */
internal class DictionaryWebView(context: Context) : WebView(context) {
  var onScrollFinished: (() -> Unit)? = null
  private val configuration = ViewConfiguration.get(context)
  private val motion = OverScroller(context)
  private var outer: ScrollView? = null
  private var velocity: VelocityTracker? = null
  private var startX = 0f
  private var startY = 0f
  private var lastY = 0f
  private var lastFlingY = 0
  private var dragging = false
  private var nativeGesture = false
  private var selecting = false

  private fun scrollParent(): ScrollView? {
    var ancestor = parent
    while (ancestor != null) {
      if (ancestor is ScrollView) return ancestor
      ancestor = ancestor.parent
    }
    return null
  }

  private fun outerRange(parent: ScrollView): Int =
    ((parent.getChildAt(0)?.height ?: 0) - parent.height + parent.paddingTop + parent.paddingBottom).coerceAtLeast(0)

  private fun innerRange(): Int = (computeVerticalScrollRange() - height).coerceAtLeast(0)

  private fun consume(delta: Int) {
    val parent = outer ?: return
    val next = dictionaryScrollPosition(delta, parent.scrollY, outerRange(parent), scrollY, innerRange())
    parent.scrollTo(parent.scrollX, next.outer)
    scrollTo(scrollX, next.inner)
  }

  override fun onTouchEvent(event: MotionEvent): Boolean {
    if (event.actionMasked == MotionEvent.ACTION_DOWN) {
      motion.forceFinished(true)
      outer = scrollParent()
      dragging = false
      nativeGesture = selecting
      startX = event.rawX; startY = event.rawY; lastY = event.rawY
      velocity?.recycle(); velocity = VelocityTracker.obtain()
      // The ordinary RN parent must not steal an entry-started gesture before
      // we can split its delta at the explanation/document boundary.
      if (outer != null) {
        outer?.fling(0)
        parent.requestDisallowInterceptTouchEvent(true)
      }
    }
    val parent = outer ?: return super.onTouchEvent(event)
    // The WebView itself moves while the explanation collapses. Velocity must
    // use screen coordinates, not that moving child's local coordinates.
    MotionEvent.obtain(event).also {
      it.offsetLocation(event.rawX - event.x, event.rawY - event.y)
      velocity?.addMovement(it)
      it.recycle()
    }
    if (selecting || event.pointerCount > 1) nativeGesture = true
    when (event.actionMasked) {
      MotionEvent.ACTION_MOVE -> {
        val dy = lastY - event.rawY
        if (!dragging && !nativeGesture) {
          val vertical = abs(event.rawY - startY)
          val horizontal = abs(event.rawX - startX)
          if (horizontal > configuration.scaledTouchSlop && horizontal > vertical) nativeGesture = true
          else if (vertical > configuration.scaledTouchSlop) {
            dragging = true
            MotionEvent.obtain(event).also {
              it.action = MotionEvent.ACTION_CANCEL
              super.onTouchEvent(it)
              it.recycle()
            }
            parent.requestDisallowInterceptTouchEvent(true)
          }
        }
        lastY = event.rawY
        if (dragging && !nativeGesture) { consume(dy.roundToInt()); return true }
      }
      MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
        if (dragging && !nativeGesture) {
          if (event.actionMasked == MotionEvent.ACTION_UP) {
            velocity?.computeCurrentVelocity(1000, configuration.scaledMaximumFlingVelocity.toFloat())
            val speed = -(velocity?.yVelocity ?: 0f).roundToInt()
            if (abs(speed) >= configuration.scaledMinimumFlingVelocity) {
              lastFlingY = parent.scrollY + scrollY
              motion.fling(0, lastFlingY, 0, speed, 0, 0, 0, outerRange(parent) + innerRange())
              postInvalidateOnAnimation()
            }
          }
          velocity?.recycle(); velocity = null
          dragging = false
          onScrollFinished?.invoke()
          return true
        }
        velocity?.recycle(); velocity = null
      }
    }
    return super.onTouchEvent(event)
  }

  override fun computeScroll() {
    if (motion.computeScrollOffset()) {
      consume(motion.currY - lastFlingY)
      lastFlingY = motion.currY
      if (motion.isFinished) onScrollFinished?.invoke() else postInvalidateOnAnimation()
    } else super.computeScroll()
  }

  override fun startActionMode(callback: ActionMode.Callback, type: Int): ActionMode? {
    val action = super.startActionMode(object : ActionMode.Callback2() {
      override fun onCreateActionMode(mode: ActionMode, menu: Menu) = callback.onCreateActionMode(mode, menu)
      override fun onPrepareActionMode(mode: ActionMode, menu: Menu) = callback.onPrepareActionMode(mode, menu)
      override fun onActionItemClicked(mode: ActionMode, item: MenuItem) = callback.onActionItemClicked(mode, item)
      override fun onDestroyActionMode(mode: ActionMode) { selecting = false; callback.onDestroyActionMode(mode) }
      override fun onGetContentRect(mode: ActionMode, view: View, outRect: android.graphics.Rect) {
        if (callback is ActionMode.Callback2) callback.onGetContentRect(mode, view, outRect)
        else super.onGetContentRect(mode, view, outRect)
      }
    }, type)
    selecting = action != null
    return action
  }

  override fun onDetachedFromWindow() {
    motion.forceFinished(true)
    velocity?.recycle(); velocity = null
    outer = null
    super.onDetachedFromWindow()
  }
}
