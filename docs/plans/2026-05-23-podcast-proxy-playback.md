# Podcast Proxy Playback Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Add a default-off client setting that makes podcast playback stream through the backend on both Web and Mobile.

**Architecture:** Reuse the existing `/api/podcast/episode/{episode_id}/download` streaming endpoint for playback. Web and Mobile keep local/offline playback priority, then choose either backend-proxy playback or direct remote playback based on a client setting.

**Tech Stack:** FastAPI, pytest, React/Vite/Vitest, Expo React Native, expo-audio, Zustand settings store.

---

## Relevant Skills

- @test-driven-development before implementation.
- @native-data-fetching for authenticated media URL construction and backend streaming requests.
- @vercel-react-native-skills for mobile audio integration.
- @verification-before-completion before reporting completion.

## Task 1: Backend Media-Friendly Auth

**Files:**
- Modify: `app/api/routers/content_interfaces/podcast_download_routes.py`
- Test: `tests/test_podcast_download_routes_unit.py`

**Step 1: Write the failing test**

Add a test that inspects the route dependency wiring and expects both GET and HEAD download routes to use query-token capable auth.

```python
def test_download_routes_accept_query_token_auth():
    route_dependencies = {
        route.path: [dependency.call for dependency in route.dependant.dependencies]
        for route in router.router.routes
        if getattr(route, "path", "") == "/episode/{episode_id}/download"
    }
    from app.api.deps.auth import get_current_user_id_with_access_or_refresh

    assert any(
        get_current_user_id_with_access_or_refresh in dependencies
        for dependencies in route_dependencies.values()
    )
```

**Step 2: Run test to verify it fails**

Run: `uv run pytest tests/test_podcast_download_routes_unit.py::test_download_routes_accept_query_token_auth -v`

Expected: FAIL because routes still depend on `get_current_user_id` only.

**Step 3: Write minimal implementation**

In `podcast_download_routes.py`, replace the auth import and dependencies:

```python
from app.api.deps.auth import get_current_user_id_with_access_or_refresh

# ...
user_id: str = Depends(get_current_user_id_with_access_or_refresh)
```

Apply to both `download_episode_head` and `download_episode`.

**Step 4: Run test to verify it passes**

Run: `uv run pytest tests/test_podcast_download_routes_unit.py -v`

Expected: PASS.

**Step 5: Commit**

Do not commit unless explicitly requested by the user. If requested: `git add app/api/routers/content_interfaces/podcast_download_routes.py tests/test_podcast_download_routes_unit.py && git commit -m "feat: allow media auth for podcast proxy playback"`.

## Task 2: Web Settings Defaults

**Files:**
- Modify: `apps/web/src/context/GlobalContext.tsx`
- Modify: `apps/web/src/context/globalSettingsPodcast.test.ts`

**Step 1: Write the failing test**

Add to `globalSettingsPodcast.test.ts`:

```ts
it("defaults podcast proxy playback to disabled", () => {
  expect(DEFAULT_SETTINGS.podcastProxyPlaybackEnabled).toBe(false);
});
```

**Step 2: Run test to verify it fails**

Run: `pnpm --filter @lumoralingo/web test src/context/globalSettingsPodcast.test.ts`

Expected: FAIL because `podcastProxyPlaybackEnabled` is missing.

**Step 3: Write minimal implementation**

In `GlobalSettings`, add:

```ts
podcastProxyPlaybackEnabled: boolean;
```

In `DEFAULT_SETTINGS`, add:

```ts
podcastProxyPlaybackEnabled: false,
```

**Step 4: Run test to verify it passes**

Run: `pnpm --filter @lumoralingo/web test src/context/globalSettingsPodcast.test.ts`

Expected: PASS.

**Step 5: Commit**

Do not commit unless explicitly requested by the user.

## Task 3: Web Audio Source Selection

**Files:**
- Modify: `apps/web/src/views/player/podcastAudioSource.ts`
- Modify: `apps/web/src/views/player/podcastAudioSource.test.ts`
- Modify: `apps/web/src/context/PodcastContext.tsx`
- Modify: `apps/web/src/views/player/useUnifiedPlayerBundle.ts`
- Modify: `apps/web/src/views/podcast/PodcastEpisodeReviewView.tsx`

**Step 1: Write the failing tests**

In `podcastAudioSource.test.ts`, mock `resolveBackendResourceUrl` if needed and add:

