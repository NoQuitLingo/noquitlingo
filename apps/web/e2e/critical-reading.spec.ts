import { expect, test, type Page, type Route } from "@playwright/test";
import {
  e2eAccessToken,
  fulfillCommonAuthenticatedRoute,
  fulfillDictionaryRoute,
  fulfillJson,
  fulfillReadingResponse,
  installAuthenticatedSession,
  installStrictApiMock,
  readJsonBody,
  type ApiRouteHandler,
} from "./helpers/apiMock";

const readingSourceId = "epub:critical-book:0";
const readingSentence =
  "The precise learner checked every clue before answering.";
const sentenceStudyItemId = "critical-study-book";
const sentenceStudySourceId = `epub:${sentenceStudyItemId}:0`;
const sentenceStudySentences = [
  "Context clues guide careful readers through unfamiliar phrasing.",
  "A final sentence confirms the learner can move forward.",
];

function buildLocalSourceLibrary() {
  return {
    schema_version: "1",
    sources: [
      {
        source_db_id: 1,
        source_id: "builtin:reading:local",
        source_type: "reading",
        title: "Books",
        summary: "Local reading books",
        items: [
          {
            item_db_id: 11,
            item_id: "critical-book",
            title: "Critical Reading Book",
            item_type: "book",
            summary: "A short book fixture for end-to-end reading coverage.",
            mode_capabilities: {
              reading: "native",
              sentence_study: "native",
            },
            index_status: "indexed",
            indexed_units: 1,
            source_format: "epub",
          },
        ],
        item_count: 1,
        items_limit: 36,
        items_offset: 0,
        has_more_items: false,
      },
      {
        source_db_id: 2,
        source_id: "builtin:visual-reading:local",
        source_type: "visual-reading",
        title: "Comics",
        summary: "Local comics",
        items: [],
        item_count: 0,
        items_limit: 36,
        items_offset: 0,
        has_more_items: false,
      },
      {
        source_db_id: 3,
        source_id: "builtin:audiobook:local",
        source_type: "audiobook",
        title: "Audiobooks",
        summary: "Local audiobooks",
        items: [],
        item_count: 0,
        items_limit: 36,
        items_offset: 0,
        has_more_items: false,
      },
    ],
  };
}

function buildBlockedSourceLibrary() {
  return {
    schema_version: "1",
    sources: [
      {
        source_db_id: 1,
        source_id: "builtin:reading:local",
        source_type: "reading",
        title: "Books",
        summary: "Local reading books",
        items: [
          {
            item_db_id: 21,
            item_id: "blocked-book",
            title: "Blocked Reading Book",
            item_type: "book",
            summary:
              "A local book that cannot enter reading until indexing is fixed.",
            mode_capabilities: {
              reading: "native",
              sentence_study: "native",
            },
            index_status: "failed",
            index_error: "EPUB DRM prevented indexing",
            indexed_units: 0,
            source_format: "epub",
          },
        ],
        item_count: 1,
        items_limit: 36,
        items_offset: 0,
        has_more_items: false,
      },
      {
        source_db_id: 2,
        source_id: "builtin:visual-reading:local",
        source_type: "visual-reading",
        title: "Comics",
        summary: "Local comics",
        items: [],
        item_count: 0,
        items_limit: 36,
        items_offset: 0,
        has_more_items: false,
      },
      {
        source_db_id: 3,
        source_id: "builtin:audiobook:local",
        source_type: "audiobook",
        title: "Audiobooks",
        summary: "Local audiobooks",
        items: [],
        item_count: 0,
        items_limit: 36,
        items_offset: 0,
        has_more_items: false,
      },
    ],
  };
}

function buildReadingBundle() {
  return {
    id: readingSourceId,
    source_type: "epub",
    title: "Critical Reading Book",
    sentence_count: 2,
    full_text: `${readingSentence} A second sentence keeps context nearby.`,
    metadata: {
      filename: "critical-book.epub",
      source_item_id: "critical-book",
      content_profile: "prose",
      progress_unit: "sentence",
      capabilities: { supports_sentence_study: true },
      toc: [],
    },
    blocks: [
      {
        type: "paragraph",
        text: `${readingSentence} A second sentence keeps context nearby.`,
        sentences: [readingSentence, "A second sentence keeps context nearby."],
      },
    ],
    highlights: [],
    study_highlights: [],
    unclear_sentences: [],
  };
}

function buildSentenceStudyBundle() {
  return {
    id: sentenceStudySourceId,
    source_type: "epub",
    title: "Critical Sentence Study Article",
    sentence_count: sentenceStudySentences.length,
    full_text: sentenceStudySentences.join(" "),
    metadata: {
      filename: `${sentenceStudyItemId}.epub`,
      source_item_id: sentenceStudyItemId,
      content_profile: "prose",
      progress_unit: "sentence",
      capabilities: { supports_sentence_study: true },
    },
    sentences: sentenceStudySentences,
    blocks: [
      {
        type: "paragraph",
        text: sentenceStudySentences.join(" "),
        sentences: sentenceStudySentences,
      },
    ],
  };
}

