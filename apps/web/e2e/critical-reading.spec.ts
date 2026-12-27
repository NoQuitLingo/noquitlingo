import { expect, test, type Page, type Route } from "@playwright/test";
import type {
  SetLexicalMasteryRequest,
  WordWiseTarget,
} from "@noquitlingo/api";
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
import {
  type InteractionWindow,
  assertSentenceAnchor,
  fulfillIdleInteractionRoute,
  contentProgressProtocol,
  readingUnits,
  studyData,
  learningProtocol,
  interactionRevision,
  fulfillActivityReceipt,
  digestFixture,
  retentionHeaders,
  installStudySummaryReadFailure,
  installBusinessWriteFailure,
  setBusinessWriteFailure,
  readCommittedBusinessRows,
  readCanonicalBookmark,
  installCanonicalBookmarkWriteControl,
  setCanonicalBookmarkWriteMode,
} from "./helpers/interactionLocalData";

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
            content_revision: interactionRevision,
            open_targets: {
              reading: {
                path: "/reading",
                query: { book_id: "critical-book" },
                canonical_source_id: "critical-book",
                document_revision: interactionRevision,
              },
              sentence_study: {
                path: "/sentence-study",
                query: { book_id: "critical-book" },
                canonical_source_id: "critical-book",
                document_revision: interactionRevision,
              },
            },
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

function buildBlockedSourceLibrary(title: string) {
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
            title,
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
      document_revision: interactionRevision,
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
      document_revision: interactionRevision,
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

async function readWordWiseItems(route: Route) {
  const { items } = await readJsonBody<{ items: WordWiseTarget[] }>(route);
  if (!Array.isArray(items)) throw new Error("Expected WordWise request items");
  for (const item of items) {
    expect(item).toMatchObject({
      id: expect.any(String),
      term: expect.any(String),
      context: expect.any(String),
    });
  }
  return items;
}

async function fulfillReadingRuntimeRoute(
  route: Route,
  url: URL,
  progress: ReturnType<typeof contentProgressProtocol>,
) {
  if (await progress.handler(route, url)) return true;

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
      await fulfillJson(
        route,
        readingUnits("critical-book", [
          {
            id: readingSourceId,
            source_id: readingSourceId,
            title: "Critical Chapter",
            sentence_count: 2,
            status: "not_started",
          },
        ]),
      );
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
            resume_anchor: { kind: "sentence", index: progress.currentIndex },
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
    case "/api/content/activity":
      await fulfillActivityReceipt(route);
      return true;
    case "/api/sentence-study/prefetch-collocations":
      await fulfillJson(route, {});
      return true;
    default:
      return fulfillIdleInteractionRoute(route, url);
  }
}

async function expectReadingReady(page: Page) {
  await expect(
    page.getByRole("button", { name: "Show WordWise hints" }),
  ).toBeVisible();
  await expect(page.getByTestId("reading-progress-conflict")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Keep server position", exact: true }),
  ).toHaveCount(0);
}

async function mockSourceToReadingApis(
  page: Page,
  override?: ApiRouteHandler,
  onLookup?: (value: Record<string, unknown>) => void,
) {
  const lookupTerms: string[] = [];
  const openedModes: Array<Record<string, unknown>> = [];
  const activityRequests: Array<Record<string, unknown>> = [];
  const progress = contentProgressProtocol(readingSourceId, 2, 0);
  const localLearning = learningProtocol([
    {
      domain: "study",
      target: readingSourceId,
      data: studyData(readingSourceId, 2),
      commands: ["reading.lookup"],
      onEvidence: ({ command }) => {
        if (command.type === "reading.lookup") onLookup?.(command.value);
      },
    },
  ]);

  await installAuthenticatedSession(page);
  await installStrictApiMock(
    page,
    "critical source reading",
    async (route, url) => {
      if (await override?.(route, url)) return true;
      if (await localLearning.handler(route, url)) return true;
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
          await fulfillActivityReceipt(route);
          return true;
        default:
          if (await fulfillReadingRuntimeRoute(route, url, progress))
            return true;
          return false;
      }
    },
  );

  return { activityRequests, lookupTerms, openedModes, localLearning };
}

