import {
  expect,
  test,
  type APIRequestContext,
  type BrowserContext,
  type Page,
} from "@playwright/test";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

// Opt-in live-process coverage. No API response is fulfilled by this test.
// The static harness hosts the production shared owner used by Native Reading;
// it does NOT pretend that Web's unfinished local-first reader is integrated.
test.skip(
  process.env.LUMORALINGO_READING_LIVE_BACKEND !== "1",
  "Requires the local running FastAPI backend and an indexed EPUB.",
);
test.use({ trace: "off", video: "off" }); // Never record login payloads or bearer headers.
test.setTimeout(90_000);
const harnessHtml = `<!doctype html><title>Reading live backend contract</title>
<script type="module">
import RefreshRuntime from '/@react-refresh';
RefreshRuntime.injectIntoGlobalHook(window);
window.$RefreshReg$ = () => {};
window.$RefreshSig$ = () => type => type;
window.__vite_plugin_react_preamble_installed__ = true;
</script>`;
const modulePath = (path: string) =>
  `/@fs/${fileURLToPath(new URL(path, import.meta.url)).replaceAll("\\", "/")}`;
const modules = {
  controller: modulePath(
    "../../../packages/shared/src/utils/readingBookmarkController.ts",
  ),
  store: modulePath(
    "../../../packages/shared/src/utils/readingBookmarkStore.ts",
  ),
  binding: modulePath(
    "../../../packages/shared/src/utils/readingProgressBinding.ts",
  ),
  identity: modulePath("../../../packages/shared/src/clientCache/identity.ts"),
  core: modulePath(
    "../../../packages/shared/src/clientCache/resources/readingCore.ts",
  ),
};
type Source = {
  id: string;
  type: "epub" | "plain_text";
  total: number;
  revision: string;
  title: string;
};
let headers: Record<string, string>,
  tokens: { access_token: string; refresh_token: string; expires_in: number };
let userId: string;
let webEpub: Source;
let materials: Record<Source["type"], Source>;
async function json(api: APIRequestContext, path: string, data?: unknown) {
  const response =
    data === undefined
      ? await api.get(path, { headers })
      : await api.post(path, { headers, data });
  expect(
    response.status(),
    `${data === undefined ? "GET" : "POST"} ${path.split("?")[0]}`,
  ).toBeLessThan(300);
  return response.json();
}
const resolvePath = (source: Source, index: number) =>
  `/api/content/progress/resolve?source_type=${source.type}&source_id=${encodeURIComponent(source.id)}&anchor_kind=sentence&anchor_index=${index}`;
