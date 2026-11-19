import { expect, test } from "@playwright/test";
import { readPageBookmark } from "./helpers/pageBookmark";
import { retainedManifestHeaders } from "./helpers/retainedContent";
import {
  fulfillCommonAuthenticatedRoute,
  fulfillNavBootstrapRoute,
  installAuthenticatedSession,
  enableBetaFeatures,
  installStrictApiMock,
} from "./helpers/apiMock";

const sourceId = "comic:offline-book:0";
const revision = `sha256:${"a".repeat(64)}`;
const image = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lpT0VQAAAABJRU5ErkJggg==",
  "base64",
);

test("Comic persists disconnected navigation, resumes after reload, then reconciles without a late jump", async ({
  page,
}) => {
  await installAuthenticatedSession(page);
  let disconnected = false;
  let remotePage = 0,
    version = 1;
  let completed = false;
  let writes = 0;
  const token = () => String(version).padStart(64, "0");
  const progress = () => ({
    source_type: "comic",
    source_id: sourceId,
    document_revision: revision,
    anchor: { kind: "page", index: remotePage },
    progress_version: token(),
    is_completed: completed,
  });
  await installStrictApiMock(
    page,
    "local-first bookmarks",
    async (route, url) => {
      if (
        ["/api/content/progress", "/api/content/progress/sync"].includes(
          url.pathname,
        )
      ) {
        if (disconnected) {
          await route.abort("internetdisconnected");
          return true;
        }
        if (route.request().method() === "POST") {
          const body = route.request().postDataJSON();
          if (
            body.progress_version !== token() &&
            body.anchor.index !== remotePage
          ) {
            await route.fulfill({
              status: 409,
              json: { code: "content.page.progress.conflict" },
            });
            return true;
          }
          remotePage = body.anchor.index;
          completed ||= body.is_completed;
          version++;
          writes++;
        }
        await route.fulfill({ json: progress() });
        return true;
      }
      if (url.pathname === "/api/content/local-manifest") {
        if (disconnected) {
          await route.abort("internetdisconnected");
          return true;
        }
        await route.fulfill({
          headers: retainedManifestHeaders(sourceId, revision),
          json: {
            id: sourceId,
            source_type: "comic",
            title: "Offline bookmark fixture",
            metadata: {
              document_revision: revision,
              page_count: 4,
              page_refs: [0, 1, 2, 3].map((index) => ({
                index,
                asset_path: `pages/${index}`,
                width: 800,
                height: 1200,
              })),
            },
          },
        });
        return true;
      }
      // Content availability is independent of the disconnected progress service.
      // These bytes stand in for already available pages, not a whole-book download.
      if (url.pathname === "/api/content/asset") {
        await route.fulfill({ contentType: "image/png", body: image });
        return true;
      }
      if (url.pathname === "/api/content/ocr") {
        await route.fulfill({ status: 503, json: {} });
        return true;
      }
      if (url.pathname === "/api/content/activity") {
        await route.fulfill({ json: { status: "ok" } });
        return true;
      }
      if (
        await fulfillCommonAuthenticatedRoute(route, url, {
          betaFeaturesEnabled: true,
        })
      )
        return true;
      return fulfillNavBootstrapRoute(route, url);
    },
  );
  const bookmark = () => readPageBookmark(page, sourceId);
  const position = (text: string) =>
    page.getByRole("button", {
      name: `Jump to comic page. ${text}`,
      exact: true,
    });
  await enableBetaFeatures(page);
  await page.goto("/comic/offline-book");
  await expect.poll(bookmark).toMatchObject({ pageIndex: 0, pending: false });
  // Separate connections serialize the same CAS, without requiring Web Locks.
  expect(
    await page.evaluate(async () => {
      const modulePath = "/src/lib/indexedDbPageProgress.ts";
      const { createIndexedDbPageProgressStore } = await import(
        /* @vite-ignore */ modulePath
      );
      const first = createIndexedDbPageProgressStore();
      const second = createIndexedDbPageProgressStore();
      const key = (await first.keys())[0];
      const raw = await first.read(key);
      const next = JSON.stringify({
        ...JSON.parse(raw),
        writeId: "competing-connection",
      });
      const results = await Promise.all([
        first.compareAndSet(key, raw, next),
        second.compareAndSet(key, raw, next),
      ]);
      await first.compareAndSet(key, next, raw);
      return results.filter(Boolean).length;
    }),
  ).toBe(1);
  disconnected = true;
  await page.evaluate(() => window.dispatchEvent(new Event("offline")));
  await page.getByRole("button", { name: "Next page", exact: true }).click();
  await expect.poll(bookmark).toMatchObject({ pageIndex: 1, pending: true });
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(position("Page 2/4")).toBeVisible();
  await expect(
    page.getByText(/Page progress is not saved|save your place on this device/),
  ).toHaveCount(0);
  expect(writes).toBe(0);
  disconnected = false;
  await page.evaluate(() => {
    window.dispatchEvent(new Event("offline"));
    window.dispatchEvent(new Event("online"));
  });
  await expect.poll(bookmark).toMatchObject({ pageIndex: 1, pending: false });
  expect(remotePage).toBe(1);
  // Both devices now read independently. Do not interrupt the active reader.
  disconnected = true;
  await page.evaluate(() => window.dispatchEvent(new Event("offline")));
  await page.getByRole("button", { name: "Next page", exact: true }).click();
  await expect.poll(bookmark).toMatchObject({ pageIndex: 2, pending: true });
  remotePage = 0;
  version++;
  disconnected = false;
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(position("Page 3/4")).toBeVisible();
  await expect(
    page.getByRole("region", { name: "Where would you like to continue?" }),
  ).toHaveCount(0);
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(
    page.getByRole("region", { name: "Where would you like to continue?" }),
  ).toBeVisible();
  await expect(position("Page 3/4")).toBeVisible();
  expect(remotePage).toBe(0);
  await page.screenshot({
    path: test.info().outputPath("page-progress-choice.png"),
  });
  await page
    .getByRole("button", { name: "Page 3 on this device", exact: true })
    .click();
  await expect.poll(bookmark).toMatchObject({ pageIndex: 2, pending: false });
  expect(remotePage).toBe(2);
  await expect(
    page.getByRole("region", { name: "Where would you like to continue?" }),
  ).toHaveCount(0);
});
