import { expect, test, type Page, type Route } from "@playwright/test";
import {
  fulfillCommonAuthenticatedRoute,
  fulfillDictionaryRoute,
  fulfillJson,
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

async function fulfillReadingRuntimeRoute(route: Route, url: URL) {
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
      await fulfillJson(route, buildReadingBundle());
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
    case "/api/content/progress":
      await fulfillJson(route, {
        source_type: "epub",
        source_id: readingSourceId,
        anchor: { kind: "sentence", index: 0 },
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
          if (await fulfillReadingRuntimeRoute(route, url)) return true;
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

async function mockSentenceStudyApis(page: Page) {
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
          expect(url.searchParams.get("source_id")).toBe(sentenceStudySourceId);
          await fulfillJson(route, buildSentenceStudyBundle());
          return true;
        case "/api/content/progress":
          if (route.request().method() === "PUT") {
            progressWrites.push(await readJsonBody(route));
            await fulfillJson(route, { ok: true });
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
            await fulfillJson(route, {
              word_clicks: [],
              phrase_clicks: [],
              unclear_sentences: [
                { sentence_index: 0, unclear_choice: "meaning" },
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

  await page.goto("/sources");

  await expect(
    page.getByRole("heading", { name: "Local Library" }),
  ).toBeVisible();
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
  await page.reload();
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
  await page.reload();
  await expect(page.locator('[data-wordwise-tip="every clue"]')).toBeVisible();
  expect(marks).toEqual([]);
  preferences.readingWordWiseIncludeUnhighlightedCollocations = false;
  revision++;
  await page.reload();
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
    if (url.pathname === "/api/content/bundle") {
      await fulfillJson(route, {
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

  await page.goto("/sources");

  await expect(
    page.getByRole("heading", { name: "Local Library" }),
  ).toBeVisible();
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

test("sentence study completes an article through unclear scaffolding", async ({
  page,
}) => {
  const {
    collocationRequests,
    records,
    reviewEvidenceRequests,
    simplifyRequests,
  } = await mockSentenceStudyApis(page);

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
  await expect(page.getByText(/Vocabulary clue: context means/)).toBeVisible();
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

  await expect(page.getByText("Session Complete")).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Critical Sentence Study Article" }),
  ).toBeVisible();
  await expect(page.getByText("50%")).toBeVisible();
  await expect(page.getByText("Review Content")).toBeVisible();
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