async function serverMove(
  api: APIRequestContext,
  source: Source,
  index: number,
) {
  const basis = await json(api, resolvePath(source, index));
  return json(api, "/api/content/progress/replay", {
    source_type: source.type,
    source_id: source.id,
    anchor: { kind: "sentence", index },
    document_revision: source.revision,
    content_version: basis.content_version,
    progress_version: basis.progress_version,
  });
}
test.beforeAll(async ({ request }) => {
  const backend = new URL(
    process.env.VITE_API_TARGET || "http://127.0.0.1:8000",
  );
  expect(
    ["localhost", "127.0.0.1"],
    "Live Reading fixtures are local-development only",
  ).toContain(backend.hostname);
  let credentials: { email: string; password: string; username: string };
  if (process.env.LUMORALINGO_READING_LIVE_SESSION) {
    credentials = JSON.parse(
      readFileSync(process.env.LUMORALINGO_READING_LIVE_SESSION, "utf8"),
    ).credentials;
  } else {
    credentials = {
      email: `reading-live-${randomUUID()}@example.com`,
      password: randomUUID() + "!aA9",
      username: `reading-e2e-${Date.now().toString(36)}`,
    };
    const registered = await request.post("/api/auth/register", {
      data: credentials,
    });
    expect(registered.status()).toBe(201);
  }
  expect(
    credentials.email,
    "Never run learning mutations using a personal account",
  ).toMatch(/^reading-live-[a-f0-9-]+@example\.com$/);
  const login = await request.post("/api/auth/login", { data: credentials });
  expect(login.status()).toBe(200);
  tokens = await login.json();
  headers = { Authorization: `Bearer ${tokens.access_token}` };
  userId = String((await json(request, "/api/auth/me")).id);
  expect((await json(request, "/api/verify/health")).db_connected).toBe(true);
  const imported = await json(request, "/api/content/plain-text/import", {
    title: `Reading live E2E ${Date.now()}`,
    text: Array.from(
      { length: 90 },
      (_, index) =>
        `Section ${index + 1} of the ${userId.slice(0, 8)} reading test gives careful learners a peaceful place to practise useful English sentences and preserve their position.`,
    ).join("\n\n"),
  });
  const catalog = await json(request, "/api/content/catalog/epub");
  const book =
    catalog.items.find(
      (item: { title: string }) => item.title === "mobile-e2e-reading",
    ) ??
    catalog.items.find(
      (item: { title: string }) => item.title === "The Magicians",
    );
  expect(book, "A real indexed EPUB fixture must be available").toBeTruthy();
  const units = await json(
    request,
    `/api/content/units/epub/${encodeURIComponent(book.id)}`,
  );
  const epub = units.units.find(
    (unit: { progress_unit: string; sentence_count: number }) =>
      unit.progress_unit === "sentence" && unit.sentence_count >= 5,
  );
  expect(epub).toBeTruthy();
  const longBook = catalog.items.find(
    (item: { title: string }) => item.title === "The Magicians",
  );
  expect(
    longBook,
    "The online UI check needs a scrollable indexed EPUB",
  ).toBeTruthy();
  const longUnits = await json(
    request,
    `/api/content/units/epub/${encodeURIComponent(longBook.id)}`,
  );
  const longUnit = longUnits.units.find(
    (unit: { sentence_count: number }) => unit.sentence_count > 60,
  );
  expect(longUnit).toBeTruthy();
  const longCore = await json(
    request,
    `/api/content/reading/core?source_id=${encodeURIComponent(longUnit.source_id)}&include_sentences=false`,
  );
  webEpub = {
    id: longUnit.source_id,
    type: "epub",
    total: longCore.sentence_count,
    revision: longCore.metadata.artifact_key,
    title: longCore.title,
  };
  materials = {} as typeof materials;
  for (const [type, id] of [
    ["epub", epub.source_id],
    ["plain_text", imported.unit.source_id],
  ] as const) {
    const core = await json(
      request,
      `/api/content/reading/core?source_id=${encodeURIComponent(id)}&include_sentences=false`,
    );
    materials[type] = {
      id,
      type,
      total: core.sentence_count,
      revision:
        type === "epub"
          ? core.metadata.artifact_key
          : core.metadata.document_revision,
      title: core.title,
    };
    expect(materials[type].revision).toMatch(/^[a-f0-9]{64}$/);
  }
});

