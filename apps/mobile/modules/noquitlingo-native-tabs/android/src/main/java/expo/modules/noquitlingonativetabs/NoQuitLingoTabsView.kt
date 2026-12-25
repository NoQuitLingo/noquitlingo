package expo.modules.noquitlingonativetabs

import android.content.Context
import android.os.SystemClock
import android.util.Log
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.view.ViewTreeObserver
import com.facebook.react.uimanager.PointerEvents
import com.facebook.react.uimanager.ReactPointerEventsView
import com.facebook.react.views.view.ReactViewGroup
import com.facebook.react.views.view.ReactViewManager
import expo.modules.androidglassview.AndroidGlassBottomTabs
import expo.modules.androidglassview.AndroidGlassSelectionOwner
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView
import org.json.JSONObject

/** Fabric owns ALL child frames and order, including the existing glass bar. */
class NoQuitLingoTabsView(context: Context, appContext: AppContext) :
  ExpoView(context, appContext), AndroidGlassSelectionOwner, ReactPointerEventsView,
  ViewTreeObserver.OnPreDrawListener {
  private val onSelectionRequest by EventDispatcher()
  private val pointerEventsManager = ReactViewManager()
  private data class Page(val key: String, val nativeID: String)
  private var pages = emptyList<Page>()
  private var bar: AndroidGlassBottomTabs? = null
  private var backdropPage: View? = null
  private var backdropBar: AndroidGlassBottomTabs? = null
  private var backdropActive = false
  private var backdropContentDirty = false
  private var loadingNativeID: String? = null
  private var epoch: String? = null
  private var revision = -1L
  private var authority = -1L
  private var issued = 0L
  private var acknowledged = 0L
  private var authorityBase = 0L
  private var selected: String? = null
  private var active = false
  private var disposed = false
  private var observer: ViewTreeObserver? = null
  private var debugTracing = false
  private val tabIcons = mutableSetOf<NoQuitLingoTabIconView>()
  private var iconSelectedKey: String? = null
  override val shouldUseAndroidLayout = false
  override val pointerEvents: PointerEvents
    get() = if (active && !disposed) PointerEvents.AUTO else PointerEvents.NONE

  init {
    // The glass bar grows beyond its resting child frame while held or dragged.
    // Keep the host's viewport clip, but do not clip each child to its own bounds.
    clipChildren = false
  }

  private fun setInteractive(child: View, interactive: Boolean) {
    if (child !is ReactViewGroup) return
    val events = if (interactive) PointerEvents.AUTO else PointerEvents.NONE
    if (child.pointerEvents != events) {
      // RN's touch-target DFS does not check Android visibility. Use its public
      // setter so both pointerEvents and its interaction metadata stay aligned.
      pointerEventsManager.setPointerEvents(child, if (interactive) "auto" else "none")
    }
  }

  // Test-build acceptance evidence only; no account IDs or content are logged.
  private fun trace(message: String) {
    // WARN priority survives OEM per-process log filtering; this tag is a trace,
    // not an application failure. Release frames never opt into it.
    if (debugTracing) Log.w("NoQuitLingoTabsTrace", "$message at=${SystemClock.uptimeMillis()}")
  }

  fun insertReactChild(child: View, index: Int) {
    addView(child, index)
    if (child is AndroidGlassBottomTabs) {
      check(bar == null) { "Only one glass bar is supported" }
      bar = child
      child.attachSelectionOwner(this)
    } else {
      child.visibility = View.INVISIBLE
      setInteractive(child, false)
      child.importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
    }
    reconcile()
  }

  fun removeReactChild(child: View) {
    if (child === bar) {
      bar?.detachSelectionOwner(this)
      bar = null
    }
    removeView(child)
    reconcile()
  }

  fun applyFrame(json: String) {
    if (disposed) return
    val model = JSONObject(json)
    val nextEpoch = model.getString("epoch")
    if (epoch != null && epoch != nextEpoch) return
    val nextRevision = model.getLong("revision")
    val nextAuthority = model.getLong("authorityId")
    val ack = model.getLong("ackRequestId")
    if (nextRevision <= revision || nextAuthority < authority || ack < 0 || ack > issued) return
    if (nextAuthority == authority && ack < acknowledged) return
    val entries = model.getJSONArray("pages")
    require(entries.length() in 1..5)
    val nextPages = (0 until entries.length()).map { i ->
      val item = entries.getJSONObject(i)
      Page(item.getString("key"), item.getString("nativeID"))
    }
    require(nextPages.map { it.key }.toSet().size == nextPages.size)
    require(nextPages.map { it.nativeID }.toSet().size == nextPages.size)
    val nextLoadingID = model.optString("loadingNativeID").takeIf { it.isNotBlank() }
    require(nextLoadingID == null || nextPages.none { it.nativeID == nextLoadingID })
    val desired = model.getString("selectedKey")
    require(nextPages.any { it.key == desired })
    epoch = nextEpoch
    revision = nextRevision
    pages = nextPages
    loadingNativeID = nextLoadingID
    debugTracing = model.optBoolean("traceEnabled", false)
    active = model.getBoolean("active")
    if (nextAuthority > authority) {
      authority = nextAuthority
      authorityBase = issued // Cancel even old events not yet delivered to JS.
      selected = desired
    }
    acknowledged = ack
    if (maxOf(authorityBase, acknowledged) >= issued) selected = desired
    reconcile()
    invalidate()
  }

  override fun onNativeTabSelected(index: Int) {
    if (!active || disposed || issued >= 9007199254740991L) { reconcile(); return }
    val page = pages.getOrNull(index) ?: return
    val currentEpoch = epoch ?: return
    selected = page.key
    issued++
    val warm = findPage(page) != null
    trace("request id=$issued index=$index warm=$warm")
    reconcile() // Same UI-thread callback, before the JS event.
    onSelectionRequest(mapOf("epoch" to currentEpoch, "authorityId" to authority,
      "requestId" to issued, "key" to page.key, "warm" to warm))
  }

  fun selectFromAccessibility(expectedEpoch: String, expectedAuthority: Long, key: String) {
    if (epoch != expectedEpoch || authority != expectedAuthority) return
    val index = pages.indexOfFirst { it.key == key }
    if (index >= 0) onNativeTabSelected(index)
  }

  internal fun registerTabIcon(icon: NoQuitLingoTabIconView) {
    if (disposed) return
    tabIcons.add(icon)
    syncTabIcon(icon) // Attaching an already-selected template never replays.
  }

  internal fun unregisterTabIcon(icon: NoQuitLingoTabIconView) {
    tabIcons.remove(icon)
  }

  internal fun syncTabIcon(icon: NoQuitLingoTabIconView) {
    icon.setSelection(active && selected == icon.tabKey, false, debugTracing)
  }

  private fun updateTabIcons() {
    val nextKey = if (active) selected else null
    if (nextKey == iconSelectedKey) return
    val animate = iconSelectedKey != null && nextKey != null
    iconSelectedKey = nextKey
    for (icon in tabIcons) {
      icon.setSelection(nextKey != null && nextKey == icon.tabKey, animate, debugTracing)
    }
  }

  private fun suspendTabIcons() {
    for (icon in tabIcons) icon.setSelection(false, false, debugTracing)
    iconSelectedKey = null
  }

  private fun findPage(page: Page): View? = findContent(page.nativeID)

  private fun findContent(nativeID: String): View? {
    for (i in 0 until childCount) {
      val child = getChildAt(i)
      if (child !== bar && child.getTag(com.facebook.react.R.id.view_tag_native_id) == nativeID &&
        child.isAttachedToWindow && child.width > 0 && child.height > 0 &&
        child is ViewGroup && child.childCount > 0) return child
    }
    return null
  }

  private fun reconcile() {
    if (disposed) return
    val page = pages.firstOrNull { it.key == selected }
    val visible = if (active && page != null) {
      findPage(page) ?: loadingNativeID?.let { findContent(it) }
    } else null
    for (i in 0 until childCount) {
      val child = getChildAt(i)
      if (child === bar) continue
      val show = child === visible
      // Selection owns hit-testing on the same UI-thread turn as visibility;
      // waiting for React focus props would let retained pages steal input.
      setInteractive(child, show)
      val visibility = if (show) View.VISIBLE else View.INVISIBLE
      if (child.visibility != visibility) {
        if (!show) child.findFocus()?.clearFocus()
        child.visibility = visibility
      }
      val accessibility = if (show) View.IMPORTANT_FOR_ACCESSIBILITY_AUTO
        else View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
      if (child.importantForAccessibility != accessibility) child.importantForAccessibility = accessibility
    }
    bar?.let {
      it.visibility = if (active) View.VISIBLE else View.INVISIBLE
      val index = pages.indexOfFirst { entry -> entry.key == selected }
      if (index >= 0) it.applyOwnedSelection(this, index)
    }
    updateTabIcons()
    // The backdrop records which retained page is visible. Re-record only on
    // display transitions (including loading -> page), never on every pre-draw.
    if (backdropPage !== visible || backdropBar !== bar || backdropActive != active) {
      backdropPage = visible
      backdropBar = bar
      backdropActive = active
      // This transition already records the newly visible page. Do not carry
      // a pending content invalidation from the previously displayed page.
      backdropContentDirty = false
      bar?.invalidateOwnedBackdrop(this)
      val kind = when {
        visible == null -> "none"
        visible.getTag(com.facebook.react.R.id.view_tag_native_id) == loadingNativeID -> "loading"
        else -> "page"
      }
      trace("display id=$issued index=${pages.indexOfFirst { it.key == selected }} kind=$kind active=$active")
    }
  }

  // Fabric calls measure/layout for every child using Yoga. Never delegate to LinearLayout.
  override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
    setMeasuredDimension(MeasureSpec.getSize(widthMeasureSpec), MeasureSpec.getSize(heightMeasureSpec))
  }
  override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) {}
  override fun onInterceptTouchEvent(event: MotionEvent): Boolean = !active
  override fun onDescendantInvalidated(child: View, target: View) {
    super.onDescendantInvalidated(child, target)
    // Native selection can expose a retained wrapper before React thaws its
    // content. The capture copies some ancestor commands, so a later content
    // commit needs a new recording even though the page identity is unchanged.
    // Bar/glyph animation and hidden-page work must not feed a capture loop.
    if (!disposed && active && child === backdropPage && child !== bar) {
      backdropContentDirty = true
    }
  }

  override fun onPreDraw(): Boolean {
    reconcile()
    if (backdropContentDirty) {
      backdropContentDirty = false
      if (active && backdropPage != null) {
        bar?.invalidateOwnedBackdrop(this)
        trace("backdrop id=$issued reason=page-content")
      }
    }
    return true
  }
  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    if (!disposed) {
      observer = viewTreeObserver.also { it.addOnPreDrawListener(this) }
      reconcile()
    }
  }
  override fun onDetachedFromWindow() {
    suspendTabIcons()
    stopObserving()
    super.onDetachedFromWindow()
  }
  private fun stopObserving() {
    observer?.takeIf { it.isAlive }?.removeOnPreDrawListener(this)
    observer = null
  }
  fun dispose() {
    if (disposed) return
    disposed = true
    suspendTabIcons()
    tabIcons.clear()
    stopObserving()
    bar?.detachSelectionOwner(this)
    bar = null
    backdropBar = null
    backdropPage = null
    backdropContentDirty = false
    loadingNativeID = null
    pages = emptyList()
    selected = null
    // No child removal: React/Fabric owns teardown.
  }
}
