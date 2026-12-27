package expo.modules.noquitlingomedia3audio

import android.content.Context
import android.net.Uri
import android.os.Handler
import android.os.Looper
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.util.UnstableApi
import androidx.media3.transformer.Composition
import androidx.media3.transformer.EditedMediaItem
import androidx.media3.transformer.ExportException
import androidx.media3.transformer.ExportResult
import androidx.media3.transformer.Transformer
import expo.modules.kotlin.Promise
import java.io.File
import java.io.FileInputStream
import java.security.MessageDigest
import kotlin.math.roundToLong

@OptIn(markerClass = [UnstableApi::class])
internal object PodcastClipExporter {
  private const val MAX_CLIP_SECONDS = 30.0
  private val mainHandler = Handler(Looper.getMainLooper())
  private val activeExports = mutableMapOf<String, Transformer>()

  fun export(
    context: Context,
    clipId: Long,
    sourceUri: String,
    startSeconds: Double,
    endSeconds: Double,
    promise: Promise,
  ) {
    try {
      require(clipId > 0) { "A positive Clip ID is required." }
      require(sourceUri.isNotBlank()) { "A downloaded audio URI is required." }
      require(startSeconds >= 0) { "Clip start must be non-negative." }
      require(endSeconds > startSeconds) { "Clip end must be after its start." }
      require(endSeconds - startSeconds <= MAX_CLIP_SECONDS + 0.05) {
        "Podcast Clips cannot exceed 30 seconds."
      }
      val startPositionMs = (startSeconds * 1000.0).roundToLong()
      val endPositionMs = (endSeconds * 1000.0).roundToLong()

      val inputUri = Uri.parse(sourceUri)
      require(inputUri.scheme == "file" || inputUri.scheme == "content") {
        "Podcast Clip export only accepts downloaded local audio."
      }
      if (inputUri.scheme == "file") {
        val inputFile = File(inputUri.path ?: "")
        require(inputFile.isFile) { "Downloaded Podcast audio is missing." }
      }

      val outputDirectory = File(context.filesDir, "podcast-review-clips")
      require(outputDirectory.exists() || outputDirectory.mkdirs()) {
        "Could not create the Podcast Clip directory."
      }
      val artifactKey = artifactKey(
        clipId = clipId,
        sourceUri = sourceUri,
        startPositionMs = startPositionMs,
        endPositionMs = endPositionMs,
      )
      val outputFile = File(outputDirectory, "clip-$clipId-${artifactKey.take(20)}.m4a")
      if (outputFile.isFile && outputFile.length() > 0) {
        promise.resolve(result(outputFile, reused = true))
        return
      }

      mainHandler.post {
        startExport(
          context = context,
          artifactKey = artifactKey,
          inputUri = inputUri,
          startPositionMs = startPositionMs,
          endPositionMs = endPositionMs,
          outputFile = outputFile,
          promise = promise,
        )
      }
    } catch (error: Throwable) {
      promise.reject("PODCAST_CLIP_EXPORT_INVALID", error.message, error)
    }
  }

  private fun startExport(
    context: Context,
    artifactKey: String,
    inputUri: Uri,
    startPositionMs: Long,
    endPositionMs: Long,
    outputFile: File,
    promise: Promise,
  ) {
    if (activeExports.containsKey(artifactKey)) {
      promise.reject(
        "PODCAST_CLIP_EXPORT_BUSY",
        "This Podcast Clip is already being exported.",
        null,
      )
      return
    }
    if (outputFile.exists() && !outputFile.delete()) {
      promise.reject(
        "PODCAST_CLIP_EXPORT_OUTPUT",
        "Could not replace an incomplete Podcast Clip.",
        null,
      )
      return
    }

    val clipping = MediaItem.ClippingConfiguration.Builder()
      .setStartPositionMs(startPositionMs)
      .setEndPositionMs(endPositionMs)
      .build()
    val mediaItem = MediaItem.Builder()
      .setUri(inputUri)
      .setClippingConfiguration(clipping)
      .build()
    val editedMediaItem = EditedMediaItem.Builder(mediaItem)
      .setRemoveVideo(true)
      .build()
    val listener = object : Transformer.Listener {
      override fun onCompleted(composition: Composition, exportResult: ExportResult) {
        activeExports.remove(artifactKey)
        try {
          require(outputFile.isFile && outputFile.length() > 0) {
            "Podcast Clip export produced no audio."
          }
          promise.resolve(result(outputFile, reused = false))
        } catch (error: Throwable) {
          outputFile.delete()
          promise.reject("PODCAST_CLIP_EXPORT_OUTPUT", error.message, error)
        }
      }

      override fun onError(
        composition: Composition,
        exportResult: ExportResult,
        exportException: ExportException,
      ) {
        activeExports.remove(artifactKey)
        outputFile.delete()
        promise.reject(
          "PODCAST_CLIP_EXPORT_FAILED",
          exportException.message ?: "Podcast Clip export failed.",
          exportException,
        )
      }
    }
    try {
      val transformer = Transformer.Builder(context)
        .setAudioMimeType(MimeTypes.AUDIO_AAC)
        .addListener(listener)
        .build()
      activeExports[artifactKey] = transformer
      transformer.start(editedMediaItem, outputFile.absolutePath)
    } catch (error: Throwable) {
      activeExports.remove(artifactKey)
      outputFile.delete()
      promise.reject("PODCAST_CLIP_EXPORT_FAILED", error.message, error)
    }
  }

  private fun result(file: File, reused: Boolean): Map<String, Any?> = mapOf(
    "byteSize" to file.length().toDouble(),
    "fileName" to file.name,
    "mimeType" to "audio/mp4",
    "reused" to reused,
    "sourceSha256" to sha256(file),
    "uri" to Uri.fromFile(file).toString(),
  )

  private fun artifactKey(
    clipId: Long,
    sourceUri: String,
    startPositionMs: Long,
    endPositionMs: Long,
  ): String {
    val identity = "$clipId\n$sourceUri\n$startPositionMs\n$endPositionMs"
    return MessageDigest.getInstance("SHA-256")
      .digest(identity.toByteArray(Charsets.UTF_8))
      .joinToString("") { byte -> "%02x".format(byte) }
  }

  private fun sha256(file: File): String {
    val digest = MessageDigest.getInstance("SHA-256")
    FileInputStream(file).use { input ->
      val buffer = ByteArray(DEFAULT_BUFFER_SIZE)
      while (true) {
        val count = input.read(buffer)
        if (count < 0) break
        if (count > 0) digest.update(buffer, 0, count)
      }
    }
    return digest.digest().joinToString("") { byte -> "%02x".format(byte) }
  }
}
