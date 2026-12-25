package expo.modules.noquitlingonativetabs

import android.animation.ValueAnimator
import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.DashPathEffect
import android.graphics.Paint
import android.graphics.Path
import android.os.Build
import android.provider.Settings
import android.util.Log
import android.view.Choreographer
import android.view.View
import androidx.core.graphics.PathParser
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.views.ExpoView
import org.json.JSONObject
import kotlin.math.roundToInt

private data class IconPart(
  val path: Path,
  val filled: Boolean,
  val opacity: Float,
  val strokeWidth: Float,
  val dash: DashPathEffect?,
)

private data class IconMotion(val duration: Double, val sampleRate: Double, val frames: List<List<IconPart>>)

/** One immutable parse shared by the ten persistent default/selected views. */
private object IconMotions {
  private var cached: Map<String, IconMotion>? = null

  fun load(context: Context): Map<String, IconMotion> {
    cached?.let { return it }
    val data = context.assets.open("navigation-icon-motion.json").bufferedReader().use { JSONObject(it.readText()) }
    require(data.getInt("version") == 1)
    val rate = data.getDouble("sampleRate")
    require(rate > 0)
    val icons = data.getJSONObject("icons")
    return icons.keys().asSequence().associateWith { name ->
      val icon = icons.getJSONObject(name)
      val definitions = icon.getJSONArray("parts")
      val frames = icon.getJSONArray("frames")
      IconMotion(icon.getDouble("duration"), rate, (0 until frames.length()).map { frameIndex ->
        val parts = frames.getJSONObject(frameIndex).getJSONArray("parts")
        require(parts.length() == definitions.length())
        (0 until parts.length()).map { partIndex ->
          val part = parts.getJSONObject(partIndex)
          val definition = definitions.getJSONObject(partIndex)
          val dash = definition.optDouble("dashLength", 0.0).toFloat()
          IconPart(
            requireNotNull(PathParser.createPathFromPathData(part.getString("d"))),
            definition.optBoolean("filled", false),
            part.getDouble("opacity").toFloat(),
            part.getDouble("strokeWidth").toFloat(),
            if (dash > 0) DashPathEffect(floatArrayOf(dash, dash), part.getDouble("strokeDashoffset").toFloat()) else null,
          )
        }
      })
    }.also { cached = it }
  }
}

/**
 * A native vector leaf inside the existing glass tab's two content templates.
 * Selection is supplied by NoQuitLingoTabsView, not a later JS focus commit. Normal
 * descendant invalidation makes GlassHostView re-record its Compose content.
 */
