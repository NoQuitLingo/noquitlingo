# Android Podcast Proxy Background Playback Reliability Design

**Date:** 2026-07-13

**Status:** Implemented locally; preview APK and production deployment pending

**Scope:** Android preview builds, Podcast Proxy, and normal lock-screen/background playback

**Incident date:** 2026-07-12

## 1. Summary

In Android preview builds, normal Podcast playback stopped automatically partway through an episode when Podcast Proxy was enabled and the device was locked. ADB, Media3, and production logs show that the failure was not caused by Android lock-screen behavior, battery optimization, audio-focus contention, or foreground-service termination. It was a media-source request failure:

1. The third-party Podcast origin connection was unstable.
2. FastAPI was still waiting for or retrying the origin while Media3 used its default 8-second HTTP read timeout.
3. Media3 closed the connection when no downstream bytes arrived within 8 seconds.
4. Nginx recorded a 499 after approximately 8 seconds.
5. Media3 exhausted its internal retries and one full player rebuild, then entered a Source error state.
6. JavaScript observed only `playing=false`, so the UI presented the failure as an ordinary pause.

This design applies a three-layer fix:

1. **Client containment:** Configure explicit Media3 network timeouts and establish terminal error events with recoverable rebuild semantics.
2. **Server-side correction:** Use the official Nginx `slice`, `proxy_cache`, and `proxy_cache_lock` features to build a shared Range cache. FastAPI is responsible only for authorization, media identity, and trusted origin resolution.
3. **Product experience:** Distinguish user pauses, automatic recovery, and terminal network failures, and let users retry from the saved position.

FastAPI must not implement custom chunk files, manifests, singleflight coordination, or LRU eviction. HTTP partial-response caching is standard proxy/CDN functionality and belongs in Nginx, a CDN, or Media3.

## 2. Related Documents and Decision History

This design builds on the following existing decisions:

- [Media3 Remote Playback Cache Design](./2026-05-04-media3-remote-playback-cache-design.md)
- [Podcast Proxy Playback Design](./2026-05-23-podcast-proxy-playback-design.md)
- [Podcast Proxy Initial Playback Fallback](./2026-06-29-podcast-proxy-initial-playback-fallback.md)
- [Cross-Platform Audio Architecture Design](./2026-07-07-cross-platform-audio-architecture-design.md)
- [Podcast Architecture Playbook](../playbooks/podcast-architecture.md)
- [Podcast Runtime Playbook](../playbooks/podcast-system-runtime.md)
- [Android Media3 Automation Playbook](../playbooks/mobile-podcast-android-media3-automation.md)

The relationship to those decisions is as follows:

- Android normal Podcast playback continues to use the custom Media3 backend.
- The existing 512 MiB Media3 LRU playback cache remains in place.
- Podcast Proxy remains an opt-in feature.
- Initial direct-playback fallback applies only before playback has started; it is not the default response to a midstream failure.
- This design adds midstream Range handling, a shared proxy cache, aligned timeout budgets, and terminal error semantics.
- This design updates the transitional "full URI hash" rule in the earlier client-cache document to the stable episode cache key already in use.

## 3. Incident Evidence

### 3.1 Device Evidence

At the time of failure:

- Episode ID: `22238`
- Title: `#496 – FFmpeg: The Incredible Technology Behind Video on the Internet`
- Playback position: `6,075,204 ms`, approximately `1:41:15`
- Media3 state: `ERROR(7) Source error`
- The Android process was still alive.
- The MediaSession and foreground playback service were still present.
- Background-playback and foreground-service permissions were valid.
- The native queue still contained 11 items.
- No competing audio-focus pause was observed.
- Progress heartbeats continued after the failure.
- The terminal failure came from the player media source, not from a system pause command.

### 3.2 Production Evidence

Near the end of the incident, the same Range was requested repeatedly:

~~~text
bytes=72904870-189853117
~~~

The client disconnected seven consecutive times. Each request was logged after approximately 8.03 seconds as:

~~~text
status=499
body_bytes=0
~~~

At the same time, FastAPI logged `ConnectError` and `ConnectTimeout` failures while connecting to `ins.blubrry.com`.

Across the observed playback session:

- Total download requests: 132
- 499 responses: 101
- 499 responses ending after approximately 8 seconds: 100
- 206 responses: 30
- 200 responses: 1
- No 401 or 403 responses
- Tokens were not the cause of this incident