type Harness = {
  controller: import("../../../packages/shared/src/utils/readingBookmarkController").ReadingBookmarkController;
  owner: import("../../../packages/shared/src/utils/readingBookmarkStore").ReadingBookmarkOwner;
  store: typeof import("../../../packages/shared/src/utils/readingBookmarkStore");
  cache: import("../../../packages/shared/src/clientCache/clientReadCache").ClientReadCache;
};
type HarnessWindow = Window & { readingLive: Harness };
async function installHarness(page: Page) {
  // This serves only an otherwise empty browser document, never an /api route.
  await page.route("**/reading-live-harness", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: harnessHtml,
    }),
  );
  await page.goto("/reading-live-harness");
}
async function openOwner(page: Page, source: Source) {
  await page.evaluate(
    async ({ modules, source, token, userId }) => {
      const [
        { createReadingBookmarkController, readingBookmarkIdentity },
        store,
        { createReadingProgressBinding },
        { createCacheScope },
        { readingCoreResource },
      ] = await Promise.all([
        import(/* @vite-ignore */ modules.controller),
        import(/* @vite-ignore */ modules.store),
        import(/* @vite-ignore */ modules.binding),
        import(/* @vite-ignore */ modules.identity),
        import(/* @vite-ignore */ modules.core),
      ]);
      const storagePath = "/src/utils/webReadingProgressStorage.ts",
        cachePath = "/src/lib/webClientCache.ts";
      const { getWebReadingProgressStorage } = await import(
        /* @vite-ignore */ storagePath
      );
      const { getWebClientCache } = await import(/* @vite-ignore */ cachePath);
      const cache = getWebClientCache();
      const scope = createCacheScope(location.origin, userId);
      cache.setScope(scope);
      const request = (path: string, init?: RequestInit) =>
        fetch(path, {
          ...init,
          headers: {
            ...init?.headers,
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
          cache: "no-store",
        });
      const readJson = async (path: string, init?: RequestInit) => {
        const response = await request(path, init);
        if (!response.ok) throw { status: response.status };
        return response.json();
      };
      const loaded = await cache.read(
        readingCoreResource(request, {
          sourceId: source.id,
          locale: "en-US",
          includeSentences: false,
        }),
      );
      const owner = {
        storage: getWebReadingProgressStorage(),
        binding: createReadingProgressBinding(
          scope,
          () => cache.getScope() === scope,
        ),
        identity: readingBookmarkIdentity(loaded.data),
        signal: new AbortController().signal,
      };
      const controller = createReadingBookmarkController({
        ...owner,
        transport: {
          resolve: (
            value: {
              source_type: string;
              source_id: string;
              anchor: { kind: string; index: number };
            },
            signal: AbortSignal,
          ) =>
            readJson(
              `/api/content/progress/resolve?${new URLSearchParams({ source_type: value.source_type, source_id: value.source_id, anchor_kind: value.anchor.kind, anchor_index: String(value.anchor.index) })}`,
              { signal },
            ),
          send: (value: unknown, signal: AbortSignal) =>
            readJson("/api/content/progress/replay", {
              method: "POST",
              body: JSON.stringify(value),
              signal,
            }),
        },
      });
      (window as HarnessWindow).readingLive = {
        controller,
        owner,
        store,
        cache,
      };
      await controller.open();
    },
    { modules, source, token: tokens.access_token, userId },
  );
}
async function save(page: Page, index: number, sync = true) {
  await page.evaluate(
    async ({ index, sync }) => {
      const h = (window as HarnessWindow).readingLive;
      await h.controller.save({
        source_type: h.owner.identity.sourceType,
        source_id: h.owner.identity.sourceId,
        anchor: { kind: "sentence", index },
      });
      if (sync) await h.controller.sync();
    },
    { index, sync },
  );
}
async function snapshot(page: Page) {
  return page.evaluate(async () => {
    const h = (window as HarnessWindow).readingLive,
      state = h.controller.getSnapshot();
    const row = await h.store.readReadingBookmark(h.owner);
    return {
      index: row?.value.anchor.index,
      pending: row?.value.pending,
      completed: row?.value.completed,
      initialIndex: state.initialAnchor?.index,
      localFailure: state.localFailure,
      restriction: state.restriction?.code ?? null,
      conflict: Boolean(row?.value.conflict),
      entryConflict: state.entryConflict
        ? {
            candidates: state.entryConflict.candidates.map(
              (value) => value.index,
            ),
            remoteIndex: state.entryConflict.remoteIndex,
          }
        : null,
    };
  });
}
async function reopen(page: Page, source: Source) {
  await page.evaluate(() =>
    (window as HarnessWindow).readingLive.controller.dispose(),
  );
  await page.reload();
  await openOwner(page, source);
}
const disconnect = async (context: BrowserContext) => {
  const block = (route: import("@playwright/test").Route) =>
    route.abort("internetdisconnected");
  const apiPath = (url: URL) => url.pathname.startsWith("/api/");
  await context.route(apiPath, block);
  return () => context.unroute(apiPath, block);
};

for (const type of ["epub", "plain_text"] as const) {
  test(`${type}: real persisted resume, lost ACK, backend disconnect/restart, and reconnect`, async ({
    page,
    context,
    request,
  }) => {
    const source = materials[type];
    await serverMove(request, source, 0);
    await installHarness(page);
    await openOwner(page, source);
    expect((await snapshot(page)).initialIndex).toBe(0);
    const writes: number[] = [];
    const receipts: unknown[] = [];
    page.on("request", (outgoing) => {
      if (
        outgoing.method() === "POST" &&
        new URL(outgoing.url()).pathname === "/api/content/progress/replay"
      ) {
        receipts.push(outgoing.postDataJSON());
        writes.push(outgoing.postDataJSON().anchor.index);
      }
    });
    const loseAck = async (route: import("@playwright/test").Route) => {
      const response = await route.fetch(); // Server really commits the write.
      expect(response.status()).toBe(200);
      await route.abort("connectionreset");
    };
    await page.route("**/api/content/progress/replay", loseAck, { times: 1 });
    await save(page, 1);
    expect(
      (await json(request, resolvePath(source, 1))).progress.anchor.index,
    ).toBe(1);
    expect(await snapshot(page)).toMatchObject({
      index: 1,
      pending: true,
      localFailure: false,
      entryConflict: null,
    });
    const reconnect = await disconnect(context);
    await save(page, 2, false);
    await reopen(page, source);
    expect(await snapshot(page)).toMatchObject({
      index: 2,
      initialIndex: 2,
      pending: true,
      localFailure: false,
    });
    await reconnect();
    await page.evaluate(() =>
      (window as HarnessWindow).readingLive.controller.sync(),
    );
    await expect.poll(async () => (await snapshot(page)).pending).toBe(false);
    expect(
      writes.filter(
        (value, index) => index === 0 || value !== writes[index - 1],
      ),
    ).toEqual([1, 2]);
    expect(writes.filter((value) => value === 1).length).toBeGreaterThanOrEqual(
      2,
    );
    expect(receipts[1]).toEqual(receipts[0]);
    expect(
      (
        await json(
          request,
          `/api/content/reading/state?source_id=${encodeURIComponent(source.id)}`,
        )
      ).metadata.resume_anchor.index,
    ).toBe(2);
    const offlineAgain = await disconnect(context);
    await reopen(page, source);
    expect(await snapshot(page)).toMatchObject({
      initialIndex: 2,
      index: 2,
      pending: false,
      localFailure: false,
    });
    await offlineAgain();
  });

  test(`${type}: simultaneous real conditional writes accept exactly one position`, async ({
    request,
  }) => {
    const source = materials[type];
    await serverMove(request, source, 0);
    const bases = await Promise.all(
      [1, 2].map((index) => json(request, resolvePath(source, index))),
    );
    expect(bases[0].progress_version).toBe(bases[1].progress_version);
    expect(bases[0].content_version).not.toBe(bases[1].content_version);
    const responses = await Promise.all(
      bases.map((basis, index) =>
        request.post("/api/content/progress/replay", {
          headers,
          data: {
            source_type: type,
            source_id: source.id,
            anchor: { kind: "sentence", index: index + 1 },
            document_revision: source.revision,
            content_version: basis.content_version,
            progress_version: basis.progress_version,
          },
        }),
      ),
    );
    expect(responses.map((response) => response.status()).sort()).toEqual([
      200, 409,
    ]);
    const winner =
      responses.findIndex((response) => response.status() === 200) + 1;
    expect(
      (await json(request, resolvePath(source, 0))).progress.anchor.index,
    ).toBe(winner);
  });

  for (const choice of ["remote", "local"] as const) {
    test(`${type}: two real clients preserve competing positions and explicitly keep ${choice}`, async ({
      page,
      browser,
      request,
    }) => {
      const source = materials[type];
      await serverMove(request, source, 0);
      const peerContext = await browser.newContext();
      const peer = await peerContext.newPage();
      try {
        // Relative module/HTTP URLs need the same real Vite origin in both contexts.
        await peer.route("**/reading-live-harness", (route) =>
          route.fulfill({
            contentType: "text/html",
            body: harnessHtml,
          }),
        );
        await installHarness(page);
        await peer.goto(new URL("/reading-live-harness", page.url()).href);
        await openOwner(page, source);
        await openOwner(peer, source);
        await save(page, 1);
        await save(peer, 2);
        expect(await snapshot(peer)).toMatchObject({
          index: 2,
          pending: true,
          conflict: true,
          entryConflict: null,
          initialIndex: 0,
        });
        expect(
          (await json(request, resolvePath(source, 0))).progress.anchor.index,
        ).toBe(1);
        await reopen(peer, source);
        expect((await snapshot(peer)).entryConflict).toEqual({
          candidates: [2],
          remoteIndex: 1,
        });
        await peer.evaluate(async (choice) => {
          const h = (window as HarnessWindow).readingLive;
          await h.controller
            .getSnapshot()
            .entryConflict!.choose(
              choice === "local" ? 0 : "remote",
              new AbortController().signal,
            );
        }, choice);
        await reopen(peer, source);
        await peer.evaluate(() =>
          (window as HarnessWindow).readingLive.controller.sync(),
        );
        const expected = choice === "local" ? 2 : 1;
        expect(await snapshot(peer)).toMatchObject({
          initialIndex: expected,
          pending: false,
          entryConflict: null,
        });
        expect(
          (await json(request, resolvePath(source, 0))).progress.anchor.index,
        ).toBe(expected);
      } finally {
        await peerContext.close();
      }
    });
  }

  test(`${type}: real completion, backward resume, statistics-only activity and revision rejection`, async ({
    page,
    request,
  }) => {
    const source = materials[type];
    await serverMove(request, source, 0);
    await installHarness(page);
    await openOwner(page, source);
    await save(page, source.total - 1);
    expect((await snapshot(page)).completed).toBe(true);
    await save(page, 1);
    const before = await json(request, resolvePath(source, 1));
    expect(before.progress.anchor.index).toBe(1);
    expect(before.progress.is_completed).toBe(true);
    await json(request, "/api/content/activity", {
      source_type: type,
      source_id: source.id,
      mode: "reading",
      local_date: new Date().toISOString().slice(0, 10),
      active_seconds_delta: 30,
      anchor: { kind: "sentence", index: 3 },
      update_resume: false,
      document_revision: source.revision,
    });
    const after = await json(request, resolvePath(source, 1));
    expect(after.progress_version).toBe(before.progress_version);
    expect(after.progress.anchor.index).toBe(1);
    const rejected = await request.post("/api/content/progress/replay", {
      headers,
      data: {
        source_type: type,
        source_id: source.id,
        anchor: { kind: "sentence", index: 3 },
        document_revision: "f".repeat(64),
        content_version: after.content_version,
        progress_version: after.progress_version,
      },
    });
    expect(rejected.status()).toBe(409);
    expect((await json(request, resolvePath(source, 1))).progress_version).toBe(
      after.progress_version,
    );
    await page.evaluate(() =>
      (window as HarnessWindow).readingLive.cache.invalidate(["reading-core"]),
    );
    expect(await snapshot(page)).toMatchObject({
      index: 1,
      completed: true,
      pending: false,
    });
  });
}

for (const type of ["epub", "plain_text"] as const) {
  test(`actual Web ${type} reader restores and reloads a real backend position (online UI)`, async ({
    page,
    request,
  }) => {
    const source = type === "epub" ? webEpub : materials.plain_text;
    await serverMove(request, source, 40);
    await page.addInitScript((auth) => {
      localStorage.setItem("access_token", auth.access_token);
      localStorage.setItem("refresh_token", auth.refresh_token);
      localStorage.setItem(
        "token_expiry",
        String(Date.now() + (auth.expires_in || 900) * 1000),
      );
    }, tokens);
    await page.goto(`/reading?source_id=${encodeURIComponent(source.id)}`);
    const anchor = page.locator('[data-sentence-idx="40"]').first();
    await expect(anchor).toBeInViewport({ timeout: 45_000 });
    await page.reload();
    await expect(anchor).toBeInViewport({ timeout: 30_000 });
    expect(
      (
        await json(
          request,
          `/api/content/reading/state?source_id=${encodeURIComponent(source.id)}`,
        )
      ).metadata.resume_anchor.index,
    ).toBe(40);
  });
}
