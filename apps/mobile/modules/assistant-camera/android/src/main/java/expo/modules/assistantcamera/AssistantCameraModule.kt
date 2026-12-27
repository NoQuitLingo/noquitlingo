package expo.modules.assistantcamera

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.Matrix
import android.hardware.camera2.CameraCharacteristics
import android.os.Looper
import android.os.SystemClock
import android.util.Base64
import android.util.Range
import android.util.Size
import androidx.camera.camera2.interop.Camera2CameraInfo
import androidx.camera.camera2.interop.ExperimentalCamera2Interop
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.ImageProxy
import androidx.camera.core.Preview
import androidx.camera.core.UseCaseGroup
import androidx.camera.core.resolutionselector.ResolutionSelector
import androidx.camera.core.resolutionselector.ResolutionStrategy
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import androidx.core.content.ContextCompat
import androidx.core.os.HandlerCompat
import androidx.core.view.doOnLayout
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.Observer
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView
import java.io.ByteArrayOutputStream
import java.util.concurrent.Executors

class AssistantCameraModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("NoQuitLingoAssistantCamera")
    View(AssistantCameraView::class) {
      Events("onCameraReady", "onMountError", "onUnsupportedClock")
      AsyncFunction("captureNextFrame") { view: AssistantCameraView, promise: Promise -> view.capture(promise) }
      AsyncFunction("stop") { view: AssistantCameraView -> view.stop() }
      OnViewDestroys { view: AssistantCameraView -> view.stop() }
    }
  }
}

