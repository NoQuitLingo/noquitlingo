import { createHash } from "node:crypto";
import { retainedManifestHeaders } from "./helpers/retainedContent";
import { expect, test } from "@playwright/test";
import { e2eAccessToken, installStrictApiMock } from "./helpers/apiMock";
import { createTwoPagePdfBytes } from "./helpers/pdfFixture";
import { createPdfReaderCacheHost } from "../../../packages/shared/src/clientCache/pdfReaderCacheBridge";
import { createMemoryCacheStorage } from "../../../packages/shared/src/clientCache/memoryStorage";
import { createPdfPageProgressHost } from "../../../packages/shared/src/utils/pdfPageProgressBridge";
import { createPageProgressStore } from "../../../packages/shared/src/utils/pageProgressStore";
import {
  unwrapPdfReaderMessage,
  wrapPdfReaderMessage,
  type PdfReaderSession,
} from "../../../packages/shared/src/utils/pdfReaderSession";

type NativePdfPacket = { message?: { type?: string; operation?: string } };
type NativePdfFixtureWindow = Window & {
  __nativeFixtureSession?: PdfReaderSession;
  __nativePackets?: NativePdfPacket[];
  __nativePdfCacheRequest?: (
    packet: string,
    session: PdfReaderSession,
  ) => Promise<void>;
};

