import { expect, test, type Page } from "@playwright/test";
import {
  fulfillCommonAuthenticatedRoute,
  fulfillNavBootstrapRoute,
  installAuthenticatedSession,
  installStrictApiMock,
} from "./helpers/apiMock";

const summary = (title: string) => ({
  schema_version: "1.0",
  collections: {
    reading: {
      count: 1,
      previews: [
        {
          id: "epub:cached-book",
          source_type: "epub",
          item_id: "cached-book",
          title,
          subtitle: "Local EPUB Library",
        },
      ],
    },
    podcast: { count: 0, previews: [] },
    audiobook: { count: 0, previews: [] },
    "visual-reading": { count: 0, previews: [] },
  },
});
const resume = (title: string) => ({
  items: [
    {
      id: "epub:cached-book:0",
      source_type: "epub",
      content_id: "cached-book",
      source_id: "epub:cached-book:0",
      mode: "reading",
      title,
      subtitle: "Chapter one",
      progress_percent: 35,
      path: "/reading?book_id=cached-book",
    },
  ],
});

async function readResumeValidatedAt(page: Page) {
  return page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("lumoralingo-client-read-cache");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(new Error("Cannot inspect test cache"));
    });
    try {
      const request = db
        .transaction("entries", "readonly")
        .objectStore("entries")
        .getAll();
      const rows = await new Promise<typeof request.result>(
        (resolve, reject) => {
          request.onsuccess = () => resolve(request.result);
          request.onerror = () =>
            reject(new Error("Cannot inspect test cache"));
        },
      );
      const rowsForResume = rows.filter(
        (row) => row.domain === "user-state-preview",
      );
      if (
        rowsForResume.length !== 1 ||
        !Number.isFinite(rowsForResume[0].validatedAt)
      )
        throw new Error("Expected one persisted resume preview");
      return rowsForResume[0].validatedAt as number;
    } finally {
      db.close();
    }
  });
}

test("home JSON survives a page restart, paints before delayed validation, and replaces deleted old cards", async ({
  page,
}) => {
  await page.clock.install();
  await installAuthenticatedSession(page);
  let refreshing = false;
  let release!: () => void;
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  const revalidations: string[] = [];
  await installStrictApiMock(page, "home read cache", async (route, url) => {
    if (
      url.pathname === "/api/content/source-summary" ||
      url.pathname === "/api/content/continue"
    ) {
      if (refreshing) {
        revalidations.push(
          route.request().headers()["if-none-match"] ?? "missing",
        );
        await blocked;
      }
      const value = url.pathname.endsWith("source-summary")
        ? summary(refreshing ? "Updated Shelf Book" : "Cached Shelf Book")
        : resume(
            refreshing ? "Updated Resume Chapter" : "Cached Resume Chapter",
          );
      await route.fulfill({
        status: 200,
        headers: { ETag: refreshing ? '"home-v2"' : '"home-v1"' },
        json: value,
      });
      return true;
    }
    if (await fulfillCommonAuthenticatedRoute(route, url)) return true;
    return fulfillNavBootstrapRoute(route, url);
  });
  await page.goto("/nav");
  await expect(
    page.getByText("Cached Shelf Book", { exact: true }).first(),
  ).toBeVisible();
  await expect(
    page.getByText("Cached Resume Chapter", { exact: true }).first(),
  ).toBeVisible();
  const expiresAt = (await readResumeValidatedAt(page)) + 15 * 60_000;
  // Keep the real persisted lease, but pause its clock: module loading and
  // parallel browser workers must not consume the five-second test window.
  await page.clock.pauseAt(expiresAt - 5_000);
  refreshing = true;
  try {
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect
      .poll(async () => {
        // Run bootstrap's scheduled callbacks without letting host wall time
        // advance the lease while modules load or this worker is descheduled.
        await page.clock.runFor(100);
        return revalidations.length;
      })
      .toBe(2);
    expect(await page.evaluate(() => Date.now())).toBeLessThan(expiresAt);
    expect(revalidations).toEqual(['"home-v1"', '"home-v1"']);
    await expect(
      page.getByText("Cached Shelf Book", { exact: true }).first(),
    ).toBeVisible();
    await expect(
      page.getByText("Cached Resume Chapter", { exact: true }).first(),
    ).toBeVisible();
    await expect(
      page.getByText("Updated Shelf Book", { exact: true }).first(),
    ).not.toBeVisible();
    // Cache age must not end the admitted Home's lifetime or add polling.
    // Authentication admission remains a separate lease.
    await page.clock.fastForward(
      expiresAt - (await page.evaluate(() => Date.now())) + 1_000,
    );
    expect(await page.evaluate(() => Date.now())).toBe(expiresAt + 1_000);
    await expect(
      page.getByText("Cached Resume Chapter", { exact: true }).first(),
    ).toBeVisible();
    expect(revalidations).toHaveLength(2);
    await expect(
      page.getByText("We couldn't load your home screen. Try again."),
    ).toHaveCount(0);
    await expect(
      page.getByText("Cached Shelf Book", { exact: true }).first(),
    ).toBeVisible();
  } finally {
    release();
  }
  await expect(
    page.getByText("Updated Shelf Book", { exact: true }).first(),
  ).toBeVisible();
  await expect(
    page.getByText("Updated Resume Chapter", { exact: true }).first(),
  ).toBeVisible();
  await expect(
    page.getByText("Cached Shelf Book", { exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByText("Cached Resume Chapter", { exact: true }),
  ).toHaveCount(0);
});

test("home discards a forbidden cached source and does not loop background requests", async ({
  page,
}) => {
  await page.clock.install();
  await installAuthenticatedSession(page);
  let forbidden = false;
  let deniedRequests = 0;
  await installStrictApiMock(
    page,
    "home forbidden cache",
    async (route, url) => {
      if (url.pathname === "/api/content/source-summary") {
        if (forbidden) deniedRequests++;
        await route.fulfill({
          status: forbidden ? 403 : 200,
          json: forbidden ? {} : summary("Private Shelf Book"),
        });
        return true;
      }
      if (await fulfillCommonAuthenticatedRoute(route, url)) return true;
      return fulfillNavBootstrapRoute(route, url);
    },
  );
  await page.goto("/nav");
  await expect(
    page.getByText("Private Shelf Book", { exact: true }).first(),
  ).toBeVisible();
  await page.clock.fastForward(61_000);
  forbidden = true;
  await page.reload();
  await expect.poll(() => deniedRequests).toBe(1);
  await expect(
    page.getByText("Private Shelf Book", { exact: true }),
  ).toHaveCount(0);
  await page.clock.fastForward(120_000);
  expect(deniedRequests).toBe(1);
});
