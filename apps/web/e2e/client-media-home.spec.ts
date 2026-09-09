import { expect, test, type Page } from "@playwright/test";
import {
  fulfillCommonAuthenticatedRoute,
  fulfillNavBootstrapRoute,
  installAuthenticatedSession,
  installStrictApiMock,
} from "./helpers/apiMock";

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6pGQAAAAASUVORK5CYII=",
  "base64",
);
const asset = "/api/content/asset";
const summary = {
  schema_version: "1.0",
  collections: {
    reading: {
      count: 1,
      previews: [
        {
          id: "epub:cached-book",
          source_type: "epub",
          item_id: "cached-book",
          title: "Cached Cover Book",
          subtitle: "Local EPUB Library",
          thumbnail_url: `${asset}?source_id=epub%3Acached-book&path=cover.png`,
        },
      ],
    },
    podcast: { count: 0, previews: [] },
    audiobook: { count: 0, previews: [] },
    "visual-reading": { count: 0, previews: [] },
  },
};

async function ageImages(page: Page) {
  await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("lumoralingo-client-media-index", 1);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction("entries", "readwrite");
      const cursor = tx.objectStore("entries").openCursor();
      cursor.onsuccess = () => {
        const value = cursor.result;
        if (!value) return;
        value.update({
          ...value.value,
          validatedAt: Date.now() - 25 * 60 * 60_000,
        });
        value.continue();
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  });
}

test("home cover decodes from local storage across restart before slow validation, then obeys denial", async ({
  page,
  context,
}) => {
  await installAuthenticatedSession(page);
  let refreshing = false;
  let requests = 0;
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const validators: (string | undefined)[] = [];
  const handler: Parameters<typeof installStrictApiMock>[2] = async (
    route,
    url,
  ) => {
    if (url.pathname === asset) {
      requests++;
      if (refreshing) {
        validators.push(route.request().headers()["if-none-match"]);
        await pending;
        await route.fulfill({ status: 403, json: { detail: "Forbidden" } });
      } else {
        await route.fulfill({
          status: 200,
          body: png,
          contentType: "image/png",
          headers: { ETag: '"cover-v1"' },
        });
      }
      return true;
    }
    if (url.pathname === "/api/content/source-summary") {
      await route.fulfill({ json: summary });
      return true;
    }
    if (url.pathname === "/api/content/continue") {
      await route.fulfill({ json: { items: [] } });
      return true;
    }
    if (await fulfillCommonAuthenticatedRoute(route, url)) return true;
    return fulfillNavBootstrapRoute(route, url);
  };
  await installStrictApiMock(page, "home cover cache", handler);
  await page.goto("/nav");
  await expect(
    page.getByText("Cached Cover Book", { exact: true }).first(),
  ).toBeVisible();
  const local = page.locator('img[data-client-media-source="local"]').first();
  await expect(local).toBeVisible();
  await expect
    .poll(() =>
      local.evaluate(
        (img: HTMLImageElement) => img.complete && img.naturalWidth > 0,
      ),
    )
    .toBe(true);
  expect(requests).toBe(1);
  const peer = await context.newPage();
  await installAuthenticatedSession(peer);
  await installStrictApiMock(peer, "peer home cover cache", handler);
  await peer.goto("/nav");
  await expect(
    peer.locator('img[data-client-media-source="local"]').first(),
  ).toBeVisible();
  expect(requests).toBe(1);
  await ageImages(page);
  refreshing = true;
  try {
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect.poll(() => validators.length).toBe(1);
    expect(validators).toEqual(['"cover-v1"']);
    await expect(local).toBeVisible();
    await expect
      .poll(() =>
        local.evaluate(
          (img: HTMLImageElement) => img.complete && img.naturalWidth > 0,
        ),
      )
      .toBe(true);
    expect(requests).toBe(2);
  } finally {
    release();
  }
  await expect(
    page.locator('img[data-client-media-source="local"]'),
  ).toHaveCount(0);
  await expect(
    page.locator('img[data-client-media-source="remote"]'),
  ).toHaveCount(0);
  await expect(peer.locator("img[data-client-media-source]")).toHaveCount(0);
  await expect(
    peer.getByText("Cached Cover Book", { exact: true }).first(),
  ).toBeVisible();
  await expect(
    page.getByText("Cached Cover Book", { exact: true }).first(),
  ).toBeVisible();
  // A confirmed image denial is not an automatic retry or loss of the whole shelf.
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect.poll(() => requests).toBe(2);
  await peer.close();
});
