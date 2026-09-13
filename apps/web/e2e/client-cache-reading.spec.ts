import { expect, test } from "@playwright/test";
import {
  e2eAccessToken,
  fulfillCommonAuthenticatedRoute,
  fulfillNavBootstrapRoute,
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
    blocks: [
      {
        type: "image",
        image_path: "Images/panel.png",
        image_width: 32,
        image_height: 32,
        alt: "Versioned panel",
      },
      ...sentences.map((text) => ({
        type: "paragraph",
        text,
        sentences: [text],
      })),
    ],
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
  let phase = "cold";
  let releaseCore!: () => void, releaseState!: () => void;
  const coreBarrier = new Promise<void>((done) => {
    releaseCore = done;
  });
  const stateBarrier = new Promise<void>((done) => {
    releaseState = done;
  });
  const reads: Array<{ phase: string; lane: string }> = [];
  const progressWrites: Array<{ phase: string; index: unknown }> = [];
  await installStrictApiMock(page, "Reading cache", async (route, url) => {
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
      reads.push({ phase, lane: "core" });
      if (phase === "held") await coreBarrier;
      await route.fulfill({ headers: { etag: '"reading-v1"' }, json: core });
      return true;
    }
    if (url.pathname === "/api/content/reading/state") {
      reads.push({ phase, lane: "state" });
      if (phase === "held") await stateBarrier;
      await route.fulfill({
        status:
          phase === "denied" ? 403 : phase === "refresh-failed" ? 503 : 200,
        headers: { "cache-control": "no-store" },
        json: ["denied", "refresh-failed"].includes(phase) ? {} : state,
      });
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
      const body = await readJsonBody<{
        anchor: { kind: "sentence"; index: number };
      }>(route);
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
    if (url.pathname.startsWith("/api/content/catalog/")) {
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
  ).toBeVisible();
  await expect(
    page.locator('[data-sentence-idx="18"]').first(),
  ).toBeInViewport();
  await page.clock.fastForward(60 * 60_000 + 1_000);
  phase = "held";
  try {
    await page.reload({ waitUntil: "domcontentloaded" });
    const opening = page.getByRole("status", {
      name: "Opening reading chapter",
    });
    await expect(opening).toBeVisible();
    await expect(page.getByTestId("reading-cached-preview")).toHaveCount(0);
    await expect(page.getByText(sentences[0], { exact: true })).toHaveCount(0);
    await expect(
      page.getByRole("img", { name: "Versioned panel" }),
    ).toHaveCount(0);
    await expect
      .poll(() =>
        reads
          .filter((read) => read.phase === "held")
          .map((read) => read.lane)
          .sort(),
      )
      .toEqual(["core", "state"]);
    // The exiting ready page may flush its last cursor during reload. Once the
    // entry is preparing, it must not produce any additional progress writes.
    const writesAtPreview = progressWrites.length;
    await page.clock.runFor(1_200);
    expect(progressWrites).toHaveLength(writesAtPreview);
    await expect(
      page.getByRole("button", { name: "Show WordWise hints" }),
    ).toHaveCount(0);
    releaseCore();
    await expect(opening).toBeVisible();
    releaseState();
    await expect(opening).toHaveCount(0);
    await expect(
      page
        .locator(`[data-sentence-idx="${state.metadata.resume_anchor.index}"]`)
        .first(),
    ).toBeInViewport();
    await page.clock.fastForward(2_000);
    expect(progressWrites.some((write) => write.index === 0)).toBe(false);
  } finally {
    releaseCore();
    releaseState();
  }
  phase = "refresh-failed";
  await page.evaluate(() =>
    document.dispatchEvent(new Event("visibilitychange")),
  );
  await expect
    .poll(() => reads.some((read) => read.phase === "refresh-failed"))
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
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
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
        reads.push({ phase, lane: "core", id: sourceId });
        expect(url.searchParams.get("include_sentences")).toBe("false");
        const index = sourceId === id(0) ? 0 : 1;
        if (phase === "warm" && index === 1) await held;
        await route.fulfill({
          json: core(index),
          headers: { etag: `"pages-${index}"` },
        });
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
      if (url.pathname === "/api/content/progress") {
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
      if (url.pathname.startsWith("/api/content/catalog/")) {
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
  await page.goto(`/reading?source_id=${encodeURIComponent(id(0))}`);
  await expect(
    page.getByRole("heading", { name: "Saved pages 1", exact: true }),
  ).toBeAttached();
  await expect(page.locator('figure[data-page-index="1"]')).toBeInViewport();
  await expect
    .poll(() => reads.filter((read) => read.lane === "core").length)
    .toBe(2);
  // Wait for the persisted prefetch to reach the renderer's real image path.
  await expect.poll(() => assets).toContain(id(1));
  await page.clock.fastForward(60 * 60_000 + 1_000);
  phase = "warm";
  try {
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(
      page.getByRole("heading", { name: "Saved pages 1", exact: true }),
    ).toBeAttached();
    await expect(page.locator('figure[data-page-index="1"]')).toBeInViewport();
    await expect
      .poll(() =>
        reads.filter((read) => read.phase === "warm" && read.id === id(1)),
      )
      .toEqual([{ phase: "warm", lane: "core", id: id(1) }]);
    // Actual wheel intent is required by the continuous reader's resistance zone.
    await page.getByRole("img", { name: "Panel 1", exact: true }).hover();
    await page.mouse.wheel(0, 1800);
    await page.clock.runFor(250);
    await page.mouse.wheel(0, 1800);
    await page.clock.runFor(250);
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
      reads.filter((read) => read.phase === "warm" && read.id === id(1)),
    ).toEqual([{ phase: "warm", lane: "core", id: id(1) }]);
  } finally {
    release();
  }
});