test("native-hosted PDF restores its scoped directory without browser auth, fences live progress, and retires the bridge", async ({
  page,
  baseURL,
}) => {
  const sourceId = "pdf:native-cache:0";
  await page.context().addCookies([
    {
      name: "native-pdf-must-ignore-cookie",
      value: "unrelated-browser-session",
      url: new URL(baseURL!).origin,
    },
  ]);
  // Native transport is simulated, but the production host validator/handler is
  // real. This storage survives WebView reloads outside the browser context.
  const nativeDisk = createMemoryCacheStorage();
  const bookmarks = new Map<string, string>();
  const progressStore = createPageProgressStore({
    getItem: (key) => bookmarks.get(key) ?? null,
    setItem: (key, raw) => {
      bookmarks.set(key, raw);
    },
    keys: () => [...bookmarks.keys()],
  });
  const progressHosts = new Map<
    string,
    ReturnType<typeof createPdfPageProgressHost>
  >();
  const nativeHosts = new Map<
    string,
    ReturnType<typeof createPdfReaderCacheHost>
  >();
  const bridgeFailures: string[] = [];
  const recordBridgeFailure = (error: unknown) => {
    // Reload kills the receiving JS realm, just as a retired WebView drops an
    // already-injected reply. Live-session transport errors remain failures.
    if (!String(error).includes("Execution context was destroyed"))
      bridgeFailures.push(String(error));
  };
  let nativeClock = Date.now();
  let activeNativeSession = "";
  await page.exposeFunction(
    "__nativePdfCacheRequest",
    (packet: string, session: PdfReaderSession) => {
      activeNativeSession = session.id;
      const payload = unwrapPdfReaderMessage(packet, session) as {
        expiresAt: number;
      };
      nativeClock = payload.expiresAt - 1_500; // Match Playwright's controlled device clock.
      let progressHost = progressHosts.get(session.id);
      if (!progressHost) {
        progressHost = createPdfPageProgressHost({
          session,
          store: progressStore,
          now: () => nativeClock,
          isCurrent: () => activeNativeSession === session.id,
          postMessage: (message) => {
            void page
              .evaluate(
                (data) =>
                  window.dispatchEvent(new MessageEvent("message", { data })),
                wrapPdfReaderMessage(session, message),
              )
              .catch(recordBridgeFailure);
          },
        });
        progressHosts.set(session.id, progressHost);
      }
      if (progressHost.handle(payload)) return;
      let host = nativeHosts.get(session.id);
      if (!host) {
        host = createPdfReaderCacheHost({
          session,
          now: () => nativeClock,
          isCurrent: () => activeNativeSession === session.id,
          canRestore: () => true,
          getStorage: async () => nativeDisk,
          invalidate: async () => {
            await nativeDisk.invalidate(session.scope, ["visual-content"]);
            return true;
          },
          postMessage: (message) => {
            void page
              .evaluate(
                (data) =>
                  window.dispatchEvent(new MessageEvent("message", { data })),
                wrapPdfReaderMessage(session, message),
              )
              .catch(recordBridgeFailure);
          },
        });
        nativeHosts.set(session.id, host);
      }
      host.handle(payload);
    },
  );
  await page.clock.install();
  page.on("pageerror", (error) =>
    console.error("Native PDF fixture runtime error:", error.message),
  );
  // Force both the initial HTTP read and subsequent Range reads through the
  // real PDF.js display build. withCredentials:false alone leaks this cookie.
  // Exercise real v2 worker lookup and inherited geometry/font resources across
  // the native cache bridge, refreshes, retirement, and authenticated Range reads.
  // The resumed page must lack embedded text: a failed optional extraction
  // must not offer retry when PDF.js already supplied selectable text.
  const bytes = createTwoPagePdfBytes(100_000, true, "graphic");
  let rangeReads = 0;
  let headReads = 0;
  let fullDocumentGets = 0;
  const revision = `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
  await page.addInitScript(
    ({ token, sourceId }) => {
      const packets: NativePdfPacket[] = [];
      const session: PdfReaderSession = {
        version: 1,
        id: crypto.randomUUID(),
        sourceId,
        baseUrl: location.origin,
        scope: JSON.stringify([
          location.origin,
          localStorage.getItem("native-fixture-account") ?? "account-a",
        ]),
        displayUntil: Date.now() + 23 * 60 * 60 * 1000,
      };
      Object.assign(window, {
        __nativeFixtureSession: session,
        __nativePackets: packets,
        __noQuitLingoNativePdfBootstrap: { session, accessToken: token },
        ReactNativeWebView: {
          postMessage: (value: string) => {
            const packet = JSON.parse(value);
            packets.push(packet);
            if (
              ["PDF_CACHE_REQUEST", "PDF_PROGRESS_REQUEST"].includes(
                packet.message?.type,
              )
            ) {
              const fixture = window as NativePdfFixtureWindow;
              if (typeof fixture.__nativePdfCacheRequest !== "function")
                throw new Error("Missing native PDF cache bridge");
              void fixture.__nativePdfCacheRequest(value, session);
            }
          },
        },
      });
      localStorage.setItem("access_token", "unrelated-browser-token");
      localStorage.setItem("refresh_token", "unrelated-browser-refresh");
      localStorage.setItem("token_expiry", "1");
      localStorage.setItem("ui_locale", "en-US");
    },
    { token: e2eAccessToken, sourceId },
  );
  let phase = "cold";
  let release!: () => void;
  let barrier = new Promise<void>((resolve) => {
    release = resolve;
  });
  const reads: Array<{ phase: string; path: string }> = [];
  const writes: Array<{
    anchor: { index: number };
    document_revision: string;
  }> = [];
  const authRequests: string[] = [];
  const browserRuntimeRequests: string[] = [];
  let deniedAssetReads = 0;
  let textWindowRequests = 0;
  let textExtractionRecovered = false;
  page.on("request", (request) => {
    const pathname = new URL(request.url()).pathname;
    if (pathname.startsWith("/api/auth/")) authRequests.push(request.url());
    if (pathname === "/src/lib/browserRuntime.ts")
      browserRuntimeRequests.push(pathname);
  });
  const nativePackets = () =>
    page.evaluate(() => {
      const packets = (window as NativePdfFixtureWindow).__nativePackets;
      if (!Array.isArray(packets))
        throw new Error("Missing native PDF packets");
      return packets;
    });
  await installStrictApiMock(page, "native PDF cache", async (route, url) => {
    if (url.pathname === "/api/logs") {
      await route.fulfill({ status: 204 });
      return true;
    }
    const requestHeaders = await route.request().allHeaders();
    expect(
      requestHeaders.authorization,
      `Native credential on ${url.pathname}`,
    ).toBe(`Bearer ${e2eAccessToken}`);
    expect(requestHeaders.cookie, `Cookie on ${url.pathname}`).toBeUndefined();
    if (
      url.pathname === "/api/content/local-manifest" ||
      url.pathname === "/api/content/bundle" ||
      url.pathname === "/api/content/progress" ||
      url.pathname === "/api/content/progress/sync"
    ) {
      if (route.request().method() !== "GET") {
        const body = route.request().postDataJSON();
        writes.push(body);
        await route.fulfill({
          json: {
            ...body,
            progress_version: String(writes.length + 2).padStart(64, "0"),
            updated_at: null,
          },
        });
        return true;
      }
      const requestedPhase = phase;
      const isDirectoryRead = url.pathname === "/api/content/local-manifest";
      const isResumeRead = url.pathname.endsWith("progress");
      const isTextWindow =
        url.pathname.endsWith("bundle") &&
        url.searchParams.has("include_text_layer");
      if (isTextWindow) {
        textWindowRequests++;
        if (phase === "cold") {
          expect(
            (await nativePackets()).some(
              (packet) => packet.message?.type === "PDF_PAGE_RENDERED",
            ),
          ).toBe(true);
        }
      }
      if (isDirectoryRead || isResumeRead) {
        reads.push({ phase: requestedPhase, path: url.pathname });
        if (
          (requestedPhase === "warm" && isResumeRead) ||
          requestedPhase === "held" ||
          requestedPhase === "other-account"
        )
          await barrier;
      }
      if (isDirectoryRead || isTextWindow)
        await route.fulfill({
          headers: isDirectoryRead
            ? retainedManifestHeaders(sourceId, revision)
            : { "Cache-Control": "no-store" },
          json: {
            id: sourceId,
            source_type: "pdf",
            title: "Native cached PDF",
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
              pdf_load_policy: {
                version: 2,
                mode: "verified_tree_direct",
                page_count: 2,
                root: {
                  ref: [2, 0],
                  count: 2,
                  kids: [
                    {
                      ref: [8, 0],
                      count: 1,
                      kids: [{ ref: [3, 0], count: 1 }],
                    },
                    {
                      ref: [9, 0],
                      count: 1,
                      kids: [{ ref: [4, 0], count: 1 }],
                    },
                  ],
                },
              },
              text_layer: {
                pages:
                  isTextWindow && !textExtractionRecovered
                    ? [
                        {
                          page_index: 1,
                          status: "unavailable",
                          error_code: "pdf_text_extraction_failed",
                        },
                      ]
                    : [],
              },
            },
          },
        });
      else
        await route.fulfill({
          json: {
            source_id: sourceId,
            source_type: "pdf",
            document_revision: revision,
            anchor: {
              kind: "page",
              index:
                writes.at(-1)?.anchor.index ??
                (requestedPhase === "cold" ? 1 : 0),
            },
            progress_version: String(
              requestedPhase === "cold" ? 1 : writes.length + 2,
            ).padStart(64, "0"),
            is_completed: writes.length > 0,
            updated_at: null,
          },
        });
      return true;
    }
    if (url.pathname === "/api/content/asset") {
      expect(url.searchParams.get("document_revision")).toBe(revision);
      expect(url.searchParams.has("access_token")).toBe(false);
      if (phase === "asset-denied") {
        deniedAssetReads++;
        await route.fulfill({
          status: 403,
          json: { detail: "private PDF asset failure" },
        });
        return true;
      }
      const range = requestHeaders.range?.match(/^bytes=([0-9]+)-([0-9]+)$/);
      if (range) rangeReads++;
      else if (route.request().method() === "HEAD") headReads++;
      else fullDocumentGets++;
      const begin = range ? Number(range[1]) : 0;
      const end = range
        ? Math.min(Number(range[2]) + 1, bytes.length)
        : bytes.length;
      await route.fulfill({
        status: range ? 206 : 200,
        contentType: "application/pdf",
        headers: {
          "Accept-Ranges": "bytes",
          "Content-Length": String(end - begin),
          "Content-Encoding": "identity",
          ...(range
            ? { "Content-Range": `bytes ${begin}-${end - 1}/${bytes.length}` }
            : {}),
        },
        body:
          route.request().method() === "HEAD"
            ? undefined
            : bytes.subarray(begin, end),
      });
      return true;
    }
    if (url.pathname === "/api/content/annotations") {
      await route.fulfill({ json: { items: [] } });
      return true;
    }
    return false;
  });
  const send = async (message: unknown) =>
    page.evaluate((payload) => {
      const session = (window as NativePdfFixtureWindow).__nativeFixtureSession;
      if (!session) throw new Error("Missing native PDF fixture session");
      window.dispatchEvent(
        new MessageEvent("message", {
          data: JSON.stringify({
            version: 1,
            sessionId: session.id,
            scope: session.scope,
            sourceId: session.sourceId,
            message: payload,
          }),
        }),
      );
    }, message);

  const nativeMessages = async () =>
    (await nativePackets()).map((packet) => packet.message);
  const readyMessage = expect.objectContaining({
    type: "PDF_READY",
    sourceId,
    documentRevision: revision,
    title: "Native cached PDF",
    pageCount: 2,
  });
  const expectReady = () =>
    expect.poll(nativeMessages).toContainEqual(readyMessage);
  // In a WebView the native host owns page chrome; its current-page signal
  // must match the restored or newly selected page.
  const expectCurrentPage = (pageIndex: number) =>
    expect
      .poll(async () =>
        (await nativeMessages())
          .filter((m) => m?.type === "PAGE_CHANGED")
          .at(-1),
      )
      .toMatchObject({ sourceId, pageIndex });
  const canvases = page.getByLabel(/PDF page \d+ canvas/);

  await page.goto("/mobile-pdf/native-cache");
  await expectCurrentPage(1);
  await expect(page.getByLabel("PDF page 2 canvas")).toBeVisible();
  await expect.poll(nativeMessages).toEqual(
    expect.arrayContaining([
      readyMessage,
      expect.objectContaining({
        type: "PDF_PAGE_RENDERED",
        documentRevision: revision,
        pageIndex: 1,
      }),
    ]),
  );
  await expect.poll(() => rangeReads).toBeGreaterThan(0);
  expect(headReads).toBe(1);
  expect(fullDocumentGets).toBe(0);
  expect(authRequests).toEqual([]);
  expect(writes).toEqual([]);
  expect(
    (await nativePackets()).filter(
      (packet) => packet.message?.type === "PDF_CONTENT_CHANGED",
    ),
  ).toEqual([]);
  const reloadText = page.getByRole("button", {
    name: "Reload selectable text",
  });
  await expect(reloadText).toBeVisible();
  await expect(reloadText).toHaveText("");
  // Resume/owner setup may retire an initial request. Keep the provider failed
  // until the explicit retry, rather than letting an aborted first read consume
  // a one-shot failure and make this scenario accidentally succeed.
  const failedTextReads = textWindowRequests;
  expect(failedTextReads).toBeGreaterThanOrEqual(1);
  expect(failedTextReads).toBeLessThanOrEqual(2);
  await page.clock.fastForward(1_000);
  expect(textWindowRequests).toBe(failedTextReads);
  textExtractionRecovered = true;
  await reloadText.click();
  await expect(reloadText).toHaveCount(0);
  expect(textWindowRequests).toBe(failedTextReads + 1);
  await page.clock.fastForward(1_000);
  expect(writes).toEqual([]);
  await expect.poll(async () => (await nativeDisk.usage()).entries).toBe(1);
  expect(
    await page.evaluate(async () =>
      (await indexedDB.databases()).map((database) => database.name),
    ),
  ).not.toContain("noquitlingo-client-read-cache");
  expect(await page.evaluate(() => localStorage.getItem("access_token"))).toBe(
    "unrelated-browser-token",
  );

  // Observe the local bookmark before the newer server bookmark moves it back.
  phase = "warm";
  try {
    await page.reload({ waitUntil: "domcontentloaded" });
    await expectReady();
    await expectCurrentPage(1);
    await expect
      .poll(() => reads.filter((read) => read.phase === "warm").length)
      .toBe(1);
  } finally {
    release();
  }
  await expectCurrentPage(0);
  await expect(page.getByRole("status")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Reload selectable text" }),
  ).toHaveCount(0);

  await page.clock.fastForward(3_600_001);
  phase = "held";
  barrier = new Promise<void>((resolve) => {
    release = resolve;
  });
  try {
    await page.reload({ waitUntil: "domcontentloaded" });
    await expectReady();
    await expect(
      page.getByText(
        "You can browse this PDF. Page progress is not saved until your reading position is confirmed.",
      ),
    ).toHaveCount(0);
    await expect
      .poll(() => reads.filter((read) => read.phase === "held").length)
      .toBe(2);
    await expect(
      page.getByRole("button", { name: "Reload selectable text" }),
    ).toHaveCount(0);
    await send({ type: "GO_TO_PAGE", pageIndex: 1 });
    await expectCurrentPage(1);
    await page.waitForTimeout(650);
    expect(writes).toEqual([]);
  } finally {
    phase = "ready";
    release();
  }
  await expect.poll(() => writes.length).toBeGreaterThan(0);
  await expect
    .poll(
      async () =>
        (await nativePackets()).filter(
          (packet) =>
            packet.message?.type === "PDF_CONTENT_CHANGED" &&
            packet.message.operation === "progress",
        ).length,
    )
    .toBeGreaterThan(0);
  for (const write of writes)
    expect(write).toMatchObject({
      anchor: { index: 1 },
      document_revision: revision,
    });
  await expectCurrentPage(1);
  await send({ type: "RETIRE" });
  await expect(
    page.getByText(
      "Your session expired. Sign in again, then reopen this PDF.",
    ),
  ).toBeVisible();
  const readyBeforeLateAuth = (await nativeMessages()).filter(
    (message) => message?.type === "PDF_READY",
  ).length;
  await send({ type: "SET_AUTH", accessToken: "late-token", retry: true });
  await expect(canvases).toHaveCount(0);
  expect(
    (await nativeMessages()).filter((message) => message?.type === "PDF_READY"),
  ).toHaveLength(readyBeforeLateAuth);
  expect(authRequests).toEqual([]);

  phase = "other-account";
  barrier = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.evaluate(() =>
    localStorage.setItem("native-fixture-account", "account-b"),
  );
  try {
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect
      .poll(() => reads.filter((read) => read.phase === "other-account").length)
      .toBeGreaterThan(0);
    await expect(canvases).toHaveCount(0);
    expect(await nativeMessages()).not.toContainEqual(
      expect.objectContaining({ type: "PDF_READY" }),
    );
  } finally {
    phase = "ready";
    release();
  }
  await expectReady();
  phase = "asset-denied";
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect.poll(() => deniedAssetReads).toBeGreaterThan(0);
  await expect.poll(nativeMessages).toContainEqual(
    expect.objectContaining({
      type: "PDF_ERROR",
      code: "access_denied",
      operation: "document",
      fatal: true,
    }),
  );
  await expect(canvases).toHaveCount(0);
  await expect(page.getByText("private PDF asset failure")).toHaveCount(0);
  expect(bridgeFailures).toEqual([]);
  expect(browserRuntimeRequests).toEqual([]);
  nativeHosts.forEach((host) => host.dispose());
});
