# Media3 Remote Playback Cache Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Add a minimal Android Media3 playback cache for remote podcast URLs without changing explicit podcast downloads.

**Architecture:** The Media3 native playback service will choose a cached media source only for `http` and `https` URIs. A process-level `SimpleCache` singleton owns a dedicated app-cache directory with an LRU size cap; local/downloaded URIs continue through the existing direct Media3 data source.

**Tech Stack:** Expo local native module, Kotlin, AndroidX Media3 `ExoPlayer`, `CacheDataSource`, `SimpleCache`, `StandaloneDatabaseProvider`, React Native TypeScript wrapper.

**Repo Constraints:** Do not use git worktrees, subagents, TDD, or automatic commits. Implement in the current workspace and ask before committing.

---

## Task 1: Add Media3 Cache Dependencies

**Files:**
- Modify: `apps/mobile/modules/lumora-media3-pcm-spike/android/build.gradle`

**Step 1: Add dependencies**

Add Media3 datasource and database artifacts next to the existing Media3 dependencies:

```gradle
dependencies {
  implementation "androidx.media3:media3-exoplayer:1.8.0"
  implementation "androidx.media3:media3-session:1.8.0"
  implementation "androidx.media3:media3-datasource:1.8.0"
  implementation "androidx.media3:media3-database:1.8.0"
}
```

**Step 2: Verify dependency resolution**

Run:

```powershell
.\gradlew.bat :lumora-media3-pcm-spike:compileDebugKotlin
```

Expected: Gradle resolves the new artifacts. Kotlin may still fail until Task 2 imports/code exist; dependency resolution errors must be fixed here.

## Task 2: Create Cache Singleton

**Files:**
- Modify: `apps/mobile/modules/lumora-media3-pcm-spike/android/src/main/java/expo/modules/lumoramedia3pcmspike/LumoraMedia3PcmSpikeModule.kt`

**Step 1: Add imports**

Add imports for Media3 cache/data source and hashing:

```kotlin
import androidx.media3.database.StandaloneDatabaseProvider
import androidx.media3.datasource.DefaultDataSource
import androidx.media3.datasource.cache.CacheDataSource
import androidx.media3.datasource.cache.LeastRecentlyUsedCacheEvictor
import androidx.media3.datasource.cache.SimpleCache
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import java.io.File
import java.security.MessageDigest
```

**Step 2: Add a process-level cache holder**

Add this object near the playback bridge/service classes:

```kotlin
private object Media3PodcastPlaybackCache {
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
          StandaloneDatabaseProvider(context),
        ).also { cache = it }
      } catch (error: Throwable) {
        null
      }
    }
  }

  fun cacheKeyForUri(uri: String): String {
    val digest = MessageDigest.getInstance("SHA-256")
      .digest(uri.toByteArray(Charsets.UTF_8))
    return digest.joinToString("") { byte -> "%02x".format(byte) }
  }
}
```

**Step 3: Keep singleton lifetime process-scoped**

Do not call `release()` from `stopFromBridge()` or service `onDestroy()`. This avoids `SimpleCache` lock churn and multiple same-directory instances.

## Task 3: Route Remote Sources Through CacheDataSource

**Files:**
- Modify: `apps/mobile/modules/lumora-media3-pcm-spike/android/src/main/java/expo/modules/lumoramedia3pcmspike/LumoraMedia3PcmSpikeModule.kt`

**Step 1: Add remote URI detection**

Add helper functions in `LumoraMedia3PcmSpikePlaybackService`:

```kotlin
private fun isRemoteUri(uri: String): Boolean {
  val scheme = Uri.parse(uri).scheme ?: return false
  return scheme.equals("http", ignoreCase = true) ||
    scheme.equals("https", ignoreCase = true)
}
```

**Step 2: Build cached media source factory**

Add this helper in `LumoraMedia3PcmSpikePlaybackService`:

```kotlin
@OptIn(markerClass = [UnstableApi::class])
private fun buildMediaSourceFactory(
  context: Context,
  request: Media3SpikePlaybackRequest,
): DefaultMediaSourceFactory {
  val upstreamFactory = DefaultDataSource.Factory(context)
  if (!isRemoteUri(request.uri)) {
    return DefaultMediaSourceFactory(upstreamFactory)
  }

  val cache = Media3PodcastPlaybackCache.getOrCreate(context)
  if (cache == null) {
    callbacks?.emitProbeEvent?.invoke(
      "cache_unavailable",
      mapOf("sourceGeneration" to request.sourceGeneration),
    )
    return DefaultMediaSourceFactory(upstreamFactory)
  }

  val cacheDataSourceFactory = CacheDataSource.Factory()
    .setCache(cache)
    .setUpstreamDataSourceFactory(upstreamFactory)
    .setFlags(CacheDataSource.FLAG_IGNORE_CACHE_ON_ERROR)

  return DefaultMediaSourceFactory(cacheDataSourceFactory)
}
```

**Step 3: Inject the media source factory into ExoPlayer**

Replace the current builder:

```kotlin
val activePlayer = ExoPlayer.Builder(serviceContext, renderersFactory)
  .setAudioAttributes(audioAttributes, true)
  .setHandleAudioBecomingNoisy(true)
  .build()
```

with:

```kotlin
val activePlayer = ExoPlayer.Builder(
  serviceContext,
  renderersFactory,
  buildMediaSourceFactory(serviceContext, request),
)
  .setAudioAttributes(audioAttributes, true)
  .setHandleAudioBecomingNoisy(true)
  .build()
```

**Step 4: Set explicit cache key for remote media items**

Modify `buildMediaItem(request)` so remote items set a custom cache key:

```kotlin
val mediaItemBuilder = MediaItem.Builder()
  .setUri(request.uri)
  .setMediaMetadata(metadataBuilder.build())

if (isRemoteUri(request.uri)) {
  mediaItemBuilder.setCustomCacheKey(
    Media3PodcastPlaybackCache.cacheKeyForUri(request.uri),
  )
}

return mediaItemBuilder.build()
```

Do not log `request.uri`.

## Task 4: Add Sanitized Cache Probe Events

**Files:**
- Modify: `apps/mobile/modules/lumora-media3-pcm-spike/android/src/main/java/expo/modules/lumoramedia3pcmspike/LumoraMedia3PcmSpikeModule.kt`

**Step 1: Emit cache mode events**

In `buildMediaSourceFactory`, emit:

```kotlin
callbacks?.emitProbeEvent?.invoke(
  "cache_enabled",
  mapOf("sourceGeneration" to request.sourceGeneration),
)
```

for remote cached playback.

Emit:

```kotlin
callbacks?.emitProbeEvent?.invoke(
  "cache_bypassed",
  mapOf("sourceGeneration" to request.sourceGeneration),
)
```

for non-remote URIs.

**Step 2: Keep URL-safe logging**

Never include the full remote URI, query string, or authorization-related values in probe events.

## Task 5: Verify Native Build

**Files:**
- Verify only.

**Step 1: Compile the Media3 module**

Run:

```powershell
.\gradlew.bat :lumora-media3-pcm-spike:compileDebugKotlin
```

Expected: `BUILD SUCCESSFUL`.

**Step 2: Run TypeScript check**

Run:

```powershell
pnpm --filter @lumoralingo/mobile exec tsc --noEmit
```

Expected: exit code `0` with no output.

## Task 6: Manual Verification

**Files:**
- Verify only.

**Step 1: Remote playback**

On Android dev app, play a remote podcast episode through the Media3 path.

Expected: playback starts, progress advances, pause/resume works.

**Step 2: Remote seek**

Seek forward/backward within the remote episode.

Expected: playback resumes without error; cache does not break seek.

**Step 3: Live CC**

Enable Live CC during remote playback.

Expected: `Live CC using Android side decoder` still appears and captions remain aligned with the current `4.0s` lookahead.

**Step 4: Downloaded/local playback**

Play a downloaded episode.

Expected: local path still plays; probe events show cache bypass rather than cached remote playback.

## Task 7: Commit Decision

**Files:**
- All changed implementation files.

**Step 1: Inspect status**

Run:

```powershell
git status --short -uall
git diff --stat
```

Expected: only design/implementation files for Media3 remote cache are changed.

**Step 2: Ask before commit**

Ask the user whether to commit. Do not commit without explicit approval.