```ts
it("falls back to backend proxy playback when enabled", async () => {
  vi.mocked(getCachedAudioUrl).mockResolvedValue(null);

  const resolved = await resolvePodcastAudioSource(101, "https://cdn/ep1.mp3", {
    proxyPlaybackEnabled: true,
  });

  expect(resolved.source).toBe("backend-proxy");
  expect(resolved.audioUrl).toContain("/api/podcast/episode/101/download");
});

it("keeps direct remote playback when proxy playback is disabled", async () => {
  vi.mocked(getCachedAudioUrl).mockResolvedValue(null);

  const resolved = await resolvePodcastAudioSource(101, "https://cdn/ep1.mp3", {
    proxyPlaybackEnabled: false,
  });

  expect(resolved.source).toBe("remote");
  expect(resolved.audioUrl).toBe("https://cdn/ep1.mp3");
});
```

**Step 2: Run test to verify it fails**

Run: `pnpm --filter @lumoralingo/web test src/views/player/podcastAudioSource.test.ts`

Expected: FAIL because the resolver has no options and no backend-proxy source.

**Step 3: Write minimal implementation**

In `podcastAudioSource.ts`:

```ts
export type PodcastAudioUrlSource = "desktop-file" | "cache" | "backend-proxy" | "remote";

type ResolvePodcastAudioSourceOptions = {
  proxyPlaybackEnabled?: boolean;
};

function buildEpisodeProxyPlaybackUrl(episodeId: number): string {
  return resolveBackendResourceUrl(`/api/podcast/episode/${episodeId}/download`, {
    accessTokenFallback: "always",
  });
}

export async function resolvePodcastAudioSource(
  episodeId: number,
  remoteAudioUrl: string,
  options: ResolvePodcastAudioSourceOptions = {},
): Promise<ResolvedPodcastAudioSource> {
  // keep existing local/desktop/cache logic
  if (options.proxyPlaybackEnabled) {
    return {
      audioUrl: buildEpisodeProxyPlaybackUrl(episodeId),
      source: "backend-proxy",
      reason: "proxy-playback-enabled",
    };
  }
  // existing remote fallback
}
```

Update call sites:

```ts
await resolvePodcastAudioSource(episode.id, episode.audio_url, {
  proxyPlaybackEnabled: settings.podcastProxyPlaybackEnabled,
});
```

Apply the same option in unified/intensive player call sites, defaulting to `false` if no settings are available.

**Step 4: Run test to verify it passes**

Run: `pnpm --filter @lumoralingo/web test src/views/player/podcastAudioSource.test.ts src/context/globalSettingsPodcast.test.ts`

Expected: PASS.

**Step 5: Commit**

Do not commit unless explicitly requested by the user.

## Task 4: Web Settings UI

**Files:**
- Modify: `apps/web/src/views/SettingsPage.tsx`

**Step 1: Write the failing test**

If there is no existing behavior test for `SettingsPage`, skip adding a broad render test to avoid brittle UI setup. Rely on typecheck plus targeted settings/default tests.

**Step 2: Implement UI**

In `WebSettings`, add:

```ts
podcastProxyPlaybackEnabled?: boolean;
```

Under `Podcast Defaults`, add a `SettingsRow` after playback speed:

```tsx
<SettingsRow
  title="Backend Proxy Playback"
  description="Route podcast audio playback through the backend. Useful when CDN playback is blocked or needs the backend outbound proxy."
  layout="inline"
>
  <Toggle
    value={settings.podcastProxyPlaybackEnabled ?? false}
    onChange={(val) => updateSetting("podcastProxyPlaybackEnabled", val)}
  />
</SettingsRow>
```

**Step 3: Run typecheck**

Run: `pnpm --filter @lumoralingo/web typecheck`

Expected: PASS.

**Step 4: Commit**

Do not commit unless explicitly requested by the user.

## Task 5: Mobile Settings Store

**Files:**
- Modify: `packages/store/src/modules/settings/types.ts`
- Modify: `packages/store/src/modules/settings/store.ts`

**Step 1: Write the failing test**

If no store test exists, add a small test only if the package has test wiring. Otherwise use mobile `AudioService` tests in Task 7 to cover the setting behavior.

**Step 2: Implement store field**

In `SettingsState`, add:

```ts
podcastProxyPlaybackEnabled: boolean;
setPodcastProxyPlaybackEnabled: (enabled: boolean) => void;
```

In defaults/actions:

```ts
podcastProxyPlaybackEnabled: false,
setPodcastProxyPlaybackEnabled: (podcastProxyPlaybackEnabled) =>
  set({ podcastProxyPlaybackEnabled }),
```

**Step 3: Run typecheck later with mobile tasks**

Expected: no type errors after Task 6/7.

**Step 4: Commit**

Do not commit unless explicitly requested by the user.

## Task 6: Mobile Settings UI

**Files:**
- Modify: `apps/mobile/app/settings.tsx`

**Step 1: Implement UI**

Pull the new fields from `useSettingsStore`:

```ts
podcastProxyPlaybackEnabled,
setPodcastProxyPlaybackEnabled,
```

Under the `Podcast` section, add after speed:

```tsx
<Item
  icon={Cloud}
  label="Backend Proxy Playback"
  isSwitch
  switchValue={podcastProxyPlaybackEnabled}
  onSwitch={setPodcastProxyPlaybackEnabled}
/>
```

**Step 2: Run typecheck later with mobile tasks**

Expected: no type errors after Task 7.

**Step 3: Commit**

Do not commit unless explicitly requested by the user.

## Task 7: Mobile Proxy Playback URL Selection

**Files:**
- Modify: `apps/mobile/src/services/AudioService.ts`
- Modify: `apps/mobile/src/services/AudioService.test.ts`

**Step 1: Write the failing tests**

Add tests near existing `playEpisode` URI tests:

```ts
it("uses backend proxy playback uri when enabled and no local download exists", async () => {
  useSettingsStore.setState({ podcastProxyPlaybackEnabled: true });
  authService.setBaseUrl("https://api.example.com");
  vi.spyOn(authService, "getAccessToken").mockResolvedValue("access-token");

  await audioService.playEpisode({
    id: 42,
    guid: "g",
    title: "Episode",
    audio_url: "https://cdn.example.com/audio.mp3",
    transcript_status: "none",
    position_seconds: 0,
    is_finished: false,
  });

  expect(createAudioPlayer).toHaveBeenCalledWith(
    { uri: "https://api.example.com/api/podcast/episode/42/download?token=access-token" },
    { updateInterval: 500 },
  );
});

it("keeps direct remote uri when backend proxy playback is disabled", async () => {
  useSettingsStore.setState({ podcastProxyPlaybackEnabled: false });

  await audioService.playEpisode({
    id: 42,
    guid: "g",
    title: "Episode",
    audio_url: "https://cdn.example.com/audio.mp3",
    transcript_status: "none",
    position_seconds: 0,
    is_finished: false,
  });

  expect(createAudioPlayer).toHaveBeenCalledWith(
    { uri: "https://cdn.example.com/audio.mp3" },
    { updateInterval: 500 },
  );
});
```

Adjust object fields to match current test helpers if present.

**Step 2: Run test to verify it fails**

Run: `pnpm --filter @lumoralingo/mobile test src/services/AudioService.test.ts`

Expected: FAIL because mobile always uses `episode.audio_url` when no local download exists.

**Step 3: Write minimal implementation**

Import `authService` and add helpers:

```ts
function buildPodcastBackendProxyPlaybackPath(episodeId: number) {
  return `/api/podcast/episode/${episodeId}/download`;
}

async function buildPodcastBackendProxyPlaybackUri(episodeId: number) {
  const baseUrl = authService.getBaseUrl().replace(/\/$/, "");
  const path = buildPodcastBackendProxyPlaybackPath(episodeId);
  const url = `${baseUrl}${path}`;
  const token = (await authService.getAccessToken())?.trim();
  if (!token) return url;
  const separator = url.includes("?") ? "&" : "?";
  return `${url}${separator}token=${encodeURIComponent(token)}`;
}
```

In `playEpisode`, after local download check and before null URI guard:

```ts
if (!localAudioUri && useSettingsStore.getState().podcastProxyPlaybackEnabled) {
  uri = await buildPodcastBackendProxyPlaybackUri(episode.id);
  if (playbackGeneration !== this.playerGeneration) return;
}
```

**Step 4: Run test to verify it passes**

Run: `pnpm --filter @lumoralingo/mobile test src/services/AudioService.test.ts`

Expected: PASS.

**Step 5: Commit**

Do not commit unless explicitly requested by the user.

## Task 8: Documentation and Verification

**Files:**
- Modify: `docs/playbooks/podcast-system-runtime.md`

**Step 1: Update playbook**

Add a short bullet under layout/playback or downloads:

```md
- Backend proxy playback is client opt-in (`podcastProxyPlaybackEnabled`, default off) and reuses `/api/podcast/episode/{id}/download`; local/offline playback remains first priority.
```

**Step 2: Run targeted verification**

Run:

```powershell
uv run pytest tests/test_podcast_download_routes_unit.py -v
pnpm --filter @lumoralingo/web test src/views/player/podcastAudioSource.test.ts src/context/globalSettingsPodcast.test.ts
pnpm --filter @lumoralingo/mobile test src/services/AudioService.test.ts
pnpm --filter @lumoralingo/web typecheck
pnpm --filter @lumoralingo/mobile typecheck
```

Expected: all PASS.

**Step 3: Broader optional verification**

Run: `pnpm test:ci`

Expected: PASS, if time permits.

**Step 4: Commit**

Do not commit unless explicitly requested by the user.