async function fulfillReadingRuntimeRoute(
  route: Route,
  url: URL,
  progress: { index: number },
) {
  const request = route.request();

  switch (url.pathname) {
    case "/api/content/catalog/epub":
      await fulfillJson(route, {
        items: [
          {
            id: "critical-book",
            filename: "critical-book.epub",
            title: "Critical Reading Book",
            size_bytes: 4096,
          },
        ],
      });
      return true;
    case "/api/content/catalog/plain_text":
      await fulfillJson(route, { items: [] });
      return true;
    case "/api/content/units/epub":
      await fulfillJson(route, {
        units: [
          {
            id: readingSourceId,
            source_id: readingSourceId,
            title: "Critical Chapter",
            sentence_count: 2,
            status: "not_started",
          },
        ],
      });
      return true;
    case "/api/content/bundle":
    case "/api/content/reading/core":
    case "/api/content/reading/state":
      {
        const bundle = buildReadingBundle();
        await fulfillReadingResponse(route, url, {
          ...bundle,
          metadata: {
            ...bundle.metadata,
            resume_anchor: { kind: "sentence", index: progress.index },
          },
        });
      }
      return true;
    case "/api/vocabulary/logs":
      await fulfillJson(route, []);
      return true;
    case "/api/sentence-study/detect-collocations-batch": {
      const body = await readJsonBody<{ sentences: string[] }>(route);
      await fulfillJson(route, {
        results: Object.fromEntries((body.sentences || []).map((s) => [s, []])),
      });
      return true;
    }
    case "/api/sentence-study/prefetch-collocations":
    case "/api/content/activity":
      await fulfillJson(route, {});
      return true;
    case "/api/review/create":
      await fulfillJson(route, {
        id: 9901,
        status: "created",
      });
      return true;
    case "/api/content/progress/resolve":
      await fulfillJson(route, {
        requested_source_id: readingSourceId,
        source_type: "epub",
        source_id: readingSourceId,
        anchor: {
          kind: "sentence",
          index: Number(url.searchParams.get("anchor_index")),
        },
        total: 2,
        content_version: "a".repeat(64),
        progress_version: "b".repeat(64),
        progress: {
          source_type: "epub",
          source_id: readingSourceId,
          anchor: { kind: "sentence", index: progress.index },
          is_completed: false,
        },
      });
      return true;
    case "/api/content/progress/replay":
    case "/api/content/progress":
      if (request.method() !== "GET") {
        const body = await readJsonBody<{ anchor: { index: number } }>(route);
        progress.index = body.anchor.index;
      }
      await fulfillJson(route, {
        source_type: "epub",
        source_id: readingSourceId,
        anchor: { kind: "sentence", index: progress.index },
        is_completed: false,
      });
      return true;
    default:
      if (request.method() === "OPTIONS") {
        await route.fulfill({ status: 204 });
        return true;
      }
      return false;
  }
}

async function mockSourceToReadingApis(page: Page, override?: ApiRouteHandler) {
  const lookupTerms: string[] = [];
  const openedModes: Array<Record<string, unknown>> = [];
  const activityRequests: Array<Record<string, unknown>> = [];
  const progress = { index: 0 };

  await installAuthenticatedSession(page);
  await installStrictApiMock(
    page,
    "critical source reading",
    async (route, url) => {
      if (await override?.(route, url)) return true;
      if (await fulfillCommonAuthenticatedRoute(route, url)) return true;
      if (await fulfillDictionaryRoute(route, url)) {
        if (url.pathname.startsWith("/api/dictionary/sources/lookup/")) {
          lookupTerms.push(
            decodeURIComponent(url.pathname.split("/").pop() || ""),
          );
        }
        return true;
      }

      switch (url.pathname) {
        case "/api/content/local-source-library":
          await fulfillJson(route, buildLocalSourceLibrary());
          return true;
        case "/api/content/index/status":
          await fulfillJson(route, {
            status: "idle",
            rerun_requested: false,
            generation: 1,
            stats: {},
          });
          return true;
        case "/api/shelf/items/11/open": {
          const body = await readJsonBody(route);
          openedModes.push(body);
          await fulfillJson(route, {
            path: "/reading",
            query: { source_id: readingSourceId },
          });
          return true;
        }
        case "/api/content/activity":
          activityRequests.push(await readJsonBody(route));
          await fulfillJson(route, {});
          return true;
        default:
          if (await fulfillReadingRuntimeRoute(route, url, progress))
            return true;
          return false;
      }
    },
  );

  return { activityRequests, lookupTerms, openedModes };
}

async function mockBlockedSourceLibraryApis(page: Page) {
  const refreshRequests: Array<Record<string, unknown>> = [];
  const openRequests: Array<Record<string, unknown>> = [];

  await installAuthenticatedSession(page);
  await installStrictApiMock(
    page,
    "critical blocked source library",
    async (route, url) => {
      if (await fulfillCommonAuthenticatedRoute(route, url)) return true;

      switch (url.pathname) {
        case "/api/content/local-source-library":
          await fulfillJson(route, buildBlockedSourceLibrary());
          return true;
        case "/api/content/index/status":
          await fulfillJson(route, {
            schema_version: "1",
            scope: url.searchParams.get("scope") || "reading",
            status: "idle",
            rerun_requested: false,
            generation: 1,
            stats: {},
          });
          return true;
        case "/api/content/index/refresh":
          refreshRequests.push({
            method: route.request().method(),
            scope: url.searchParams.get("scope"),
            wait: url.searchParams.get("wait"),
          });
          await fulfillJson(route, {
            schema_version: "1",
            scope: url.searchParams.get("scope") || "reading",
            scopes: [url.searchParams.get("scope") || "reading"],
            wait: url.searchParams.get("wait") === "true",
            results: {},
          });
          return true;
        case "/api/shelf/items/21/open":
          openRequests.push(await readJsonBody(route));
          await fulfillJson(route, {
            path: "/reading",
            query: { source_id: "epub:blocked-book:0" },
          });
          return true;
        default:
          return false;
      }
    },
  );

  return { openRequests, refreshRequests };
}

