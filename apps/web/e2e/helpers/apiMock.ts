import { expect, type Page, type Route } from "@playwright/test";
import { randomUUID } from "node:crypto";
import type { ClientCapabilities } from "@lumoralingo/api";
import { getCalendarDateKey } from "@lumoralingo/i18n";
import { retainedReadingHeaders } from "./retainedContent";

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

export async function fulfillClientCapabilitiesRoute(
  route: Route,
  url: URL,
  features: ClientCapabilities["features"] = {},
) {
  if (
    url.pathname !== "/api/client-capabilities" ||
    url.search ||
    route.request().method() !== "GET"
  )
    return false;
  await route.fulfill({
    headers: { "cache-control": "private, no-store" },
    json: {
      schema_version: 1,
      backend_version: "fixture",
      features: {
        beta_opt_in: { state: "available" },
        podcast_audio_relay: { state: "available" },
        podcast_rss: { state: "available", fetch_mode: "server" },
        ocr: { state: "available", comic_item_jobs: true },
        speech_synthesis: {
          state: "available",
          default_provider: "edge",
          providers: ["edge"],
        },
        ...features,
      },
    } satisfies ClientCapabilities,
  });
  return true;
}

/** Serve existing Reading fixtures through the separated content/state contract. */
export async function fulfillReadingResponse(
  route: Route,
  url: URL,
  bundle: Record<string, unknown>,
) {
  if (route.request().method() !== "GET")
    throw new Error(
      `Unexpected Reading fixture method: ${route.request().method()}`,
    );
  if (url.pathname === "/api/content/bundle") {
    await fulfillJson(route, bundle);
    return;
  }
  const suppliedRevision = (
    bundle.metadata as Record<string, unknown> | undefined
  )?.artifact_key;
  const revision =
    typeof suppliedRevision === "string" &&
    /^[a-f0-9]{64}$/.test(suppliedRevision)
      ? suppliedRevision
      : "a".repeat(64);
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
    await route.fulfill({
      headers: retainedReadingHeaders(
        String(identity.requested_source_id),
        revision,
        url.searchParams.get("include_sentences") === "true",
      ),
      json: {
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
        metadata: {
          content_language: "en",
          ...coreMetadata,
          artifact_key: revision,
        },
      },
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

/** The reader's bounded terminal-chapter lookup needs the fixture's book identity. */
export async function fulfillReadingBookRoute(
  route: Route,
  url: URL,
  itemId: string,
  title: string,
) {
  if (
    url.pathname !== "/api/content/local-source-library" ||
    !url.searchParams.has("item_id")
  )
    return false;
  expect(route.request().method()).toBe("GET");
  expect([...url.searchParams.keys()]).toHaveLength(5);
  expect(Object.fromEntries(url.searchParams)).toEqual({
    source_id: "builtin:reading:local",
    items_limit: "1",
    items_offset: "0",
    include_collections: "false",
    item_id: itemId,
  });
  await fulfillJson(route, {
    schema_version: "1.0",
    sources: [
      {
        source_db_id: 1,
        source_id: "builtin:reading:local",
        source_type: "reading",
        title: "Reading Fixture",
        item_count: 1,
        items_limit: 1,
        items_offset: 0,
        has_more_items: false,
        items: [
          {
            item_db_id: 1,
            item_id: itemId,
            title,
            item_type: "epub",
            index_status: "indexed",
            mode_capabilities: { reading: "native" },
          },
        ],
      },
    ],
  });
  return true;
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

export async function installAuthenticatedSession(
  page: Page,
  session: {
    email: string;
    accessToken: string;
    refreshToken?: string;
    expiresIn?: number;
    origin?: string;
  } = { email: e2eUser.email, accessToken: e2eAccessToken },
) {
  await page.addInitScript(
    ({ id, email, accessToken, refreshToken, expiresIn, origin }) => {
      if (window !== window.top || (origin && location.origin !== origin))
        return;
      const key = "auth_account_registry_v1";
      if (localStorage.getItem(key)) return;
      localStorage.setItem(
        key,
        JSON.stringify({
          version: 1,
          activeAccountId: id,
          accounts: [{ id, email, backendBaseUrl: location.origin }],
          tokensByAccountId: {
            [id]: {
              accessToken,
              refreshToken,
              tokenExpiry: Date.now() + (expiresIn ?? 3600) * 1000,
            },
          },
        }),
      );
    },
    { ...session, id: randomUUID() },
  );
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

    const readPaths = new Set([
      "/api/client-capabilities",
      "/api/content/local-manifest",
      "/api/content/bundle",
      "/api/content/reading/core",
      "/api/content/reading/state",
      "/api/content/local-source-library",
      "/api/content/source-summary",
      "/api/content/continue",
      "/api/content/index/status",
      "/api/content/catalog/epub",
      "/api/content/catalog/comic",
      "/api/content/catalog/plain_text",
      "/api/content/audiobook/library",
      "/api/content/units/epub",
      "/api/content/units/plain_text",
      "/api/content/ocr",
      "/api/review/queue",
      "/api/review/stats",
      "/api/reading-review/queue",
      "/api/podcast-review/inventory",
      "/api/content-review/podcast/queue",
      "/api/sentence-study/profile",
      "/api/settings/wordbooks",
      "/api/dictionary/local-imports/capabilities",
      "/api/vocabulary/logs",
      "/api/podcast/favorites/ids",
      "/api/podcast/recently-played",
    ]);
    const writePaths = new Set([
      "/api/auth/refresh",
      "/api/learning/local/evidence",
      "/api/performance/snapshots",
      "/api/content/activity",
      "/api/content/progress/sync",
      "/api/content/progress/replay",
      "/api/content/ocr/scan",
      "/api/podcast/episodes/batch",
      "/api/podcast/transcription-jobs/batch",
      "/api/podcast/session/start-v2",
      "/api/podcast/session/ingest-v2",
      "/api/podcast/session/end-v2",
      "/api/sentence-study/detect-collocations",
      "/api/sentence-study/detect-collocations-batch",
      "/api/sentence-study/prefetch-collocations",
    ]);
    if (
      (writePaths.has(url.pathname) ||
        /^\/api\/podcast\/episode\/[^/]+\/position\/sync$/.test(
          url.pathname,
        )) &&
      request.method() !== "POST"
    )
      throw new Error(
        `Unexpected ${scope} API method: ${request.method()} ${url.pathname}`,
      );
    if (
      (readPaths.has(url.pathname) ||
        /^\/api\/content\/player\/(podcast|audiobook)\/[^/]+$/.test(
          url.pathname,
        ) ||
        /^\/api\/learning\/local\/prepare\/(study|sentence|reading|podcast)\/[^/]+$/.test(
          url.pathname,
        ) ||
        /^\/api\/podcast-review\/local\/prepare\/(new|due)$/.test(
          url.pathname,
        )) &&
      request.method() !== "GET"
    )
      throw new Error(
        `Unexpected ${scope} API method: ${request.method()} ${url.pathname}`,
      );

    if (await handler(route, url)) return;
    if (await fulfillClientCapabilitiesRoute(route, url)) return;
    if (await fulfillPassivePreparationRoute(route, url)) return;

    throw new Error(
      `Unhandled ${scope} API route: ${request.method()} ${url.pathname}${url.search}`,
    );
  });
}

/** Only declared passive acquisition defaults, after the scenario's complete
 * handler has had first refusal. Never consume an unmocked shelf page or mutation. */
async function fulfillPassivePreparationRoute(route: Route, url: URL) {
  const method = route.request().method();
  if (
    method === "GET" &&
    url.pathname === "/api/content/source-summary" &&
    url.search === "?preview_limit=12"
  )
    return fulfillNavBootstrapRoute(route, url);
  if (
    url.pathname === "/api/content/local-source-library" &&
    method === "GET" &&
    url.searchParams.get("items_limit") === "0" &&
    [null, "true", "false"].includes(
      url.searchParams.get("include_collections"),
    ) &&
    [...url.searchParams.keys()].every((key) =>
      ["items_limit", "include_collections"].includes(key),
    )
  ) {
    await fulfillJson(route, { schema_version: "1.0", sources: [] });
    return true;
  }
  if (
    method === "GET" &&
    [
      "/api/review/queue",
      "/api/reading-review/queue",
      "/api/content-review/podcast/queue",
    ].includes(url.pathname) &&
    url.searchParams.get("limit") === "100" &&
    [...url.searchParams.keys()].every((key) => key === "limit")
  ) {
    await fulfillJson(
      route,
      url.pathname === "/api/review/queue"
        ? { items: [], count: 0 }
        : { items: [], due_count: 0, total_count: 0 },
    );
    return true;
  }
  if (url.pathname === "/api/review/stats" && method === "GET" && !url.search) {
    await fulfillJson(route, {
      total_items: 0,
      due_items: 0,
      total_reviews: 0,
    });
    return true;
  }
  if (
    method === "GET" &&
    /^\/api\/podcast-review\/local\/prepare\/(new|due)$/.test(url.pathname) &&
    !url.search
  ) {
    await fulfillJson(route, {
      protocol_version: 1,
      queue_kind: url.pathname.endsWith("/new") ? "new" : "due",
      prepared_at: new Date().toISOString(),
      session_id: null,
      inventory: {
        new_count: 0,
        due_count: 0,
        pending_sync_count: 0,
        upload_failed_count: 0,
      },
      items: [],
    });
    return true;
  }
  if (
    (url.pathname === "/api/content/continue" &&
      method === "GET" &&
      url.search === "?limit=20") ||
    (url.pathname === "/api/podcast/recently-played" &&
      method === "GET" &&
      !url.search) ||
    (url.pathname === "/api/performance/snapshots" && method === "POST") ||
    (url.pathname === "/api/content/audiobook/library" && method === "GET") ||
    (url.pathname === "/api/content/catalog/comic" &&
      method === "GET" &&
      !url.search)
  )
    return fulfillNavBootstrapRoute(route, url);
  return false;
}

/** Non-default settings must survive the account-preference refresh, not only
 * the legacy user_settings bootstrap used by some navigation fixtures. */
export async function fulfillCommonAuthenticatedRoute(
  route: Route,
  url: URL,
  preferenceOverrides: Record<string, unknown> = {},
) {
  const method = route.request().method();
  const allowedMethods: Record<string, string[]> = {
    "/api/auth/me": ["GET"],
    "/api/settings/preferences": ["GET", "PATCH"],
    "/api/settings/ai-consent": ["GET"],
    "/api/logs": ["POST"],
    "/api/settings/wordbooks": ["GET"],
    "/api/settings/wordbooks/active-entries": ["GET"],
    "/api/learning/highlight-state": ["GET"],
    "/api/vocabulary/contexts": ["GET"],
    "/api/vocabulary/usages": ["GET"],
    "/api/analytics/events/batch": ["POST"],
  };
  if (
    allowedMethods[url.pathname] &&
    !allowedMethods[url.pathname].includes(method)
  )
    return false;
  if (
    (/^\/api\/content\/audiobook\/[^/]+\/media-access$/.test(url.pathname) ||
      /^\/api\/podcast\/episode\/[^/]+\/artwork$/.test(url.pathname)) &&
    method !== "GET"
  )
    return false;
  if (
    ["/api/podcast/playlists", "/api/podcast/favorites"].includes(
      url.pathname,
    ) &&
    method === "GET"
  ) {
    await fulfillJson(route, []);
    return true;
  }
  if (
    url.pathname === "/api/content/annotations/local" &&
    method === "GET" &&
    /^pdf:.+:0$/.test(url.searchParams.get("source_id") ?? "") &&
    /^sha256:[a-f0-9]{64}$/.test(
      url.searchParams.get("document_revision") ?? "",
    ) &&
    [...url.searchParams.keys()].every((key) =>
      ["source_id", "document_revision"].includes(key),
    )
  ) {
    await fulfillJson(route, { items: [], next_id: null });
    return true;
  }
  if (
    url.pathname === "/api/content/notes/sync" &&
    method === "GET" &&
    url.searchParams.get("limit") === "100" &&
    [...url.searchParams.keys()].every((key) => key === "limit")
  ) {
    await fulfillJson(route, { items: [], next_id: null });
    return true;
  }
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
    // Don't download real speech models on every mocked account cold start.
    const preferences = {
      lookupPronunciationSource: "server",
      ...preferenceOverrides,
    };
    if (route.request().method() === "PATCH") {
      const body = await readJsonBody<{
        changes?: Record<string, unknown>;
        base_revision?: number;
      }>(route);
      await fulfillJson(route, {
        schema_version: 1,
        revision: Number(body.base_revision || 0) + 1,
        preferences: { ...preferences, ...body.changes },
        field_updated_at: {},
        updated_at: null,
      });
      return true;
    }

    await fulfillJson(route, {
      schema_version: 1,
      revision: 0,
      preferences,
      field_updated_at: {},
      updated_at: null,
    });
    return true;
  }

  if (url.pathname === "/api/logs") {
    await route.fulfill({ status: 204 });
    return true;
  }

  if (url.pathname === "/api/settings/ai-consent") {
    await fulfillJson(route, { choices: [] });
    return true;
  }

  if (url.pathname === "/api/settings/wordbooks") {
    await fulfillJson(route, { items: [] });
    return true;
  }

  if (url.pathname === "/api/settings/wordbooks/active-entries") {
    await fulfillJson(route, { words: [] });
    return true;
  }

  if (url.pathname === "/api/learning/highlight-state") {
    await fulfillJson(route, {
      schema_version: 3,
      learning_language: "en",
      revision: `v3:sha256:${"0".repeat(64)}`,
      generated_at: "2026-06-28T00:00:00.000Z",
      wordbook: { words: [], phrases: [] },
      unfamiliar: { words: [], phrases: [] },
      mastered: { words: [], phrases: [] },
    });
    return true;
  }

  if (
    url.pathname === "/api/vocabulary/contexts" ||
    url.pathname === "/api/vocabulary/usages"
  ) {
    await fulfillJson(route, []);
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

  if (
    url.pathname === "/api/podcast/favorites/ids" &&
    route.request().method() === "GET"
  ) {
    await fulfillJson(route, { episode_ids: [] });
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
  // Passive preparation can acquire an empty report away from the Stats route.
  // Domain-specific handlers run before this bootstrap fallback and own their data.
  if (
    url.pathname === "/api/performance/snapshots" &&
    route.request().method() === "POST" &&
    !url.search
  ) {
    const body = await readJsonBody<{
      timezone: string;
      candidate_event_ids: string[];
    }>(route);
    if (
      typeof body.timezone !== "string" ||
      !body.timezone ||
      !Array.isArray(body.candidate_event_ids) ||
      body.candidate_event_ids.length > 1000 ||
      body.candidate_event_ids.some(
        (id) => typeof id !== "string" || !/^[a-zA-Z0-9:_.-]{1,200}$/.test(id),
      ) ||
      new Set(body.candidate_event_ids).size !==
        body.candidate_event_ids.length ||
      Object.keys(body).some(
        (key) => !["timezone", "candidate_event_ids"].includes(key),
      )
    )
      throw new Error("Invalid bootstrap Statistics snapshot request");
    const asOf = new Date();
    const end = getCalendarDateKey(asOf, body.timezone);
    const start = (days: number) =>
      new Date(Date.parse(`${end}T12:00:00Z`) - (days - 1) * 86400000)
        .toISOString()
        .slice(0, 10);
    await fulfillJson(route, {
      snapshot_id: randomUUID(),
      as_of: asOf.toISOString(),
      timezone: body.timezone,
      units: "seconds-review-milliseconds",
      week_start: "monday",
      content_date_semantics: "recorded-local-date",
      event_date_semantics: "requested-timezone",
      coverage_start: start(365),
      coverage_end: end,
      daily: [],
      feed_rows: 0,
      receipt_rows: 0,
      candidate_event_count: body.candidate_event_ids.length,
      included_event_ids: [],
      windows: [30, 84, 365].map((days) => ({
        days,
        start_inclusive: start(days),
        end_inclusive: end,
        feed_start_inclusive: start(days),
        boundary_through: start(days),
        boundary_days: [],
        sentence_review_ms: 0,
        article_review_ms: 0,
        totals: {
          study_time: { total_minutes: 0, total_seconds: 0 },
          reading_stats: { total_words: 0, articles_count: 0 },
        },
      })),
    });
    return true;
  }
  if (route.request().method() !== "GET") return false;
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
    case "/api/content/audiobook/library": {
      const limit = Number(url.searchParams.get("limit"));
      const offset = Number(url.searchParams.get("offset"));
      if (
        !Number.isInteger(limit) ||
        limit < 1 ||
        limit > 200 ||
        offset !== 0 ||
        [...url.searchParams.keys()].some(
          (key) => key !== "limit" && key !== "offset",
        )
      )
        throw new Error("Invalid empty audiobook bootstrap page request");
      await fulfillJson(route, { items: [], total: 0, limit, offset });
      return true;
    }
    case "/api/content/catalog/epub":
    case "/api/content/catalog/comic":
    case "/api/content/catalog/plain_text":
      await fulfillJson(route, { items: [] });
      return true;
    case "/api/practice/today":
      await fulfillJson(route, {
        day: { learning_language: "en", session_count: 0 },
        active_session: null,
      });
      return true;
    case "/api/podcast/feeds":
    case "/api/podcast/recently-played":
      await fulfillJson(route, []);
      return true;
    default:
      return false;
  }
}

export async function fulfillDictionaryRoute(route: Route, url: URL) {
  const method = route.request().method();
  if (url.pathname === "/api/dictionary/sources" && method !== "GET")
    return false;
  if (
    url.pathname.startsWith("/api/dictionary/sources/lookup/") &&
    method !== "GET"
  )
    return false;
  if (
    [
      "/api/sentence-study/explain-word",
      "/api/vocabulary/log",
      "/api/speech-synthesis",
    ].includes(url.pathname) &&
    method !== "POST"
  )
    return false;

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
