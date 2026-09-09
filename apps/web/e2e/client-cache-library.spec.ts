import { expect, test } from "@playwright/test";
import {
  fulfillCommonAuthenticatedRoute,
  fulfillNavBootstrapRoute,
  installAuthenticatedSession,
  installStrictApiMock,
} from "./helpers/apiMock";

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
  await page.goto("/sources");
  await expect(
    page.getByText("Cached book 0", { exact: true }).first(),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Open Cached book 35 details", exact: true })
    .scrollIntoViewIfNeeded();
  await expect(
    page.getByText("Cached book 36", { exact: true }).first(),
  ).toBeVisible();
  expect(calls.filter((call) => call.limit === 0)).toHaveLength(2);
  await page.clock.fastForward(61_000);
  phase = "validating";
  try {
    await page.reload({ waitUntil: "domcontentloaded" });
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