async function mockSentenceStudyApis(page: Page, summaryFailsOnce = false) {
  const summaryReads: string[] = [];
  const progressWrites: Array<Record<string, unknown>> = [];
  const records: Array<Record<string, unknown>> = [];
  const reviewEvidenceRequests: Array<Record<string, unknown>> = [];
  const simplifyRequests: Array<Record<string, unknown>> = [];
  const collocationRequests: Array<Record<string, unknown>> = [];

  await installAuthenticatedSession(page);
  await installStrictApiMock(
    page,
    "critical sentence study",
    async (route, url) => {
      if (await fulfillCommonAuthenticatedRoute(route, url)) return true;
      if (await fulfillDictionaryRoute(route, url)) return true;

      switch (url.pathname) {
        case "/api/content/catalog/epub":
          await fulfillJson(route, {
            items: [
              {
                id: sentenceStudyItemId,
                filename: `${sentenceStudyItemId}.epub`,
                title: "Critical Sentence Study Book",
                size_bytes: 8192,
              },
            ],
          });
          return true;
        case "/api/sentence-study/last-session":
          await fulfillJson(route, null);
          return true;
        case "/api/content/units/epub":
          expect(url.searchParams.get("item_id")).toBe(sentenceStudyItemId);
          expect(url.searchParams.get("include_status")).toBe("true");
          await fulfillJson(route, {
            units: [
              {
                source_id: sentenceStudySourceId,
                title: "Critical Sentence Study Article",
                preview:
                  "A short article fixture for sentence-level end-to-end coverage.",
                sentence_count: sentenceStudySentences.length,
                status: "not_started",
                word_count: 17,
                capabilities: { supports_sentence_study: true },
                content_profile: "prose",
                progress_unit: "sentence",
              },
            ],
          });
          return true;
        case "/api/content/bundle":
        case "/api/content/reading/core":
        case "/api/content/reading/state":
          expect(url.searchParams.get("source_id")).toBe(sentenceStudySourceId);
          await fulfillReadingResponse(route, url, buildSentenceStudyBundle());
          return true;
        case "/api/content/progress":
          if (route.request().method() === "PUT") {
            const body = await readJsonBody(route);
            progressWrites.push(body);
            await fulfillJson(route, {
              ...body,
              updated_at: null,
              is_completed: false,
            });
            return true;
          }

          expect(url.searchParams.get("source_type")).toBe("epub");
          expect(url.searchParams.get("source_id")).toBe(sentenceStudySourceId);
          await fulfillJson(route, {
            source_type: "epub",
            source_id: sentenceStudySourceId,
            anchor: null,
            updated_at: null,
            is_completed: false,
          });
          return true;
        case "/api/content/activity":
          await fulfillJson(route, { ok: true });
          return true;
        case "/api/sentence-study/detect-collocations":
          collocationRequests.push(await readJsonBody(route));
          await fulfillJson(route, { collocations: [] });
          return true;
        case "/api/sentence-study/prefetch-collocations":
          collocationRequests.push(await readJsonBody(route));
          await fulfillJson(route, { ok: true });
          return true;
        case "/api/sentence-study/simplify":
          simplifyRequests.push(await readJsonBody(route));
          await route.fulfill({
            status: 200,
            contentType: "text/event-stream",
            body:
              `data: ${JSON.stringify({
                type: "chunk",
                content:
                  "Vocabulary clue: context means the surrounding information that makes the sentence easier to understand.",
              })}\n\n` +
              `data: ${JSON.stringify({ type: "done", stage: 1 })}\n\n`,
          });
          return true;
        case "/api/sentence-study/review-evidence":
          reviewEvidenceRequests.push(await readJsonBody(route));
          await fulfillJson(route, {
            id: 91,
            due_at: "2026-08-11T12:00:00Z",
          });
          return true;
        case "/api/sentence-study/record":
          records.push(await readJsonBody(route));
          await fulfillJson(route, { ok: true });
          return true;
        default: {
          const progressMatch = url.pathname.match(
            /^\/api\/sentence-study\/(.+)\/progress$/,
          );
          if (
            progressMatch &&
            decodeURIComponent(progressMatch[1]) === sentenceStudySourceId
          ) {
            await fulfillJson(route, {
              source_id: sentenceStudySourceId,
              studied_count: 0,
              clear_count: 0,
              unclear_count: 0,
              current_index: 0,
            });
            return true;
          }

          const highlightsMatch = url.pathname.match(
            /^\/api\/sentence-study\/(.+)\/study-highlights$/,
          );
          if (
            highlightsMatch &&
            decodeURIComponent(highlightsMatch[1]) === sentenceStudySourceId
          ) {
            expect(url.searchParams.get("total_sentences")).toBe("2");
            summaryReads.push(url.pathname);
            if (summaryFailsOnce && summaryReads.length === 1) {
              await route.fulfill({
                status: 503,
                json: { detail: "unavailable" },
              });
              return true;
            }
            await fulfillJson(route, {
              source_id: sentenceStudySourceId,
              word_clicks: [],
              phrase_clicks: [],
              unclear_sentences: [
                {
                  sentence_index: 0,
                  unclear_choice: "meaning",
                  max_simplify_stage: 1,
                },
              ],
              studied_count: 2,
              clear_count: 1,
              is_complete: true,
            });
            return true;
          }

          return false;
        }
      }
    },
  );

  return {
    collocationRequests,
    summaryReads,
    progressWrites,
    records,
    reviewEvidenceRequests,
    simplifyRequests,
  };
}