async function mockBlockedSourceLibraryApis(page: Page) {
  const refreshRequests: Array<Record<string, unknown>> = [];
  const openRequests: Array<Record<string, unknown>> = [];
  let bookTitle = "Blocked Reading Book";

  await installAuthenticatedSession(page);
  await installStrictApiMock(
    page,
    "critical blocked source library",
    async (route, url) => {
      if (await fulfillCommonAuthenticatedRoute(route, url)) return true;

      switch (url.pathname) {
        case "/api/content/local-source-library":
          await fulfillJson(route, buildBlockedSourceLibrary(bookTitle));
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
          return fulfillIdleInteractionRoute(route, url);
      }
    },
  );

  return {
    openRequests,
    refreshRequests,
    renameBook: (title: string) => {
      bookTitle = title;
    },
  };
}

async function mockSentenceStudyApis(page: Page, summaryFailsOnce = false) {
  // The summary is now a durable local read, not a late study-highlights GET.
  if (summaryFailsOnce)
    await installStudySummaryReadFailure(page, sentenceStudySourceId, 2);
  const progressWrites: Array<Record<string, unknown>> = [];
  const records: Array<Record<string, unknown>> = [];
  const reviewEvidenceRequests: Array<Record<string, unknown>> = [];
  const simplifyRequests: Array<Record<string, unknown>> = [];
  const collocationRequests: Array<Record<string, unknown>> = [];
  const bookmark = contentProgressProtocol(sentenceStudySourceId, 2, null);
  // Retired direct study record/enrollment and vocabulary-log responses cannot
  // satisfy learning assertions: only exact durable command receipts do so.
  const localLearning = learningProtocol([
    {
      domain: "study",
      target: sentenceStudySourceId,
      data: studyData(sentenceStudySourceId, 2),
      commands: ["study.enroll", "study.record"],
      onEvidence: ({ command }) => {
        if (command.type === "study.enroll") {
          reviewEvidenceRequests.push(command.value!);
          return { id: "45707edb-f18f-4fec-9714-ae02bba504be" };
        }
        if (command.type === "study.record") records.push(command.value!);
      },
    },
  ]);

  await installAuthenticatedSession(page);
  await installStrictApiMock(
    page,
    "critical sentence study",
    async (route, url) => {
      if (await bookmark.handler(route, url)) {
        if (route.request().method() === "POST")
          progressWrites.push(await readJsonBody(route));
        return true;
      }
      if (await localLearning.handler(route, url)) return true;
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
        case "/api/content/continue":
          await fulfillJson(route, { items: [] });
          return true;
        case "/api/sentence-study/last-session":
          await fulfillJson(route, null);
          return true;
        case "/api/content/units/epub":
          expect(url.searchParams.get("item_id")).toBe(sentenceStudyItemId);
          expect(url.searchParams.get("include_status")).toBe("true");
          await fulfillJson(
            route,
            readingUnits(sentenceStudyItemId, [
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
            ]),
          );
          return true;
        case "/api/content/bundle":
        case "/api/content/reading/core":
        case "/api/content/reading/state":
          expect(url.searchParams.get("source_id")).toBe(sentenceStudySourceId);
          await fulfillReadingResponse(route, url, buildSentenceStudyBundle());
          return true;
        case "/api/content/activity":
          await fulfillActivityReceipt(route);
          return true;
        case "/api/sentence-study/detect-collocations":
          collocationRequests.push(await readJsonBody(route));
          await fulfillJson(route, { collocations: [] });
          return true;
        case "/api/sentence-study/prefetch-collocations":
          collocationRequests.push(await readJsonBody(route));
          await fulfillJson(route, { ok: true });
          return true;
        case "/api/sentence-study/simplify": {
          const input = await readJsonBody(route);
          simplifyRequests.push(input);
          const content =
            input.stage === 4
              ? "Details about the sentence and its context."
              : input.stage === 3
                ? "Context helps you understand."
                : "The surrounding information makes this sentence easier to understand.";
          await route.fulfill({
            contentType: "text/event-stream",
            body:
              `data: ${JSON.stringify({ type: "chunk", content })}\n\n` +
              `data: ${JSON.stringify({ type: "done", stage: input.stage })}\n\n`,
          });
          return true;
        }
        default:
          return fulfillIdleInteractionRoute(route, url);
      }
    },
  );

  return {
    localLearning,
    collocationRequests,
    progressWrites,
    records,
    reviewEvidenceRequests,
    simplifyRequests,
  };
}

