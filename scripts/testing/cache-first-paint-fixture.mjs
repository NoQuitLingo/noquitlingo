import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { json as readJson } from "node:stream/consumers";
import { readFile } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";

export function fixtureClientCapabilities(features = {}) {
  return {
    schema_version: 1,
    backend_version: "fixture",
    features: {
      beta_opt_in: { state: "available" },
      podcast_audio_relay: { state: "available" },
      podcast_rss: { state: "available", fetch_mode: "server" },
      speech_synthesis: {
        state: "available",
        default_provider: "edge",
        providers: ["edge"],
      },
      ...features,
    },
  };
}

// Isolated, credential-free fixture for real Electron/native cache journeys.
// Hold JSON and artwork independently; unknown API calls fail the journey.
export async function startCacheFirstPaintFixture({ webRoot } = {}) {
  const held = new Set();
  const waiting = new Map();
  const requests = [];
  const unexpected = [];
  const state = { label: "Cached", denied: false };
  const user = {
    id: "cache-first-paint-fixture",
    email: "cache-fixture@example.test",
    username: "cache-fixture",
    avatar_url: null,
    role: "user",
    is_active: true,
    created_at: "2026-09-01T00:00:00Z",
  };
  const token = `eyJhbGciOiJub25lIiwidHlwIjoiSldUIn0.${Buffer.from(JSON.stringify({ sub: user.id, email: user.email, username: user.username, exp: 4102444800 })).toString("base64url")}.fixture`;
  const wait = (kind) =>
    !held.has(kind)
      ? Promise.resolve()
      : new Promise((done) => {
          const list = waiting.get(kind) ?? [];
          list.push(done);
          waiting.set(kind, list);
        });
  const release = (kind) => {
    held.delete(kind);
    for (const done of waiting.get(kind) ?? []) done();
    waiting.delete(kind);
  };
  const summary = () => ({
    schema_version: "1.0",
    collections: {
      reading: {
        count: 1,
        previews: [
          {
            id: "epub:cache-fixture",
            item_id: "cache-fixture",
            source_type: "epub",
            title: `${state.label} Shelf Book`,
          },
        ],
      },
      podcast: { count: 0, previews: [] },
      audiobook: { count: 0, previews: [] },
      "visual-reading": { count: 0, previews: [] },
    },
  });
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://fixture.invalid");
    const send = (body, status = 200) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
    };
    try {
      if (url.pathname.startsWith("/api/"))
        requests.push({
          method: req.method,
          path: url.pathname,
          at: Date.now(),
        });
      if (url.pathname === "/api/auth/me") return send(user);
      if (["/api/auth/login", "/api/auth/refresh"].includes(url.pathname))
        return send({
          access_token: token,
          refresh_token: "fixture-refresh",
          token_type: "bearer",
          expires_in: 3600,
          user,
        });
      if (["/health", "/api/health"].includes(url.pathname))
        return send({ status: "ok" });
      if (url.pathname === "/api/settings/preferences")
        return send({
          revision: 0,
          preferences: {},
          field_updated_at: {},
          updated_at: null,
        });
      if (url.pathname === "/api/settings/wordbooks/active-entries")
        return send({ words: [] });
      if (url.pathname === "/api/analytics/events/batch")
        return send({ accepted: 1, deduped: 0, rejected: 0, errors: [] });
      if (url.pathname === "/api/logs") return send({}, 204);
      if (url.pathname === "/api/content/index/status")
        return send({
          schema_version: "1.0",
          scope: "reading",
          status: "idle",
          generation: 1,
          stats: {},
          rerun_requested: false,
        });
      if (url.pathname === "/api/content/local-source-library") {
        const limit = Number(url.searchParams.get("items_limit") ?? 0);
        await wait(limit ? "pages" : "directory");
        if (state.denied) return send({}, 403);
        return send({
          schema_version: "1.0",
          sources: [
            {
              source_db_id: 1,
              source_id: "builtin:reading:local",
              source_type: "reading",
              title: "Fixture Books",
              item_count: 1,
              items_limit: limit,
              items_offset: 0,
              has_more_items: false,
              library_collections: [],
              classification_status: {
                status: "completed",
                pending_item_count: 0,
              },
              items: limit
                ? [
                    {
                      item_db_id: 1,
                      item_id: "cache-fixture",
                      title: `${state.label} Library Book`,
                      item_type: "epub",
                      source_format: "epub",
                      index_status: "indexed",
                      mode_capabilities: { reading: "native" },
                      cover_url:
                        "/api/content/asset?source_id=epub%3Acache-fixture&asset_path=cover.png",
                    },
                  ]
                : [],
            },
          ],
        });
      }
      if (url.pathname === "/api/content/asset") {
        await wait("covers");
        res.writeHead(200, { "Content-Type": "image/png" });
        res.end(
          Buffer.from(
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6pGQAAAAASUVORK5CYII=",
            "base64",
          ),
        );
        return;
      }
      if (
        ["/api/content/continue", "/api/content/source-summary"].includes(
          url.pathname,
        )
      ) {
        await wait("home");
        if (state.denied) return send({}, 403);
        return send(
          url.pathname.endsWith("source-summary")
            ? summary()
            : {
                items: [
                  {
                    id: "epub:cache-fixture:0",
                    content_id: "cache-fixture",
                    source_id: "epub:cache-fixture:0",
                    source_type: "epub",
                    mode: "reading",
                    title: `${state.label} Resume Book`,
                    path: "/reading?source_id=epub%3Acache-fixture%3A0",
                    progress_percent: 35,
                  },
                ],
              },
        );
      }
      if (url.pathname.startsWith("/api/")) {
        if (req.method === "GET" && url.pathname === "/api/podcast/feeds")
          await wait("feeds");
        const data = await backgroundFixtureResponse(req.method, url, () =>
          readJson(req),
        );
        if (data !== undefined) {
          if (url.pathname === "/api/client-capabilities")
            res.setHeader("Cache-Control", "private, no-store");
          return send(data);
        }
        unexpected.push(`${req.method} ${url.pathname}`);
        return send({}, 501);
      }
      if (url.pathname === "/__cache_fixture_wait__") {
        res.writeHead(200, { "Content-Type": "text/html" });
        res.end(
          '<html><body><main id="fixture-ready">Cache fixture ready</main></body></html>',
        );
        return;
      }
      if (!webRoot) return send({}, 404);
      const root = resolve(webRoot);
      const path = resolve(root, `.${decodeURIComponent(url.pathname)}`);
      if (path !== root && !path.startsWith(root + sep)) return send({}, 403);
      let bytes;
      try {
        bytes = await readFile(path);
      } catch {
        bytes = await readFile(resolve(root, "index.html"));
        res.setHeader("Content-Type", "text/html");
      }
      const mime = {
        ".html": "text/html",
        ".js": "application/javascript",
        ".css": "text/css",
        ".json": "application/json",
        ".woff2": "font/woff2",
        ".png": "image/png",
        ".svg": "image/svg+xml",
      };
      if (!res.hasHeader("Content-Type"))
        res.setHeader(
          "Content-Type",
          mime[extname(path)] ?? "application/octet-stream",
        );
      res.end(bytes);
    } catch {
      if (!res.headersSent) send({}, 500);
      else res.end();
    }
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  return {
    baseUrl: `http://127.0.0.1:${server.address().port}`,
    state,
    requests,
    unexpected,
    token,
    hold: (kind) => held.add(kind),
    release,
    close: async () => {
      for (const kind of held) release(kind);
      server.closeAllConnections();
      await new Promise((done) => server.close(done));
    },
  };
}