test("source library opens a local book into reading and performs lookup", async ({
  page,
}) => {
  await page.clock.install({ time: new Date("2026-06-29T12:00:00Z") });
  const { activityRequests, lookupTerms, openedModes } =
    await mockSourceToReadingApis(page);

  await page.goto("/library");

  await expect(page.getByRole("heading", { name: "Books" })).toBeVisible();
  await page
    .getByRole("button", { name: /Open Critical Reading Book details/ })
    .click();
  await expect(
    page.getByRole("heading", { name: "Critical Reading Book" }),
  ).toBeVisible();

  await page.locator("button", { hasText: "Reading" }).click();

  await expect(page).toHaveURL(/\/reading\?source_id=epub%3Acritical-book%3A0/);
  await expect(
    page.getByRole("heading", { name: "Critical Reading Book" }),
  ).toBeVisible();
  await expect(page.getByText(/precise learner checked/)).toBeVisible();

  await page.locator('[data-word="precise"]').first().click();

  await expect.poll(() => lookupTerms).toContain("precise");
  expect(openedModes).toEqual([{ mode: "reading" }]);

  await page.clock.fastForward(31_000);

  await expect
    .poll(() => activityRequests)
    .toContainEqual(
      expect.objectContaining({
        source_type: "epub",
        source_id: readingSourceId,
        mode: "reading",
        anchor: {
          kind: "sentence",
          index: expect.any(Number),
        },
      }),
    );

  const activityAnchor = activityRequests.find(
    (request) => request.source_id === readingSourceId,
  )?.anchor as { kind?: string; index?: number } | undefined;
  expect(activityAnchor?.index).toBeGreaterThanOrEqual(0);
  expect(activityAnchor?.index).toBeLessThan(2);
});

test("dictionary restores persisted definitions before held source and term validation, updates, and retries without duplicate logs", async ({
  page,
}) => {
  await page.clock.install({ time: new Date("2026-09-08T12:00:00Z") });
  let phase = "cold";
  let logCount = 0;
  const reads: string[] = [];
  let releaseSources!: () => void, releaseTerm!: () => void;
  const sourcesHeld = new Promise<void>((done) => {
    releaseSources = done;
  });
  const termHeld = new Promise<void>((done) => {
    releaseTerm = done;
  });
  let progressIndex = 0;
  await mockSourceToReadingApis(page, async (route, url) => {
    if (url.pathname === "/api/auth/refresh") {
      await fulfillJson(route, {
        access_token: e2eAccessToken,
        refresh_token: "e2e-refresh",
        token_type: "bearer",
        expires_in: 3600,
      });
      return true;
    }
    if (url.pathname === "/api/vocabulary/log") {
      logCount++;
      await fulfillJson(route, { id: 2000 + logCount });
      return true;
    }
    if (url.pathname === "/api/dictionary/sources") {
      reads.push(`${phase}:sources`);
      if (phase === "held") await sourcesHeld;
      return fulfillDictionaryRoute(route, url);
    }
    if (url.pathname.startsWith("/api/dictionary/sources/lookup/")) {
      const requestedPhase = phase;
      reads.push(`${phase}:term`);
      if (phase === "held") await termHeld;
      if (requestedPhase === "error" || requestedPhase === "denied") {
        await fulfillJson(route, {}, requestedPhase === "error" ? 503 : 403);
      } else {
        await fulfillJson(route, {
          word: "precise",
          found: true,
          results: [
            {
              source_id: "free_ecdict",
              word: "precise",
              found: true,
              entry: {
                source_id: "free_ecdict",
                word: "precise",
                headword: "precise",
                language: "en",
                definitions: [
                  {
                    text:
                      requestedPhase === "cold"
                        ? "Saved precise definition"
                        : "Updated precise definition",
                  },
                ],
              },
            },
          ],
        });
      }
      return true;
    }
    if (url.pathname === "/api/content/reading/state") {
      const bundle = buildReadingBundle();
      await fulfillReadingResponse(route, url, {
        ...bundle,
        metadata: {
          ...bundle.metadata,
          resume_anchor: { kind: "sentence", index: progressIndex },
        },
      });
      return true;
    }
    if (url.pathname === "/api/content/progress/resolve") {
      await fulfillJson(route, {
        requested_source_id: readingSourceId,
        source_type: "epub",
        source_id: readingSourceId,
        anchor: {
          kind: "sentence",
          index: Number(url.searchParams.get("anchor_index")),
        },
        total: 2,
        content_version: "a".repeat(64),
        progress_version: "b".repeat(64),
        progress: {
          source_type: "epub",
          source_id: readingSourceId,
          anchor: { kind: "sentence", index: progressIndex },
          is_completed: false,
        },
      });
      return true;
    }
    if (
      url.pathname === "/api/content/progress" ||
      url.pathname === "/api/content/progress/replay"
    ) {
      const body = await readJsonBody<{
        anchor: { kind: "sentence"; index: number };
      }>(route);
      progressIndex = body.anchor.index;
      await fulfillJson(route, {
        source_type: "epub",
        source_id: readingSourceId,
        anchor: body.anchor,
        is_completed: false,
      });
      return true;
    }
    return false;
  });
  const open = async () => {
    const ready = page.getByRole("button", { name: "Show WordWise hints" });
    const chooseServer = page.getByRole("button", {
      name: "Keep server position",
      exact: true,
    });
    // Reload may stage the last visible cursor before its network ACK. Resolve
    // that legitimate interleaving through the real Reading controls, not by
    // deleting pending storage or opening a writer behind the boundary.
    await expect(ready.or(chooseServer).first()).toBeVisible();
    if (await chooseServer.isVisible()) await chooseServer.click();
    await expect(ready).toBeVisible();
    await page.locator('[data-word="precise"]').first().click();
  };
  await page.goto(`/reading?source_id=${encodeURIComponent(readingSourceId)}`);
  await open();
  await expect(
    page.getByText("Saved precise definition", { exact: true }),
  ).toBeVisible();
  await expect.poll(() => logCount).toBe(1);
  await page.getByRole("button", { name: "Close dictionary" }).click();
  await page.clock.setSystemTime(new Date("2026-09-09T12:05:00Z"));
  // Dictionary staleness crosses the independent 24-hour cached-session lease.
  // Reverify the account through its real auth owner before testing an eligible
  // restarted dictionary view; do not synthesize cache/auth storage records.
  await page.evaluate(async () => {
    const modulePath = "/src/api/auth.ts";
    await (await import(/* @vite-ignore */ modulePath)).getCurrentUser();
  });
  phase = "held";
  try {
    await page.reload({ waitUntil: "domcontentloaded" });
    await open();
    await expect(
      page.getByText("Saved precise definition", { exact: true }),
    ).toBeVisible();
    await expect
      .poll(() => reads.filter((read) => read.startsWith("held:")))
      .toEqual(["held:sources", "held:term"]);
    await expect.poll(() => logCount).toBe(2);
    releaseTerm();
    await expect(
      page.getByText("Updated precise definition", { exact: true }),
    ).toBeVisible();
    expect(logCount).toBe(2);
    releaseSources();
    await page.getByRole("button", { name: "Close dictionary" }).click();
    await page.clock.setSystemTime(new Date("2026-09-10T13:00:00Z"));
    phase = "error";
    const failedRead = page.waitForResponse(
      (response) =>
        response.url().includes("/api/dictionary/sources/lookup/") &&
        response.status() === 503,
    );
    await open();
    await (await failedRead).finished();
    await expect(
      page.getByText(
        "Couldn't refresh definitions. Showing saved definitions.",
      ),
    ).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Try again", exact: true }),
    ).toHaveCount(0);
    await expect(
      page.getByText("Updated precise definition", { exact: true }),
    ).toBeVisible();
    await expect.poll(() => logCount).toBe(3);
    phase = "denied";
    await page.getByRole("button", { name: "Close dictionary" }).click();
    await open();
    await expect(
      page.getByText("Updated precise definition", { exact: true }),
    ).toHaveCount(0);
    await expect(page.getByText("Couldn't load definitions.")).toBeVisible();
    phase = "recovered";
    await page.getByRole("button", { name: "Try again", exact: true }).click();
    await expect(
      page.getByText("Updated precise definition", { exact: true }),
    ).toBeVisible();
    // Reopening is one new lookup; retrying an unavailable lookup is not.
    expect(logCount).toBe(4);
  } finally {
    releaseSources();
    releaseTerm();
  }
});