test(
  "source library opens a local book into reading and performs lookup",
  { tag: "@smoke" },
  async ({ page }) => {
    await page.clock.install({ time: new Date("2026-06-29T12:00:00Z") });
    const { activityRequests, lookupTerms, openedModes } =
      await mockSourceToReadingApis(page);

    await page.goto("/library");

    await expect(
      page.getByRole("heading", { name: "Books", exact: true }),
    ).toBeVisible();
    await page
      .getByRole("button", { name: /Open Critical Reading Book details/ })
      .click();
    await expect(
      page.getByRole("heading", { name: "Critical Reading Book" }),
    ).toBeVisible();

    await page.locator("button", { hasText: "Reading" }).click();

    await expect(page).toHaveURL(/\/reading\?book_id=critical-book/);
    await page
      .getByRole("button", { name: /^Unit 01 Critical Chapter/ })
      .click();
    await expect(page).toHaveURL(
      /\/reading\?.*source_id=epub%3Acritical-book%3A0/,
    );
    await expect(
      page.getByRole("heading", { name: "Critical Reading Book" }),
    ).toBeVisible();
    await expect(page.getByText(/precise learner checked/)).toBeVisible();

    await page.locator('[data-word="precise"]').first().click();

    await expect.poll(() => lookupTerms).toContain("precise");
    // The attested saved open target replaces the old online shelf/open request.
    expect(openedModes).toEqual([]);
    await expect
      .poll(async () =>
        (await readCommittedBusinessRows(page, "library-items")).map(
          (row) => row.value,
        ),
      )
      .toContainEqual(
        expect.objectContaining({
          item_id: "critical-book",
          content_revision: interactionRevision,
          open_targets: expect.objectContaining({
            reading: expect.objectContaining({
              document_revision: interactionRevision,
            }),
          }),
        }),
      );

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
  },
);

test("dictionary source tabs remain horizontally reachable by pointer and keyboard", async ({
  page,
}) => {
  const sources = Array.from({ length: 6 }, (_, index) => ({
    source_id: index === 0 ? "free_ecdict" : `scroll_source_${index}`,
    display_name: `Dictionary ${index + 1}`,
    kind: "free",
    format: "sqlite",
    artifact_version: 1,
    status: "ready",
    capabilities: ["entry"],
    translation_languages: [],
    is_synthetic: false,
    license: { redistributable: true },
  }));
  await mockSourceToReadingApis(page, async (route, url) => {
    if (url.pathname === "/api/dictionary/sources") {
      await fulfillJson(route, {
        items: sources,
        runtime: {
          state: "ready",
          source_count: sources.length,
          queryable_source_count: sources.length,
          issues: [],
        },
      });
      return true;
    }
    if (url.pathname.startsWith("/api/dictionary/sources/lookup/")) {
      const results = sources.map((source) => ({
        source_id: source.source_id,
        source_record_hash: digestFixture([source.source_id]),
        word: "precise",
        found: true,
        entry: {
          source_id: source.source_id,
          word: "precise",
          headword: "precise",
          language: "en",
          definitions: [{ text: `Definition from ${source.display_name}` }],
        },
      }));
      await route.fulfill({
        contentType: "application/json",
        headers: retentionHeaders(
          `dictionary-lookup/precise/${url.searchParams.getAll("source_id").sort().join(",") || "all"}/v1`,
          digestFixture(
            results.map((result) => [
              result.source_id,
              result.source_record_hash,
            ]),
          ),
        ),
        body: JSON.stringify({ word: "precise", found: true, results }),
      });
      return true;
    }
    return false;
  });
  await page.addInitScript(
    (ids) => {
      localStorage.setItem(
        "user_settings",
        JSON.stringify({ enabledDictionarySourceIds: ids }),
      );
    },
    sources.map((source) => source.source_id),
  );
  await page.setViewportSize({ width: 390, height: 800 });
  const readingReady = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/content/reading/core",
  );
  await page.goto(`/reading?source_id=${encodeURIComponent(readingSourceId)}`);
  await readingReady;
  await expect(
    page.getByRole("button", { name: "Show WordWise hints" }),
  ).toBeVisible();
  await page.locator('[data-word="precise"]').first().click();
  const first = page.getByRole("button", { name: "Dictionary 1", exact: true });
  await expect(first).toBeVisible();
  const scroller = first.locator("..");
  expect(
    await scroller.evaluate(
      (element) => element.scrollWidth > element.clientWidth,
    ),
  ).toBe(true);
  await scroller.hover();
  await page.mouse.wheel(200, 0);
  await expect
    .poll(() => scroller.evaluate((element) => element.scrollLeft))
    .toBeGreaterThan(0);
  const last = page.getByRole("button", { name: "Dictionary 6", exact: true });
  await last.focus();
  await expect(last).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(
    page.getByText("Definition from Dictionary 6", { exact: true }),
  ).toBeVisible();
});

