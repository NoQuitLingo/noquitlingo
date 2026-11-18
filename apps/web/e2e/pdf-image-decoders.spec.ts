import { createHash } from "node:crypto";
import { expect, test } from "@playwright/test";
import {
  fulfillCommonAuthenticatedRoute,
  fulfillNavBootstrapRoute,
  installAuthenticatedSession,
  installStrictApiMock,
} from "./helpers/apiMock";
import { createScannedPdfBytes } from "./helpers/pdfFixture";

// Assert pixels, not canvas existence or renderTask completion: PDF.js can
// fulfill rendering while silently replacing unavailable decoded images with null.
test("Mobile PDF paints JPEG2000 and fax-compressed scans using bundled decoders", async ({
  page,
}) => {
  await installAuthenticatedSession(page);
  const bytes = createScannedPdfBytes();
  const revision = `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
  const sourceId = "pdf:decoder-fixture:0";
  const manifest = {
    id: sourceId,
    source_type: "pdf",
    title: "Scanned PDF decoder fixture",
    metadata: {
      document_revision: revision,
      document_asset_path: "document",
      page_count: 1,
      page_refs: [{ index: 0, asset_path: "pages/0", width: 100, height: 100 }],
    },
  };
  await installStrictApiMock(page, "PDF image decoders", async (route, url) => {
    if (
      url.pathname === "/api/content/local-manifest" ||
      url.pathname === "/api/content/bundle"
    ) {
      await route.fulfill({ json: manifest });
      return true;
    }
    if (url.pathname === "/api/content/progress") {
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
        await route.fulfill({ contentType: "application/pdf", body: bytes });
      } else {
        // Optional raster previews must not stand in for the PDF.js canvas.
        await route.fulfill({
          status: 404,
          json: { detail: "No fixture raster" },
        });
      }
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
    if (await fulfillCommonAuthenticatedRoute(route, url)) return true;
    return fulfillNavBootstrapRoute(route, url);
  });
  await page.goto("/mobile-pdf/decoder-fixture");
  const canvas = page.getByLabel("PDF page 1 canvas");
  await expect(canvas).toBeVisible();
  await expect
    .poll(() =>
      canvas.evaluate((element) => {
        const c = element as HTMLCanvasElement;
        const context = c.getContext("2d")!;
        const sample = (x: number, y: number) =>
          Array.from(
            context.getImageData(
              Math.floor(c.width * x),
              Math.floor(c.height * y),
              1,
              1,
            ).data,
          );
        return {
          green: sample(0.25, 0.5),
          black: sample(0.75, 0.25),
          white: sample(0.75, 0.75),
        };
      }),
    )
    .toEqual({
      green: [0, 160, 80, 255],
      black: [0, 0, 0, 255],
      white: [255, 255, 255, 255],
    });
});
