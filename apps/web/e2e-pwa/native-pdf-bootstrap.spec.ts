import { createHash } from "node:crypto";
import { expect, test } from "@playwright/test";
import { e2eAccessToken, installStrictApiMock } from "../e2e/helpers/apiMock";
import { createTwoPagePdfBytes } from "../e2e/helpers/pdfFixture";

// A production HTML/worker boundary test, not a native-device latency benchmark.
// Each test starts with an empty HTTP/SW profile and no native manifest cache.
test("cold native PDF paints without external fonts or a whole-app PWA install", async ({
  page,
}) => {
  const bytes = createTwoPagePdfBytes();
  const revision = `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
  const sourceId = "pdf:cold-bootstrap:0";
  const unwanted: string[] = [];
  page.context().on("request", (request) => {
    const url = new URL(request.url());
    if (
      url.hostname === "fonts.googleapis.com" ||
      url.hostname === "fonts.gstatic.com" ||
      url.pathname === "/sw.js"
    )
      unwanted.push(url.hostname + url.pathname);
  });
  let releaseFonts!: () => void;
  const fontsHeld = new Promise<void>((resolve) => {
    releaseFonts = resolve;
  });
  await page.route("https://fonts.googleapis.com/**", async (route) => {
    await fontsHeld;
    await route.fulfill({ contentType: "text/css", body: "" });
  });
  await page.addInitScript(
    ({ token, sourceId }) => {
      const session = {
        version: 1,
        id: crypto.randomUUID(),
        sourceId,
        baseUrl: location.origin,
        scope: JSON.stringify([location.origin, "e2e-user"]),
        displayUntil: Date.now() + 23 * 60 * 60 * 1000,
      };
      const packets: Array<{ type: string; pageIndex?: number }> = [];
      // Resume checks the native bookmark store before it can use server progress.
      // Start empty and keep writes only for the lifetime of this document.
      const bookmarks = new Map<string, string>();
      // Reproduce Android delivering before-content credentials after the
      // production module has already started. No font request may hide it.
      setTimeout(() => {
        Object.assign(window, {
          __noQuitLingoNativePdfBootstrap: { session, accessToken: token },
        });
      }, 300);
      Object.assign(window, {
        __coldPdfPackets: packets,
        ReactNativeWebView: {
          postMessage(raw: string) {
            const packet = JSON.parse(raw);
            const message = packet.message;
            packets.push({ type: message.type, pageIndex: message.pageIndex });
            // The optional native content cache remains unavailable.
            if (
              ["PDF_CACHE_REQUEST", "PDF_PROGRESS_REQUEST"].includes(
                message.type,
              )
            ) {
              const progress = message.type === "PDF_PROGRESS_REQUEST";
              let result: unknown;
              if (progress) {
                const current = bookmarks.get(message.key) ?? null;
                if (message.operation === "read") result = current;
                else if (message.operation === "keys")
                  result = [...bookmarks.keys()];
                else if (message.operation === "compareAndSet") {
                  result = current === message.expected;
                  if (result) bookmarks.set(message.key, message.next);
                } else throw new Error("Unexpected native bookmark operation");
              }
              queueMicrotask(() =>
                window.dispatchEvent(
                  new MessageEvent("message", {
                    data: JSON.stringify({
                      ...packet,
                      message: {
                        type:
                          message.type === "PDF_CACHE_REQUEST"
                            ? "PDF_CACHE_RESULT"
                            : "PDF_PROGRESS_RESULT",
                        requestId: message.requestId,
                        ok: progress,
                        result,
                      },
                    }),
                  }),
                ),
              );
            }
          },
        },
      });
      localStorage.setItem("ui_locale", "en-US");
    },
    { token: e2eAccessToken, sourceId },
  );
  await installStrictApiMock(page, "cold native PDF", async (route, url) => {
    const isTextWindow =
      url.pathname === "/api/content/bundle" &&
      url.searchParams.get("include_text_layer") === "true";
    if (url.pathname === "/api/content/local-manifest" || isTextWindow) {
      expect(route.request().method()).toBe("GET");
      expect(url.searchParams.get("source_id")).toBe(sourceId);
      if (isTextWindow)
        expect(url.searchParams.get("document_revision")).toBe(revision);
      await route.fulfill({
        headers: { "Cache-Control": "no-store" },
        json: {
          id: sourceId,
          source_type: "pdf",
          title: "Cold PDF",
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
    if (url.pathname === "/api/content/progress") {
      expect(route.request().method()).toBe("GET");
      await route.fulfill({
        json: {
          source_id: sourceId,
          source_type: "pdf",
          document_revision: revision,
          anchor: { kind: "page", index: 1 },
          progress_version: "1".repeat(64),
          is_completed: false,
          updated_at: null,
        },
      });
      return true;
    }
    if (url.pathname === "/api/content/annotations") {
      await route.fulfill({ json: { items: [] } });
      return true;
    }
    if (url.pathname === "/api/content/asset") {
      expect(url.searchParams.get("document_revision")).toBe(revision);
      await route.fulfill({ contentType: "application/pdf", body: bytes });
      return true;
    }
    return false;
  });
  try {
    // Don't wait for window.load: a held decorative stylesheet must not prevent
    // the real PDF_PAGE_RENDERED milestone or its visible nonempty canvas.
    await page.goto("/mobile-pdf/cold-bootstrap", { waitUntil: "commit" });
    await expect
      .poll(() =>
        page.evaluate(() =>
          (
            window as unknown as {
              __coldPdfPackets: Array<{ type: string; pageIndex?: number }>;
            }
          ).__coldPdfPackets.some(
            (message) =>
              message.type === "PDF_PAGE_RENDERED" && message.pageIndex === 1,
          ),
        ),
      )
      .toBe(true);
    await expect(page.getByLabel("PDF page 2 canvas")).toBeVisible();
    expect(
      await page.getByLabel("PDF page 2 canvas").evaluate((node) => {
        const canvas = node as HTMLCanvasElement;
        return canvas.width > 0 && canvas.height > 0;
      }),
    ).toBe(true);
    await page.waitForLoadState("load");
    expect(unwanted).toEqual([]);
    expect(
      await page.evaluate(
        async () => (await navigator.serviceWorker.getRegistrations()).length,
      ),
    ).toBe(0);
    expect(await page.evaluate(() => caches.keys())).toEqual([]);
  } finally {
    releaseFonts();
  }
});

test("invalid native admission does not install browser assets either", async ({
  page,
}) => {
  const requests: string[] = [];
  page.context().on("request", (request) => {
    const url = new URL(request.url());
    if (/^fonts\./.test(url.hostname) || url.pathname === "/sw.js")
      requests.push(url.pathname);
  });
  await page.addInitScript(() => {
    Object.assign(window, { ReactNativeWebView: { postMessage() {} } });
    localStorage.setItem("ui_locale", "en-US");
  });
  await page.goto("/mobile-pdf/cold-bootstrap");
  await expect(page.getByRole("alert")).toBeVisible();
  expect(requests).toEqual([]);
  expect(
    await page.evaluate(
      async () => (await navigator.serviceWorker.getRegistrations()).length,
    ),
  ).toBe(0);
});