Occasional successful 206 responses had hidden the problem. Playback terminated only when consecutive origin failures exceeded Media3's recovery budget.

### 3.3 Timeout Inversion

The relevant budgets before this change were:

| Layer | Previous behavior |
| --- | --- |
| Media3 `DefaultHttpDataSource` | 8s connect timeout, 8s read-idle timeout |
| FastAPI origin connect timeout | 15s |
| FastAPI origin read timeout | 60s |
| FastAPI origin retries | Up to 3 attempts |
| Nginx-to-FastAPI read timeout | 3600s |

The client timed out before the server completed even its first connection attempt, creating a deterministic timeout inversion.

### 3.4 Why the Existing Cache Did Not Protect Playback

The Android native module already used:

- `SimpleCache`
- `CacheDataSource`
- A 512 MiB LRU
- Stable cache key: `podcast_episode:{episode_id}`

This is an independent L1 cache on each device. Previously cached bytes protect rewinds and repeated playback, but playback still has to contact the server when it reaches an uncached position. L1 therefore cannot replace a shared proxy cache.

The previous FastAPI proxy cache committed a `.bin` file only after the complete media file had been received:

- Cache hit: return the complete `.bin` file.
- Cache miss: the playback stream attempted to warm the cache itself.
- A file was committed only when the request started at byte 0 and read the entire body.
- Media3 usually sends Range requests and closes them once it has buffered enough data.
- Non-zero Ranges never produced a complete cache entry.
- Long-running playback therefore continued to miss the server cache.

## 4. Root-Cause Chain

~~~text
Third-party Podcast origin connection instability
  ↓
FastAPI waits or retries while no origin bytes are available
  ↓
Media3's default 8-second read-idle timeout fires
  ↓
Android closes the downstream connection
  ↓
Nginx records 499 and the FastAPI task is cancelled
  ↓
Media3 requests the same large Range again
  ↓
Nested retries amplify the request count
  ↓
One full player rebuild is also exhausted
  ↓
Media3 Source error
  ↓
JavaScript presents playing=false as an ordinary pause
~~~

## 5. Goals

1. Lock-screen and background playback must not terminate at 8 seconds because of a short origin disruption.
2. The same Range for the same episode should produce only one server-side origin fill.
3. Successfully fetched byte ranges must be reusable by later playback, rewinds, seeks, and other authorized users.
4. A cache hit must not bypass authorization.
5. Token refresh must not create a separate cache entry for the same media.
6. An origin failure should discard only the current bounded slice, not invalidate completed content.
7. Client, Nginx, and FastAPI timeouts must be ordered from shorter inner budgets to longer outer budgets.
8. A real playback failure must display a network/media error instead of masquerading as a user pause.
9. Existing offline downloads, playback progress, MediaSession, native queue, and Live CC contracts must remain intact.
10. Every phase must be independently reversible.

## 6. Non-Goals

- Replacing the Android Media3 backend.
- Changing the opt-in default for Podcast Proxy.
- Combining the proxy cache with user-requested offline downloads.
- Introducing HLS, transcoding, or re-encoding in this phase.
- Requiring object storage or a CDN in this phase.
- Silently switching to the direct URL after a midstream network failure; that could violate the reason the user enabled Proxy.
- Implementing a custom FastAPI chunk-file format or cache scheduler.
- Allowing unlimited Media3 retries or player rebuilds.

## 7. Target Architecture

### 7.1 Layers

~~~text
L1: Android Media3 SimpleCache
  ↓ miss
Public Nginx media endpoint
  ↓ auth_request
FastAPI authorization endpoint
  ↓ allow + media_revision
Nginx Slice Cache (shared L2)
  ↓ miss + cache lock
FastAPI internal media proxy
  ↓ Range
Third-party Podcast origin
~~~

Responsibilities:

| Layer | Responsible for | Not responsible for |
| --- | --- | --- |
| Media3 | Playback, buffering, L1 cache, Range requests, bounded retries, MediaSession | Shared server cache |
| Nginx | Authorization orchestration, slicing, L2 disk cache, cache lock, 206 responses | Business database queries |
| FastAPI authorization | Token, user, episode access, media revision | Media-body transport |
| FastAPI internal media proxy | Trusted origin resolution, Range forwarding, origin validation | Persistent media chunks |
| Third-party origin | Original audio bytes | LumoraLingo authorization and caching |

