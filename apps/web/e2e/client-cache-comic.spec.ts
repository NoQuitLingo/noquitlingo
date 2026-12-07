import { expect, test } from "@playwright/test";
import { readPageBookmark } from "./helpers/pageBookmark";
import {
  retainedManifestHeaders,
  readRetainedContent,
} from "./helpers/retainedContent";
import {
  e2eAccessToken,
  fulfillCommonAuthenticatedRoute,
  fulfillNavBootstrapRoute,
  installAuthenticatedSession,
  enableBetaFeatures,
  installStrictApiMock,
} from "./helpers/apiMock";

const image = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lpT0VQAAAABJRU5ErkJggg==",
  "base64",
);
const revisionA = `sha256:${"a".repeat(64)}`;
const revisionB = `sha256:${"b".repeat(64)}`;
const sourceId = "comic:cached-comic:0";

test("Comic restores directory before held HTTP, preserves manual navigation, and fences changed or denied files", async ({
  page,
}) => {
  await page.clock.install();
  await installAuthenticatedSession(page);
  await enableBetaFeatures(page);
  let phase = "cold";
  let release!: () => void;
  const barrier = new Promise<void>((resolve) => {
    release = resolve;
  });
  const reads: Array<{ phase: string; path: string; validator?: string }> = [];
  const writes: Array<{
    document_revision: string;
    anchor: { index: number };
  }> = [];
  const assetReads: Array<{ phase: string; revision: string | null }> = [];
  let ocrChecks = 0;
  let ocrScans = 0;
  let probeStarted = false;
  let releaseProbe!: () => void;
  const probeBarrier = new Promise<void>((resolve) => {
    releaseProbe = resolve;
  });
  const currentRevision = () =>
    ["fresh-b", "asset-timeout", "asset-denied"].includes(phase)
      ? revisionB
      : revisionA;
  await installStrictApiMock(page, "Comic cache", async (route, url) => {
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
      const requestedPhase = phase;
      const revision = currentRevision();
      if (route.request().method() === "POST") {
        const write = route.request().postDataJSON();
        writes.push(write);
        await route.fulfill({
          json: {
            source_id: sourceId,
            source_type: "comic",
            document_revision: revision,
            anchor: write.anchor,
            progress_version: String(writes.length + 1).padStart(64, "0"),
            is_completed: write.is_completed,
          },
        });
        return true;
      }
      reads.push({
        phase,
        path: url.pathname,
        validator: route.request().headers()["if-none-match"],
      });
      if (requestedPhase === "held") await barrier;
      if (["unavailable", "denied"].includes(requestedPhase)) {
        await route.fulfill({
          status: requestedPhase === "denied" ? 403 : 503,
          json: { detail: "private Comic failure" },
        });
        return true;
      }
      if (url.pathname.endsWith("local-manifest")) {
        await route.fulfill({
          headers: retainedManifestHeaders(sourceId, revision),
          json: {
            id: sourceId,
            source_type: "comic",
            title: revision === revisionB ? "Updated comic" : "Cached comic",
            metadata: {
              document_revision: revision,
              page_count: 3,
              page_refs: [0, 1, 2].map((index) => ({
                index,
                asset_path: `pages/${index}`,
                width: 800,
                height: 1200,
              })),
            },
          },
        });
      } else {
        expect(url.searchParams.get("document_revision")).toBeTruthy();
        await route.fulfill({
          json: {
            source_id: sourceId,
            source_type: "comic",
            document_revision: revision,
            anchor: {
              kind: "page",
              index:
                revision === revisionB ? 0 : (writes.at(-1)?.anchor.index ?? 0),
            },
            progress_version: String(writes.length + 1).padStart(64, "0"),
            is_completed: false,
          },
        });
      }
      return true;
    }
    if (url.pathname === "/api/content/asset") {
      assetReads.push({
        phase,
        revision: url.searchParams.get("document_revision"),
      });
      if (phase === "asset-timeout") {
        if (route.request().resourceType() === "fetch") {
          probeStarted = true;
          await probeBarrier;
        }
        await route.fulfill({ status: 503, body: "" });
        return true;
      }
      const status =
        phase === "asset-replaced" ? 409 : phase === "asset-denied" ? 403 : 200;
      if (status !== 200)
        await route.fulfill({
          status,
          json: { detail: "private asset failure" },
        });
      else await route.fulfill({ contentType: "image/png", body: image });
      return true;
    }
    if (url.pathname === "/api/content/ocr") {
      ocrChecks += 1;
      await route.fulfill({
        status: 503,
        json: { detail: "private optional OCR failure" },
      });
      return true;
    }
    if (url.pathname === "/api/content/ocr/scan") {
      ocrScans += 1;
      await route.fulfill({
        status: 503,
        json: { detail: "private scan failure" },
      });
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
  });
  const currentPage = (position: string) =>
    page.getByRole("button", {
      name: `Jump to comic page. ${position}`,
      exact: true,
    });
  // Ordinary restoration and an unrequested optional OCR check stay quiet.
  const restorationStatus = page
    .getByRole("status")
    .filter({ hasText: /saved.*preview|Page progress is not saved/i });
  await page.goto("/comic/cached-comic");
  await expect(currentPage("Page 1/3")).toBeVisible();
  await expect.poll(() => reads.length).toBe(2);
  await expect.poll(() => ocrChecks).toBeGreaterThan(0);
  const readerTools = page.getByRole("button", {
    name: "Reader tools",
    exact: true,
  });
  await readerTools.click();
  const scan = page.getByRole("button", { name: "OCR Scan", exact: true });
  await expect(scan).toBeEnabled();
  await expect(
    page.getByText("Content OCR is not available for this page."),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "OCR Retry", exact: true }),
  ).toHaveCount(0);
  await scan.click();
  await expect.poll(() => ocrScans).toBe(1);
  await expect(
    page.getByRole("status").filter({
      hasText: "The service couldn't complete this action.",
    }),
  ).toBeVisible();
  await readerTools.click();
  await expect(
    page.getByRole("button", { name: "OCR Retry", exact: true }),
  ).toBeEnabled();
  await expect(
    page.getByRole("img", { name: "Page 1/3", exact: true }),
  ).toBeVisible();
  await expect
    .poll(
      async () => (await readRetainedContent(page, "visual-content")).length,
    )
    .toBe(1);
  phase = "warm";
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(
    page.getByRole("img", { name: "Page 1/3", exact: true }),
  ).toBeVisible();
  await expect
    .poll(() => reads.filter((read) => read.phase === "warm").length)
    .toBe(1);
  await expect(restorationStatus).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Try again", exact: true }),
  ).toHaveCount(0);
  await page.clock.fastForward(3_600_001);
  phase = "held";
  try {
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(
      page.getByRole("banner").getByText("Cached comic", { exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("img", { name: "Page 1/3", exact: true }),
    ).toBeVisible();
    await expect
      .poll(() =>
        reads
          .filter((read) => read.phase === "held")
          .map((read) => read.path)
          .sort(),
      )
      .toEqual(["/api/content/local-manifest", "/api/content/progress"]);
    // A request that starts before disk restoration is valid without an ETag.
    const validator = reads.find(
      (read) =>
        read.phase === "held" && read.path === "/api/content/local-manifest",
    )?.validator;
    expect([`"${revisionA.slice(7)}"`, undefined]).toContain(validator);
    await expect(page.getByText(/Page progress is not saved/)).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Try again", exact: true }),
    ).toHaveCount(0);
    await page.getByRole("button", { name: "Next page", exact: true }).click();
    await expect(currentPage("Page 2/3")).toBeVisible();
    await expect
      .poll(() => readPageBookmark(page, sourceId))
      .toMatchObject({ pageIndex: 1, pending: true });
    expect(writes).toHaveLength(0);
  } finally {
    release();
  }
  await expect(page.getByText(/Page progress is not saved/)).toHaveCount(0);
  await expect(restorationStatus).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Try again", exact: true }),
  ).toHaveCount(0);
  await expect(currentPage("Page 2/3")).toBeVisible();
  await expect.poll(() => writes.length).toBe(1);
  await expect
    .poll(() => readPageBookmark(page, sourceId))
    .toMatchObject({ pageIndex: 1, pending: false });
  expect(writes[0]).toMatchObject({
    document_revision: revisionA,
    anchor: { index: 1 },
  });
  phase = "unavailable";
  await page.clock.fastForward(3_600_001);
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(
    page.getByRole("banner").getByText("Cached comic", { exact: true }),
  ).toBeVisible();
  await expect(page.getByText(/Page progress is not saved/)).toHaveCount(0);
  await expect(currentPage("Page 2/3")).toBeVisible();
  expect(writes).toHaveLength(1);
  phase = "denied";
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(
    page.getByRole("banner").getByText("Cached comic", { exact: true }),
  ).toHaveCount(0);
  const deniedReads = reads.length;
  await page.clock.fastForward(10_000);
  expect(reads).toHaveLength(deniedReads);
  phase = "asset-replaced";
  await page.getByRole("button", { name: "Try again", exact: true }).click();
  // A new document lifetime forces a real asset request instead of reusing a
  // decoded image for the identical immutable URL from this renderer's memory.
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect
    .poll(
      () => assetReads.filter((read) => read.phase === "asset-replaced").length,
    )
    .toBeGreaterThan(0);
  await expect(
    page.getByText("This comic changed. Reload it before saving progress."),
  ).toBeVisible();
  expect(writes).toHaveLength(1);
  phase = "fresh-b";
  await page.getByRole("button", { name: "Try again", exact: true }).click();
  await expect(
    page.getByRole("banner").getByText("Updated comic", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("img", { name: "Page 1/3", exact: true }),
  ).toBeVisible();
  expect(
    assetReads.some(
      (read) => read.phase === "fresh-b" && read.revision === revisionB,
    ),
  ).toBe(true);
  phase = "asset-timeout";
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect.poll(() => probeStarted).toBe(true);
  await page.clock.fastForward(15_001);
  await expect(
    page.getByRole("banner").getByText("Updated comic", { exact: true }),
  ).toBeVisible();
  phase = "asset-denied";
  // The old probe is still held by the fixture. Its deadline must release the
  // single-flight slot so an explicit image retry can inspect the new denial.
  try {
    await page
      .getByRole("button", { name: "Retry page", exact: true })
      .first()
      .click();
    await expect(
      page.getByRole("banner").getByText("Updated comic", { exact: true }),
    ).toHaveCount(0);
  } finally {
    releaseProbe();
  }
  await expect
    .poll(
      () => assetReads.filter((read) => read.phase === "asset-denied").length,
    )
    .toBeGreaterThan(0);
  await expect(
    page.getByRole("banner").getByText("Updated comic", { exact: true }),
  ).toHaveCount(0);
  expect(writes).toHaveLength(1);
  await expect(page.getByText(/private .*failure/)).toHaveCount(0);
});
