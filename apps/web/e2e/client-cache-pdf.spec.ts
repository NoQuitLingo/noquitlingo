import { createHash } from "node:crypto";
import { reloadWithControlledCacheRestoration } from "./helpers/clientCache";
import {
  retainedManifestHeaders,
  readRetainedContent,
} from "./helpers/retainedContent";
import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  e2eAccessToken,
  fulfillCommonAuthenticatedRoute,
  fulfillNavBootstrapRoute,
  installAuthenticatedSession,
  installStrictApiMock,
} from "./helpers/apiMock";

import { createTwoPagePdfBytes as pdfBytes } from "./helpers/pdfFixture";

async function expectNoticeClearsThumbnailRail(page: Page, notice: Locator) {
  const thumbnails = page.getByRole("navigation", {
    name: "PDF page thumbnails",
  });
  const initialDirection = await page.locator("html").getAttribute("dir");
  try {
    for (const direction of ["ltr", "rtl"] as const) {
      await page.evaluate((value) => {
        document.documentElement.dir = value;
      }, direction);
      await expect(thumbnails).toBeVisible();
      await expect(notice).toBeVisible();
      const railBounds = await thumbnails.evaluate((element) => {
        const bounds = element.getBoundingClientRect();
        return { left: bounds.left, right: bounds.right };
      });
      const noticeBounds = await notice.evaluate((element) => {
        const bounds = element.getBoundingClientRect();
        return { left: bounds.left, right: bounds.right };
      });
      expect(
        direction === "ltr"
          ? noticeBounds.left - railBounds.right
          : railBounds.left - noticeBounds.right,
        `${direction} PDF notice must clear the thumbnail rail`,
      ).toBeGreaterThanOrEqual(0);
    }
  } finally {
    await page.evaluate((value) => {
      if (value === null) document.documentElement.removeAttribute("dir");
      else document.documentElement.dir = value;
    }, initialDirection);
  }
}