### 7.2 Why the Cache Belongs in Nginx

HTTP permits storing and combining `206 Partial Content` responses. The official Nginx slice module uses fixed Range subrequests to improve caching of large responses, while `proxy_cache_lock` ensures that only one request fills a given cache element.

Compared with a custom FastAPI implementation, this avoids:

- A custom manifest.
- Custom temporary-file atomic commits.
- A custom LRU implementation.
- Custom same-Range singleflight coordination.
- Long-lived cache coordination state in the business process.
- Business-data correctness concerns after Nginx restarts; a restart causes only a cold cache.

## 8. Optimized Request Flow

### 8.1 Overall Sequence

~~~mermaid
sequenceDiagram
    participant M as Android Media3
    participant N as Nginx
    participant A as FastAPI Auth
    participant C as Nginx Slice Cache
    participant P as FastAPI Media Proxy
    participant O as Podcast Origin

    M->>N: GET episode/22238 + Range
    N->>A: auth_request
    A-->>N: 204 + media_revision
    N->>C: lookup episode + revision + slice_range

    alt cache hit
        C-->>N: cached bytes
        N-->>M: 206 Partial Content
    else cache miss
        N->>C: acquire cache lock
        N->>P: internal fixed Range request
        P->>O: fixed Range request
        O-->>P: 206 + bytes
        P-->>N: stream bytes
        N-->>M: stream bytes immediately
        N->>C: commit completed slice
    end
~~~

The diagram shows the Slice Cache as a separate participant for clarity, although it is internal to Nginx.

### 8.2 Authorization

The client continues to use the existing public playback URL. Before any cache lookup, Nginx issues a bodyless `auth_request`.

Successful FastAPI authorization returns:

~~~http
HTTP/1.1 204 No Content
X-Media-Revision: <stable-revision>
~~~

Failures return 401 or 403. Unauthorized users cannot read a slice even when it is already cached.

### 8.3 Cache Identity

Recommended cache key:

~~~text
episode_id + media_revision + slice_range
~~~

Example:

~~~text
22238:a84f20:bytes=72351744-73400319
~~~

The key must not contain:

- Access tokens
- Refresh tokens
- User IDs
- Temporary signature parameters
- The raw complete query string

The initial `media_revision` can be derived from stable information such as:

- Episode ID
- Canonical audio URL
- Enclosure length, when available
- Source metadata update revision, when available

Podcast episode enclosures are treated as immutable by default. If content behind the same URL can change, use ETag/Last-Modified revalidation or update `media_revision` during feed refresh so old keys are naturally retired.

### 8.4 Cache Hit

When the requested client position falls inside a cached slice:

~~~text
Media3 → Nginx authorization → Nginx disk → Media3
~~~

The request does not call the FastAPI internal media proxy or the third-party origin.

Nginx still returns standard headers to Media3:

- `206 Partial Content`
- `Content-Range`
- `Content-Length`
- `Content-Type`
- `Accept-Ranges`

Media3 does not need to know that fixed internal slices exist.

### 8.5 Cache Miss

The recommended initial slice size is 1 MiB.

For a client request such as:

~~~http
Range: bytes=72904870-
~~~

the first internal slice is:

~~~http
Range: bytes=72351744-73400319
~~~

Nginx allows only one request to fill that slice. Other identical requests wait for the cache result instead of repeating the origin request.

Data flows as follows:

~~~text
Third-party origin
  ↓
FastAPI internal proxy
  ↓
Nginx
  ├─ immediately sends available bytes to Media3
  └─ writes the current slice to a temporary cache entry
~~~

Only a complete slice is committed as a valid cache entry.

### 8.6 Rewind and Seek

If normal playback has completed slices 0–79 and the user seeks from approximately 80 MiB back to 50 MiB:

1. Media3 checks L1 `SimpleCache` first.
2. An L1 hit produces no network request.
3. An L1 miss produces a new Range request.
4. Nginx authorizes the request again.
5. Nginx finds the target L2 slice.
6. Nginx returns a 206 response directly from server disk.
7. FastAPI's media proxy and the third-party origin are not contacted.

For a request spanning cached and uncached ranges:

- Cached slices come from disk.
- Only the first missing slice goes to the origin.
- Later content is fetched slice by slice as the player requests it.
- No independent whole-episode background download starts.

### 8.7 Midstream Client Disconnect