test("dictionary restores persisted definitions before held source and term validation, updates, and retries without duplicate logs", async ({
  page,
}) => {
  await page.clock.install({ time: new Date("2026-09-08T12:00:00Z") });
  let phase = "cold";
  let preparations = 0;
  let releasePreparation!: () => void;
  const preparationHeld = new Promise<void>((resolve) => {
    releasePreparation = resolve;
  });
  const reads: string[] = [];
  let releaseSources!: () => void, releaseTerm!: () => void;
  const sourcesHeld = new Promise<void>((done) => {
    releaseSources = done;
  });
  const termHeld = new Promise<void>((done) => {
    releaseTerm = done;
  });
  let progressIndex = 0;
  const {
    localLearning: { events: lookups, receipts },
  } = await mockSourceToReadingApis(
    page,
    async (route, url) => {
      if (
        url.pathname ===
        `/api/learning/local/prepare/study/${encodeURIComponent(readingSourceId)}`
      ) {
        preparations++;
        await preparationHeld;
        return false;
      }
      if (url.pathname === "/api/auth/refresh") {
        await fulfillJson(route, {
          access_token: e2eAccessToken,
          refresh_token: "e2e-refresh",
          token_type: "bearer",
          expires_in: 3600,
        });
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
          const sourceRecordHash = digestFixture([
            "precise",
            requestedPhase === "cold" ? "saved" : "updated",
          ]);
          await route.fulfill({
            headers: retentionHeaders(
              `dictionary-lookup/precise/${url.searchParams.getAll("source_id").sort().join(",") || "all"}/v1`,
              digestFixture([["free_ecdict", sourceRecordHash]]),
            ),
            json: {
              word: "precise",
              found: true,
              results: [
                {
                  source_id: "free_ecdict",
                  source_record_hash: sourceRecordHash,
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
            },
          });
        }
        return true;
      }
      if (
        url.pathname === "/api/content/reading/core" ||
        url.pathname === "/api/content/reading/state"
      ) {
        const bundle = buildReadingBundle();
        await fulfillReadingResponse(route, url, {
          ...bundle,
          metadata: {
            ...bundle.metadata,
            content_profile: "mixed",
            capabilities: { supports_sentence_study: false },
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
          document_revision: interactionRevision,
          content_version: "a".repeat(64),
          progress_version: "b".repeat(64),
          progress: {
            source_type: "epub",
            source_id: readingSourceId,
            document_revision: interactionRevision,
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
        assertSentenceAnchor(body.anchor, 2);
        progressIndex = body.anchor.index;
        await fulfillJson(route, {
          source_type: "epub",
          source_id: readingSourceId,
          document_revision: interactionRevision,
          anchor: body.anchor,
          progress_version: "b".repeat(64),
          updated_at: null,
          is_completed: false,
        });
        return true;
      }
      return false;
    },
    (value) => {
      expect(value).toMatchObject({
        learning_language: "en",
        content_language: "en",
        source_type: "epub",
        source_id: readingSourceId,
        sentence_index: 0,
        context_sentence: readingSentence,
        item_type: "word",
        word: "precise",
      });
    },
  );
  const open = async () => {
    await expectReadingReady(page);
    await page.locator('[data-word="precise"]').first().click();
  };
  await page.goto(`/reading?source_id=${encodeURIComponent(readingSourceId)}`);
  // The first definition must not wait for Study preparation, nor may its
  // lookup be lost or duplicated when the prepared revision finally arrives.
  try {
    await open();
    await expect(
      page.getByText("Saved precise definition", { exact: true }),
    ).toBeVisible();
    await expect.poll(() => preparations).toBeGreaterThan(0);
    expect(lookups).toHaveLength(0);
  } finally {
    releasePreparation();
  }
  await expect.poll(() => lookups).toHaveLength(1);
  await expect(page.locator('[data-word="precise"]').first()).toHaveAttribute(
    "data-lexical-highlight",
    "true",
  );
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
    // Source and term revalidation run concurrently; both must be held once.
    const heldReads = () =>
      reads.filter((read) => read.startsWith("held:")).sort();
    await expect.poll(heldReads).toEqual(["held:sources", "held:term"]);
    await expect.poll(() => lookups).toHaveLength(2);
    releaseTerm();
    await expect(
      page.getByText("Updated precise definition", { exact: true }),
    ).toBeVisible();
    expect(lookups).toHaveLength(2);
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
    await expect.poll(() => lookups).toHaveLength(3);
    phase = "denied";
    await page.getByRole("button", { name: "Close dictionary" }).click();
    await open();
    await expect(
      page.getByText("Updated precise definition", { exact: true }),
    ).toHaveCount(0);
    await expect(page.getByText("Couldn't load definitions.")).toBeVisible();
    await expect.poll(() => lookups).toHaveLength(4);
    phase = "recovered";
    await page.getByRole("button", { name: "Try again", exact: true }).click();
    await expect(
      page.getByText("Updated precise definition", { exact: true }),
    ).toBeVisible();
    // Four distinct opens, one vocabulary record, no new operation on Retry.
    expect(heldReads()).toEqual(["held:sources", "held:term"]);
    expect(lookups).toHaveLength(4);
    const [first, ...duplicates] = Array.from(
      receipts.values(),
      ({ result }) => result,
    );
    expect(first).toMatchObject({ id: expect.any(Number), status: "logged" });
    expect(duplicates).toMatchObject(
      Array(3).fill({ id: first.id, status: "duplicate_skipped" }),
    );
  } finally {
    releaseSources();
    releaseTerm();
  }
});

test("Reading double gestures master saved words and phrases without lookup and retry failed mastery", async ({
  page,
}) => {
  const logs: string[] = [];
  const successfulMastery: Array<
    Pick<SetLexicalMasteryRequest, "text" | "mastered">
  > = [];
  const known = new Set<string>();
  let failMastery = false;
  await installBusinessWriteFailure(page);
  const { lookupTerms } = await mockSourceToReadingApis(
    page,
    async (route, url) => {
      if (url.pathname === "/api/learning/highlight-state") {
        await fulfillJson(route, {
          schema_version: 3,
          learning_language: "en",
          revision: `v3:sha256:${"b".repeat(64)}`,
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
      if (url.pathname === "/api/reading/wordwise") {
        const items = await readWordWiseItems(route);
        await fulfillJson(route, {
          items: items.map(({ id }) => ({ id, status: "unavailable" })),
        });
        return true;
      }
      if (url.pathname === "/api/vocabulary/mastery") {
        const body = await readJsonBody<SetLexicalMasteryRequest>(route);
        expect(route.request().method()).toBe("PUT");
        expect(body.operation_id).toMatch(/^[a-zA-Z0-9:_-]{1,200}$/);
        expect(body.learning_language).toBe("en");
        if (typeof body.text !== "string" || typeof body.mastered !== "boolean")
          throw new Error("Expected mastery text and a boolean mastered flag");
        expect(body.item_type).toBe(
          body.text.includes(" ") ? "phrase" : "word",
        );
        if (failMastery) {
          await fulfillJson(route, { detail: "private failure" }, 503);
        } else {
          if (body.mastered) known.add(body.text);
          else known.delete(body.text);
          successfulMastery.push({ text: body.text, mastered: body.mastered });
          await fulfillJson(route, {
            operation_id: body.operation_id,
            learning_language: "en",
            canonical_text: body.text,
            item_type: body.item_type,
            mastered: body.mastered,
          });
        }
        return true;
      }
      return false;
    },
    (value) => logs.push(String(value.word)),
  );
  await page.goto(`/reading?source_id=${encodeURIComponent(readingSourceId)}`);
  const word = (text: string) => page.locator(`[data-word="${text}"]`).first();
  await expect(word("precise")).toHaveAttribute(
    "data-lexical-highlight",
    "true",
  );
  await word("precise").dblclick();
  await expect
    .poll(() => successfulMastery)
    .toEqual([{ text: "precise", mastered: true }]);
  await expect(word("precise")).not.toHaveAttribute(
    "data-lexical-highlight",
    "true",
  );
  // Network failure no longer rejects an accepted local mastery. Exercise the
  // actual durable write boundary so Retry cannot fabricate a successful save.
  failMastery = true;
  await setBusinessWriteFailure(page, true);
  await word("every clue").dblclick({ modifiers: ["Meta"] });
  const retry = page.getByRole("button", { name: "Try again", exact: true });
  await expect(retry).toBeVisible();
  await expect(word("every clue")).toHaveAttribute(
    "data-lexical-highlight",
    "true",
  );
  failMastery = false;
  await setBusinessWriteFailure(page, false);
  await retry.click();
  await expect.poll(() => known.has("every clue")).toBe(true);
  await expect(
    page.locator('[data-word="every clue"][data-lexical-highlight="true"]'),
  ).toHaveCount(0);
  expect(successfulMastery).toEqual([
    { text: "precise", mastered: true },
    { text: "every clue", mastered: true },
  ]);
  expect(logs).toEqual([]);
  expect(lookupTerms).toEqual([]);
  await expect(page.getByRole("dialog")).toHaveCount(0);

  await page.getByRole("button", { name: "Marker mode off" }).click();
  await word("learner").dblclick();
  await expect.poll(() => logs).toEqual(["learner"]);
  expect(known.has("learner")).toBe(false);
  await page.getByRole("button", { name: "Marker mode on" }).click();
  // macOS treats Control+click as a context-menu gesture, not a primary click.
  await word("checked").dblclick({ modifiers: ["ControlOrMeta"] });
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
          schema_version: 1,
          revision,
          preferences,
          field_updated_at: {},
          updated_at: null,
        });
        return true;
      }
      if (url.pathname === "/api/learning/highlight-state") {
        await fulfillJson(route, {
          schema_version: 3,
          learning_language: "en",
          revision: `v3:sha256:${"a".repeat(64)}`,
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
        const items = await readWordWiseItems(route);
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
      return false;
    },
    (value) => marks.push(String(value.word)),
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
    page.getByRole("alert").filter({
      hasText: "Hints unavailable. Highlights unchanged.",
    }),
  ).toBeVisible();
  await expect(page.getByText("private provider address")).toHaveCount(0);
  expect(marks).toEqual([]);
  expect(lookupTerms).toEqual([]);
  failHints = false;
  await page
    .locator("header")
    .filter({ has: toggle })
    .getByRole("button", { name: "Try again", exact: true })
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
    await expectReadingReady(page);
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
    .click({ modifiers: ["ControlOrMeta"] });
  await page
    .locator('[data-collocation="true"]')
    .first()
    .click({ modifiers: ["ControlOrMeta"] });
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
      const sentence = node.closest<HTMLElement>(
        ":has(> [data-wordwise-hints])",
      )!;
      sentence.style.fontSize = "32px";
      sentence.closest<HTMLElement>(
        ".reading-wordwise-paragraph",
      )!.style.maxWidth = "110px";
    });
  await toggle.click();
  await expect
    .poll(() =>
      page.locator('[data-wordwise-tip="every clue"]').evaluate((label) => {
        const sentence = label.closest("[data-wordwise-hints]")!.parentElement!;
        const target = sentence.querySelector('[data-word="every clue"]')!;
        const fragments = [...target.getClientRects()];
        const lastBottom = Math.max(...fragments.map((rect) => rect.bottom));
        const tip = label.getBoundingClientRect();
        const bounds = sentence.getBoundingClientRect();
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
      const items = await readWordWiseItems(route);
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
          const sentence = node.closest<HTMLElement>(
            ":has(> [data-wordwise-hints])",
          )!;
          sentence.style.fontSize = `${fontSize}px`;
          sentence.style.textAlign = term === "rebelling" ? "right" : "left";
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
            const sentence = label.closest(
              "[data-wordwise-hints]",
            )!.parentElement!;
            const target = sentence.querySelector(`[data-word="${term}"]`)!;
            const word = target.getBoundingClientRect();
            const bounds = sentence.getBoundingClientRect();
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
  const { openRequests, refreshRequests, renameBook } =
    await mockBlockedSourceLibraryApis(page);

  await page.goto("/library");

  await expect(
    page.getByRole("heading", { name: "Books", exact: true }),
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
  await expect(
    page.getByRole("button", { name: /Open Blocked Reading Book/ }),
  ).toBeVisible();
  renameBook("Renamed Blocked Book");
  await page.getByRole("button", { name: "Refresh shelf" }).click();

  await expect(
    page.getByRole("button", { name: /Open Renamed Blocked Book/ }),
  ).toBeVisible();
  expect(refreshRequests).toEqual([]);
  expect(openRequests).toEqual([]);
});

test("sentence study retries only the accepted bookmark after disk failure and waits for its commit before cold reopening", async ({
  page,
}) => {
  const { records } = await mockSentenceStudyApis(page, false);
  await page.goto(
    `/sentence-study?source_id=${encodeURIComponent(sentenceStudySourceId)}`,
  );
  await expect(page.getByText("1 / 2")).toBeVisible();
  await installCanonicalBookmarkWriteControl(page);
  await setCanonicalBookmarkWriteMode(page, "fail");
  await page.getByRole("button", { name: "Got it", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Try again", exact: true }),
  ).toBeVisible();
  await expect(page.getByText("1 / 2")).toBeVisible();
  await expect.poll(() => records).toHaveLength(1);
  expect(
    (
      await readCanonicalBookmark(
        page,
        sentenceStudySourceId,
        interactionRevision,
      )
    ).anchor.index,
  ).toBe(0);
  await expect(page.getByText("Fixture disk full")).toHaveCount(0);

  await setCanonicalBookmarkWriteMode(page, "hold");
  await page.getByRole("button", { name: "Try again", exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(() => {
        const { __interactionBookmarkWrite: state }: InteractionWindow = window;
        if (!state) throw new Error("Bookmark write control not installed");
        return state.attempts;
      }),
    )
    .toBe(2);
  await expect(page.getByText("1 / 2")).toBeVisible();
  expect(records).toHaveLength(1);
  expect(
    (
      await readCanonicalBookmark(
        page,
        sentenceStudySourceId,
        interactionRevision,
      )
    ).anchor.index,
  ).toBe(0);
  await setCanonicalBookmarkWriteMode(page, "normal", true);
  await expect(page.getByText("2 / 2")).toBeVisible();
  expect(
    (
      await readCanonicalBookmark(
        page,
        sentenceStudySourceId,
        interactionRevision,
      )
    ).anchor.index,
  ).toBe(1);
  expect(records).toHaveLength(1);

  await page.reload();
  await expect(page.getByText("2 / 2")).toBeVisible();
  await expect(page.getByText(sentenceStudySentences[1])).toBeVisible();
  expect(records).toHaveLength(1);
});

for (const summaryFailsOnce of [false, true]) {
  test(`sentence study completes an article with in-place sentence help${summaryFailsOnce ? " and retries only the failed summary" : ""}`, async ({
    page,
  }) => {
    const {
      collocationRequests,
      records,
      reviewEvidenceRequests,
      simplifyRequests,
      localLearning,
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

    const actions = page.locator("footer").getByRole("button");
    await expect(actions).toHaveCount(2);
    expect(simplifyRequests).toHaveLength(0);
    await page.getByRole("button", { name: "Don’t get it" }).click();

    const popup = page.getByRole("dialog", { name: "Sentence help" });
    await expect(popup.getByText(sentenceStudySentences[0])).toBeVisible();
    await expect(
      popup.getByText(
        "The surrounding information makes this sentence easier to understand.",
      ),
    ).toBeVisible();
    await popup.getByRole("button", { name: "Simplify" }).click();
    await expect(
      popup.getByText("Context helps you understand."),
    ).toBeVisible();
    await popup.getByRole("button", { name: "Deep dive" }).click();
    await expect(
      popup.getByText("Details about the sentence and its context."),
    ).toBeVisible();
    await expect(
      popup.getByRole("button", { name: /still unclear|got it/i }),
    ).toHaveCount(0);
    expect(records).toHaveLength(0);
    await expect
      .poll(() => reviewEvidenceRequests)
      .toEqual([
        {
          source_id: sentenceStudySourceId,
          learning_language: "en",
          content_language: "en",
          sentence_index: 0,
          sentence_text: sentenceStudySentences[0],
          reason: "sentence_unclear",
          highlighted_items: [],
          difficulty_type: "meaning",
        },
      ]);
    expect(simplifyRequests).toEqual(
      [
        [1, "contextual"],
        [3, "meaning"],
        [4, "meaning"],
      ].map(([stage, simplify_type]) => ({
        sentence: sentenceStudySentences[0],
        simplify_type,
        workflow: "review",
        stage,
        learning_language: "en",
        content_language: "en",
        explanation_locale: "en-US",
        next_sentence: sentenceStudySentences[1],
        cache_only: true,
      })),
    );

    await popup.getByRole("button", { name: "Close", exact: true }).click();
    await expect(popup).toHaveCount(0);
    await expect(page.getByText("1 / 2")).toBeVisible();
    await expect(actions).toHaveCount(2);
    await page.getByRole("button", { name: "Got it", exact: true }).click();

    await expect(page.getByText("2 / 2")).toBeVisible();
    await expect(page.getByText(sentenceStudySentences[1])).toBeVisible();
    await expect
      .poll(async () =>
        (await readCommittedBusinessRows(page, "review-items")).map(
          (row) => row.value,
        ),
      )
      .toContainEqual(
        expect.objectContaining({
          snapshot: expect.objectContaining({
            domain: "study",
            target: sentenceStudySourceId,
            content_revision: interactionRevision,
          }),
          data: expect.objectContaining({
            studied_indexes: [0],
            progress: expect.objectContaining({
              studied_count: 1,
              current_index: 1,
            }),
          }),
        }),
      );
    await expect
      .poll(() =>
        records.some(
          (record) =>
            record.initial_response === "unclear" &&
            record.unclear_choice === "meaning" &&
            record.sentence_index === 0 &&
            record.sentence_text === sentenceStudySentences[0] &&
            record.simplified_response === "got_it" &&
            !("max_simplify_stage" in record) &&
            (record.interaction_events as Array<{ mode: string }>)
              .map(({ mode }) => mode)
              .join(",") === "default,simple,deep",
        ),
      )
      .toBe(true);

    await page.getByRole("button", { name: "Got it", exact: true }).click();

    if (summaryFailsOnce) {
      await expect(
        page.getByText(
          "The study summary couldn't be loaded. Please try again.",
        ),
      ).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Got it", exact: true }),
      ).toHaveCount(0);
      await expect(page.getByText("50%", { exact: true })).toHaveCount(0);
      // The injected outage also blocks the outbox from reading its pending
      // operation. Re-enable storage before checking for remote delivery.
      const attempts = await page.evaluate(() => {
        const { __interactionSummaryReadFailure: state }: InteractionWindow =
          window;
        if (!state)
          throw new Error("Summary read failure control not installed");
        state.enabled = false;
        return state.attempts;
      });
      expect(attempts).toBeGreaterThan(0);
    }
    const finalReceipt = () => {
      const record = localLearning.events.find(
        ({ command }) =>
          command.type === "study.record" && command.value.sentence_index === 1,
      );
      return record && localLearning.receipts.get(record.operation_id);
    };
    await expect.poll(finalReceipt).toMatchObject({
      command_type: "study.record",
      basis: expect.any(String),
    });
    const acceptedBasis = finalReceipt()!.basis;
    if (summaryFailsOnce) {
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
    // Neither an optimistic projection nor receipt creation proves delivery.
    // Retry must leave the exact final acknowledgement and no queued writes.
    await expect
      .poll(() => readCommittedBusinessRows(page, "review-items"))
      .toContainEqual(
        expect.objectContaining({
          pendingOperation: null,
          operationCount: 0,
          value: expect.objectContaining({
            head: null,
            acceptedBasis,
            snapshot: expect.objectContaining({
              domain: "study",
              learning_language: "en",
              target: sentenceStudySourceId,
              content_revision: interactionRevision,
            }),
            data: expect.objectContaining({
              studied_indexes: [0, 1],
              progress: expect.objectContaining({
                studied_count: 2,
                clear_count: 1,
                unclear_count: 1,
                current_index: 2,
              }),
            }),
          }),
        }),
      );
    expect(
      localLearning.events.filter(
        ({ command }) => command.type === "study.record",
      ),
    ).toHaveLength(2);
    expect(records).toHaveLength(2);
    expect(records).toContainEqual(
      expect.objectContaining({
        initial_response: "clear",
        sentence_index: 1,
        sentence_text: sentenceStudySentences[1],
      }),
    );
  });
}