// Block external DNS and browser background traffic from launch, even before
// the main window is ready for the per-origin request fence.
export const desktopFixtureNetworkArgs = [
  "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
  "--no-proxy-server",
  "--disable-background-networking",
  "--disable-component-update",
  "--mute-audio",
];

// The shell wait document is empty. Install this before navigating to the SPA:
// keep native media schemes, but never contact a real backend or external host.
export async function restrictDesktopFixtureNetwork(application, baseUrl) {
  await application.evaluate(({ session }, origin) => {
    session.defaultSession.webRequest.onBeforeRequest((request, reply) => {
      const url = new URL(request.url);
      const network = ["http:", "https:", "ws:", "wss:", "ftp:"].includes(
        url.protocol,
      );
      reply({ cancel: network && url.origin !== origin });
    });
  }, new URL(baseUrl).origin);
}

// Shared by the cache and player journeys. Route-specific handlers (notably
// held Library reads and non-empty Clip queues) take precedence over these
// empty-account preparations. Unknown requests still fail each journey.
export async function backgroundFixtureResponse(method, url, readBody) {
  if (method === "POST" && url.pathname === "/api/performance/snapshots") {
    const body = await readBody();
    const now = new Date();
    const end = now.toLocaleDateString("sv-SE", { timeZone: body.timezone });
    const start = (days) =>
      new Date(Date.parse(`${end}T12:00:00Z`) - (days - 1) * 86400000)
        .toISOString()
        .slice(0, 10);
    return {
      snapshot_id: randomUUID(),
      as_of: now.toISOString(),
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
    };
  }
  if (method !== "GET") return;
  switch (url.pathname) {
    case "/api/client-capabilities":
      if (url.search) return;
      return fixtureClientCapabilities();
    case "/api/settings/ai-consent":
      return { choices: [] };
    case "/api/content/uploads/sessions":
    case "/api/settings/wordbooks":
      return { items: [] };
    case "/api/content/notes/sync":
      return { items: [], next_id: null };
    case "/api/learning/highlight-state":
      return {
        schema_version: 2,
        revision: "v2:desktop-empty",
        generated_at: "2026-09-12T00:00:00.000Z",
        wordbook: { words: [], phrases: [] },
        unfamiliar: { words: [], phrases: [] },
        mastered: { words: [], phrases: [] },
      };
    case "/api/podcast/favorites/ids":
      return { episode_ids: [] };
    case "/api/podcast/feeds":
    case "/api/podcast/favorites":
    case "/api/podcast/playlists":
    case "/api/podcast/recently-played":
      return [];
    case "/api/content/local-source-library":
      return { schema_version: "1.0", sources: [] };
    case "/api/content/audiobook/library":
      return {
        items: [],
        total: 0,
        limit: Number(url.searchParams.get("limit")),
        offset: 0,
      };
    case "/api/content-review/podcast/queue":
      return { items: [], due_count: 0, total_count: 0 };
    case "/api/review/stats":
      if (url.search) return;
      return { total_items: 0, due_items: 0, total_reviews: 0 };
    case "/api/podcast-review/local/prepare/new":
    case "/api/podcast-review/local/prepare/due":
      if (url.search) return;
      return {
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
      };
  }
}