test("Reading double gestures master saved words and phrases without lookup and retry failed mastery", async ({
  page,
}) => {
  const logs: string[] = [];
  const mastery: Array<{ text: string; mastered: boolean }> = [];
  const known = new Set<string>();
  let failMastery = false;
  const { lookupTerms } = await mockSourceToReadingApis(
    page,
    async (route, url) => {
      if (url.pathname === "/api/learning/highlight-state") {
        await fulfillJson(route, {
          schema_version: 2,
          revision: `v2:sha256:${"b".repeat(64)}`,
          generated_at: "2026-09-26T00:00:00.000Z",
          wordbook: { words: ["precise"], phrases: [] },
          unfamiliar: {
            words: [],
            phrases: known.has("every clue") ? [] : ["every clue"],
          },
          mastered: {
            words: [...known].filter((text) => !text.includes(" ")),
            phrases: [...known].filter((text) => text.includes(" ")),
          },
        });
        return true;
      }
      if (url.pathname === "/api/vocabulary/log") {
        const { word } = await readJsonBody<{ word: string }>(route);
        logs.push(word);
        await fulfillJson(route, { id: 1200 + logs.length });
        return true;
      }
      if (url.pathname === "/api/reading/wordwise") {
        const { items } = await readJsonBody<{ items: Array<{ id: string }> }>(
          route,
        );
        await fulfillJson(route, {
          items: items.map(({ id }) => ({ id, status: "unavailable" })),
        });
        return true;
      }
      if (url.pathname === "/api/vocabulary/mastery") {
        const body = await readJsonBody<{ text: string; mastered: boolean }>(
          route,
        );
        mastery.push(body);
        if (failMastery) {
          await fulfillJson(route, { detail: "private failure" }, 503);
        } else {
          known.add(body.text);
          await fulfillJson(route, {
            canonical_text: body.text,
            item_type: body.text.includes(" ") ? "phrase" : "word",
            mastered: true,
          });
        }
        return true;
      }
      return false;
    },
  );
  await page.goto(`/reading?source_id=${encodeURIComponent(readingSourceId)}`);
  const word = (text: string) => page.locator(`[data-word="${text}"]`).first();
  await expect(word("precise")).toHaveAttribute(
    "data-lexical-highlight",
    "true",
  );
  await word("precise").dblclick();
  await expect
    .poll(() => mastery)
    .toEqual([{ text: "precise", mastered: true }]);
  await expect(word("precise")).not.toHaveAttribute(
    "data-lexical-highlight",
    "true",
  );
  failMastery = true;
  await word("every clue").dblclick({ modifiers: ["Meta"] });
  const retry = page.getByRole("button", { name: "Try again", exact: true });
  await expect(retry).toBeVisible();
  await expect(word("every clue")).toHaveAttribute(
    "data-lexical-highlight",
    "true",
  );
  failMastery = false;
  await retry.click();
  await expect.poll(() => known.has("every clue")).toBe(true);
  expect(logs).toEqual([]);
  expect(lookupTerms).toEqual([]);
  await expect(page.getByRole("dialog")).toHaveCount(0);

  await page.getByRole("button", { name: "Marker mode off" }).click();
  await word("learner").dblclick();
  await expect.poll(() => logs).toEqual(["learner"]);
  expect(known.has("learner")).toBe(false);
  await page.getByRole("button", { name: "Marker mode on" }).click();
  await word("checked").dblclick({ modifiers: ["Control"] });
  await expect.poll(() => logs).toEqual(["learner", "checked"]);
  expect(known.has("checked")).toBe(false);
  expect(lookupTerms).toEqual([]);
});