Consider enabling the following only for this authorized, rate-limited media location with a fixed maximum slice size:

~~~nginx
proxy_ignore_client_abort on;
~~~

If a phone seeks or cancels an old request, Nginx can finish the current slice of at most 1 MiB and make it reusable. Additional downloading is bounded by the remaining bytes in that slice.

Required protections:

- Authorization must happen first.
- Per-IP or per-user rate limits must apply.
- `proxy_cache_lock` must be enabled.
- Slice size must be fixed and bounded.
- Clients must not be allowed to supply an arbitrary origin URL.

If load testing shows unacceptable origin traffic, this setting can be disabled. Correctness remains unchanged; only the incomplete slice is discarded when a client disconnects.

### 8.8 Origin Failure

If slice 69 is complete and slice 70 fails partway through:

- Slice 69 remains valid.
- Incomplete slice 70 is not committed or served as a hit.
- FastAPI/Nginx terminates the failed request within the server budget.
- A Media3 retry is authorized again.
- Slice 69 can still be served from cache.
- Only slice 70 returns to the origin.

## 9. Authorization and Internal Boundaries

The control plane and data plane should be separate.

### 9.1 Public Media Endpoint

Keep the existing public contract:

~~~text
GET /api/podcast/episode/{episode_id}/download
HEAD /api/podcast/episode/{episode_id}/download
~~~

The client contract does not change; Nginx receives these requests.

### 9.2 Internal Authorization Endpoint

Add a lightweight internal authorization endpoint:

~~~text
GET /_internal/podcast/episode/{episode_id}/authorize
~~~

Responsibilities:

- Accept existing Bearer, query, and cookie fallbacks.
- Nginx explicitly forwards `Authorization`, `Cookie`, and only the original query information needed for authorization fallback. These values are used only for authorization and never enter the media cache key.
- Validate the user and episode access.
- Return 204.
- Return `X-Media-Revision`.
- Do not contact the third-party audio origin.
- Do not transfer a media body.

### 9.3 Internal Media Endpoint

Add or extract:

~~~text
GET /_internal/podcast/episode/{episode_id}/media
~~~

Responsibilities:

- Accept calls only from the Nginx internal location or a trusted network.
- Resolve the origin URL server-side from `episode_id`.
- Forward a fixed Range with `Accept-Encoding: identity` and stream the original bytes.
- Validate origin status, `Content-Range`, `Content-Length`, and `Content-Encoding`.
- Do not perform user authorization.
- Do not manage a disk cache.
- Do not accept an arbitrary client-supplied origin URL.

Nginx must block external access to `/_internal`. FastAPI should also require an internal shared credential or trusted-network check as defense in depth.

## 10. Nginx Design

The previous Podcast download locations used:

~~~nginx
proxy_buffering off;
proxy_read_timeout 3600s;
proxy_send_timeout 3600s;
~~~

FastAPI media responses also set `X-Accel-Buffering: no`. The target media location must use cache-friendly behavior instead.

The following is a design illustration, not a drop-in final configuration:

~~~nginx
proxy_cache_path /var/cache/nginx/podcast
    levels=1:2
    keys_zone=podcast_slices:64m
    max_size=5g
    inactive=7d
    use_temp_path=off;

location ~ ^/api/podcast/episode/(?<episode_id>[0-9]+)/download$ {
    auth_request /_podcast_auth;
    auth_request_set $media_revision $upstream_http_x_media_revision;

    slice 1m;
    proxy_cache podcast_slices;
    proxy_cache_key "$episode_id|$media_revision|$slice_range";
    proxy_cache_valid 200 206 7d;

    proxy_cache_lock on;
    proxy_cache_lock_timeout 35s;
    proxy_cache_lock_age 35s;

    proxy_set_header Range $slice_range;
    proxy_http_version 1.1;
    proxy_connect_timeout 5s;
    proxy_read_timeout 35s;
    proxy_buffering on;
    proxy_ignore_client_abort on;

    proxy_pass http://app:8000/_internal/podcast/episode/$episode_id/media;
}
~~~

The production implementation must also:

1. Verify that the current `nginx:alpine` package includes `http_slice_module` and `http_auth_request_module`.
2. Add a dedicated volume for `/var/cache/nginx/podcast`.
3. Use a shared include for the duplicated HTTP and HTTPS server blocks to prevent configuration drift.
4. Remove `X-Accel-Buffering: no` from internal media responses.
5. Ensure internal media responses do not include `Set-Cookie` or `Vary: *`.
6. Define explicit cache-control behavior for internal responses.
7. Keep `proxy_cache_background_update` disabled; the Nginx documentation identifies a known incompatibility with slice subrequests.
8. Continue excluding query strings and tokens from logs.

