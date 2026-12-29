import { expect, test } from "@playwright/test";
import {
  retainedReadingHeaders,
  readRetainedContent,
  readCommittedLocalData,
} from "./helpers/retainedContent";
import {
  cacheRouteReady,
  reloadWithControlledCacheRestoration,
} from "./helpers/clientCache";
import {
  assertSentenceAnchor,
  readCanonicalBookmark,
} from "./helpers/interactionLocalData";
import { createStudyPreparation } from "./helpers/studyPreparation";
import {
  e2eAccessToken,
  fulfillCommonAuthenticatedRoute,
  fulfillNavBootstrapRoute,
  fulfillReadingBookRoute,
  installAuthenticatedSession,
  installStrictApiMock,
  readJsonBody,
} from "./helpers/apiMock";

test("Reading restores IndexedDB text before live progress, restores without a zero write, and retires forbidden content", async ({
  page,
}) => {
  await page.clock.install();
  await installAuthenticatedSession(page);
  const id = "epub:cached-reader:0";
  const revision = "a".repeat(64);
  const sentences = Array.from(
    { length: 30 },
    (_, index) =>
      `Paragraph ${index + 1} gives careful readers enough context to understand the unfamiliar expressions and continue their reading practice.`,
  );
  const identity = {
    requested_source_id: id,
    id,
    source_type: "epub",
    core_revision: revision,
  };
  const core = {
    ...identity,
    title: "Persisted reading chapter",
    full_text: sentences.join(" "),
    sentence_count: sentences.length,
    blocks: sentences.flatMap((text, index) => [
      // Keep the retained image in the restored viewport's virtualized window.
      // The original cursor and image-presence assertions must both be real.
      ...(index === 18
        ? [
            {
              type: "image",
              image_path: "Images/panel.png",
              image_width: 32,
              image_height: 32,
              alt: "Versioned panel",
            },
          ]
        : []),
      { type: "paragraph", text, sentences: [text] },
    ]),
    metadata: {
      artifact_key: revision,
      filename: "cached-reader.epub",
      source_item_id: "cached-reader",
      content_profile: "prose",
      progress_unit: "sentence",
      toc: [],
    },
  };
  const state = {
    ...identity,
    study_highlights: [],
    unclear_sentences: [],
    metadata: { resume_anchor: { kind: "sentence", index: 18 } },
    reader_bootstrap: {
      schema_version: 1,
      navigation: { previous: null, next: null },
      lookup: { count: 0, capped: false },
      revisions: { core: revision, study: "content:1" },
    },
  };
  const preparedStudy = createStudyPreparation(
    id,
    revision,
    sentences.length,
    0,
  );
  let phase = "cold";
  let releaseCore!: () => void,
    releaseState!: () => void,
    releaseProgress!: () => void;
  const coreBarrier = new Promise<void>((done) => {
    releaseCore = done;
  });
  const stateBarrier = new Promise<void>((done) => {
    releaseState = done;
  });
  const progressBarrier = new Promise<void>((done) => {
    releaseProgress = done;
  });
  let heldProgressReads = 0;
  const heldCoreValidators: (string | undefined)[] = [];
  const reads: Array<{ phase: string; lane: "core" | "state" }> = [];
  const progressWrites: Array<{ phase: string; index: number }> = [];
  await installStrictApiMock(page, "Reading cache", async (route, url) => {
    if (
      await fulfillReadingBookRoute(
        route,
        url,
        "cached-reader",
        "Cached reader",
      )
    )
      return true;
    if (url.pathname === "/api/content/asset") {
      expect(url.searchParams.get("document_revision")).toBe(revision);
      await route.fulfill({
        contentType: "image/png",
        body: Buffer.from(
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jF5kAAAAASUVORK5CYII=",
          "base64",
        ),
      });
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
    if (url.pathname === "/api/content/reading/core") {
      expect(route.request().method()).toBe("GET");
      expect(url.searchParams.get("source_id")).toBe(id);
      const variant = url.searchParams.get("include_sentences");
      expect(["false", "true"]).toContain(variant);
      const includeSentences = variant === "true";
      // The Reading neighbor recipe can prepare Study's separate representation.
      // Hold and count the reader's block-text validation, not that preparation.
      if (!includeSentences) {
        reads.push({ phase, lane: "core" });
        if (phase === "held") {
          heldCoreValidators.push(route.request().headers()["if-none-match"]);
          await coreBarrier;
        }
      }
      if (phase === "denied") {
        await route.fulfill({ status: 403, json: {} });
        return true;
      }
      await route.fulfill({
        headers: retainedReadingHeaders(id, revision, includeSentences),
        json: {
          ...core,
          ...(includeSentences
            ? { sentences: sentences.map((text, index) => ({ text, index })) }
            : {}),
        },
      });
      return true;
    }
    if (
      url.pathname ===
      `/api/learning/local/prepare/study/${encodeURIComponent(id)}`
    ) {
      expect(route.request().method()).toBe("GET");
      await route.fulfill({ json: preparedStudy.snapshot() });
      return true;
    }
    if (url.pathname === "/api/content/reading/state") {
      const requestedPhase = phase;
      reads.push({ phase: requestedPhase, lane: "state" });
      if (requestedPhase === "held") await stateBarrier;
      await route.fulfill({
        status:
          requestedPhase === "denied"
            ? 403
            : requestedPhase === "refresh-failed"
              ? 503
              : 200,
        headers: { "cache-control": "no-store" },
        json: ["denied", "refresh-failed"].includes(requestedPhase)
          ? {}
          : state,
      });
      return true;
    }
    if (url.pathname === "/api/content/progress/resolve") {
      expect(route.request().method()).toBe("GET");
      expect(url.searchParams.get("source_id")).toBe(id);
      if (phase === "held") {
        heldProgressReads++;
        await progressBarrier;
      }
      await route.fulfill({
        json: {
          requested_source_id: id,
          source_type: "epub",
          source_id: id,
          document_revision: revision,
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
      expect(route.request().method()).toBe("POST");
      const body = await readJsonBody<{
        source_id: string;
        anchor: { kind: string; index: number };
      }>(route);
      expect(body.source_id).toBe(id);
      assertSentenceAnchor(body.anchor, sentences.length);
      progressWrites.push({ phase, index: body.anchor.index });
      state.metadata.resume_anchor.index = body.anchor.index;
      await route.fulfill({
        json: {
          source_type: "epub",
          source_id: id,
          document_revision: revision,
          progress_version: "b".repeat(64),
          anchor: body.anchor,
          updated_at: null,
        },
      });
      return true;
    }
    if (url.pathname === "/api/content/progress") {
      expect(route.request().method()).toBe("PUT");
      const body = await readJsonBody<{
        anchor: { kind: "sentence"; index: number };
      }>(route);
      assertSentenceAnchor(body.anchor, sentences.length);
      progressWrites.push({ phase, index: body.anchor.index });
      state.metadata.resume_anchor.index = body.anchor.index;
      await route.fulfill({
        json: {
          source_type: "epub",
          source_id: id,
          anchor: body.anchor,
          is_completed: false,
        },
      });
      return true;
    }
    if (
      url.pathname === "/api/content/activity" ||
      url.pathname === "/api/sentence-study/prefetch-collocations"
    ) {
      await route.fulfill({ json: {} });
      return true;
    }
    if (url.pathname === "/api/vocabulary/logs") {
      await route.fulfill({ json: [] });
      return true;
    }
    if (url.pathname === "/api/sentence-study/detect-collocations-batch") {
      const body = await readJsonBody<{ sentences?: string[] }>(route);
      await route.fulfill({
        json: {
          results: Object.fromEntries(
            (body.sentences ?? []).map((sentence) => [sentence, []]),
          ),
        },
      });
      return true;
    }
    if (
      [
        "/api/content/catalog/epub",
        "/api/content/catalog/plain_text",
        "/api/content/catalog/comic",
      ].includes(url.pathname)
    ) {
      await route.fulfill({ json: { items: [] } });
      return true;
    }
    if (url.pathname === "/api/content/units/epub") {
      await route.fulfill({ json: { units: [] } });
      return true;
    }
    if (await fulfillCommonAuthenticatedRoute(route, url)) return true;
    return fulfillNavBootstrapRoute(route, url);
  });
  await page.goto(`/reading?source_id=${encodeURIComponent(id)}`);
  await expect(
    page.getByRole("button", { name: "Show WordWise hints" }),
  ).toBeVisible(cacheRouteReady);
  await expect(
    page.locator('[data-sentence-idx="18"]').first(),
  ).toBeInViewport();
  await expect
    .poll(async () =>
      (await readRetainedContent(page, "reading-core")).some(
        (row) => row.value.requested_source_id === id && !row.value.sentences,
      ),
    )
    .toBe(true);
  await expect
    .poll(() => readCanonicalBookmark(page, id, revision))
    .toMatchObject({ anchor: { kind: "sentence", index: 18 }, pending: false });
  await expect
    .poll(async () =>
      (await readCommittedLocalData(page)).records.some(
        (row) => row.id === "reading:active",
      ),
    )
    .toBe(true);
  // Age the saved chapter with the reader closed. Advancing the old document's
  // timers can otherwise start a neighbor read during the new entry's validation.
  const restartUrl = page.url();
  await page.goto("about:blank");
  await page.clock.fastForward(60 * 60_000 + 1_000);
  phase = "held";
  try {
    await reloadWithControlledCacheRestoration(
      page,
      () => heldProgressReads > 0,
      true,
      { restartUrl },
    );
    // Let the bookmark's bounded online reconciliation window expire without
    // returning its response. The committed device anchor must admit the reader.
    await page.clock.fastForward(2_000);
    const opening = page.getByRole("status", {
      name: "Opening reading chapter",
    });
    await expect(
      page.getByRole("button", { name: "Show WordWise hints" }),
    ).toBeVisible();
    await expect(opening).toHaveCount(0);
    await expect(page.getByTestId("reading-cached-preview")).toHaveCount(0);
    await expect(
      page.locator('[data-sentence-idx="18"]').first(),
    ).toBeInViewport();
    await expect(
      page.getByRole("img", { name: "Versioned panel" }),
    ).toBeAttached();
    await expect
      .poll(() =>
        reads
          .filter((read) => read.phase === "held")
          .map((read) => read.lane)
          .sort(),
      )
      .toEqual(["core", "state"]);
    expect(heldCoreValidators).toEqual([
      retainedReadingHeaders(id, revision, false).ETag,
    ]);
    // The exiting page may flush its last cursor during reload. Restoring the
    // new entry with every live reply held is not new reading progress.
    const writesAtReady = progressWrites.length;
    await page.clock.runFor(1_200);
    expect(progressWrites).toHaveLength(writesAtReady);
    await expect(
      page.getByRole("button", { name: "Show WordWise hints" }),
    ).toBeVisible();
    expect(progressWrites.some((write) => write.index === 0)).toBe(false);
    releaseCore();
    await expect(opening).toHaveCount(0);
    releaseState();
    releaseProgress();
    await expect(opening).toHaveCount(0);
    await expect(
      page
        .locator(`[data-sentence-idx="${state.metadata.resume_anchor.index}"]`)
        .first(),
    ).toBeInViewport();
    await page.clock.runFor(2_000);
    expect(progressWrites.some((write) => write.index === 0)).toBe(false);
  } finally {
    releaseCore();
    releaseState();
    releaseProgress();
  }
  phase = "refresh-failed";
  // Headless Chromium keeps both tabs visible. Match the real document event's
  // bubbling, so the browser focus owner on window receives this notification.
  await page.evaluate(() =>
    document.dispatchEvent(new Event("visibilitychange", { bubbles: true })),
  );
  await expect
    .poll(() =>
      reads.some(
        (read) => read.phase === "refresh-failed" && read.lane === "state",
      ),
    )
    .toBe(true);
  await expect(
    page.getByText(
      "We couldn't update your reading details. You can keep reading. Try again.",
    ),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Show WordWise hints" }),
  ).toBeVisible();
  await expect(
    page
      .locator(`[data-sentence-idx="${state.metadata.resume_anchor.index}"]`)
      .first(),
  ).toBeInViewport();
  phase = "recovered";
  await page.clock.fastForward(31_000);
  await page.context().setOffline(true);
  await page.context().setOffline(false);
  await expect
    .poll(() =>
      reads.some((read) => read.phase === "recovered" && read.lane === "state"),
    )
    .toBe(true);
  await expect(
    page.getByRole("button", { name: "Show WordWise hints" }),
  ).toBeVisible();
  phase = "denied";
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect
    .poll(() => reads.filter((read) => read.phase === "denied"))
    .toEqual([{ phase: "denied", lane: "state" }]);
  await expect
    .poll(async () =>
      (await readRetainedContent(page, "reading-core")).filter(
        (row) => row.value.requested_source_id === id,
      ),
    )
    .toEqual([]);
  await expect(page.getByTestId("reading-cached-preview")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Show WordWise hints" }),
  ).toHaveCount(0);
  await expect(page.getByText(sentences[0], { exact: true })).toHaveCount(0);
  await page.clock.fastForward(120_000);
  expect(reads.filter((read) => read.phase === "denied")).toHaveLength(1);
});

test("continuous image reading restores adjacent IndexedDB chapters while their validation is held", async ({
  page,
}) => {
  await page.clock.install();
  await installAuthenticatedSession(page);
  const id = (index: number) => `epub:cached-pages@u3:${index}`;
  const revision = "c".repeat(64);
  const toc = [0, 1].map((index) => ({
    id: String(index),
    title: `Saved pages ${index + 1}`,
    source_id: id(index),
  }));
  const identity = (index: number) => ({
    requested_source_id: id(index),
    id: id(index),
    source_type: "epub",
    core_revision: revision,
  });
  const core = (index: number) => ({
    ...identity(index),
    title: toc[index].title,
    full_text: "",
    sentence_count: 0,
    blocks: [
      ...(index === 0
        ? [
            {
              type: "image",
              image_path: "Images/front.png",
              image_width: 600,
              image_height: 800,
              page_index: 0,
              alt: "Opening panel",
            },
          ]
        : []),
      {
        type: "image",
        image_path: `Images/${index}.png`,
        image_width: 600,
        image_height: 800,
        page_index: index === 0 ? 1 : 0,
        alt: `Panel ${index + 1}`,
      },
    ],
    metadata: {
      artifact_key: revision,
      filename: "cached-pages.epub",
      source_item_id: "cached-pages",
      content_profile: "image_pages",
      progress_unit: "page",
      toc,
    },
  });
  const preparedStudy = [0, 1].map((index) =>
    createStudyPreparation(id(index), revision, 0),
  );
  let phase = "cold";
  const reads: Array<{ phase: string; lane: string; id: string | null }> = [];
  const assets: Array<string | null> = [];
  let release!: () => void;
  const held = new Promise<void>((done) => {
    release = done;
  });
  await installStrictApiMock(
    page,
    "continuous Reading cache",
    async (route, url) => {
      if (
        await fulfillReadingBookRoute(
          route,
          url,
          "cached-pages",
          "Cached pages",
        )
      )
        return true;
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
      if (url.pathname === "/api/content/reading/core") {
        const sourceId = url.searchParams.get("source_id");
        const includeSentences = url.searchParams.get("include_sentences");
        expect(["false", "true"]).toContain(includeSentences);
        reads.push({
          phase,
          lane: includeSentences === "true" ? "study-core" : "core",
          id: sourceId,
        });
        const index = sourceId === id(0) ? 0 : 1;
        if (phase === "warm" && index === 1) await held;
        expect(route.request().method()).toBe("GET");
        expect([id(0), id(1)]).toContain(sourceId);
        await route.fulfill({
          json: {
            ...core(index),
            ...(includeSentences === "true" ? { sentences: [] } : {}),
          },
          headers: retainedReadingHeaders(
            id(index),
            revision,
            includeSentences === "true",
          ),
        });
        return true;
      }
      const studyIndex = [0, 1].find(
        (index) =>
          url.pathname ===
          `/api/learning/local/prepare/study/${encodeURIComponent(id(index))}`,
      );
      if (studyIndex !== undefined) {
        expect(route.request().method()).toBe("GET");
        await route.fulfill({ json: preparedStudy[studyIndex].snapshot() });
        return true;
      }
      if (url.pathname === "/api/content/reading/state") {
        const sourceId = url.searchParams.get("source_id");
        reads.push({ phase, lane: "state", id: sourceId });
        const index = sourceId === id(0) ? 0 : 1;
        await route.fulfill({
          json: {
            ...identity(index),
            study_highlights: [],
            unclear_sentences: [],
            metadata: {
              resume_anchor: { kind: "page", index: index === 0 ? 1 : 0 },
            },
            reader_bootstrap: {
              schema_version: 1,
              navigation: { previous: null, next: null },
              lookup: { count: 0, capped: false },
              revisions: { core: revision, study: "content:1" },
            },
          },
        });
        return true;
      }
      if (url.pathname === "/api/content/asset") {
        assets.push(url.searchParams.get("source_id"));
        expect(url.searchParams.get("document_revision")).toBe(revision);
        await route.fulfill({
          contentType: "image/png",
          body: Buffer.from(
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jF5kAAAAASUVORK5CYII=",
            "base64",
          ),
        });
        return true;
      }
      if (url.pathname === "/api/content/progress/resolve") {
        expect(route.request().method()).toBe("GET");
        const sourceId = url.searchParams.get("source_id");
        expect([id(0), id(1)]).toContain(sourceId);
        expect(url.searchParams.get("anchor_kind")).toBe("page");
        const index = sourceId === id(0) ? 0 : 1;
        await route.fulfill({
          json: {
            requested_source_id: sourceId,
            source_type: "epub",
            source_id: sourceId,
            document_revision: revision,
            anchor: {
              kind: "page",
              index: Number(url.searchParams.get("anchor_index")),
            },
            total: index === 0 ? 2 : 1,
            content_version: revision,
            progress_version: "b".repeat(64),
            progress: {
              source_type: "epub",
              source_id: sourceId,
              anchor: { kind: "page", index: index === 0 ? 1 : 0 },
              updated_at: null,
              is_completed: false,
            },
          },
        });
        return true;
      }
      if (url.pathname === "/api/content/progress/replay") {
        expect(route.request().method()).toBe("POST");
        const body = route.request().postDataJSON();
        expect([id(0), id(1)]).toContain(body.source_id);
        await route.fulfill({
          json: {
            source_type: "epub",
            source_id: body.source_id,
            document_revision: revision,
            anchor: body.anchor,
            updated_at: null,
            is_completed: false,
          },
        });
        return true;
      }
      if (url.pathname === "/api/content/progress") {
        expect(route.request().method()).toBe("PUT");
        const body = await readJsonBody<{ source_id: string; anchor: unknown }>(
          route,
        );
        await route.fulfill({
          json: {
            source_type: "epub",
            source_id: body.source_id,
            anchor: body.anchor,
            is_completed: false,
          },
        });
        return true;
      }
      if (
        url.pathname === "/api/content/activity" ||
        url.pathname === "/api/sentence-study/prefetch-collocations"
      ) {
        await route.fulfill({ json: {} });
        return true;
      }
      if (url.pathname === "/api/vocabulary/logs") {
        await route.fulfill({ json: [] });
        return true;
      }
      if (
        [
          "/api/content/catalog/epub",
          "/api/content/catalog/plain_text",
          "/api/content/catalog/comic",
        ].includes(url.pathname)
      ) {
        await route.fulfill({ json: { items: [] } });
        return true;
      }
      if (url.pathname === "/api/content/units/epub") {
        await route.fulfill({ json: { units: [] } });
        return true;
      }
      if (await fulfillCommonAuthenticatedRoute(route, url)) return true;
      return fulfillNavBootstrapRoute(route, url);
    },
  );
  // Bind the real authenticated runtime through ordinary navigation first. The
  // chapter owner is still cold; no retained core is inserted or warmed here.
  await page.goto("/nav");
  await expect(
    page.getByRole("heading", {
      name: "Learn English with books and podcasts",
      exact: true,
    }),
  ).toBeVisible();
  expect(await readRetainedContent(page, "reading-core")).toHaveLength(0);
  await page.goto(`/reading?source_id=${encodeURIComponent(id(0))}`);
  await expect(
    page.getByRole("heading", { name: "Saved pages 1", exact: true }),
  ).toBeAttached();
  await expect(page.locator('figure[data-page-index="1"]')).toBeInViewport();
  await expect
    .poll(() => reads.filter((read) => read.lane === "core").length)
    .toBe(2);
  await expect
    .poll(
      async () =>
        (await readRetainedContent(page, "reading-core")).filter(
          (row) =>
            [id(0), id(1)].includes(row.value.requested_source_id) &&
            !Array.isArray(row.value.sentences),
        ).length,
    )
    .toBe(2);
  // Wait for the persisted prefetch to reach the renderer's real image path.
  await expect.poll(() => assets).toContain(id(1));
  // Age the saved chapters, not the active reader's bookmark and sync timers.
  await expect
    .poll(() => readCanonicalBookmark(page, id(0), revision))
    .toMatchObject({ anchor: { kind: "page", index: 1 }, pending: false });
  const restartUrl = page.url();
  await page.goto("about:blank");
  await page.clock.fastForward(60 * 60_000 + 1_000);
  phase = "warm";
  try {
    await page.goto(restartUrl, { waitUntil: "domcontentloaded" });
    await expect(
      page.getByRole("heading", { name: "Saved pages 1", exact: true }),
    ).toBeAttached();
    await expect(page.locator('figure[data-page-index="1"]')).toBeInViewport();
    await expect
      .poll(() =>
        reads.filter(
          (read) =>
            read.phase === "warm" &&
            read.id === id(1) &&
            read.lane !== "study-core",
        ),
      )
      .toEqual([{ phase: "warm", lane: "core", id: id(1) }]);
    // Bring the resistance zone into view without relying on compositor scroll
    // timing under the virtual clock, then provide real forward wheel intent.
    const continuation = page.getByRole("region", {
      name: "Scroll to next section",
    });
    await continuation.scrollIntoViewIfNeeded();
    await continuation.hover();
    await page.mouse.wheel(0, 1800);
    await expect(
      page.getByRole("heading", { name: "Saved pages 2", exact: true }),
    ).toBeAttached();
    await page
      .getByRole("img", { name: "Panel 2", exact: true })
      .scrollIntoViewIfNeeded();
    await expect(
      page.getByRole("img", { name: "Panel 2", exact: true }),
    ).toBeVisible();
    expect(
      reads.filter(
        (read) =>
          read.phase === "warm" &&
          read.id === id(1) &&
          read.lane !== "study-core",
      ),
    ).toEqual([{ phase: "warm", lane: "core", id: id(1) }]);
  } finally {
    release();
  }
});