class NoQuitLingoTabIconView(context: Context, appContext: AppContext) :
  ExpoView(context, appContext), Choreographer.FrameCallback {
  private val motions = IconMotions.load(context)
  private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    strokeCap = Paint.Cap.ROUND
    strokeJoin = Paint.Join.ROUND
  }
  private var iconName = ""
  private var motion: IconMotion? = null
  private var tint = Color.BLACK
  private var selectedTemplate = false
  private var selected = false
  private var owner: NoQuitLingoTabsView? = null
  private var frame = -1
  private var startedAt = 0L
  private var running = false
  private var disposed = false
  private var traceEnabled = false
  private var drawnFrames = 0
  var tabKey = ""
    private set
  override val shouldUseAndroidLayout = false

  init {
    setWillNotDraw(false)
    importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
  }

  fun setIcon(name: String) {
    if (name == iconName) return
    stop("icon-change")
    iconName = name
    motion = motions[name]
    invalidate()
  }

  fun updateTabKey(key: String) {
    if (key == tabKey) return
    stop("key-change")
    tabKey = key
    owner?.syncTabIcon(this)
  }

  fun setSelectedTemplate(value: Boolean) {
    if (value == selectedTemplate) return
    selectedTemplate = value
    if (!value) stop("default-template")
    invalidate()
  }

  fun setColor(color: Int) {
    if (tint == color) return
    tint = color
    invalidate()
  }

  internal fun setSelection(value: Boolean, animate: Boolean, tracing: Boolean) {
    traceEnabled = tracing
    if (selected == value) return
    selected = value
    stop(if (value) "retarget" else "deselected")
    if (value && animate && canAnimateIcon() && motion != null) {
      startedAt = System.nanoTime()
      drawnFrames = 1
      frame = 0
      running = true
      trace("start $iconName duration=${motion!!.duration}")
      invalidate()
      Choreographer.getInstance().postFrameCallback(this)
    }
  }

  private fun animationsEnabled(): Boolean = if (Build.VERSION.SDK_INT >= 26) {
    ValueAnimator.areAnimatorsEnabled()
  } else {
    Settings.Global.getFloat(context.contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f) > 0f
  }

  private fun canAnimateIcon() = !disposed && selected && selectedTemplate && isAttachedToWindow &&
    isShown && windowVisibility == View.VISIBLE && hasWindowFocus() && animationsEnabled()

  override fun doFrame(frameTimeNanos: Long) {
    if (!running) return
    if (!canAnimateIcon()) { stop("inactive-or-reduced-motion"); return }
    val icon = motion ?: run { stop("missing-icon"); return }
    val elapsed = ((frameTimeNanos - startedAt) / 1_000_000.0).coerceAtLeast(0.0)
    if (elapsed >= icon.duration) { stop("complete"); return }
    val next = (elapsed * icon.sampleRate / 1000).roundToInt().coerceIn(0, icon.frames.lastIndex)
    if (next != frame) {
      frame = next
      drawnFrames++
      invalidate()
    }
    Choreographer.getInstance().postFrameCallback(this)
  }

  private fun stop(reason: String) {
    if (running) {
      Choreographer.getInstance().removeFrameCallback(this)
      running = false
      trace("stop $iconName reason=$reason frames=$drawnFrames")
    }
    if (frame != -1) {
      frame = -1
      invalidate()
    }
  }

  override fun onDraw(canvas: Canvas) {
    super.onDraw(canvas)
    val icon = motion ?: return
    val parts = icon.frames[if (frame >= 0) frame else icon.frames.lastIndex]
    val saved = canvas.save()
    canvas.scale(width / 24f, height / 24f)
    for (part in parts) {
      if (part.opacity <= 0 || (part.filled && !selectedTemplate)) continue
      paint.color = tint
      paint.alpha = (Color.alpha(tint) * part.opacity).roundToInt().coerceIn(0, 255)
      paint.style = if (part.filled) Paint.Style.FILL else Paint.Style.STROKE
      paint.strokeWidth = part.strokeWidth
      paint.pathEffect = if (part.filled) null else part.dash
      canvas.drawPath(part.path, paint)
    }
    canvas.restoreToCount(saved)
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    if (disposed) return
    var ancestor = parent
    while (ancestor != null && ancestor !is NoQuitLingoTabsView) ancestor = ancestor.parent
    owner = ancestor as? NoQuitLingoTabsView
    owner?.registerTabIcon(this)
  }

  override fun onDetachedFromWindow() {
    stop("detached")
    owner?.unregisterTabIcon(this)
    owner = null
    super.onDetachedFromWindow()
  }

  override fun onWindowFocusChanged(hasWindowFocus: Boolean) {
    super.onWindowFocusChanged(hasWindowFocus)
    if (!hasWindowFocus) stop("window-inactive")
  }

  override fun onWindowVisibilityChanged(visibility: Int) {
    super.onWindowVisibilityChanged(visibility)
    if (visibility != View.VISIBLE) stop("window-hidden")
  }

  fun dispose() {
    disposed = true
    stop("disposed")
    owner?.unregisterTabIcon(this)
    owner = null
  }

  private fun trace(message: String) {
    // Match the existing owner trace opt-in and OEM-surviving priority.
    if (traceEnabled) Log.w("NoQuitLingoTabIcon", message)
  }
}
