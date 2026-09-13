import { expect, test } from "@playwright/test";
import { CLIENT_CACHE_LIMITS } from "../../../packages/shared/src/clientCache/policies";
import { createCacheKey } from "../../../packages/shared/src/clientCache/identity";
import {
  e2eAccessToken,
  fulfillCommonAuthenticatedRoute,
  fulfillNavBootstrapRoute,
  installAuthenticatedSession,
  installStrictApiMock,
  readJsonBody,
} from "./helpers/apiMock";

test("Sentence Study shows persisted sentences before live counters, retries safely and retires denied content", async ({
  page,
}) => {
  await page.clock.install();
  await installAuthenticatedSession(page);
  const id = "epub:cached-study@u3:0",
    revision = "a".repeat(64);
  const sentences = [
    "Saved study begins with careful observation.",
    "The correct sentence resumes after live state is checked.",
    "The final sentence must not reset after background validation.",
  ];
  const identity = {
    requested_source_id: id,
    id,
    source_type: "epub",
    core_revision: revision,
  };
  const core = {
    ...identity,
    title: "Persisted Sentence Study",
    full_text: sentences.join(" "),
    sentence_count: 3,
    sentences: sentences.map((text, index) => ({ text, index })),
    blocks: [{ type: "paragraph", text: sentences.join(" "), sentences }],
    metadata: {
      artifact_key: revision,
      filename: "cached-study.epub",
      content_profile: "prose",
      progress_unit: "sentence",
      capabilities: { supports_sentence_study: true },
    },
  };
  const state = {
    ...identity,
    study_highlights: [],
    unclear_sentences: [],
    metadata: { resume_anchor: { kind: "sentence", index: 1 } },
    reader_bootstrap: {
      schema_version: 1,
      navigation: { previous: null, next: null },
      lookup: { count: 0, capped: false },
      revisions: { core: revision, study: "content:1" },
    },
  };
  let phase = "cold";
  let release!: () => void,
    releaseCatalog!: () => void,
    releaseExpiry!: () => void,
    releaseExitWrite!: () => void;
  const exitWrite = new Promise<void>((done) => {
    releaseExitWrite = done;
  });
  const expiryBarrier = new Promise<void>((done) => {
    releaseExpiry = done;
  });
  const held = new Promise<void>((done) => {
    release = done;
  });
  const catalog = new Promise<void>((done) => {
    releaseCatalog = done;
  });
  const writes: Array<{ phase: string; index: unknown }> = [];
  const reads: Array<{ phase: string; lane: string }> = [];
  const records: Array<Record<string, unknown>> = [];
  const replays: Array<{ source_id: string; anchor: { index: number } }> = [];
  await installStrictApiMock(
    page,
    "Sentence Study cache",
    async (route, url) => {
      if (url.pathname === "/api/content/reading/core") {
        reads.push({ phase, lane: "core" });
        expect(url.searchParams.get("include_sentences")).toBe("true");
        if (phase === "expiring") await expiryBarrier;
        await route.fulfill({ json: core, headers: { etag: '"study-core"' } });
        return true;
      }
      if (url.pathname === "/api/content/reading/state") {
        reads.push({ phase, lane: "state" });
        if (phase === "expiring") await expiryBarrier;
        await route.fulfill({
          status: phase === "denied" ? 403 : 200,
          json: phase === "denied" ? {} : state,
          headers: { "cache-control": "no-store" },
        });
        return true;
      }
      if (
        url.pathname.endsWith("/progress") &&
        url.pathname.startsWith("/api/sentence-study/")
      ) {
        reads.push({ phase, lane: "learning" });
        expect(decodeURIComponent(url.pathname)).toBe(
          `/api/sentence-study/${id}/progress`,
        );
        if (phase === "held") await held;
        await route.fulfill({
          status: phase === "failed" ? 503 : 200,
          json: {
            source_id: id,
            studied_count: 1,
            clear_count: 1,
            unclear_count: 0,
            current_index: 1,
          },
        });
        return true;
      }
      if (url.pathname === "/api/content/catalog/epub") {
        await catalog;
        await route.fulfill({ json: { items: [] } });
        return true;
      }
      if (url.pathname === "/api/content/units/epub") {
        await route.fulfill({ json: { items: [] } });
        return true;
      }
      if (url.pathname === "/api/content/progress/resolve") {
        expect(url.searchParams.get("source_id")).toBe(id);
        await route.fulfill({
          json: {
            requested_source_id: id,
            source_type: "epub",
            source_id: id,
            anchor: {
              kind: "sentence",
              index: Number(url.searchParams.get("anchor_index")),
            },
            total: sentences.length,
            content_version: revision,
            progress_version: "b".repeat(64),
            progress: {
              source_type: "epub",
              source_id: id,
              anchor: state.metadata.resume_anchor,
              is_completed: false,
            },
          },
        });
        return true;
      }
      if (url.pathname === "/api/content/progress/replay") {
        const body = await readJsonBody<{
          source_id: string;
          anchor: { index: number };
        }>(route);
        expect(body.source_id).toBe(id);
        replays.push(body);
        state.metadata.resume_anchor.index = body.anchor.index;
        await route.fulfill({
          json: {
            source_type: "epub",
            source_id: id,
            anchor: body.anchor,
            updated_at: null,
          },
        });
        return true;
      }
      if (url.pathname === "/api/content/progress") {
        expect(route.request().method()).toBe("PUT");
        const body = await readJsonBody<{
          source_id: string;
          anchor: { index: number };
        }>(route);
        writes.push({ phase, index: body.anchor.index });
        if (phase === "exit-held") await exitWrite;
        state.metadata.resume_anchor.index = body.anchor.index;
        await route.fulfill({
          json: { ...body, updated_at: null, is_completed: false },
        });
        return true;
      }
      if (url.pathname === "/api/sentence-study/record") {
        records.push(await readJsonBody(route));
        await route.fulfill({ json: { success: true } });
        return true;
      }
      if (url.pathname === "/api/sentence-study/detect-collocations") {
        await route.fulfill({ json: { collocations: [] } });
        return true;
      }
      if (
        url.pathname === "/api/sentence-study/prefetch-collocations" ||
        url.pathname === "/api/content/activity"
      ) {
        await route.fulfill({ json: { status: "ok" } });
        return true;
      }
      if (url.pathname === "/api/auth/refresh") {
        await route.fulfill({
          json: {
            access_token: e2eAccessToken,
            refresh_token: "e2e-refresh",
            token_type: "bearer",
            expires_in: 3600,
          },
        });
        return true;
      }
      if (await fulfillCommonAuthenticatedRoute(route, url)) return true;
      return fulfillNavBootstrapRoute(route, url);
    },
  );
  try {
    await page.goto(`/sentence-study?source_id=${encodeURIComponent(id)}`);
    // The catalog is still held; direct-entry study is already ready.
    await expect(page.getByText("2 / 3")).toBeVisible();
    await expect(page.getByText(sentences[1], { exact: true })).toBeVisible();
    await page.clock.runFor(1_200);
    expect(writes.some((write) => write.index === 0)).toBe(false);
    phase = "held";
    await page.reload({ waitUntil: "domcontentloaded" });
    const opening = page.getByRole("status", {
      name: "Opening reading chapter",
    });
    const preview = page.getByTestId("reading-cached-preview");
    await expect(opening).toBeVisible();
    await expect(preview).toHaveCount(0);
    await expect(page.getByText(sentences[0], { exact: true })).toHaveCount(0);
    await expect
      .poll(() => reads.filter((read) => read.phase === "held"))
      .toEqual([
        { phase: "held", lane: "state" },
        { phase: "held", lane: "state" },
        { phase: "held", lane: "learning" },
      ]);
    // Reload staged the exiting cursor; ACK requires a fresh live read after
    // the speculative one, before learning controls can become interactive.
    expect(replays).toHaveLength(1);
    const writesAtPreview = writes.length;
    await page.clock.runFor(1_200);
    expect(writes).toHaveLength(writesAtPreview);
    await expect(
      page.getByRole("button", { name: "Clear", exact: true }),
    ).toHaveCount(0);
    phase = "failed";
    release();
    await expect(
      page.getByRole("button", { name: "Try again", exact: true }),
    ).toBeVisible();
    expect(writes).toHaveLength(writesAtPreview);
    phase = "ready";
    await page.getByRole("button", { name: "Try again", exact: true }).click();
    await expect(page.getByText("2 / 3")).toBeVisible();
    await page.getByRole("button", { name: "Clear", exact: true }).click();
    await expect(page.getByText("3 / 3")).toBeVisible();
    await expect
      .poll(
        () =>
          reads.filter(
            (read) => read.phase === "ready" && read.lane === "learning",
          ).length,
      )
      .toBeGreaterThan(1);
    await expect(page.getByText("3 / 3")).toBeVisible();
    expect(records[0].sentence_index).toBe(1);
    await page.clock.runFor(1_200);
    expect(writes.some((write) => write.index === 0)).toBe(false);
    phase = "failed";
    await page.evaluate(() =>
      document.dispatchEvent(new Event("visibilitychange")),
    );
    await expect(
      page.getByText(
        "We couldn't update your study details. You can keep studying. Try again.",
      ),
    ).toHaveCount(0);
    await expect
      .poll(() => reads.some((read) => read.phase === "failed"))
      .toBe(true);
    await expect(page.getByText("3 / 3")).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Clear", exact: true }),
    ).toBeEnabled();
    phase = "ready";
    const refreshedLearning = page.waitForResponse(
      (response) =>
        response.url().includes("/api/sentence-study/") &&
        response.url().endsWith("/progress") &&
        response.status() === 200,
    );
    await page.clock.fastForward(31_000);
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await refreshedLearning;
    await expect(
      page.getByText(
        "We couldn't update your study details. You can keep studying. Try again.",
      ),
    ).toHaveCount(0);
    await expect(page.getByText("3 / 3")).toBeVisible();
    phase = "expiring";
    // Age only this disposable content row; auth's independent 24-hour lease
    // must not be changed by a test of the seven-day disk restoration window.
    const key = createCacheKey({
      domain: "reading-core",
      representation: "reading-core-v1",
      id,
      parameters: { includeSentences: true, locale: "en-US" },
    });
    const committed = await page.evaluate(
      async ({ key, limits }) => {
        const storagePath = "/src/lib/indexedDbClientCache.ts";
        const { createIndexedDbClientCache } = await import(
          /* @vite-ignore */ storagePath
        );
        const storage = await createIndexedDbClientCache();
        try {
          // Read the persisted scope for this exact resource. Do not import a
          // second HMR instance of the application's runtime singleton.
          const db = await new Promise<IDBDatabase>((resolve, reject) => {
            const opening = indexedDB.open("lumoralingo-client-read-cache");
            opening.onsuccess = () => resolve(opening.result);
            opening.onerror = () => reject(opening.error);
          });
          let keys: IDBValidKey[];
          try {
            keys = await new Promise<IDBValidKey[]>((resolve, reject) => {
              const request = db
                .transaction("entries", "readonly")
                .objectStore("entries")
                .getAllKeys();
              request.onsuccess = () => resolve(request.result);
              request.onerror = () => reject(request.error);
            });
          } finally {
            db.close();
          }
          const matches = keys.filter(
            (value) => Array.isArray(value) && value[1] === key,
          );
          if (matches.length !== 1)
            throw new Error("Expected exactly one test account's study core");
          const scope = (matches[0] as string[])[0];
          const snapshot = await storage.read(scope, key, Date.now());
          if (!snapshot.entry) throw new Error("Expected persisted study core");
          const validatedAt =
            Date.now() - limits.domains["reading-core"].displayMs + 10_000;
          return await storage.commit(
            {
              ...snapshot.entry,
              validatedAt,
              retainUntil:
                validatedAt + limits.domains["reading-core"].retainMs,
            },
            snapshot.generation,
            limits,
            Date.now(),
          );
        } finally {
          storage.close();
        }
      },
      { key, limits: CLIENT_CACHE_LIMITS },
    );
    expect(committed).toEqual({ status: "stored", evicted: 0 });
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(opening).toBeVisible();
    await expect(preview).toHaveCount(0);
    await expect
      .poll(() =>
        reads
          .filter((read) => read.phase === "expiring")
          .map((read) => read.lane)
          .sort(),
      )
      .toEqual(["core", "state"]);
    await page.clock.fastForward(11_000);
    await expect(opening).toBeVisible();
    await expect(preview).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Clear", exact: true }),
    ).toHaveCount(0);
    await expect(page.getByText(sentences[0], { exact: true })).toHaveCount(0);
    phase = "ready";
    releaseExpiry();
    await expect(page.getByText("3 / 3")).toBeVisible();
    phase = "exit-held";
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await expect(page.getByText("2 / 3")).toBeVisible();
    await page.clock.runFor(1_200);
    await expect
      .poll(() => writes.filter((write) => write.phase === "exit-held"))
      .toEqual([{ phase: "exit-held", index: 1 }]);
    await page.getByRole("button", { name: "Exit", exact: true }).click();
    // Exit must not wait for the held HTTP write, and its final outbox receipt
    // must survive that older response after the study owner has retired.
    await expect(
      page.getByRole("button", { name: "Clear", exact: true }),
    ).toHaveCount(0);
    const pendingAtExit = await page.evaluate(async () => {
      const path = "/src/utils/webReadingProgressStorage.ts";
      const { getWebReadingProgressStorage } = await import(
        /* @vite-ignore */ path
      );
      const storage = getWebReadingProgressStorage();
      // A synchronous write-ahead entry may coexist with the older committed
      // slot until its short lock runs. Assert the business view, not row count.
      return (await storage.readReadingProgressKeys())
        .filter((key: string) =>
          key.startsWith("lumoralingo:content-progress-pending:v1:"),
        )
        .map((key: string) => JSON.parse(storage.getItem(key)!));
    });
    expect(pendingAtExit).toHaveLength(1);
    expect(pendingAtExit[0].anchor).toEqual({ kind: "sentence", index: 1 });
    phase = "ready";
    releaseExitWrite();
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page.getByText("2 / 3")).toBeVisible();
    phase = "denied";
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect
      .poll(() => reads.filter((read) => read.phase === "denied"))
      .toEqual([{ phase: "denied", lane: "state" }]);
    await expect(preview).toHaveCount(0);
    await expect(page.getByText(sentences[0], { exact: true })).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Clear", exact: true }),
    ).toHaveCount(0);
    await page.clock.fastForward(120_000);
    expect(reads.filter((read) => read.phase === "denied")).toHaveLength(1);
  } finally {
    release();
    releaseCatalog();
    releaseExpiry();
    releaseExitWrite();
  }
});
