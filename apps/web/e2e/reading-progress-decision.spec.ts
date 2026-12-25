import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import type { ReadingProgressReplayRequest } from "@noquitlingo/api";
import {
  fulfillCommonAuthenticatedRoute,
  fulfillNavBootstrapRoute,
  fulfillReadingBookRoute,
  installAuthenticatedSession,
  installStrictApiMock,
  readJsonBody,
} from "./helpers/apiMock";
import { readPersistedClientCacheEntries } from "./helpers/clientCache";
import {
  fulfillActivityReceipt,
  learningProtocol,
  studyData,
  readingUnits,
  fulfillIdleInteractionRoute,
} from "./helpers/interactionLocalData";
import { retainedReadingHeaders } from "./helpers/retainedContent";

const bindingModule = `/@fs/${fileURLToPath(
  new URL(
    "../../../packages/shared/src/utils/readingProgressBinding.ts",
    import.meta.url,
  ),
).replaceAll("\\", "/")}`;

/** Assertion only: inspect the real bookmark through the existing storage port.
 * Legacy pending receipts below are the original public outbox fixture, not
 * private IndexedDB/Query/hook state. Never erase or seed a canonical bookmark. */
async function readCanonicalBookmark(
  page: Page,
  sourceId: string,
  revision: string,
) {
  return page.evaluate(
    async ({ sourceId, revision }) => {
      const path = "/src/utils/webReadingProgressStorage.ts";
      const storage = (
        await import(/* @vite-ignore */ path)
      ).getWebReadingProgressStorage();
      const keys: string[] = await storage.readReadingProgressKeys();
      const key = keys.find(
        (key) =>
          key.startsWith("noquitlingo:reading-bookmark:v1:") &&
          key.endsWith(`:${encodeURIComponent(sourceId)}:${revision}`),
      );
      return key ? JSON.parse(await storage.getItem(key)) : null;
    },
    { sourceId, revision },
  );
}

