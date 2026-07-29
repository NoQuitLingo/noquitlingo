package expo.modules.lumoramedia3audio

import android.content.Context
import androidx.annotation.OptIn
import androidx.media3.common.util.UnstableApi
import androidx.media3.database.StandaloneDatabaseProvider
import androidx.media3.datasource.cache.LeastRecentlyUsedCacheEvictor
import androidx.media3.datasource.cache.SimpleCache
import java.io.File
import java.security.MessageDigest
import kotlin.math.max

internal object Media3PodcastPlaybackCache {
  private const val CACHE_SIZE_BYTES = 512L * 1024L * 1024L
  private const val CACHE_DIRECTORY_NAME = "media3/podcast-playback-cache"

  @Volatile private var cache: SimpleCache? = null

  @OptIn(markerClass = [UnstableApi::class])
  fun getOrCreate(context: Context): SimpleCache? {
    cache?.let { return it }
    return synchronized(this) {
      cache?.let { return it }
      try {
        val directory = File(context.cacheDir, CACHE_DIRECTORY_NAME)
        if (!directory.exists()) {
          directory.mkdirs()
        }
        SimpleCache(
          directory,
          LeastRecentlyUsedCacheEvictor(CACHE_SIZE_BYTES),
          StandaloneDatabaseProvider(context)
        ).also { cache = it }
      } catch (_: Throwable) {
        null
      }
    }
  }

  fun cacheKeyForUri(uri: String): String {
    val digest = MessageDigest.getInstance("SHA-256")
      .digest(uri.toByteArray(Charsets.UTF_8))
    return digest.joinToString("") { byte ->
      (byte.toInt() and 0xff).toString(16).padStart(2, '0')
    }
  }

  fun info(context: Context): Map<String, Any?> {
    val directory = File(context.cacheDir, CACHE_DIRECTORY_NAME)
    val activeCache = cache
    val sizeBytes = try {
      activeCache?.cacheSpace ?: directorySizeBytes(directory)
    } catch (_: Throwable) {
      directorySizeBytes(directory)
    }
    return mapOf(
      "available" to true,
      "cacheInitialized" to (activeCache != null),
      "directoryName" to CACHE_DIRECTORY_NAME,
      "maxSizeBytes" to CACHE_SIZE_BYTES,
      "sizeBytes" to max(0L, sizeBytes)
    )
  }

  @OptIn(markerClass = [UnstableApi::class])
  fun clear(context: Context): Map<String, Any?> {
    synchronized(this) {
      val directory = File(context.cacheDir, CACHE_DIRECTORY_NAME)
      val activeCache = cache
      if (activeCache != null) {
        return try {
          activeCache.keys.toList().forEach { key -> activeCache.removeResource(key) }
          info(context).plus("cleared" to true)
        } catch (error: Throwable) {
          info(context).plus(
            mapOf(
              "cleared" to false,
              "error" to (error.message ?: "Failed to clear playback cache.")
            )
          )
        }
      }

      return try {
        if (directory.exists()) {
          try {
            SimpleCache.delete(directory, StandaloneDatabaseProvider(context))
          } catch (_: Throwable) {
            directory.deleteRecursively()
          }
        }
        directory.mkdirs()
        info(context).plus("cleared" to true)
      } catch (error: Throwable) {
        info(context).plus(
          mapOf(
            "cleared" to false,
            "error" to (error.message ?: "Failed to clear playback cache.")
          )
        )
      }
    }
  }

  private fun directorySizeBytes(file: File): Long {
    if (!file.exists()) return 0L
    if (file.isFile) return file.length()
    return file.listFiles()?.sumOf { child -> directorySizeBytes(child) } ?: 0L
  }
}