test("Reading WordWise persists its shortcut preference and marks words and collocations without opening lookup", async ({
  page,
}) => {
  const hints: Array<Array<{ id: string; term: string; context: string }>> = [];
  const marks: string[] = [];
  let failHints = true;
  let preferences: Record<string, unknown> = {
    readingWordWiseEnabled: false,
    autoPronounce: false,
    markerModePrefetchExplanation: false,
  };
  let revision = 1;
  const { lookupTerms } = await mockSourceToReadingApis(
    page,
    async (route, url) => {
      if (url.pathname === "/api/settings/preferences") {
        if (route.request().method() === "PATCH") {
          const body = await readJsonBody<{ changes: Record<string, unknown> }>(
            route,
          );
          preferences = { ...preferences, ...body.changes };
          revision++;
        }
        await fulfillJson(route, {
          revision,
          preferences,
          field_updated_at: {},
          updated_at: null,
        });
        return true;
      }
      if (url.pathname === "/api/learning/highlight-state") {
        await fulfillJson(route, {
          schema_version: 2,
          revision: `v2:sha256:${"a".repeat(64)}`,
          generated_at: "2026-06-28T00:00:00.000Z",
          wordbook: { words: ["precise"], phrases: [] },
          unfamiliar: { words: [], phrases: [] },
          mastered: { words: [], phrases: [] },
        });
        return true;
      }
      if (url.pathname === "/api/sentence-study/detect-collocations-batch") {
        const body = await readJsonBody<{ sentences: string[] }>(route);
        await fulfillJson(route, {
          results: Object.fromEntries(
            (body.sentences || []).map((sentence) => [
              sentence,
              sentence === readingSentence
                ? [
                    {
                      text: "every clue",
                      start_word_idx: 4,
                      end_word_idx: 5,
                      key_word: "clue",
                      difficulty: 2,
                    },
                  ]
                : [],
            ]),
          ),
        });
        return true;
      }
      if (url.pathname === "/api/reading/wordwise") {
        const body = await readJsonBody<{
          items: Array<{ id: string; term: string; context: string }>;
        }>(route);
        const items = body.items || [];
        expect(items.length).toBeGreaterThan(0);
        expect(items.length).toBeLessThanOrEqual(8);
        expect(items.every((item) => item.context.length <= 280)).toBe(true);
        hints.push(items);
        await fulfillJson(
          route,
          failHints
            ? { detail: "private provider address" }
            : {
                items: items.map(({ id }) => ({
                  id,
                  status: "ready",
                  gloss: "short contextual meaning",
                })),
              },
          failHints ? 503 : 200,
        );
        return true;
      }
      if (url.pathname === "/api/vocabulary/log") {
        const body = await readJsonBody<{ word: string }>(route);
        marks.push(body.word || "");
        await fulfillJson(route, { id: 1000 + marks.length });
        return true;
      }
      return false;
    },
  );
  await page.goto(`/reading?source_id=${encodeURIComponent(readingSourceId)}`);
  const toggle = page.getByRole("button", { name: "Show WordWise hints" });
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await expect(page.locator('[data-word="precise"]').first()).toBeVisible();
  await expect(page.locator('[data-word="precise"]').first()).toHaveClass(
    /border-dotted/,
  );
  await expect(page.locator('[data-collocation="true"]').first()).toBeVisible();
  await toggle.click();
  await expect(
    page
      .getByRole("button", {
        name: /Hint unavailable. Your highlights are unchanged./,
      })
      .first(),
  ).toBeVisible();
  await expect(page.getByText("private provider address")).toHaveCount(0);
  expect(marks).toEqual([]);
  expect(lookupTerms).toEqual([]);
  failHints = false;
  await page
    .getByRole("button", { name: /Try again/ })
    .first()
    .click();
  await expect(
    page
      .locator("[data-wordwise-hints]")
      .getByText("short contextual meaning")
      .first(),
  ).toBeVisible();
  await expect.poll(() => preferences.readingWordWiseEnabled).toBe(true);
  expect(
    hints.flatMap((batch) => batch.map((item) => item.term)),
  ).not.toContain("every clue");
  await expect(page.locator('[data-wordwise-tip="every clue"]')).toHaveCount(0);
  const restoreWordWise = async () => {
    await page.reload();
    const chooseServer = page.getByRole("button", {
      name: "Keep server position",
      exact: true,
    });
    // Exiting may persist the last viewport cursor before its HTTP ACK.
    // Exercise the explicit business decision instead of erasing the outbox.
    await expect(toggle.or(chooseServer).first()).toBeVisible();
    if (await chooseServer.isVisible()) await chooseServer.click();
    await expect(toggle).toBeVisible();
  };
  await restoreWordWise();
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await expect(
    page
      .locator("[data-wordwise-hints]")
      .getByText("short contextual meaning")
      .first(),
  ).toBeVisible();
  // A remote Learning preference change is consumed by the real Reading owner.
  preferences.readingWordWiseIncludeUnhighlightedCollocations = true;
  revision++;
  await restoreWordWise();
  await expect(page.locator('[data-wordwise-tip="every clue"]')).toBeVisible();
  expect(marks).toEqual([]);
  preferences.readingWordWiseIncludeUnhighlightedCollocations = false;
  revision++;
  await restoreWordWise();
  await expect(page.locator('[data-wordwise-tip="precise"]')).toBeVisible();
  await expect(page.locator('[data-wordwise-tip="every clue"]')).toHaveCount(0);

  await page.keyboard.press("Control");
  await page.keyboard.press("Control");
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await expect(
    page.locator("[data-wordwise-hints]").getByText("short contextual meaning"),
  ).toHaveCount(0);

  await page.getByRole("button", { name: "Marker mode off" }).click();
  await page.locator('[data-word="learner"]').first().click();
  await expect.poll(() => marks).toEqual(["learner"]);
  await expect(page.locator('[data-wordwise-tip="learner"]')).toBeVisible();
  await page.getByRole("button", { name: "Marker mode on" }).click();
  await page
    .locator('[data-word="checked"]')
    .first()
    .click({ modifiers: ["Control"] });
  await page
    .locator('[data-collocation="true"]')
    .first()
    .click({ modifiers: ["Control"] });
  await expect.poll(() => marks).toEqual(["learner", "checked", "every clue"]);
  await expect(page.locator('[data-wordwise-tip="every clue"]')).toBeVisible();
  await expect
    .poll(() => hints.flatMap((batch) => batch.map((item) => item.term)))
    .toContain("checked");
  expect(lookupTerms).toEqual([]);
  await expect(page.getByRole("dialog")).toHaveCount(0);

  // Real browser geometry: narrow viewport, large type and a wrapping phrase.
  await page.setViewportSize({ width: 390, height: 844 });
  await page
    .locator('[data-word="precise"]')
    .first()
    .evaluate((node) => {
      const paragraph = node.closest("p")!;
      paragraph.style.fontSize = "32px";
      paragraph.style.maxWidth = "110px";
    });
  await toggle.click();
  await expect
    .poll(() =>
      page.locator('[data-wordwise-tip="every clue"]').evaluate((label) => {
        const paragraph = label.closest("p")!;
        const target = paragraph.querySelector('[data-word="every clue"]')!;
        const fragments = [...target.getClientRects()];
        const lastBottom = Math.max(...fragments.map((rect) => rect.bottom));
        const tip = label.getBoundingClientRect();
        const bounds = paragraph.getBoundingClientRect();
        return (
          fragments.length > 1 &&
          Math.abs(tip.top - lastBottom - 2) < 2 &&
          tip.left >= bounds.left - 1 &&
          tip.right <= bounds.right + 1
        );
      }),
    )
    .toBe(true);
  const label = page.locator('[data-wordwise-tip="every clue"]');
  await label.scrollIntoViewIfNeeded();
  const beforeHover = await label.boundingBox();
  await label.hover();
  await expect
    .poll(() => label.evaluate((node) => node.getBoundingClientRect().top))
    .toBeCloseTo(beforeHover!.y, 0);
  // A wrapped hover tooltip must not move away and oscillate under the cursor.
  await expect(label).toHaveAttribute("aria-expanded", "false");
  await label.focus();
  await expect(label).toHaveAttribute("aria-expanded", "true");
  await expect
    .poll(() => label.evaluate((node) => node.scrollWidth <= node.clientWidth))
    .toBe(true);
  await label.press("Escape");
  await expect(label).toHaveAttribute("aria-expanded", "false");
  await page.locator('[data-word="precise"]').first().click();
  await expect.poll(() => lookupTerms).toContain("precise");
});

