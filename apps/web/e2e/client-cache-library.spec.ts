import { expect, test, type Page } from "@playwright/test";
import {
  fulfillCommonAuthenticatedRoute,
  fulfillNavBootstrapRoute,
  installAuthenticatedSession,
  installStrictApiMock,
} from "./helpers/apiMock";
import {
  readPersistedClientCacheEntries,
  reloadWithControlledCacheRestoration,
} from "./helpers/clientCache";

async function expectPersistedShelf(page: Page, etag: string, tail: boolean) {
  await expect
    .poll(async () => {
      const rows = (await readPersistedClientCacheEntries(page)).filter(
        (row) =>
          row.etag === etag && row.representation.startsWith("source-library-"),
      );
      return rows
        .map((row) => `${row.representation}:${row.pageIndex ?? "single"}`)
        .sort();
    })
    .toEqual([
      "source-library-directory-v1:single",
      "source-library-page-v1:0",
      ...(tail ? ["source-library-page-v1:1"] : []),
      "source-library-state-v1:single",
    ]);
}

test("the actual shelf restores before remote validation, replaces old tails and clears denied content", async ({
  page,
}) => {
  await page.clock.install();
  await installAuthenticatedSession(page);
  let phase: "warm" | "validating" | "updated" | "denied" = "warm";
  let release!: () => void;
  const barrier = new Promise<void>((done) => {
    release = done;
  });
  const calls: {
    phase: string;
    offset: number;
    limit: number;
    etag?: string;
  }[] = [];
  await installStrictApiMock(
    page,
    "source library read cache",
    async (route, url) => {
      if (url.pathname === "/api/content/local-source-library") {
        const limit = Number(url.searchParams.get("items_limit") ?? 0);
        const offset = Number(url.searchParams.get("items_offset") ?? 0);
        calls.push({
          phase,
          limit,
          offset,
          etag: route.request().headers()["if-none-match"],
        });
        if (phase === "validating") await barrier;
        if (phase === "denied") {
          await route.fulfill({ status: 403, json: {} });
          return true;
        }
        const label = phase === "warm" ? "Cached" : "Updated";
        await route.fulfill({
          status: 200,
          headers: { ETag: phase === "warm" ? '"library-v1"' : '"library-v2"' },
          json: {
            schema_version: "1.0",
            sources: [
              {
                source_db_id: 1,
                source_id: "builtin:reading:local",
                source_type: "reading",
                title: "Reading Fixture",
                item_count: 72,
                items_limit: limit,
                items_offset: offset,
                has_more_items: offset + limit < 72,
                library_collections: [],
                classification_status: {
                  status: "completed",
                  pending_item_count: 0,
                },
                items: Array.from(
                  { length: Math.min(limit, 72 - offset) },
                  (_, index) => ({
                    item_db_id: offset + index + 1,
                    item_id: `book-${offset + index}`,
                    title: `${label} book ${offset + index}`,
                    item_type: "epub",
                    index_status: "indexed",
                    mode_capabilities: { reading: "native" },
                  }),
                ),
              },
            ],
          },
        });
        return true;
      }
      if (url.pathname === "/api/content/index/status") {
        await route.fulfill({
          status: 200,
          json: {
            schema_version: "1.0",
            scope: "reading",
            status: "idle",
            rerun_requested: false,
            generation: 1,
            stats: {},
          },
        });
        return true;
      }
      if (await fulfillCommonAuthenticatedRoute(route, url)) return true;
      return fulfillNavBootstrapRoute(route, url);
    },
  );
  await page.goto("/library");
  await expect(
    page.getByText("Cached book 0", { exact: true }).first(),
  ).toBeVisible();
  await expectPersistedShelf(page, '"library-v1"', false);
  await page
    .getByRole("button", { name: "Open Cached book 35 details", exact: true })
    .scrollIntoViewIfNeeded();
  await expect(
    page.getByText("Cached book 36", { exact: true }).first(),
  ).toBeVisible();
  expect(calls.filter((call) => call.limit === 0)).toHaveLength(2);
  await expectPersistedShelf(page, '"library-v1"', true);
  await page.clock.fastForward(61_000);
  phase = "validating";
  try {
    await reloadWithControlledCacheRestoration(
      page,
      () =>
        calls
          .filter((call) => call.phase === "validating")
          .map((call) => call.etag),
      Array(3).fill('"library-v1"'),
    );
    await expect
      .poll(() => calls.filter((call) => call.phase === "validating").length)
      .toBe(3);
    await page
      .getByText("Cached book 0", { exact: true })
      .first()
      .scrollIntoViewIfNeeded();
    await expect(
      page.getByText("Cached book 0", { exact: true }).first(),
    ).toBeVisible();
    await expect(page.getByText("Updated book 0", { exact: true })).toHaveCount(
      0,
    );
    expect(
      calls
        .filter((call) => call.phase === "validating")
        .every((call) => call.etag === '"library-v1"'),
    ).toBe(true);
  } finally {
    phase = "updated";
    release();
  }
  await expect(
    page.getByText("Updated book 0", { exact: true }).first(),
  ).toBeVisible();
  await expect(page.getByText("Cached book 0", { exact: true })).toHaveCount(0);
  await expectPersistedShelf(page, '"library-v2"', false);
  await page
    .getByRole("button", { name: "Open Updated book 35 details", exact: true })
    .scrollIntoViewIfNeeded();
  await expect(
    page.getByText("Updated book 36", { exact: true }).first(),
  ).toBeVisible();
  await expect(page.getByText("Cached book 36", { exact: true })).toHaveCount(
    0,
  );
  expect(
    calls.find((call) => call.phase === "updated" && call.offset === 36)?.etag,
  ).toBeUndefined();
  await expectPersistedShelf(page, '"library-v2"', true);
  await page.clock.fastForward(61_000);
  phase = "denied";
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Try again", exact: true }),
  ).toBeVisible();
  await expect(page.getByText("Updated book 0", { exact: true })).toHaveCount(
    0,
  );
  const deniedCalls = calls.filter((call) => call.phase === "denied").length;
  await page.clock.fastForward(5_000);
  expect(calls.filter((call) => call.phase === "denied")).toHaveLength(
    deniedCalls,
  );
});

