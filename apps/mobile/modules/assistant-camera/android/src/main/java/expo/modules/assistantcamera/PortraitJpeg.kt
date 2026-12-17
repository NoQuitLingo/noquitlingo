package expo.modules.assistantcamera

import android.graphics.ImageFormat
import android.graphics.Rect
import android.graphics.YuvImage
import android.hardware.DataSpace
import android.os.Build
import androidx.camera.core.ExperimentalGetImage
import androidx.camera.core.ImageProxy
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer

// Rotate only requested, full-range camera frames. Android's JPEG encoder accepts
// tightly packed NV21 directly, without creating and drawing two RGBA bitmaps.
@androidx.annotation.OptIn(ExperimentalGetImage::class)
internal fun portraitJpeg(image: ImageProxy, quality: Int, maxBytes: Int): ByteArray? {
  val crop = image.cropRect
  val w = crop.width()
  val h = crop.height()
  val rotation = image.imageInfo.rotationDegrees
  if (Build.VERSION.SDK_INT < 33 || image.format != ImageFormat.YUV_420_888 ||
    image.image?.dataSpace != DataSpace.DATASPACE_JFIF ||
    (rotation != 90 && rotation != 270) || w !in 2..640 || h !in 2..640 ||
    w % 2 != 0 || h % 2 != 0 || crop.left % 2 != 0 || crop.top < 0 || crop.left < 0 ||
    crop.right > image.width || crop.bottom > image.height) return null

  val planes = image.planes
  if (planes.size != 3 || planes[0].pixelStride != 1 || planes[1].pixelStride !in 1..2 ||
    planes[2].pixelStride !in 1..2) return null

  for ((i, plane) in planes.withIndex()) {
    val sub = if (i == 0) 1 else 2
    val lastRow = (crop.bottom - 1) / sub
    val rowBytes = (crop.right - 1L) / sub * plane.pixelStride + 1
    if (rowBytes > plane.rowStride || lastRow * plane.rowStride.toLong() + rowBytes > plane.buffer.remaining()) return null
  }

  val nv21 = ByteArray(w * h * 3 / 2)
  val clockwise = rotation == 90
  if (!clockwise || !PortraitPixels.pack(planes, crop, nv21)) {
    packPortable(planes, crop, clockwise, nv21)
  }
  val bytes = ByteArrayOutputStream()
  val rotated = YuvImage(nv21, ImageFormat.NV21, h, w, null)
  if (!rotated.compressToJpeg(Rect(0, 0, h, w), quality, bytes) || bytes.size() > maxBytes) return null
  return bytes.toByteArray()
}

// The optional ARM64 fast path transposes 8 × 8 tiles. It never owns or keeps
// camera buffers. Other rotations, ABIs and plane layouts use the same crop below.
@androidx.annotation.Keep
private object PortraitPixels {
  private val loaded = try {
    System.loadLibrary("assistant_camera")
    true
  } catch (_: UnsatisfiedLinkError) {
    false
  }

  private external fun packClockwise(y: ByteBuffer, yStride: Int, u: ByteBuffer, v: ByteBuffer,
    uvStride: Int, width: Int, height: Int, oddTop: Boolean, target: ByteArray): Boolean

  fun pack(planes: Array<ImageProxy.PlaneProxy>, crop: Rect, target: ByteArray): Boolean {
    val (y, u, v) = planes
    if (!loaded || u.pixelStride != 2 || v.pixelStride != 2 || u.rowStride != v.rowStride ||
      crop.width() % 16 != 0 || planes.any { !it.buffer.isDirect }) return false

    fun slice(plane: ImageProxy.PlaneProxy, sub: Int): ByteBuffer {
      val buffer = plane.buffer.duplicate()
      buffer.position(buffer.position() + crop.top / sub * plane.rowStride + crop.left)
      return buffer.slice()
    }
    return try {
      packClockwise(slice(y, 1), y.rowStride, slice(u, 2), slice(v, 2), v.rowStride,
        crop.width(), crop.height(), crop.top % 2 != 0, target)
    } catch (_: UnsatisfiedLinkError) {
      false
    }
  }
}

private fun packPortable(planes: Array<ImageProxy.PlaneProxy>, crop: Rect, clockwise: Boolean, nv21: ByteArray) {
  val w = crop.width()
  val h = crop.height()
  val step = if (clockwise) h else -h
  // A source row becomes a column. The rotated row stride is h bytes
  // for both luma and interleaved chroma.
  val firstRow = if (clockwise) 0 else (w - 1) * h
  val y = planes[0]
  val luma = y.buffer.duplicate()
  val origin = luma.position() + crop.top * y.rowStride + crop.left
  val line = ByteArray(w)
  for (row in 0 until h) {
    luma.position(origin + row * y.rowStride)
    luma.get(line, 0, w)
    var to = firstRow + if (clockwise) h - 1 - row else row
    for (pixel in line) {
      nv21[to] = pixel
      to += step
    }
  }

  // A centered viewport can remove one row from each edge. In that case
  // its chroma centers fall between two input rows; don't shift the crop.
  val next = if (crop.top % 2 != 0) ByteArray(w) else null
  val firstChromaRow = w * h + if (clockwise) 0 else (w / 2 - 1) * h
  for (p in 1..2) {
    val plane = planes[p]
    val stride = plane.pixelStride
    val buf = plane.buffer.duplicate()
    val start = buf.position() + crop.top / 2 * plane.rowStride + crop.left / 2 * stride
    val length = (w / 2 - 1) * stride + 1
    for (row in 0 until h / 2) {
      val base = start + row * plane.rowStride
      buf.position(base)
      buf.get(line, 0, length)
      if (next != null) {
        buf.position(base + plane.rowStride)
        buf.get(next, 0, length)
      }
      // CameraX planes are Y,U,V; NV21 stores V,U pairs.
      var to = firstChromaRow + (2 - p) + if (clockwise) h - 2 - 2 * row else 2 * row
      var col = 0
      while (col < length) {
        nv21[to] = if (next == null) line[col] else
          (((line[col].toInt() and 255) + (next[col].toInt() and 255) + 1) shr 1).toByte()
        col += stride
        to += step
      }
    }
  }
}