test("Reading WordWise centers actual gloss text at both reading edges", async ({
  page,
}) => {
  const meanings: Record<string, string> = {
    excruciating: "extremely painful",
    rebelling: "resisting or protesting",
  };
  const sentences = Object.keys(meanings).map((term) => `${term}.`);
  await page.setViewportSize({ width: 390, height: 844 });
  await mockSourceToReadingApis(page, async (route, url) => {
    if (
      [
        "/api/content/bundle",
        "/api/content/reading/core",
        "/api/content/reading/state",
      ].includes(url.pathname)
    ) {
      await fulfillReadingResponse(route, url, {
        ...buildReadingBundle(),
        full_text: sentences.join(" "),
        blocks: sentences.map((text) => ({
          type: "paragraph",
          text,
          sentences: [text],
        })),
        study_highlights: Object.keys(meanings),
      });
      return true;
    }
    if (url.pathname === "/api/reading/wordwise") {
      const { items } = await readJsonBody<{
        items: Array<{ id: string; term: string }>;
      }>(route);
      await fulfillJson(route, {
        items: items.map(({ id, term }) => ({
          id,
          status: "ready",
          gloss: meanings[term],
        })),
      });
      return true;
    }
    return false;
  });
  await page.goto(`/reading?source_id=${encodeURIComponent(readingSourceId)}`);
  await page.getByRole("button", { name: "Show WordWise hints" }).click();
  for (const [viewportWidth, fontSize] of [
    [390, 24],
    [390, 32],
    [760, 24],
    [390, 20],
  ]) {
    await page.setViewportSize({ width: viewportWidth, height: 844 });
    for (const term of Object.keys(meanings)) {
      await page.locator(`[data-word="${term}"]`).evaluate(
        (node, { term, fontSize }) => {
          const paragraph = node.closest("p")!;
          paragraph.style.fontSize = `${fontSize}px`;
          paragraph.style.textAlign = term === "rebelling" ? "right" : "left";
        },
        { term, fontSize },
      );
    }
    for (const [term, meaning] of Object.entries(meanings)) {
      const label = page.locator(`[data-wordwise-tip="${term}"]`);
      await expect(label).toHaveText(meaning);
      await expect
        .poll(() =>
          label.evaluate((label, term) => {
            const paragraph = label.closest("p")!;
            const target = paragraph.querySelector(`[data-word="${term}"]`)!;
            const word = target.getBoundingClientRect();
            const bounds = paragraph.getBoundingClientRect();
            const textRange = document.createRange();
            textRange.selectNodeContents(label);
            const text = textRange.getBoundingClientRect();
            const expectedLeft = Math.max(
              bounds.left + 2,
              Math.min(
                word.left + word.width / 2 - text.width / 2,
                bounds.right - 2 - text.width,
              ),
            );
            return Math.abs(text.left - expectedLeft);
          }, term),
        )
        .toBeLessThan(1);
    }
  }
});

