import type { Page, Route } from "@playwright/test";

export const e2eUser = {
  id: "e2e-user",
  email: "e2e@example.com",
  username: "e2e",
  avatar_url: null,
  role: "user",
  is_active: true,
  created_at: "2026-06-28T00:00:00.000Z",
};

export const e2eAccessToken =
  "eyJhbGciOiJub25lIiwidHlwIjoiSldUIn0.eyJzdWIiOiJlMmUtdXNlciIsImVtYWlsIjoiZTJlQGV4YW1wbGUuY29tIiwidXNlcm5hbWUiOiJlMmUiLCJleHAiOjQxMDI0NDQ4MDB9.e2e";

export type ApiRouteHandler = (
  route: Route,
  url: URL,
) => boolean | Promise<boolean>;

export async function fulfillJson(route: Route, json: unknown, status = 200) {
  await route.fulfill({ status, json });
}

/** Serve existing Reading fixtures through the separated content/state contract. */
export async function fulfillReadingResponse(
  route: Route,
  url: URL,
  bundle: Record<string, unknown>,
) {
  if (url.pathname === "/api/content/bundle") {
    await fulfillJson(route, bundle);
    return;
  }
  const revision = "a".repeat(64);
  const identity = {
    requested_source_id: url.searchParams.get("source_id"),
    id: bundle.id,
    source_type: bundle.source_type,
    core_revision: revision,
  };
  const metadata = (bundle.metadata ?? {}) as Record<string, unknown>;
  if (url.pathname === "/api/content/reading/core") {
    const coreMetadata = { ...metadata };
    delete coreMetadata.resume_anchor;
    await fulfillJson(route, {
      ...identity,
      title: bundle.title,
      full_text: bundle.full_text,
      sentence_count: bundle.sentence_count,
      blocks: bundle.blocks,
      ...(url.searchParams.get("include_sentences") === "true"
        ? {
            sentences: (Array.isArray(bundle.sentences)
              ? bundle.sentences
              : []
            ).map((sentence, index) =>
              typeof sentence === "string"
                ? { index, text: sentence }
                : { ...sentence, index },
            ),
          }
        : {}),
      metadata: { ...coreMetadata, artifact_key: revision },
    });
    return;
  }
  if (url.pathname !== "/api/content/reading/state")
    throw new Error(`Unexpected Reading fixture path: ${url.pathname}`);
  await route.fulfill({
    headers: { "cache-control": "no-store" },
    json: {
      ...identity,
      study_highlights: bundle.study_highlights ?? [],
      unclear_sentences: bundle.unclear_sentences ?? [],
      metadata: metadata.resume_anchor
        ? { resume_anchor: metadata.resume_anchor }
        : {},
      reader_bootstrap: {
        schema_version: 1,
        navigation: { previous: null, next: null },
        lookup: { count: 0, capped: false },
        revisions: { core: revision, study: "e2e:1" },
      },
    },
  });
}

export async function fulfillSse(route: Route, text = "Short explanation.") {
  await route.fulfill({
    status: 200,
    contentType: "text/event-stream",
    body:
      `data: ${JSON.stringify({ type: "chunk", content: text })}\n\n` +
      'data: {"type":"done"}\n\n',
  });
}

export async function readJsonBody<T extends Record<string, unknown>>(
  route: Route,
): Promise<Partial<T>> {
  try {
    return route.request().postDataJSON() as Partial<T>;
  } catch {
    return {};
  }
}

export async function installAuthenticatedSession(page: Page) {
  await page.addInitScript((accessToken) => {
    window.localStorage.setItem("access_token", accessToken);
    window.localStorage.setItem(
      "token_expiry",
      String(Date.now() + 60 * 60 * 1000),
    );
  }, e2eAccessToken);
}

export async function enableBetaFeatures(page: Page) {
  await page.addInitScript(() => {
    const settings = JSON.parse(
      window.localStorage.getItem("user_settings") || "{}",
    );
    window.localStorage.setItem(
      "user_settings",
      JSON.stringify({ ...settings, betaFeaturesEnabled: true }),
    );
  });
}

export async function installDeterministicAudio(page: Page) {
  await page.addInitScript(() => {
    class FakeAudio extends EventTarget {
      preload = "";
      currentTime = 0;
      duration = 180;
      playbackRate = 1;
      paused = true;
      ended = false;
      privateSrc = "";

      constructor(src?: string) {
        super();
        if (src) this.src = src;
      }

      get src() {
        return this.privateSrc;
      }

      set src(value: string) {
        this.privateSrc = value;
        this.paused = true;
        this.ended = false;
        window.setTimeout(() => {
          this.dispatchEvent(new Event("loadedmetadata"));
          this.dispatchEvent(new Event("canplay"));
        }, 0);
      }

      async play() {
        this.paused = false;
        this.dispatchEvent(new Event("play"));
        this.dispatchEvent(new Event("playing"));
      }

      pause() {
        if (this.paused) return;
        this.paused = true;
        this.dispatchEvent(new Event("pause"));
      }

      load() {
        this.dispatchEvent(new Event("loadedmetadata"));
        this.dispatchEvent(new Event("canplay"));
      }
    }

    Object.defineProperty(window, "Audio", {
      configurable: true,
      writable: true,
      value: FakeAudio,
    });
  });
}

export async function installStrictApiMock(
  page: Page,
  scope: string,
  handler: ApiRouteHandler,
) {
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (!url.pathname.startsWith("/api/")) {
      await route.continue();
      return;
    }

    if (await handler(route, url)) return;

    throw new Error(
      `Unhandled ${scope} API route: ${request.method()} ${url.pathname}${url.search}`,
    );
  });
}