class AssistantCameraView(context: Context, appContext: AppContext) : ExpoView(context, appContext), DefaultLifecycleObserver {
  override val shouldUseAndroidLayout = true
  private val onCameraReady by EventDispatcher<Unit>()
  private val onMountError by EventDispatcher<Unit>()
  private val onUnsupportedClock by EventDispatcher<Unit>()
  private val main = ContextCompat.getMainExecutor(context)
  // A ready JPEG need not wait for the next display frame. Still settle on
  // main, where finish checks the current request, focus, grant and deadline.
  private val delivery = HandlerCompat.createAsync(Looper.getMainLooper())
  private val worker = Executors.newSingleThreadExecutor()
  private val owner = appContext.currentActivity as? LifecycleOwner
  private val surface = PreviewView(context).apply { implementationMode = PreviewView.ImplementationMode.COMPATIBLE }
  private val selector = ResolutionSelector.Builder().setResolutionStrategy(
    ResolutionStrategy(Size(640, 480), ResolutionStrategy.FALLBACK_RULE_CLOSEST_LOWER_THEN_HIGHER)
  ).build()
  // A slow auto-exposure preview can leave several hundred milliseconds of
  // pre-request exposures in the sensor pipeline, even at VGA resolution.
  private val preview = Preview.Builder().setResolutionSelector(selector)
    .setTargetFrameRate(Range(30, 30)).build()
  private val frames = ImageAnalysis.Builder().setResolutionSelector(
    ResolutionSelector.Builder().setResolutionStrategy(
      ResolutionStrategy(Size(640, 480), ResolutionStrategy.FALLBACK_RULE_CLOSEST_LOWER)
    ).build()
  )
    .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST).build()
  private var provider: ProcessCameraProvider? = null
  private var stopped = false
  private class Request(val promise: Promise, val after: Long = SystemClock.elapsedRealtimeNanos()) {
    var claimed = false
  }
  @Volatile private var pending: Request? = null
  private var ready = false
  private val stream = Observer<PreviewView.StreamState> {
    if (it == PreviewView.StreamState.STREAMING && !ready) {
      if (active()) { ready = true; onCameraReady(Unit) } else fail()
    } else if (ready && it == PreviewView.StreamState.IDLE) fail()
  }

  init {
    addView(surface, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
  }

  private fun permitted() = ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED
  private fun active() = !stopped && isAttachedToWindow && isShown && hasWindowFocus() && permitted() &&
    owner?.lifecycle?.currentState == Lifecycle.State.RESUMED

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    surface.doOnLayout { if (!stopped) start() }
  }

  @androidx.annotation.OptIn(ExperimentalCamera2Interop::class)
  private fun start() {
    if (owner == null || !active()) return fail()
    owner.lifecycle.addObserver(this)
    val future = ProcessCameraProvider.getInstance(context)
    future.addListener({
      if (stopped) return@addListener
      if (!active()) return@addListener fail()
      try {
        val cameraProvider = future.get()
        val back = CameraSelector.DEFAULT_BACK_CAMERA
        val clock = Camera2CameraInfo.from(cameraProvider.getCameraInfo(back))
          .getCameraCharacteristic(CameraCharacteristics.SENSOR_INFO_TIMESTAMP_SOURCE)
        // An UNKNOWN sensor clock cannot prove that exposure began after
        // demand. Use the existing still path instead, before opening a camera.
        if (clock != CameraCharacteristics.SENSOR_INFO_TIMESTAMP_SOURCE_REALTIME) {
          stop()
          onUnsupportedClock(Unit)
          return@addListener
        }
        provider = cameraProvider
        preview.surfaceProvider = surface.surfaceProvider
        val group = UseCaseGroup.Builder().addUseCase(preview).addUseCase(frames)
          .setViewPort(checkNotNull(surface.viewPort)).build()
        cameraProvider.bindToLifecycle(owner, back, group)
        // Keep CameraX's preview outputs stable. Close every unrequested buffer
        // immediately without reading its timestamp or pixels.
        frames.setAnalyzer(worker) { image -> image.use { analyze(it) } }
        surface.previewStreamState.observe(owner, stream)
      } catch (_: Exception) { fail() }
    }, main)
  }

  fun capture(promise: Promise) {
    if (!active()) return promise.reject("ERR_CAMERA_REVOKED", "Camera unavailable", null)
    if (pending != null || !ready) return promise.reject("ERR_CAMERA_FRAME", "Camera busy", null)
    val request = Request(promise)
    pending = request
    postDelayed({
      if (pending === request) worker.execute { main.execute { finish(request, null) } }
    }, 1000)
  }

  private fun analyze(image: ImageProxy) {
    val request = pending ?: return
    if (request.claimed) return
    val exposed = image.imageInfo.timestamp
    if (exposed <= request.after || exposed > SystemClock.elapsedRealtimeNanos()) return
    request.claimed = true
    val result = if (permitted()) runCatching { encode(image) }.getOrNull() else null
    if (result != null) delivery.post { finish(request, result) }
    else main.execute { finish(request, null) }
  }

  private fun finish(request: Request, frame: Map<String, Any>?) {
    if (pending !== request) return
    pending = null
    val promise = request.promise
    when {
      !active() -> promise.reject("ERR_CAMERA_REVOKED", "Camera unavailable", null)
      frame == null || SystemClock.elapsedRealtimeNanos() - request.after >= 1_000_000_000L ->
        promise.reject("ERR_CAMERA_FRAME", "No fresh frame", null)
      else -> promise.resolve(frame)
    }
  }

  private fun encode(image: ImageProxy): Map<String, Any>? {
    val crop = image.cropRect
    val quality = 60
    val maxBytes = 96 * 1024
    // The direct encoder reads duplicate buffers. On an unsupported layout or
    // oversized JPEG the bitmap path can still use this exact exposure.
    val portrait = try {
      portraitJpeg(image, quality, maxBytes)
    } catch (_: RuntimeException) {
      null
    }
    if (portrait != null) {
      return mapOf("width" to crop.height(), "height" to crop.width(),
        "jpeg" to Base64.encodeToString(portrait, Base64.NO_WRAP))
    }

    val source = image.toBitmap()
    try {
      for (edge in intArrayOf(640, 320)) {
        val scale = minOf(1f, edge.toFloat() / maxOf(crop.width(), crop.height()))
        val transform = Matrix().apply {
          setRotate(image.imageInfo.rotationDegrees.toFloat())
          postScale(scale, scale)
        }
        val bitmap = Bitmap.createBitmap(source, crop.left, crop.top, crop.width(), crop.height(), transform, true)
        try {
          val bytes = ByteArrayOutputStream()
          if (bitmap.compress(Bitmap.CompressFormat.JPEG, quality, bytes) && bytes.size() <= maxBytes) {
            return mapOf("width" to bitmap.width, "height" to bitmap.height,
              "jpeg" to Base64.encodeToString(bytes.toByteArray(), Base64.NO_WRAP))
          }
        } finally { if (bitmap !== source) bitmap.recycle() }
      }
      return null
    } finally { source.recycle() }
  }

  private fun fail() {
    if (stopped) return
    stop()
    onMountError(Unit)
  }

  override fun onPause(owner: LifecycleOwner) = fail()

  override fun onWindowFocusChanged(hasWindowFocus: Boolean) {
    super.onWindowFocusChanged(hasWindowFocus)
    if (!hasWindowFocus && ready) fail()
  }

  fun stop() {
    if (stopped) return
    stopped = true
    owner?.lifecycle?.removeObserver(this)
    surface.previewStreamState.removeObserver(stream)
    frames.clearAnalyzer()
    pending?.let { request ->
      pending = null
      // Drain an already claimed frame before the shared capture slot is released.
      worker.execute {
        main.execute { request.promise.reject("ERR_CAMERA_REVOKED", "Camera unavailable", null) }
      }
    }
    provider?.unbind(preview, frames)
    worker.shutdown()
  }

  override fun onDetachedFromWindow() {
    stop()
    super.onDetachedFromWindow()
  }
}