test("source library blocks failed indexed books and refreshes the reading shelf", async ({
  page,
}) => {
  const { openRequests, refreshRequests } =
    await mockBlockedSourceLibraryApis(page);

  await page.goto("/library");

  await expect(page.getByRole("heading", { name: "Books" })).toBeVisible();
  await expect(
    page.getByRole("button", { name: /Open Blocked Reading Book/ }),
  ).toBeVisible();
  await expect(page.getByLabel("Index status: DRM blocked")).toBeVisible();

  await page.getByRole("button", { name: /Open Blocked Reading Book/ }).click();

  await expect(
    page.getByRole("heading", { name: "Blocked Reading Book" }),
  ).toBeVisible();
  await expect(page.getByText("DRM blocked", { exact: true })).toBeVisible();
  await expect(
    page.getByText(
      "This file is protected by DRM. Import a DRM-free EPUB instead.",
    ),
  ).toBeVisible();

  await expect(page.locator("button", { hasText: "Reading" })).toBeDisabled();
  await expect(
    page.locator("button", { hasText: "Sentence Study" }),
  ).toBeDisabled();

  await page.getByRole("button", { name: "Back to Library" }).click();
  await page.getByRole("button", { name: "Refresh shelf" }).click();

  await expect
    .poll(() => refreshRequests)
    .toEqual([{ method: "POST", scope: "reading", wait: "false" }]);
  expect(openRequests).toHaveLength(0);
});

for (const summaryFailsOnce of [false, true]) {
  test(`sentence study completes an article through unclear scaffolding${summaryFailsOnce ? " and retries only the failed summary" : ""}`, async ({
    page,
  }) => {
    const {
      collocationRequests,
      records,
      reviewEvidenceRequests,
      simplifyRequests,
      summaryReads,
    } = await mockSentenceStudyApis(page, summaryFailsOnce);

    await page.goto(
      `/sentence-study?source_id=${encodeURIComponent(sentenceStudySourceId)}`,
    );

    await expect(page.getByText("1 / 2")).toBeVisible();
    await expect(page.getByText(sentenceStudySentences[0])).toBeVisible();
    await expect
      .poll(() =>
        collocationRequests.some(
          (request) => request.sentence === sentenceStudySentences[0],
        ),
      )
      .toBe(true);

    await page.getByRole("button", { name: "Unclear" }).click();

    await expect
      .poll(() => reviewEvidenceRequests)
      .toEqual([
        {
          source_id: sentenceStudySourceId,
          sentence_index: 0,
          sentence_text: sentenceStudySentences[0],
          reason: "sentence_unclear",
          highlighted_items: [],
          difficulty_type: "meaning",
        },
      ]);
    await expect(
      page.getByText(/Vocabulary clue: context means/),
    ).toBeVisible();
    await expect
      .poll(() => simplifyRequests)
      .toEqual([
        {
          sentence: sentenceStudySentences[0],
          simplify_type: "meaning",
          workflow: "sentence_study",
          stage: 1,
          learning_language: "en",
          explanation_locale: "en-US",
          prev_sentence: null,
          next_sentence: sentenceStudySentences[1],
        },
      ]);

    await page.getByRole("button", { name: "Got it" }).click();

    await expect(page.getByText("2 / 2")).toBeVisible();
    await expect(page.getByText(sentenceStudySentences[1])).toBeVisible();
    await expect
      .poll(() =>
        records.some(
          (record) =>
            record.initial_response === "unclear" &&
            record.unclear_choice === "meaning" &&
            record.sentence_index === 0 &&
            record.sentence_text === sentenceStudySentences[0] &&
            record.simplified_response === "got_it",
        ),
      )
      .toBe(true);

    await page.getByRole("button", { name: "Clear", exact: true }).click();

    if (summaryFailsOnce) {
      await expect(
        page.getByText(
          "The study summary couldn't be loaded. Please try again.",
        ),
      ).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Clear", exact: true }),
      ).toHaveCount(0);
      await expect(page.getByText("50%", { exact: true })).toHaveCount(0);
      expect(records).toHaveLength(2);
      await page
        .getByRole("button", { name: "Try again", exact: true })
        .click();
    }
    await expect(page.getByText("Session Complete")).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Critical Sentence Study Article" }),
    ).toBeVisible();
    await expect(page.getByText("50%")).toBeVisible();
    await expect(page.getByText("Review Content")).toBeVisible();
    expect(summaryReads).toHaveLength(summaryFailsOnce ? 2 : 1);
    expect(records).toHaveLength(2);
    await expect
      .poll(() =>
        records.some(
          (record) =>
            record.initial_response === "clear" &&
            record.sentence_index === 1 &&
            record.sentence_text === sentenceStudySentences[1],
        ),
      )
      .toBe(true);
  });
}