test("a multi-cover shelf never paints broken placeholders and restores every cover on warm re-entry", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1600, height: 1200 });
  await installAuthenticatedSession(page);
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6pGQAAAAASUVORK5CYII=",
    "base64",
  );
  let assetRequests = 0;
  await page.addInitScript(() => {
    const evidence = { frames: 0, pending: 0, broken: 0 };
    Object.assign(window, { __coverFrames: evidence });
    const sample = () => {
      evidence.frames++;
      for (const image of document.querySelectorAll<HTMLImageElement>(
        'img[alt^="Persistent cover "]',
      )) {
        const rect = image.getBoundingClientRect();
        if (
          rect.width === 0 ||
          rect.height === 0 ||
          rect.bottom <= 0 ||
          rect.top >= innerHeight
        )
          continue;
        const style = getComputedStyle(image);
        if (style.display === "none" || style.visibility === "hidden") continue;
        if (
          !image.getAttribute("src") ||
          (image.complete && image.naturalWidth === 0)
        ) {
          evidence.pending++;
          if (Number(style.opacity) > 0) evidence.broken++;
        }
      }
      requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  });
  await installStrictApiMock(
    page,
    "persistent multi-cover shelf",
    async (route, url) => {
      if (url.pathname === "/api/content/asset") {
        assetRequests++;
        await route.fulfill({
          body: png,
          contentType: "image/png",
          headers: { "Cache-Control": "private, max-age=86400" },
        });
        return true;
      }
      if (url.pathname === "/api/content/local-source-library") {
        const limit = Number(url.searchParams.get("items_limit") ?? 0);
        await route.fulfill({
          json: {
            schema_version: "1.0",
            sources: [
              {
                source_db_id: 1,
                source_id: "builtin:reading:local",
                source_type: "reading",
                title: "Cover shelf",
                item_count: 13,
                items_limit: limit,
                items_offset: 0,
                has_more_items: false,
                library_collections: [],
                classification_status: {
                  status: "completed",
                  pending_item_count: 0,
                },
                items: Array.from(
                  { length: Math.min(limit, 13) },
                  (_, index) => ({
                    item_db_id: index + 1,
                    item_id: `cover-${index}`,
                    title: `Persistent cover ${index}`,
                    item_type: "epub",
                    index_status: "indexed",
                    mode_capabilities: { reading: "native" },
                    cover: {
                      thumbnail_url: `/api/content/asset?source_id=epub%3Acover-${index}&path=cover.png`,
                      version: "cover-v1",
                    },
                  }),
                ),
              },
            ],
          },
        });
        return true;
      }
      if (url.pathname === "/api/content/index/status") {
        await route.fulfill({
          json: {
            schema_version: "1.0",
            scope: "reading",
            status: "idle",
            rerun_requested: false,
            generation: 1,
            stats: {},
          },
        });
        return true;
      }
      if (await fulfillCommonAuthenticatedRoute(route, url)) return true;
      return fulfillNavBootstrapRoute(route, url);
    },
  );
  const covers = page.locator('img[alt^="Persistent cover "]');
  const ready = async () => {
    await expect(covers).toHaveCount(13);
    await expect
      .poll(() =>
        covers.evaluateAll(
          (images) =>
            images.filter((image) => {
              const img = image as HTMLImageElement;
              return (
                img.complete &&
                img.naturalWidth > 0 &&
                img.dataset.clientMediaSource === "local" &&
                Number(getComputedStyle(img).opacity) > 0
              );
            }).length,
        ),
      )
      .toBe(13);
    const evidence = await page.evaluate(
      () =>
        (
          window as unknown as {
            __coverFrames: { frames: number; pending: number; broken: number };
          }
        ).__coverFrames,
    );
    expect(evidence.frames).toBeGreaterThan(0);
    expect(evidence.broken).toBe(0);
  };
  await page.goto("/library");
  await ready();
  expect(assetRequests).toBe(13);
  await page.getByRole("button", { name: "Home", exact: true }).first().click();
  await expect(covers).toHaveCount(0);
  await page
    .getByRole("button", { name: "Library", exact: true })
    .first()
    .click();
  await ready();
  expect(assetRequests).toBe(13);
  await page.reload();
  await ready();
  expect(assetRequests).toBe(13);
});