for (const scenario of [
  { screen: "reading", race: false },
  { screen: "reading", race: true },
  { screen: "sentence-study", race: false },
  { screen: "sentence-study", race: true },
] as const) {
  test(`${scenario.screen}: reconciles ${scenario.race ? "CAS race" : "ambiguous progress"} without replacing its canonical entry with a late live cursor`, async ({
    page,
  }) => {
    await installAuthenticatedSession(page);
    const sourceType = scenario.screen === "reading" ? "epub" : "plain_text";
    const id = `${sourceType}:decision-book:0`;
    const oldId = sourceType === "epub" ? "epub:decision-book@u2:3" : id;
    const originalIndex = sourceType === "epub" ? 52 : 2;
    const revision = "a".repeat(64);
    const identity = {
      requested_source_id: id,
      id,
      source_type: sourceType,
      core_revision: revision,
    };
    const sentences = [
      "First sentence remains readable during synchronization.",
      "Server progress starts at this second sentence.",
      "Device progress belongs to the third sentence.",
    ];
    const core = {
      ...identity,
      title: "Progress decision chapter",
      full_text: sentences.join(" "),
      sentence_count: 3,
      sentences: sentences.map((text, index) => ({ text, index })),
      blocks: [{ type: "paragraph", text: sentences.join(" "), sentences }],
      metadata: {
        filename: "decision-book.epub",
        content_language: "en",
        artifact_key: revision,
        document_revision: revision,
        content_profile: "prose",
        progress_unit: "sentence",
        capabilities: { supports_sentence_study: true },
      },
    };
    let phase: "cold" | "held" | "resolving" = "cold";
    let progressVersion = "b".repeat(64);
    let releaseResolve!: () => void, releaseLive!: () => void;
    const resolving = new Promise<void>((done) => {
      releaseResolve = done;
    });
    const finalLive = new Promise<void>((done) => {
      releaseLive = done;
    });
    let resolveCount = 0,
      postDecisionReads = 0,
      ordinaryWrites = 0;
    let conflictOnce = scenario.race;
    let replayCount = 0;
    const learning = learningProtocol([
      {
        domain: "study",
        target: id,
        // Empty Study history must not supply the expected Reading bookmark.
        data: studyData(id, 3),
        commands: ["study.record", "study.enroll"],
      },
    ]);
    const resolution = (
      requested: string,
      index: number,
      remote: number | null,
    ) => ({
      requested_source_id: requested,
      source_type: sourceType,
      source_id: id,
      anchor: { kind: "sentence", index },
      total: 3,
      document_revision: revision,
      content_version: revision,
      progress_version: progressVersion,
      progress: {
        source_type: sourceType,
        source_id: id,
        document_revision: revision,
        anchor: remote === null ? null : { kind: "sentence", index: remote },
        is_completed: false,
      },
    });
    await installStrictApiMock(
      page,
      "Reading progress decision",
      async (route, url) => {
        if (
          await fulfillReadingBookRoute(
            route,
            url,
            "decision-book.epub",
            "Decision book",
          )
        )
          return true;
        const method = route.request().method();
        if (await learning.handler(route, url)) return true;
        if (url.pathname === "/api/content/reading/core" && method === "GET") {
          expect(url.searchParams.get("source_id")).toBe(id);
          await route.fulfill({
            json: core,
            headers: retainedReadingHeaders(
              id,
              revision,
              url.searchParams.get("include_sentences") === "true",
            ),
          });
          return true;
        }
        if (url.pathname === "/api/content/reading/state" && method === "GET") {
          expect(url.searchParams.get("source_id")).toBe(id);
          await route.fulfill({
            json: {
              ...identity,
              study_highlights: [],
              unclear_sentences: [],
              metadata: { resume_anchor: { kind: "sentence", index: 0 } },
              reader_bootstrap: {
                schema_version: 1,
                navigation: { previous: null, next: null },
                lookup: { count: 0, capped: false },
                revisions: { core: revision, study: "content:1" },
              },
            },
            headers: { "cache-control": "no-store" },
          });
          return true;
        }
        if (
          url.pathname === "/api/content/progress/resolve" &&
          method === "GET"
        ) {
          const requested = url.searchParams.get("source_id");
          const index = Number(url.searchParams.get("anchor_index"));
          if (phase === "cold") {
            expect(requested).toBe(id);
            expect(index).toBe(0);
            await route.fulfill({ json: resolution(id, index, 1) });
          } else if (requested === oldId && index === originalIndex) {
            resolveCount++;
            if (phase === "held") await resolving;
            // The raw legacy ordinal is mapped, never replayed as a canonical one.
            await route.fulfill({
              json: resolution(
                oldId,
                2,
                scenario.race && resolveCount === 1 ? null : 1,
              ),
            });
          } else {
            expect(requested).toBe(id);
            expect(index).toBe(1);
            expect(resolveCount).toBe(2);
            postDecisionReads++;
            await finalLive;
            // A truly different later live cursor can update disk for the NEXT
            // entry, but must not replace this entry's frozen canonical bookmark.
            await route.fulfill({ json: resolution(id, index, 0) });
          }
          return true;
        }
        if (
          url.pathname === "/api/content/progress/replay" &&
          method === "POST"
        ) {
          const body = await readJsonBody<ReadingProgressReplayRequest>(route);
          replayCount++;
          expect(body.source_id).toBe(oldId);
          expect(body.anchor).toEqual({
            kind: "sentence",
            index: originalIndex,
          });
          expect(body.progress_version).toBe(progressVersion);
          expect(body.progress_version).toBe("b".repeat(64));
          expect(conflictOnce).toBe(true);
          conflictOnce = false;
          progressVersion = "c".repeat(64);
          await route.fulfill({
            status: 409,
            json: { detail: "progress_changed" },
          });
          return true;
        }
        if (url.pathname === "/api/content/progress" && method === "POST") {
          ordinaryWrites++;
          const body = await readJsonBody(route);
          await route.fulfill({
            json: { ...body, updated_at: null, is_completed: false },
          });
          return true;
        }
        if (
          url.pathname === "/api/sentence-study/detect-collocations" &&
          method === "POST"
        ) {
          await route.fulfill({ json: { collocations: [] } });
          return true;
        }
        if (
          url.pathname === "/api/sentence-study/detect-collocations-batch" &&
          method === "POST"
        ) {
          await route.fulfill({
            json: {
              results: Object.fromEntries(sentences.map((text) => [text, []])),
            },
          });
          return true;
        }
        if (url.pathname === "/api/content/activity" && method === "POST") {
          await fulfillActivityReceipt(route);
          return true;
        }
        if (
          url.pathname === "/api/sentence-study/prefetch-collocations" &&
          method === "POST"
        ) {
          await route.fulfill({ json: { status: "ok" } });
          return true;
        }
        if (url.pathname === "/api/vocabulary/logs" && method === "GET") {
          await route.fulfill({ json: [] });
          return true;
        }
        if (
          [
            "/api/content/catalog/epub",
            "/api/content/catalog/plain_text",
          ].includes(url.pathname) &&
          method === "GET"
        ) {
          await route.fulfill({ json: { items: [] } });
          return true;
        }
        if (
          url.pathname === `/api/content/units/${sourceType}` &&
          method === "GET"
        ) {
          await route.fulfill({
            json: readingUnits("decision-book", [
              { source_id: id, title: core.title, sentence_count: 3 },
            ]),
          });
          return true;
        }
        if (await fulfillCommonAuthenticatedRoute(route, url)) return true;
        if (await fulfillIdleInteractionRoute(route, url)) return true;
        return fulfillNavBootstrapRoute(route, url);
      },
    );
    const route = `/${scenario.screen}?source_id=${encodeURIComponent(id)}`;
    const controls = () =>
      scenario.screen === "reading"
        ? page.getByRole("button", { name: "Show WordWise hints" })
        : page.getByRole("button", { name: "Got it", exact: true });
    try {
      await page.goto(route);
      await expect(controls()).toBeVisible();
      // Painted content is not the optional content-storage receipt. Await the
      // exact retained representation as well as the canonical business bookmark.
      const coreKey = JSON.stringify([
        "reading-core",
        "reading-core-v1",
        id,
        { includeSentences: scenario.screen === "sentence-study" },
      ]);
      await expect
        .poll(
          async () =>
            (await readPersistedClientCacheEntries(page)).filter(
              (row) =>
                row.key === coreKey &&
                row.domain === "reading-core" &&
                row.retention?.kind === "revision" &&
                row.etag === `"reading-core-v1-${revision}"`,
            ).length,
        )
        .toBe(1);
      await expect
        .poll(() => readCanonicalBookmark(page, id, revision))
        .toMatchObject({
          identity: {
            sourceId: id,
            coreRevision: revision,
            documentRevision: revision,
            total: 3,
          },
          anchor: { kind: "sentence", index: 1 },
          pending: false,
        });
      // Leaving without navigation creates no new cursor. Seed only the old
      // public receipt using the actual admitted binding; keep the bookmark intact.
      // Preserve Vite's HMR stamp: importing the bare path after a reload
      // creates a second cache singleton with no authenticated admission.
      const [cacheModule] = await Promise.all([
        page.waitForRequest(
          (request) =>
            new URL(request.url()).pathname === "/src/lib/webClientCache.ts",
        ),
        page.goto("/"),
      ]);
      await expect(
        page.getByRole("button", { name: "Open account menu for e2e" }),
      ).toBeVisible();
      if (scenario.screen === "reading") expect(ordinaryWrites).toBe(0);
      const seeded = await page.evaluate(
        async ({
          oldId,
          originalIndex,
          sourceType,
          bindingModule,
          cachePath,
        }) => {
          const storagePath = "/src/utils/webReadingProgressStorage.ts";
          const { getWebReadingProgressStorage } = await import(
            /* @vite-ignore */ storagePath
          );
          const { getWebClientCache } = await import(
            /* @vite-ignore */ cachePath
          );
          const { createReadingProgressBinding } = await import(
            /* @vite-ignore */ bindingModule
          );
          const cache = getWebClientCache();
          const admission = cache.getAdmission();
          const scope = admission.scope;
          if (!scope)
            throw new Error("Expected the real admitted reader scope");
          const binding = createReadingProgressBinding(
            scope,
            () => cache.getAdmission() === admission,
          );
          const storage = getWebReadingProgressStorage();
          const key = binding.pendingKey(sourceType, oldId);
          const foreign = key
            .split(":")
            .map((value: string, index: number) =>
              index === 3 ? "other-account" : value,
            )
            .join(":");
          const raw = JSON.stringify({
            source_type: sourceType,
            source_id: oldId,
            anchor: { kind: "sentence", index: originalIndex },
            saved_at: new Date().toISOString(),
            write_id: "browser-fixture:1",
          });
          await storage.setItem(key, raw);
          await storage.setItem(foreign, raw);
          return { key, foreign, raw };
        },
        {
          oldId,
          originalIndex,
          sourceType,
          bindingModule,
          cachePath: cacheModule.url(),
        },
      );
      phase = "held";
      await page.goto(route);
      await expect.poll(() => resolveCount).toBe(1);
      expect(replayCount).toBe(0);
      // Retired: waiting for mutable reading/state before enabling a restored
      // reader. The actual canonical owner now opens its committed bookmark
      // within its bounded local-first window; a cache preview is not authority.
      await expect(controls()).toBeVisible();
      await expect(page.getByTestId("reading-cached-preview")).toHaveCount(0);
      await expect(
        page.getByRole("status", { name: "Opening reading chapter" }),
      ).toHaveCount(0);
      const committed = await readCanonicalBookmark(page, id, revision);
      expect(committed.anchor).toEqual({ kind: "sentence", index: 1 });
      if (scenario.screen === "sentence-study")
        await expect(page.getByText("2 / 3")).toBeVisible();
      const viewportBefore = await page
        .getByRole("main")
        .evaluate((element) => ({
          scrollTop: element.scrollTop,
          text: element.textContent,
        }));
      const writesAtEntry = ordinaryWrites;
      phase = "resolving";
      releaseResolve();
      await expect.poll(() => postDecisionReads).toBe(1);
      expect(resolveCount).toBe(2);
      await expect(controls()).toBeVisible();
      expect(ordinaryWrites).toBe(writesAtEntry);
      const retained = await page.evaluate(async ({ key, foreign }) => {
        const path = "/src/utils/webReadingProgressStorage.ts";
        const storage = (
          await import(/* @vite-ignore */ path)
        ).getWebReadingProgressStorage();
        return [await storage.getItem(key), await storage.getItem(foreign)];
      }, seeded);
      expect(retained).toEqual([null, seeded.raw]);
      releaseLive();
      await expect
        .poll(() => readCanonicalBookmark(page, id, revision))
        .toMatchObject({
          identity: committed.identity,
          anchor: { kind: "sentence", index: 0 },
          pending: false,
        });
      await expect(controls()).toBeVisible();
      expect(
        await page.getByRole("main").evaluate((element) => ({
          scrollTop: element.scrollTop,
          text: element.textContent,
        })),
      ).toEqual(viewportBefore);
      if (scenario.screen === "sentence-study")
        await expect(page.getByText("2 / 3")).toBeVisible();
      expect(replayCount).toBe(scenario.race ? 1 : 0);
      await expect(page.getByTestId("reading-progress-conflict")).toHaveCount(
        0,
      );
      await expect(
        page.getByRole("button", { name: "Keep server position" }),
      ).toHaveCount(0);
      expect(ordinaryWrites).toBe(writesAtEntry);
    } finally {
      releaseResolve();
      releaseLive();
    }
  });
}