test("PDF restores local progress during held HTTP, reports only local save failures, and withdraws forbidden content", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.clock.install();
  page.on("pageerror", (error) =>
    console.error("PDF fixture runtime error:", error.message),
  );
  await installAuthenticatedSession(page);
  const bytes = pdfBytes();
  const revision = `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
  const sourceId = "pdf:cached-pdf:0";
  let phase = "cold";
  let release!: () => void;
  const barrier = new Promise<void>((resolve) => {
    release = resolve;
  });
  const reads: Array<{ phase: string; path: string; validator?: string }> = [];
  const writes: unknown[] = [];
  let deniedAssetReads = 0;
  await installStrictApiMock(page, "PDF cache", async (route, url) => {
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
    if (
      url.pathname === "/api/content/local-manifest" ||
      url.pathname === "/api/content/progress" ||
      url.pathname === "/api/content/progress/sync"
    ) {
      if (route.request().method() !== "GET") {
        writes.push(route.request().postDataJSON());
        await route.fulfill({
          json: {
            source_id: sourceId,
            source_type: "pdf",
            document_revision: revision,
            anchor: { kind: "page", index: 1 },
            progress_version: "2".padStart(64, "0"),
            is_completed: true,
            updated_at: null,
          },
        });
        return true;
      }
      const requestedPhase = phase;
      reads.push({
        phase,
        path: url.pathname,
        validator: route.request().headers()["if-none-match"],
      });
      if (requestedPhase === "held") await barrier;
      if (["held", "denied"].includes(requestedPhase)) {
        await route.fulfill({
          status: requestedPhase === "denied" ? 403 : 503,
          json: { detail: "private PDF failure" },
        });
        return true;
      }
      if (url.pathname === "/api/content/local-manifest")
        await route.fulfill({
          headers: retainedManifestHeaders(sourceId, revision),
          json: {
            id: sourceId,
            source_type: "pdf",
            title: "Cached PDF document",
            metadata: {
              document_revision: revision,
              document_asset_path: "document",
              page_count: 2,
              page_refs: [0, 1].map((index) => ({
                index,
                asset_path: `pages/${index}`,
                width: 400,
                height: 600,
              })),
            },
          },
        });
      else
        await route.fulfill({
          json: {
            source_id: sourceId,
            source_type: "pdf",
            document_revision: revision,
            anchor: { kind: "page", index: 0 },
            progress_version: "1".padStart(64, "0"),
            updated_at: null,
          },
        });
      return true;
    }
    if (url.pathname === "/api/content/asset") {
      if (url.searchParams.get("path") === "document") {
        expect(url.searchParams.get("document_revision")).toBe(revision);
        if (phase === "asset-denied") {
          deniedAssetReads++;
          await route.fulfill({
            status: 403,
            json: { detail: "private asset failure" },
          });
          return true;
        }
        await route.fulfill({ contentType: "application/pdf", body: bytes });
      } else
        await route.fulfill({
          contentType: "image/png",
          body: Buffer.from(
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lpT0VQAAAABJRU5ErkJggg==",
            "base64",
          ),
        });
      return true;
    }
    if (url.pathname === "/api/content/ocr") {
      await route.fulfill({
        json: {
          status: "missing",
          source_id: sourceId,
          target: { kind: "page", id: url.searchParams.get("target_id") },
          result: null,
        },
      });
      return true;
    }
    if (url.pathname === "/api/content/annotations") {
      await route.fulfill({ json: { items: [] } });
      return true;
    }
    if (await fulfillCommonAuthenticatedRoute(route, url)) return true;
    return fulfillNavBootstrapRoute(route, url);
  });
  await page.goto("/pdf/cached-pdf");
  const firstPage = page.getByLabel("PDF page 1 canvas");
  await expect(firstPage).toBeVisible({ timeout: 10_000 });
  await expect.poll(() => reads.length).toBe(2);
  await expect
    .poll(
      async () => (await readRetainedContent(page, "visual-content")).length,
    )
    .toBe(1);
  phase = "warm";
  await reloadWithControlledCacheRestoration(
    page,
    () => firstPage.isVisible(),
    true,
    {
      timeout: 10_000,
    },
  );
  await expect(firstPage).toBeVisible();
  await expect
    .poll(() => reads.filter((read) => read.phase === "warm").length)
    .toBe(1);
  await expect(page.getByRole("status")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Try again", exact: true }),
  ).toHaveCount(0);
  await page.clock.fastForward(3_600_001);
  phase = "held";
  try {
    await reloadWithControlledCacheRestoration(
      page,
      () => reads.filter((read) => read.phase === "held").length,
      2,
      { timeout: 10_000 },
    );
    await expect(
      page.getByRole("heading", { name: "Cached PDF document" }),
    ).toBeVisible();
    await expect(page.getByLabel("PDF page 1 canvas")).toBeVisible();
    await expect(page.getByRole("status")).toHaveCount(0);
    await expect
      .poll(() => reads.filter((read) => read.phase === "held").length)
      .toBe(2);
    expect(
      reads.find(
        (read) => read.phase === "held" && read.path.endsWith("local-manifest"),
      )?.validator,
    ).toBe(`"${revision.slice(7)}"`);
    await expect(
      page.getByRole("button", { name: "Try again", exact: true }),
    ).toHaveCount(0);
    await page.getByRole("button", { name: "Next page", exact: true }).click();
    await expect(page.getByLabel("PDF page 2 canvas")).toBeVisible();
    expect(writes).toHaveLength(0);
  } finally {
    release();
  }
  await expect(
    page.getByRole("button", { name: "Try again", exact: true }),
  ).toHaveCount(0);
  await expect(page.getByLabel("PDF page 2 canvas")).toBeVisible();
  await expect(page.getByText("private PDF failure")).toHaveCount(0);
  await page.evaluate(() => {
    const original = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      if (this.transaction.db.name === "lumoralingo-page-progress")
        throw new DOMException("quota", "QuotaExceededError");
      return original.apply(this, args);
    };
  });
  await page
    .getByRole("button", { name: "Previous page", exact: true })
    .click();
  await expectNoticeClearsThumbnailRail(
    page,
    page.getByRole("alert").filter({ hasText: "Reading position not saved." }),
  );
  await expect(
    page.getByRole("button", { name: "Try again", exact: true }),
  ).toBeVisible();
  phase = "denied";
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(
    page.getByRole("heading", { name: "Cached PDF document" }),
  ).toHaveCount(0);
  await expect(page.getByLabel("PDF page 2 canvas")).toHaveCount(0);
  const deniedReads = reads.length;
  await page.clock.fastForward(10_000);
  expect(reads).toHaveLength(deniedReads);
  expect(writes).toHaveLength(0);
  phase = "asset-denied";
  await page
    .getByRole("button", { name: "Reload PDF reader", exact: true })
    .click();
  await expect.poll(() => deniedAssetReads).toBeGreaterThanOrEqual(1);
  await expect(
    page.getByRole("heading", { name: "Cached PDF document" }),
  ).toHaveCount(0);
  await expect(page.getByText("private asset failure")).toHaveCount(0);
  // A saved bookmark can sync while progress access is allowed, before an
  // asset-only denial arrives. Once withdrawn, neither owner may retry itself.
  const readsAfterDenial = deniedAssetReads;
  const writesAfterDenial = writes.length;
  await page.clock.fastForward(10_000);
  expect(deniedAssetReads).toBe(readsAfterDenial);
  expect(writes).toHaveLength(writesAfterDenial);
  for (const write of writes)
    expect(write).toMatchObject({
      source_id: sourceId,
      document_revision: revision,
      anchor: { kind: "page", index: 1 },
    });
});