Recommended initial cache settings:

| Setting | Initial value | Rationale |
| --- | --- | --- |
| Slice size | 1 MiB | Official example value and a reasonable starting balance between failure loss and file count |
| `max_size` | 5 GiB | Adjust based on disk capacity and hit rate |
| `inactive` | 7 days | Evict entries not accessed for seven days |
| Cache validity | 7 days | Podcast enclosures are usually immutable |
| Lock timeout/age | 35 seconds | Must cover one server origin budget so the default five-second lock does not release a duplicate fill |

## 11. FastAPI Design

Relevant files:

- `app/api/routers/content_interfaces/podcast_download_routes.py`
- `app/services/content/podcast/podcast_slice_proxy.py`
- `app/services/content/podcast/podcast_upstream.py`

Implementation result: the old whole-file warming path in `podcast_file_store.py` and `podcast_proxy_cache_service.py`, together with its dedicated resource directory, was removed after the L2 slice cache and direct passthrough rollback path were verified. Explicit offline downloads are unaffected. The direct rollback path forces identity encoding and returns `Cache-Control: private, no-store` so downstream caches cannot bypass authorization.

Implementation principles:

1. Keep the public route path and Range client contract unchanged.
2. Extract a lightweight authorization operation so `auth_request` never triggers a media-origin request.
3. Extract an internal media streaming service and keep the router thin.
4. Retry the origin only before response-body delivery begins.
5. After body delivery starts, do not reconnect blindly inside a partially delivered response; let the Range layer request the missing slice again.
6. Remove the proxy-cache branch that required the playback stream to finish a complete `.bin` file.
7. Audit all other `PodcastFileStore` callers before deleting it.
8. Keep user-requested offline download storage independent.
9. Resolve third-party URLs from server-side database/subscription data; never accept a URL passed through by the client.
10. Origin logs may include only episode ID, host, Range, attempt, latency, and error category.

## 12. Timeout and Retry Budgets

### 12.1 Principle

~~~text
Third-party origin budget < Nginx-to-FastAPI budget < Media3 read-idle budget
~~~

A timeout should describe how long a layer can make no progress, not the total duration of episode playback.

Avoid multiplying retries across layers:

~~~text
Three long FastAPI retries
× Media3 internal retries
× one complete player rebuild
~~~

One layer should own a short retry within a request. Media3 owns request-level retries and renewed Range requests.

### 12.2 Recommended Initial Values

| Layer | Recommended initial value |
| --- | --- |
| Third-party connect timeout | 10s |
| Third-party read-idle timeout | 20s |
| FastAPI aggregate first-byte deadline | 25–30s |
| FastAPI retries before the first response | At most one short retry |
| Nginx-to-FastAPI connect timeout | 5s |
| Nginx-to-FastAPI read-idle timeout | 35s |
| Media3 connect timeout | 15s |
| Media3 read-idle timeout | 45s |
| Media3 complete player rebuild | At most one, unchanged |

These are starting values, not permanent constants. Tune them after deployment based on time-to-first-byte, cache-miss latency, and failure rates, while preserving the invariant that each inner layer terminates first and gives the outer layer an explicit result.

## 13. Android Native Changes

Relevant files:

- `apps/mobile/modules/lumora-media3-audio/android/src/main/java/expo/modules/lumoramedia3audio/LumoraMedia3AudioModule.kt`
- `apps/mobile/modules/lumora-media3-audio/android/src/test/java/expo/modules/lumoramedia3audio/Media3PlaybackRecoveryPolicyTest.kt`

### 13.1 Explicit HTTP Data Source

Previously, `DefaultDataSource.Factory(context)` indirectly used Media3's default 8-second HTTP timeout.

Add an internal network policy:

~~~kotlin
internal object Media3NetworkPolicy {
  const val CONNECT_TIMEOUT_MS = 15_000
  const val READ_TIMEOUT_MS = 45_000
}
~~~

Build `DefaultDataSource.Factory` with an explicit `DefaultHttpDataSource.Factory`, while preserving the existing `CacheDataSource` and `SimpleCache` path.

