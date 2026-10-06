import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import {
  fulfillCommonAuthenticatedRoute,
  fulfillNavBootstrapRoute,
  installAuthenticatedSession,
  installStrictApiMock,
  readJsonBody,
} from "./helpers/apiMock";
import { readPersistedClientCacheEntries } from "./helpers/clientCache";

const bindingModule = `/@fs/${fileURLToPath(
  new URL(
    "../../../packages/shared/src/utils/readingProgressBinding.ts",
    import.meta.url,
  ),
).replaceAll("\\", "/")}`;

for (const scenario of [
  { screen: "reading", race: false },
  { screen: "reading", race: true },
  { screen: "sentence-study", race: false },
  { screen: "sentence-study", race: true },
] as const) {
  test(`${scenario.screen}: automatically reconciles ${scenario.race ? "CAS race" : "ambiguous progress"} and waits for a fresh live cursor`, async ({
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
        artifact_key: revision,
        content_profile: "prose",
        progress_unit: "sentence",
        capabilities: { supports_sentence_study: true },
      },
    };
    let phase = "cold",
      remoteIndex = 1,
      progressVersion = "b".repeat(64);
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
    const replays: Array<{
      source_id: string;
      anchor: { kind: string; index: number };
      progress_version: string;
    }> = [];
    await installStrictApiMock(
      page,
      "Reading progress decision",
      async (route, url) => {
        if (url.pathname === "/api/content/reading/core") {
          await route.fulfill({
            json: core,
            headers: { etag: '"decision-core"' },
          });
          return true;
        }
        if (url.pathname === "/api/content/reading/state") {
          const index = remoteIndex;
          if (phase === "decision-done") {
            postDecisionReads++;
            await finalLive;
          }
          await route.fulfill({
            json: {
              ...identity,
              study_highlights: [],
              unclear_sentences: [],
              metadata: { resume_anchor: { kind: "sentence", index } },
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
        if (url.pathname === "/api/content/progress/resolve") {
          resolveCount++;
          if (phase === "held") await resolving;
          if (resolveCount >= 2) phase = "decision-done";
          const requested = url.searchParams.get("source_id");
          expect(requested).toBe(oldId);
          expect(Number(url.searchParams.get("anchor_index"))).toBe(
            originalIndex,
          );
          await route.fulfill({
            json: {
              requested_source_id: requested,
              source_type: sourceType,
              source_id: id,
              anchor: { kind: "sentence", index: 2 },
              total: 3,
              content_version: revision,
              progress_version: progressVersion,
              progress: {
                source_type: sourceType,
                source_id: id,
                anchor:
                  scenario.race && resolveCount === 1
                    ? null
                    : { kind: "sentence", index: remoteIndex },
                is_completed: false,
              },
            },
          });
          return true;
        }
        if (url.pathname === "/api/content/progress/replay") {
          expect(route.request().method()).toBe("POST");
          const body = await readJsonBody<(typeof replays)[number]>(route);
          replays.push(body);
          expect(body.source_id).toBe(oldId);
          expect(body.anchor).toEqual({
            kind: "sentence",
            index: originalIndex,
          });
          expect(body.progress_version).toBe(progressVersion);
          if (conflictOnce) {
            conflictOnce = false;
            progressVersion = "c".repeat(64);
            await route.fulfill({
              status: 409,
              json: { detail: "progress_changed" },
            });
          } else {
            remoteIndex = 2;
            phase = "decision-done";
            await route.fulfill({
              json: {
                source_type: sourceType,
                source_id: id,
                anchor: { kind: "sentence", index: 2 },
                updated_at: null,
              },
            });
          }
          return true;
        }
        if (url.pathname === "/api/content/progress") {
          ordinaryWrites++;
          const body = await readJsonBody(route);
          await route.fulfill({
            json: { ...body, updated_at: null, is_completed: false },
          });
          return true;
        }
        if (
          url.pathname.startsWith("/api/sentence-study/") &&
          url.pathname.endsWith("/progress")
        ) {
          await route.fulfill({
            json: {
              source_id: id,
              studied_count: 1,
              clear_count: 1,
              unclear_count: 0,
              current_index: remoteIndex,
            },
          });
          return true;
        }
        if (url.pathname === "/api/sentence-study/detect-collocations") {
          await route.fulfill({ json: { collocations: [] } });
          return true;
        }
        if (url.pathname === "/api/sentence-study/detect-collocations-batch") {
          await route.fulfill({
            json: {
              results: Object.fromEntries(sentences.map((text) => [text, []])),
            },
          });
          return true;
        }
        if (
          url.pathname === "/api/content/activity" ||
          url.pathname === "/api/sentence-study/prefetch-collocations"
        ) {
          await route.fulfill({ json: { status: "ok" } });
          return true;
        }
        if (url.pathname === "/api/vocabulary/logs") {
          await route.fulfill({ json: [] });
          return true;
        }
        if (url.pathname.startsWith("/api/content/catalog/")) {
          await route.fulfill({ json: { items: [] } });
          return true;
        }
        if (url.pathname.startsWith("/api/content/units/")) {
          await route.fulfill({ json: { units: [], items: [] } });
          return true;
        }
        if (await fulfillCommonAuthenticatedRoute(route, url)) return true;
        return fulfillNavBootstrapRoute(route, url);
      },
    );
    const route = `/${scenario.screen}?source_id=${encodeURIComponent(id)}`;
    const controls = () =>
      scenario.screen === "reading"
        ? page.getByRole("button", { name: "Show WordWise hints" })
        : page.getByRole("button", { name: "Clear", exact: true });
    try {
      await page.goto(route);
      await expect(controls()).toBeVisible();
      // Painted content is not the optional IndexedDB commit acknowledgement.
      await expect
        .poll(
          async () =>
            (await readPersistedClientCacheEntries(page)).filter(
              (row) =>
                row.domain === "reading-core" && row.etag === '"decision-core"',
            ).length,
        )
        .toBe(1);
      // Restoring and leaving Reading without navigation deliberately creates no
      // new cursor. Seed the old receipt with the actual admitted scope/binding,
      // not by requiring a layout-driven write that the product now forbids.
      await page.goto("/");
      await expect(
        page.getByRole("button", { name: "Open account menu for e2e" }),
      ).toBeVisible();
      if (scenario.screen === "reading") expect(ordinaryWrites).toBe(0);
      const seeded = await page.evaluate(
        async ({ oldId, originalIndex, sourceType, bindingModule }) => {
          const storagePath = "/src/utils/webReadingProgressStorage.ts";
          const cachePath = "/src/lib/webClientCache.ts";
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
          const scope = cache.getScope();
          if (!scope)
            throw new Error("Expected the real admitted reader scope");
          const binding = createReadingProgressBinding(
            scope,
            () => cache.getScope() === scope,
          );
          const storage = getWebReadingProgressStorage();
          const prefix = binding.pendingPrefix;
          for (const key of await storage.readReadingProgressKeys())
            if (key.startsWith(prefix))
              await storage.removeReadingProgressIfEqual(
                key,
                await storage.getItem(key),
              );
          const key = binding.pendingKey(sourceType, oldId);
          const foreign = key
            .split(":")
            .map((value, index) => (index === 3 ? "other-account" : value))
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
        { oldId, originalIndex, sourceType, bindingModule },
      );
      phase = "held";
      await page.goto(route);
      await expect(
        page.getByRole("status", { name: "Opening reading chapter" }),
      ).toBeVisible();
      await expect(page.getByTestId("reading-cached-preview")).toHaveCount(0);
      await expect(page.getByText(sentences[0], { exact: true })).toHaveCount(
        0,
      );
      await expect.poll(() => resolveCount).toBe(1);
      await expect(controls()).toHaveCount(0);
      expect(replays).toHaveLength(0);
      const writesAtPreview = ordinaryWrites;
      phase = "resolving";
      releaseResolve();
      await expect.poll(() => postDecisionReads).toBeGreaterThan(0);
      await expect(controls()).toHaveCount(0);
      expect(ordinaryWrites).toBe(writesAtPreview);
      const retained = await page.evaluate(async ({ key, foreign }) => {
        const path = "/src/utils/webReadingProgressStorage.ts";
        const { getWebReadingProgressStorage } = await import(
          /* @vite-ignore */ path
        );
        const storage = getWebReadingProgressStorage();
        return [await storage.getItem(key), await storage.getItem(foreign)];
      }, seeded);
      expect(retained).toEqual([null, seeded.raw]);
      releaseLive();
      await expect(controls()).toBeVisible();
      expect(replays).toHaveLength(scenario.race ? 1 : 0);
      await expect(page.getByTestId("reading-progress-conflict")).toHaveCount(
        0,
      );
      await expect(
        page.getByRole("button", { name: "Keep server position" }),
      ).toHaveCount(0);
      if (scenario.screen === "sentence-study")
        await expect(page.getByText(`${remoteIndex + 1} / 3`)).toBeVisible();
      expect(ordinaryWrites).toBe(writesAtPreview);
    } finally {
      releaseResolve();
      releaseLive();
    }
  });
}
