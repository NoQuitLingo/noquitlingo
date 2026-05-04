# Media3 Remote Playback Cache Design

## Context

Android dev podcast playback now has a Media3-backed path for ordinary playback and Live CC. Remote podcast URLs still stream directly through Media3's default data source, so repeated playback, buffering, and seek operations can reopen the same network source. Downloaded episodes already use the existing scoped local file path and should remain outside this cache migration.

## Decision

Add a minimal Media3 playback cache for Android remote podcast playback only. Remote `http` and `https` sources use `SimpleCache` through `CacheDataSource`. Local `file` and `content` sources continue to use the existing non-cache data source.

This is a playback cache, not an offline download system. It must not change the podcast download badge, download list, explicit download storage, or scoped download ownership model.

## Scope

- Create one process-level `SimpleCache` singleton in the Media3 native module.
- Store cache data in an app-cache subdirectory dedicated to Media3 podcast playback, for example `media3/podcast-playback-cache`.
- Use an LRU evictor with an initial fixed limit of `512MB`.
- Use Media3 `StandaloneDatabaseProvider` for the cache index.
- Route only remote `http` and `https` podcast sources through `CacheDataSource.Factory`.
- Keep downloaded/local episode playback on existing local URIs.
- If cache initialization or cache writes fail, fall back to direct upstream playback instead of failing playback.

## Cache Identity

Use a conservative cache key derived from the full playback URI by hashing it with SHA-256. Do not strip query parameters in this slice because query parameters may affect podcast audio identity. Do not log the full URL or token-bearing query string.

A future iteration can pass an explicit scoped cache key from JS, using account/backend scope plus episode identity and content version metadata. That is intentionally out of scope for the first cache slice.

## Data Flow

```text
AudioService
  -> startMedia3PcmSpike(uri)
    -> LumoraMedia3PcmSpikePlaybackService
      -> build MediaItem
      -> if remote URL:
           DefaultDataSource -> CacheDataSource -> SimpleCache
         else:
           DefaultDataSource only
      -> ExoPlayer playback + existing PCM tap/side-decoder Live CC path
```

Downloaded/local episodes still enter the same service as local URIs but bypass the playback cache.

## Error Handling

- Cache singleton creation failure logs a sanitized warning and disables cache for the current source.
- Cache write/read failures fall back to upstream reads where Media3 supports ignoring cache errors.
- Cache directory is never shared with explicit downloads.
- The singleton is kept for the process lifetime; `stop` or service teardown should not release and recreate `SimpleCache` repeatedly.

## Verification

Automated checks:

- `pnpm --filter @lumoralingo/mobile exec tsc --noEmit`
- `./gradlew.bat :lumora-media3-pcm-spike:compileDebugKotlin`

Manual checks:

- Remote Android podcast playback starts and can seek after cache is enabled.
- Pausing/resuming and changing playback rate still work.
- Live CC still works on remote playback.
- Downloaded episodes still play from the existing local path and do not write into the playback cache.
- Cache fallback does not block playback when cache initialization fails.

## Non-Goals

- Add a settings UI for cache size or cache clearing.
- Unify Media3 playback cache with explicit podcast downloads.
- Make cache identity account-scoped from JS in this first slice.
- Change iOS playback.