Do not expose these timeouts to JavaScript or user settings; they are player network policy.

### 13.2 Preserve the L1 Cache

Keep:

- 512 MiB `LeastRecentlyUsedCacheEvictor`
- App cache directory `media3/podcast-playback-cache`
- Stable key `podcast_episode:{episodeId}`
- Cache-failure behavior that bypasses the cache and continues origin playback

This per-device cache is L1. The Nginx slice cache is the shared L2 for all authorized clients.

### 13.3 Terminal Event

Transient `player_error` and recovery events remain available for diagnostics. Add a terminal event emitted only after all automatic recovery is exhausted:

~~~json
{
  "type": "playback_failed",
  "category": "network_timeout",
  "recoverable": true,
  "positionMs": 6075204,
  "mediaId": "22238",
  "errorCodeName": "ERROR_CODE_IO_NETWORK_CONNECTION_TIMEOUT"
}
~~~

The category must distinguish at least:

- `network_timeout`
- `network_unavailable`
- `http_status`
- `source`
- `decoder`
- `unknown`

### 13.4 Lock-Screen Recovery

After a terminal error, Play from the notification or lock screen must not call `play()` on a broken player.

Resume semantics:

1. Detect a player error or idle state.
2. Read the current media item and position saved by native code.
3. Rebuild the media source/player.
4. Reset the recovery policy.
5. Start from the original position.
6. Do not depend on JavaScript being active.

These native changes require a new preview APK and cannot be delivered by EAS Update alone.

## 14. JavaScript and Product Experience

Relevant areas:

- `apps/mobile/src/services/AudioService.ts`
- Podcast player store
- Full player
- Mini/floating player

The state model must distinguish:

| State | UI behavior |
| --- | --- |
| User-initiated pause | Ordinary paused state |
| Media3 automatic recovery | Buffering / reconnecting |
| Automatic recovery succeeded | Resume playback and clear the error |
| Terminal network failure | Connection interrupted + Retry |
| Non-recoverable decoder/source failure | This audio cannot be played |

Terminal retry behavior:

Only terminal failures marked `recoverable=true` may enter this flow. Decoder and permanent-source failures remain terminal and do not expose Retry.

1. Save the current position.
2. Refresh the media URL/token.
3. Rebuild the Media3 source.
4. Reset the recovery budget.
5. Resume from the original position.
6. Clear `playbackError` only after playback is confirmed.

When Retry originates from notification or lock-screen controls while React Native JS is suspended, the native service reuses the live `MediaSession` and rebuilds from its terminal snapshot. If synchronous player setup fails, it restores the previous player/session binding instead of releasing the session, so the controller can issue another recoverable retry. In-app Retry performs the token refresh before requesting the native rebuild.

Do not automatically switch to the direct URL after a midstream failure. The user may have enabled Proxy precisely because the device cannot reach the third-party origin directly.

## 15. Observability

### 15.1 Nginx

Add these fields to access logs:

- `upstream_cache_status`
- `slice_range`
- `auth_status`
- `upstream_status`
- `upstream_response_time`
- `request_time`
- `body_bytes_sent`

Continue logging only the URI, never the query string or token.

### 15.2 FastAPI

Structured fields:

- `episode_id`
- `upstream_host`
- `requested_range`
- `upstream_attempt`
- `connect_latency_ms`
- `first_byte_latency_ms`
- `error_class`
- `downstream_cancelled`

Do not log complete third-party URLs, access tokens, or signature parameters.

### 15.3 Android

Preserve or add:

- Source generation
- Episode ID
- Position
- Media3 error code
- Recovery scheduled/started/completed/failed
- L1 cache enabled/bypassed
- Terminal `playback_failed`

### 15.4 Key Metrics

- Clusters of Nginx 499 responses at approximately 8 seconds
- Podcast Proxy 206/499/5xx ratio
- Nginx slice HIT/MISS/STALE/BYPASS counts
- Third-party Range requests per playback hour
- Concurrent origin fills for the same slice
- Origin first-byte p50/p95/p99
- Media3 Source error rate
- Automatic recovery success rate
- Manual retry success rate after a terminal error

## 16. Implementation Sequence

### Phase 1: Client and Timeout Containment

