import { createHash } from "node:crypto";
import { retainedManifestHeaders } from "./helpers/retainedContent";
import { expect, test, type Page } from "@playwright/test";
import { createTwoPagePdfBytes } from "./helpers/pdfFixture";
import {
  e2eAccessToken,
  fulfillCommonAuthenticatedRoute,
  fulfillNavBootstrapRoute,
  installAuthenticatedSession,
  installStrictApiMock,
} from "./helpers/apiMock";
import { createPdfReaderCacheHost } from "../../../packages/shared/src/clientCache/pdfReaderCacheBridge";
import { createMemoryCacheStorage } from "../../../packages/shared/src/clientCache/memoryStorage";
import { createPdfPageProgressHost } from "../../../packages/shared/src/utils/pdfPageProgressBridge";
import { createPageProgressStore } from "../../../packages/shared/src/utils/pageProgressStore";
import {
  unwrapPdfReaderMessage,
  wrapPdfReaderMessage,
  type PdfReaderSession,
} from "../../../packages/shared/src/utils/pdfReaderSession";

const sourceId = "pdf:chrome-fixture:0";
const title =
  "A very long PDF book title that must move back and forth so the complete title remains readable on a narrow phone screen";

async function installNativeHost(page: Page) {
  const storage = createMemoryCacheStorage();
  const values = new Map<string, string>();
  const progressStore = createPageProgressStore({
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value);
    },
    keys: () => [...values.keys()],
  });
  let cacheHost: ReturnType<typeof createPdfReaderCacheHost> | undefined;
  let progressHost: ReturnType<typeof createPdfPageProgressHost> | undefined;
  await page.exposeFunction(
    "__chromeFixtureMessage",
    (raw: string, session: PdfReaderSession) => {
      const postMessage = (message: unknown) => {
        void page
          .evaluate(
            (data) =>
              window.dispatchEvent(new MessageEvent("message", { data })),
            wrapPdfReaderMessage(session, message),
          )
          .catch((error: unknown) => {
            // Teardown can retire an in-flight bridge reply; live failures matter.
            if (
              !/Execution context was destroyed|Target page, context or browser has been closed/.test(
                String(error),
              )
            )
              throw error;
          });
      };
      cacheHost ??= createPdfReaderCacheHost({
        session,
        isCurrent: () => true,
        canRestore: () => true,
        getStorage: async () => storage,
        invalidate: async () => true,
        postMessage,
      });
      progressHost ??= createPdfPageProgressHost({
        session,
        isCurrent: () => true,
        store: progressStore,
        postMessage,
      });
      const message = unwrapPdfReaderMessage(raw, session);
      if (!progressHost.handle(message)) cacheHost.handle(message);
    },
  );
  await page.addInitScript(
    ({ token, sourceId }) => {
      const session = {
        version: 1,
        id: crypto.randomUUID(),
        sourceId,
        baseUrl: location.origin,
        scope: JSON.stringify([location.origin, "chrome-fixture"]),
        displayUntil: Date.now() + 3600000,
      };
      Object.assign(window, {
        __lumoraNativePdfBootstrap: { session, accessToken: token },
        ReactNativeWebView: {
          postMessage: (raw: string) => {
            void (
              window as unknown as {
                __chromeFixtureMessage: (
                  raw: string,
                  session: unknown,
                ) => Promise<void>;
              }
            ).__chromeFixtureMessage(raw, session);
          },
        },
      });
      localStorage.setItem("ui_locale", "en-US");
    },
    { token: e2eAccessToken, sourceId },
  );
}

