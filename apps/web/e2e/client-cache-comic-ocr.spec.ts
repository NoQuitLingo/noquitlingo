import { expect, test } from "@playwright/test";
import {
  retainedManifestHeaders,
  retainedContentHeaders,
  readRetainedContent,
} from "./helpers/retainedContent";
import {
  fulfillCommonAuthenticatedRoute,
  fulfillNavBootstrapRoute,
  installAuthenticatedSession,
  enableBetaFeatures,
  installStrictApiMock,
} from "./helpers/apiMock";

const sourceId = "comic:ocr-cache:0";
const revision = `sha256:${"a".repeat(64)}`;
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lpT0VQAAAABJRU5ErkJggg==",
  "base64",
);

for (const mismatch of ["source", "page", "revision"]) {
  test(`Comic rejects OCR ${mismatch} mismatch and supports explicit rescan`, async ({
    page,
  }) => {
    await installAuthenticatedSession(page);
    let statusReads = 0;
    let scans = 0;
    let corrected = false;
    await installStrictApiMock(
      page,
      "Comic OCR identity",
      async (route, url) => {
        if (url.pathname === "/api/content/local-manifest") {
          await route.fulfill({
            headers: retainedManifestHeaders(sourceId, revision),
            json: {
              id: sourceId,
              source_type: "comic",
              title: "OCR comic",
              metadata: {
                document_revision: revision,
                page_count: 1,
                page_refs: [
                  {
                    index: 0,
                    asset_path: "pages/0",
                    width: 1200,
                    height: 1800,
                  },
                ],
              },
            },
          });
          return true;
        }
        if (url.pathname === "/api/content/progress") {
          await route.fulfill({
            json: {
              source_id: sourceId,
              source_type: "comic",
              document_revision: revision,
              anchor: { kind: "page", index: 0 },
              is_completed: false,
            },
          });
          return true;
        }
        if (url.pathname === "/api/content/asset") {
          await route.fulfill({ contentType: "image/png", body: png });
          return true;
        }
        if (
          url.pathname === "/api/content/ocr" ||
          url.pathname === "/api/content/ocr/scan"
        ) {
          const scan = route.request().method() === "POST";
          if (scan) {
            scans++;
            corrected = true;
          } else statusReads++;
          await route.fulfill({
            headers: scan
              ? { "Cache-Control": "no-store" }
              : retainedContentHeaders(
                  `page-ocr/${encodeURIComponent(`${sourceId}:0`)}/v1`,
                  revision,
                ),
            json: {
              status: "ready",
              source_id: sourceId,
              target: { kind: "page", id: "0", index: 0 },
              result: {
                source_type: "comic",
                schema_version: "content-ocr-v1",
                engine_signature: "fake-content-ocr:v1",
                normalization_signature: "content-ocr-normalizer:v1",
                generated_at: "2026-09-08T00:00:00Z",
                source_id:
                  !corrected && mismatch === "source"
                    ? "comic:other:0"
                    : sourceId,
                document_revision:
                  !corrected && mismatch === "revision"
                    ? `sha256:${"b".repeat(64)}`
                    : revision,
                target: {
                  kind: "page",
                  id: "0",
                  index: !corrected && mismatch === "page" ? 1 : 0,
                },
                status: "ready",
                image_width: 1200,
                image_height: 1800,
                coordinate_space: "original_image_pixels",
                coordinate_unit: "pixel",
                coordinate_origin: "top_left",
                geometry_backprojected: true,
                regions: [
                  {
                    id: "r0",
                    text: corrected ? "Current OCR" : "Wrong OCR",
                    reading_order: 0,
                    bbox: { x: 120, y: 180, width: 360, height: 90 },
                    geometry_quality: "provider",
                    geometry_source: "line_detector",
                  },
                ],
              },
            },
          });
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
    await enableBetaFeatures(page);
    await page.goto("/comic/ocr-cache");
    if (mismatch === "revision") {
      await expect(
        page.getByRole("heading", { name: "Comic unavailable" }),
      ).toBeVisible();
    } else {
      // A rejected optional background result is quiet, not a failed user scan.
      // It must leave a direct scan action and must never display foreign OCR.
      await page
        .getByRole("button", { name: "Reader tools", exact: true })
        .click();
      await expect(
        page.getByRole("button", { name: "OCR Scan", exact: true }),
      ).toBeEnabled();
      await expect(
        page.getByText("Content OCR is not available for this page."),
      ).toHaveCount(0);
    }
    expect(statusReads).toBe(1);
    await expect(
      page.getByRole("button", { name: /OCR region Wrong OCR/ }),
    ).toHaveCount(0);
    if (mismatch === "revision") {
      corrected = true;
      await page
        .getByRole("button", { name: "Try again", exact: true })
        .click();
    } else {
      await page.getByRole("button", { name: "OCR Scan", exact: true }).click();
      await expect.poll(() => scans).toBe(1);
    }
    await expect(
      page.getByRole("button", { name: /OCR region Current OCR/ }),
    ).toBeVisible();
    expect(statusReads).toBeGreaterThanOrEqual(1);
  });
}

test("Comic restores completed OCR after restart before HTTP, then withdraws a denied result", async ({
  page,
}) => {
  await installAuthenticatedSession(page);
  let phase: "cold" | "held" | "denied" = "cold";
  let release!: () => void;
  const barrier = new Promise<void>((resolve) => {
    release = resolve;
  });
  let heldReads = 0;
  const target = { kind: "page", id: "0", index: 0 };
  await installStrictApiMock(
    page,
    "Comic OCR durable restoration",
    async (route, url) => {
      if (url.pathname === "/api/content/local-manifest") {
        await route.fulfill({
          headers: retainedManifestHeaders(sourceId, revision),
          json: {
            id: sourceId,
            source_type: "comic",
            title: "Cached OCR comic",
            metadata: {
              document_revision: revision,
              page_count: 1,
              page_refs: [
                { index: 0, asset_path: "pages/0", width: 1200, height: 1800 },
              ],
            },
          },
        });
        return true;
      }
      if (url.pathname === "/api/content/progress") {
        await route.fulfill({
          json: {
            source_id: sourceId,
            source_type: "comic",
            document_revision: revision,
            anchor: { kind: "page", index: 0 },
            is_completed: false,
          },
        });
        return true;
      }
      if (url.pathname === "/api/content/asset") {
        await route.fulfill({ contentType: "image/png", body: png });
        return true;
      }
      if (url.pathname === "/api/content/ocr") {
        if (phase === "held") {
          heldReads++;
          await barrier;
        }
        if (phase === "denied") {
          await route.fulfill({
            status: 403,
            json: { detail: "private-provider-error" },
          });
        } else {
          await route.fulfill({
            headers: retainedContentHeaders(
              `page-ocr/${encodeURIComponent(`${sourceId}:0`)}/v1`,
              revision,
            ),
            json: {
              source_id: sourceId,
              target,
              status: "ready",
              result: {
                source_type: "comic",
                source_id: sourceId,
                target,
                status: "ready",
                document_revision: revision,
                schema_version: "content-ocr-v1",
                engine_signature: "fake-content-ocr:v1",
                normalization_signature: "content-ocr-normalizer:v1",
                generated_at: "2026-09-08T00:00:00Z",
                image_width: 1200,
                image_height: 1800,
                coordinate_space: "original_image_pixels",
                coordinate_unit: "pixel",
                coordinate_origin: "top_left",
                geometry_backprojected: true,
                regions: [
                  {
                    id: "cached-region",
                    text: "Persisted OCR",
                    reading_order: 0,
                    bbox: { x: 120, y: 180, width: 360, height: 90 },
                    geometry_quality: "provider",
                    geometry_source: "line_detector",
                  },
                ],
              },
            },
          });
        }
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
  await enableBetaFeatures(page);
  await page.goto("/comic/ocr-cache");
  const region = page.getByRole("button", { name: /OCR region Persisted OCR/ });
  await expect(region).toBeVisible();
  await expect
    .poll(async () => (await readRetainedContent(page, "ocr-result")).length)
    .toBe(1);
  phase = "held";
  await page.reload();
  await expect.poll(() => heldReads).toBeGreaterThan(0);
  await expect(region).toBeVisible();
  phase = "denied";
  release();
  await expect(region).toHaveCount(0);
  await expect(page.getByText("private-provider-error")).toHaveCount(0);
  await page.reload();
  await expect(region).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: "Comic unavailable" }),
  ).toBeVisible();
});