1. Build Android playback with an explicit `DefaultHttpDataSource.Factory`.
2. Set initial connect/read-idle timeouts to 15s/45s.
3. Shorten and bound the FastAPI origin retry budget.
4. Add the terminal `playback_failed` event.
5. Let lock-screen Play reuse the live `MediaSession` and rebuild natively after a recoverable terminal error.
6. Publish a new preview APK.

Rollback:

- Restore the previous data-source factory.
- Restore the previous server timeout configuration.
- Older JavaScript can ignore the terminal event without breaking.

### Phase 2: Shared Nginx Slice Cache

1. Add the lightweight FastAPI authorization endpoint.
2. Add the protected internal media endpoint.
3. Verify the Nginx slice and auth-request modules.
4. Add the Nginx cache volume and shared location include.
5. Enable 1 MiB slicing, 206 caching, and cache locking.
6. Observe cache status and origin request volume.
7. Remove the FastAPI whole-file proxy-warming path after stability is proven.
8. Preserve the explicit offline-download system.

Rollback:

- Switch the Nginx location back to passthrough.
- The cache directory can be discarded safely.
- The public client URL remains unchanged.

### Phase 3: Error Experience

1. Consume terminal `playback_failed` in JavaScript.
2. Add `playbackError` state.
3. Display network errors and Retry in the full and mini players.
4. Refresh the URL and rebuild from the original position on Retry.
5. Keep user pause and network-failure semantics separate.

Rollback:

- JavaScript can ignore the terminal event and return to the previous UI.
- The native event remains backward compatible with older JavaScript.

### Phase 4: Long-Term Hosted Media Evaluation

When user volume, origin instability, or single-host bandwidth becomes a bottleneck, evaluate:

~~~text
FastAPI authorization → short-lived signed URL → CDN/Object Storage → Media3
~~~

A CDN handles Range requests, shared caching, and edge distribution natively. Before mirroring third-party Podcast media on demand, confirm storage/bandwidth cost and content licensing.

## 17. Verification Plan

### 17.1 Android Unit Tests

- `Media3NetworkPolicy` constants and factory wiring.
- Retriable errors consume only one complete rebuild.
- The terminal event is emitted only after recovery is exhausted.
- Successful recovery does not emit a terminal event.
- Lock-screen resume rebuilds from error/idle state.
- The stable episode cache key does not include a token.

### 17.2 FastAPI Unit Tests

- The authorization endpoint returns 204 and a revision on success.
- A 401/403 response cannot read media.
- The internal media endpoint rejects external callers.
- Range headers are forwarded correctly.
- `206`, `Content-Range`, and `Content-Length` are correct, and non-identity encoding cannot enter the cache path.
- An origin that ignores Range fails explicitly or degrades safely.
- Malformed `Content-Range` cannot enter the cache path.
- The first-byte budget and single retry match the contract.
- Downstream cancellation cleans up resources correctly.
- Logs do not contain tokens or complete URLs.

### 17.3 Nginx Integration Tests

Use a controllable fake origin that can delay and fail:

1. A cold miss contacts the origin once and returns correct 206 bytes.
2. A second identical Range hits the cache without increasing the origin request count.
3. A rewind hits a previously stored slice.
4. Three simultaneous identical Ranges produce one origin request.
5. Different tokens for the same episode/revision share the media cache.
6. An unauthorized user receives 401/403 even when the slice is cached.
7. A changed `media_revision` does not hit an old slice.
8. If `proxy_ignore_client_abort` is enabled, the current slice completes after the client disconnects.
9. An origin stall beyond the server budget returns 504 and leaves no valid partial cache entry.
10. Completed slices remain hits on the next retry.
11. Nginx safely evicts entries after the cache exceeds its maximum size.
12. After an Nginx restart, the persistent-volume cache remains readable.
13. Background cache updates remain disabled.

### 17.4 Device Acceptance

On a connected Android preview device:

1. Enable Podcast Proxy.
2. Play episode `22238`.
3. Lock the device and continue in the background.
4. Play beyond the original failure position at `1:41:15`.
5. Inject origin first-byte delays of 9, 20, and 35 seconds.
6. Playback should continue or briefly buffer and recover for the 9–20-second cases.
7. Delays beyond the server budget should fail explicitly and allow Retry.
8. Retry should resume from the original position.
9. Seek backward into an already played region.
10. Confirm an L1 or L2 hit with no third-party origin request.
11. Confirm that `dumpsys media_session` and the foreground service remain healthy.
12. Confirm that no new cluster of approximately 8-second 499 responses appears.