async function installPdf(page: Page, native = false) {
  if (native) await installNativeHost(page);
  else await installAuthenticatedSession(page);
  const bytes = createTwoPagePdfBytes();
  const revision = `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
  let releaseProgress!: () => void;
  const progressBarrier = new Promise<void>((resolve) => {
    releaseProgress = resolve;
  });
  await installStrictApiMock(page, "reader chrome", async (route, url) => {
    if (
      url.pathname === "/api/content/local-manifest" ||
      (url.pathname === "/api/content/bundle" &&
        url.searchParams.get("include_text_layer") === "true")
    ) {
      expect(url.searchParams.get("source_id")).toBe(sourceId);
      if (url.pathname === "/api/content/bundle")
        expect(url.searchParams.get("document_revision")).toBe(revision);
      await route.fulfill({
        headers:
          url.pathname === "/api/content/local-manifest"
            ? retainedManifestHeaders(sourceId, revision)
            : { "Cache-Control": "no-store" },
        json: {
          id: sourceId,
          source_type: "pdf",
          title,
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
            text_layer: { pages: [] },
          },
        },
      });
      return true;
    }
    if (
      ["/api/content/progress", "/api/content/progress/sync"].includes(
        url.pathname,
      )
    ) {
      await progressBarrier;
      await route.fulfill({
        json: {
          source_id: sourceId,
          source_type: "pdf",
          document_revision: revision,
          anchor:
            route.request().method() === "GET"
              ? { kind: "page", index: native ? 1 : 0 }
              : route.request().postDataJSON().anchor,
          progress_version: "1".repeat(64),
          updated_at: null,
        },
      });
      return true;
    }
    if (url.pathname === "/api/content/asset") {
      await route.fulfill(
        url.searchParams.get("path") === "document"
          ? { contentType: "application/pdf", body: bytes }
          : {
              contentType: "image/png",
              body: Buffer.from(
                "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lpT0VQAAAABJRU5ErkJggg==",
                "base64",
              ),
            },
      );
      return true;
    }
    if (url.pathname === "/api/content/annotations") {
      await route.fulfill({ json: { items: [] } });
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
  return releaseProgress;
}

async function expectInitializedDesktopPdfPage(page: Page) {
  // This 400x600 fixture fits at the reader's 175% cap in the 1280px viewport.
  // Canvas visibility/sizing can precede its React wrapper-size commit and paint.
  await expect
    .poll(() =>
      page.getByLabel("PDF page 1 canvas").evaluate((canvas) => {
        const wrapper = canvas.parentElement!;
        const viewport = canvas.closest("[data-pdf-reader-viewport]")!;
        const chrome = document.querySelector<HTMLElement>(
          "[data-reader-chrome]",
        )!;
        const canvasBox = canvas.getBoundingClientRect();
        const wrapperBox = wrapper.getBoundingClientRect();
        const chromeInset = Number.parseFloat(
          getComputedStyle(viewport).getPropertyValue("--reader-chrome-height"),
        );
        return {
          canvasSize: [canvasBox.width, canvasBox.height],
          wrapperSize: [wrapperBox.width, wrapperBox.height],
          text: wrapper.querySelector(".textLayer")?.textContent,
          chromeMeasured:
            chromeInset > 0 && chromeInset === chrome.offsetHeight,
        };
      }),
    )
    .toEqual({
      canvasSize: [700, 1050],
      wrapperSize: [700, 1050],
      text: "Cached PDF first page",
      chromeMeasured: true,
    });
}

async function expectStableFold(
  page: Page,
  rootSelector: string,
  pageNumber: number,
  delta: number,
) {
  // The canvas exists at its default intrinsic size before PDF.js finishes.
  // This fixture's text layer is published only after the real render task, so
  // use decoded page content as the fold baseline, not an empty canvas element.
  await expect(
    page.getByText(
      pageNumber === 1 ? "Cached PDF first page" : "Cached PDF second page",
      { exact: true },
    ),
  ).toBeVisible();
  const frames = await page.evaluate(
    async ({ rootSelector, pageNumber, delta }) => {
      const root = document.querySelector<HTMLElement>(rootSelector)!;
      const canvas = document.querySelector<HTMLElement>(
        `[aria-label="PDF page ${pageNumber} canvas"]`,
      )!;
      const sample = () => {
        const view = root.getBoundingClientRect(),
          content = canvas.getBoundingClientRect();
        return [
          view.top,
          view.height,
          root.scrollTop,
          content.top,
          content.width,
          content.height,
        ];
      };
      const frames = [sample()];
      root.dispatchEvent(
        new WheelEvent("wheel", { deltaY: delta, bubbles: true }),
      );
      const until = performance.now() + 300;
      do {
        await new Promise(requestAnimationFrame);
        frames.push(sample());
      } while (performance.now() < until);
      return frames;
    },
    { rootSelector, pageNumber, delta },
  );
  for (const frame of frames)
    frame.forEach((value, index) =>
      expect(
        Math.abs(value - frames[0][index]),
        [
          "viewport top",
          "viewport height",
          "scroll top",
          "canvas top",
          "canvas width",
          "canvas height",
        ][index],
      ).toBeLessThan(0.5),
    );
  await expect(page.locator("[data-reader-chrome]")).toHaveAttribute(
    "data-reader-chrome",
    delta > 0 ? "collapsed" : "visible",
  );
}

test.describe("native-hosted mobile PDF chrome", () => {
  test.use({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  test("restores without header flashing, marquees after touch, and folds without moving pages", async ({
    page,
  }) => {
    const release = await installPdf(page, true);
    try {
      await page.goto("/mobile-pdf/chrome-fixture");
      await expect(page.getByTestId("mobile-pdf-title")).toHaveText(title);
      await expect(page.getByTestId("mobile-pdf-page-label")).toHaveText(
        "Loading PDF…",
      );
      release();
      await expect(page.getByLabel("PDF page 2 canvas")).toBeVisible();
      await expect(page.getByTestId("mobile-pdf-page-label")).toHaveText(
        "Page 2 of 2",
      );
      await expect(page.locator("[data-reader-chrome]")).toHaveAttribute(
        "data-reader-chrome",
        "visible",
      );
      const viewport = page.getByTestId("mobile-pdf-title");
      await expect(viewport).toHaveAttribute("data-overflowing", "true");
      expect(
        await viewport.evaluate((element) => element.clientWidth),
      ).toBeLessThan(390);
      await viewport.tap();
      const track = page.getByTestId("mobile-pdf-title-track");
      await expect(track).toHaveCSS("animation-play-state", "running");
      expect(
        await track.evaluate(
          (element) => getComputedStyle(element).animationName,
        ),
      ).not.toBe("none");
      const travel = await track.evaluate(async (element) => {
        const animation = element.getAnimations()[0];
        animation.pause();
        animation.currentTime =
          Number(animation.effect!.getComputedTiming().duration) / 2;
        await new Promise(requestAnimationFrame);
        const x = new DOMMatrixReadOnly(getComputedStyle(element).transform)
          .m41;
        animation.play();
        return x;
      });
      expect(travel).toBeLessThan(-10);
      await expectStableFold(page, "[data-pdf-scroll-root]", 2, 80);
      await expectStableFold(page, "[data-pdf-scroll-root]", 2, -24);
      await expect(page.getByTestId("mobile-pdf-page-label")).toHaveText(
        "Page 2 of 2",
      );
      await page.emulateMedia({ reducedMotion: "reduce" });
      await expect(track).toHaveCSS("animation-name", "none");
    } finally {
      release();
    }
  });
});

for (const mode of ["page", "scroll"] as const) {
  test(`desktop PDF ${mode} mode keeps its canvas and viewport stationary during chrome transitions`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    const release = await installPdf(page);
    release();
    await page.goto("/pdf/chrome-fixture");
    await expect(page.getByLabel("PDF page 1 canvas")).toBeVisible();
    if (mode === "scroll") {
      await page
        .getByRole("button", { name: "Reader tools", exact: true })
        .click();
      await page
        .getByRole("button", { name: "Scroll mode", exact: true })
        .click();
      await expect(
        page.getByRole("button", { name: "Reader tools", exact: true }),
      ).toHaveAttribute("aria-expanded", "false");
      await expect(page.getByLabel("PDF page 1 canvas")).toBeVisible();
    }
    await expectInitializedDesktopPdfPage(page);
    await expectStableFold(page, "[data-pdf-reader-viewport]", 1, 80);
    await expectStableFold(page, "[data-pdf-reader-viewport]", 1, -24);
  });
}