export async function fulfillCommonAuthenticatedRoute(route: Route, url: URL) {
  if (
    url.pathname === "/api/content/uploads/sessions" &&
    route.request().method() === "GET"
  ) {
    await fulfillJson(route, { items: [] });
    return true;
  }

  const audiobookMediaAccess = url.pathname.match(
    /^\/api\/content\/audiobook\/([^/]+)\/media-access$/,
  );
  if (audiobookMediaAccess) {
    const track = Math.max(
      0,
      Number(url.searchParams.get("track") || "0") || 0,
    );
    await fulfillJson(route, {
      audio_url: `/api/content/audiobook/${audiobookMediaAccess[1]}/audio?track=${track}`,
      cover_url: null,
      expires_in: 12 * 60 * 60,
    });
    return true;
  }

  if (url.pathname === "/api/auth/me") {
    await fulfillJson(route, e2eUser);
    return true;
  }

  if (url.pathname === "/api/settings/preferences") {
    if (route.request().method() === "PATCH") {
      const body = await readJsonBody<{
        changes?: Record<string, unknown>;
        base_revision?: number;
      }>(route);
      await fulfillJson(route, {
        revision: Number(body.base_revision || 0) + 1,
        preferences: body.changes || {},
        field_updated_at: {},
        updated_at: null,
      });
      return true;
    }

    await fulfillJson(route, {
      revision: 0,
      preferences: {},
      field_updated_at: {},
      updated_at: null,
    });
    return true;
  }

  if (url.pathname === "/api/logs") {
    await route.fulfill({ status: 204 });
    return true;
  }

  if (url.pathname === "/api/settings/wordbooks/active-entries") {
    await fulfillJson(route, { words: [] });
    return true;
  }

  if (url.pathname === "/api/learning/highlight-state") {
    await fulfillJson(route, {
      schema_version: 2,
      revision: "v2:e2e-empty-highlight-state",
      generated_at: "2026-06-28T00:00:00.000Z",
      wordbook: { words: [], phrases: [] },
      unfamiliar: { words: [], phrases: [] },
      mastered: { words: [], phrases: [] },
    });
    return true;
  }

  if (url.pathname === "/api/vocabulary/unfamiliar-items") {
    await fulfillJson(route, { items: [], total: 0, limit: 500, offset: 0 });
    return true;
  }

  if (url.pathname === "/api/vocabulary/contexts") {
    await fulfillJson(route, { contexts: [] });
    return true;
  }

  if (url.pathname === "/api/analytics/events/batch") {
    await fulfillJson(route, {
      accepted: 1,
      deduped: 0,
      rejected: 0,
      errors: [],
    });
    return true;
  }

  if (/^\/api\/podcast\/episode\/[^/]+\/artwork$/.test(url.pathname)) {
    await route.fulfill({
      status: 200,
      contentType: "image/svg+xml",
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>',
    });
    return true;
  }

  return false;
}
export async function fulfillNavBootstrapRoute(route: Route, url: URL) {
  switch (url.pathname) {
    case "/api/content/continue":
      await fulfillJson(route, { items: [] });
      return true;
    case "/api/content/source-summary":
      await fulfillJson(route, {
        schema_version: "1",
        collections: {
          reading: { count: 0, previews: [] },
          podcast: { count: 0, previews: [] },
          audiobook: { count: 0, previews: [] },
          "visual-reading": { count: 0, previews: [] },
        },
      });
      return true;
    case "/api/content/catalog/epub":
    case "/api/content/catalog/comic":
    case "/api/content/catalog/plain_text":
      await fulfillJson(route, { items: [] });
      return true;
    case "/api/practice/today":
      await fulfillJson(route, {
        day: { session_count: 0 },
        active_session: null,
      });
      return true;
    case "/api/podcast/feeds":
      await fulfillJson(route, []);
      return true;
    default:
      return false;
  }
}

export async function fulfillDictionaryRoute(route: Route, url: URL) {
  if (url.pathname === "/api/voice/captions/capability") {
    await fulfillJson(route, {
      enabled: false,
      mode: "streaming",
      max_seconds: 120,
    });
    return true;
  }

  if (url.pathname === "/api/sentence-study/explain-word") {
    await fulfillSse(route);
    return true;
  }

  if (url.pathname === "/api/dictionary/sources") {
    await fulfillJson(route, {
      items: [
        {
          source_id: "free_ecdict",
          display_name: "Free ECDICT",
          kind: "free",
          format: "sqlite",
          artifact_version: 1,
          status: "ready",
          capabilities: ["entry"],
          translation_languages: [],
          is_synthetic: false,
          license: { redistributable: true },
        },
      ],
      runtime: {
        state: "ready",
        source_count: 1,
        queryable_source_count: 1,
        issues: [],
      },
    });
    return true;
  }

  if (url.pathname.startsWith("/api/dictionary/sources/lookup/")) {
    const term = decodeURIComponent(url.pathname.split("/").pop() || "");
    await fulfillJson(route, {
      word: term,
      found: true,
      results: [
        {
          source_id: "free_ecdict",
          word: term,
          found: true,
          entry: {
            source_id: "free_ecdict",
            word: term,
            headword: term,
            language: "en",
            definitions: [{ text: `Definition for ${term}` }],
          },
        },
      ],
    });
    return true;
  }

  if (url.pathname === "/api/vocabulary/log") {
    await fulfillJson(route, { id: 1001 });
    return true;
  }

  if (url.pathname === "/api/speech-synthesis") {
    await route.fulfill({
      status: 200,
      contentType: "audio/mpeg",
      body: "",
    });
    return true;
  }

  return false;
}