## 18. Acceptance Criteria

All criteria must be satisfied:

- The new preview build no longer terminates because of Media3's default 8-second timeout.
- The server succeeds, continues producing bytes, or fails explicitly before Media3's outer timeout.
- Concurrent requests for the same episode/revision/slice have at most one origin fill owner.
- Rewinding can hit previously cached slices.
- Cache hits still execute user authorization.
- Token refresh does not fragment the media cache.
- A changed media revision never mixes old bytes into the new resource.
- Origin failure does not delete or corrupt completed slices.
- Production logs no longer show large clusters of 499 responses at almost exactly 8 seconds.
- The UI does not present a terminal Source error as an ordinary pause.
- Retry resumes from the saved position.
- Local/offline playback and Podcast download-badge semantics remain unchanged.
- Android lock-screen controls, queue, auto-next, progress, and Live CC do not regress.

## 19. Risks and Mitigations

| Risk | Mitigation |
| --- | --- |
| The Nginx image does not include slice/auth-request modules | Verify with `nginx -V` before deployment and pin the image version |
| An incorrect cache key mixes bytes across media | Key by episode + media revision + slice range and validate `Content-Range` |
| Excluding tokens from the key bypasses authorization | Run `auth_request` for every external media request |
| The default five-second cache lock releases a duplicate request | Set lock timeout/age to cover the complete server budget |
| Continuing a slice after client abort is abused | Fixed 1 MiB slices, authorization, rate limits, and concurrency limits |
| Disk fills up | `max_size`, `inactive`, a dedicated volume, and disk monitoring |
| Container restart loses cache data | Use a dedicated persistent volume; loss affects hit rate only |
| Nginx and FastAPI cache the same data | Remove the proxy-warming path after slice-cache stability is proven |
| Multi-layer retries create a request storm | At most one short FastAPI pre-response retry; Media3 owns request-level retries |
| Signed/query URLs fragment L1 | Use the stable episode cache key |
| Midstream direct fallback violates user intent | Do not switch automatically; show the failure and allow Retry |
| Third-party origin terms restrict caching | Confirm source terms and caching policy before enabling shared production caching |

## 20. Primary Code Locations

- `apps/mobile/modules/lumora-media3-audio/android/src/main/java/expo/modules/lumoramedia3audio/LumoraMedia3AudioModule.kt`
- `apps/mobile/modules/lumora-media3-audio/android/src/test/java/expo/modules/lumoramedia3audio/Media3PlaybackRecoveryPolicyTest.kt`
- `apps/mobile/src/services/AudioService.ts`
- `app/api/routers/content_interfaces/podcast_download_routes.py`
- `app/services/content/podcast/podcast_slice_proxy.py`
- `app/services/content/podcast/podcast_upstream.py`
- `deploy/self-host/gateway/nginx.conf`
- `deploy/self-host/gateway/podcast-download.conf`
- `deploy/self-host/compose.yml`
- `tests/test_podcast_download_routes_unit.py`
- `tests/test_podcast_nginx_slice_config.py`
- `tests/test_podcast_nginx_slice_cache_e2e.py`

## 21. Primary Sources

- [RFC 9110: HTTP Semantics — Range and 206 Partial Content](https://www.rfc-editor.org/rfc/rfc9110.html)
- [RFC 9111: HTTP Caching — Storing Incomplete Responses](https://www.rfc-editor.org/rfc/rfc9111.html)
- [Nginx `ngx_http_slice_module`](https://nginx.org/en/docs/http/ngx_http_slice_module.html)
- [Nginx `ngx_http_proxy_module` — `proxy_cache` and `proxy_cache_lock`](https://nginx.org/en/docs/http/ngx_http_proxy_module.html)
- [Nginx `ngx_http_auth_request_module`](https://nginx.org/en/docs/http/ngx_http_auth_request_module.html)
- [Android Media3 `DefaultHttpDataSource`](https://developer.android.com/reference/androidx/media3/datasource/DefaultHttpDataSource)
- [Android Media3 Cache](https://developer.android.com/reference/androidx/media3/datasource/cache/Cache)
- [Android Media3 `CacheDataSource.Factory`](https://developer.android.com/reference/androidx/media3/datasource/cache/CacheDataSource.Factory)
- [CloudFront Range GET behavior](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/RangeGETs.html)
- [CloudFront signed URLs](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/private-content-signed-urls.html)
