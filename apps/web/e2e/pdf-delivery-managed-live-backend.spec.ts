import { createHash, randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  expect,
  test,
  type APIRequestContext,
  type Page,
  type Request,
} from "@playwright/test";
import { SIGNUP_TERMS_VERSION } from "../../../packages/api/src/legalDocuments";
import { createTwoPagePdfBytes } from "./helpers/pdfFixture";

// Real authentication, picker/intake, native PDF import, SQL, HTTP, PDF.js and
// stream teardown. Only the offline/cache-miss phases block requests; no
// synthetic responses. Local/server, not live CF or native OS.
const root = process.env.NOQUITLINGO_MANAGED_AUDIOBOOK_FIXTURE;
test.skip(!root, "Run tests/e2e/test_managed_pdf_browser.py");
test.describe.configure({ retries: 0 });
test.use({ trace: "off", video: "off", screenshot: "off" });
test.setTimeout(180_000);

async function fetchSafe(
  request: APIRequestContext,
  url: string,
  options: Parameters<APIRequestContext["fetch"]>[1] = {},
) {
  try {
    return await request.fetch(url, {
      timeout: 15_000,
      maxRedirects: 0,
      ...options,
    });
  } catch {
    throw new Error("Owned PDF backend request did not complete");
  }
}
async function account(request: APIRequestContext) {
  const nonce = randomUUID();
  const credentials = {
    email: `managed-pdf-${nonce}@example.com`,
    username: `pdf-${nonce.slice(0, 8)}`,
    password: `${nonce}!Aa9`,
  };
  expect(
    (
      await fetchSafe(request, "/api/auth/register", {
        method: "POST",
        data: { ...credentials, terms_version: SIGNUP_TERMS_VERSION },
      })
    ).status(),
  ).toBe(201);
  const response = await fetchSafe(request, "/api/auth/login", {
    method: "POST",
    data: credentials,
  });
  expect(response.status()).toBe(200);
  const { access_token } = await response.json();
  return { credentials, headers: { Authorization: `Bearer ${access_token}` } };
}
async function rendered(page: Page, number: number) {
  const canvas = page.getByLabel(`PDF page ${number} canvas`);
  await expect(canvas).toBeVisible({ timeout: 30_000 });
  await expect
    .poll(() =>
      canvas.evaluate((element) => {
        const canvas = element as HTMLCanvasElement;
        if (
          !canvas.width ||
          !canvas.height ||
          canvas.width * canvas.height > 4_000_000
        )
          return false;
        const pixels = canvas
          .getContext("2d")
          ?.getImageData(0, 0, canvas.width, canvas.height).data;
        if (!pixels) return false;
        let ink = 0;
        for (let offset = 0; offset < pixels.length; offset += 4)
          if (
            pixels[offset + 3] > 0 &&
            pixels[offset] < 200 &&
            pixels[offset + 1] < 200 &&
            pixels[offset + 2] < 200
          )
            ink++;
        return ink > 100;
      }),
    )
    .toBe(true);
}

type BodyProbe = {
  range: boolean;
  length: number;
  bytes: number;
  eof: boolean;
  consumerCancelled: boolean;
  aborted: boolean;
};
type ProbeWindow = Window & { __pdfBodies?: BodyProbe[] };
async function installBodyObserver(page: Page) {
  await page.addInitScript(() => {
    const observed = window as ProbeWindow;
    const bodies: BodyProbe[] = [];
    observed.__pdfBodies = bodies;
    const original = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const response = await original(input, init);
      const url = new URL(
        input instanceof Request ? input.url : String(input),
        location.href,
      );
      if (
        !/^\/api\/content\/delivery\/pdf\/[1-9][0-9]*$/.test(url.pathname) ||
        !response.body
      )
        return response;
      const probe: BodyProbe = {
        range: new Headers(init?.headers).has("Range"),
        length: Number(response.headers.get("Content-Length")),
        bytes: 0,
        eof: false,
        consumerCancelled: false,
        aborted: false,
      };
      bodies.push(probe);
      init?.signal?.addEventListener(
        "abort",
        () => {
          probe.aborted = true;
        },
        { once: true },
      );
      // Observe native reader calls; retain the exact Response/stream/chunks and
      // underlying cancellation. No synthetic body, route interception or tee.
      const getReader = response.body.getReader;
      response.body.getReader = function (
        this: ReadableStream<Uint8Array>,
        options?: ReadableStreamGetReaderOptions,
      ) {
        const reader = getReader.call(
          this,
          options,
        ) as ReadableStreamDefaultReader<Uint8Array>;
        const read = reader.read.bind(reader);
        const cancel = reader.cancel.bind(reader);
        reader.read = async () => {
          const result = await read();
          if (result.done) probe.eof = true;
          else probe.bytes += result.value.byteLength;
          return result;
        };
        reader.cancel = (reason) => {
          probe.consumerCancelled = true;
          return cancel(reason);
        };
        return reader;
      } as typeof response.body.getReader;
      return response;
    };
  });
}
const bodyProbes = (page: Page) =>
  page.evaluate(() => {
    const bodies = (window as ProbeWindow).__pdfBodies;
    if (!bodies) throw new Error("Missing PDF body observer");
    return bodies;
  });

test("real managed PDF renders through negotiation, resumes, and drains every stream before withdrawal", async ({
  page,
  request,
  playwright,
}) => {
  await installBodyObserver(page);
  const bodies: BodyProbe[] = [];
  const probes = await playwright.request.newContext({
    baseURL: process.env.VITE_API_TARGET,
  });
  const bytes = createTwoPagePdfBytes(256 * 1024);
  const revision = `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
  const requests: Array<{
    method: string;
    range: boolean;
    negotiated: boolean;
    status?: number;
    terminal?: "finished" | "aborted" | "failed";
  }> = [];
  const tracked = new WeakMap<Request, (typeof requests)[number]>();
  let pageErrors = 0;
  let passed = false;
  let phase = "registration";
  let capabilitiesInUrls = 0;
  page.on("pageerror", () => pageErrors++);
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (!/^\/api\/content\/delivery\/pdf\/[1-9][0-9]*$/.test(url.pathname))
      return;
    if (
      [...url.searchParams.keys()].some(
        (key) => key !== "revision" && key !== "validator",
      )
    )
      capabilitiesInUrls++;
    const headers = request.headers();
    const entry = {
      method: request.method(),
      range: Boolean(headers.range),
      negotiated: headers["x-noquitlingo-accept-delivery"] === "v3",
    };
    if (requests.length >= 128) throw new Error("PDF request budget exceeded");
    requests.push(entry);
    tracked.set(request, entry);
  });
  page.on("response", (response) => {
    const entry = tracked.get(response.request());
    if (entry) entry.status = response.status();
  });
  page.on("requestfinished", (request) => {
    const entry = tracked.get(request);
    if (entry) entry.terminal = "finished";
  });
  page.on("requestfailed", (request) => {
    const entry = tracked.get(request);
    if (entry)
      entry.terminal =
        request.failure()?.errorText === "net::ERR_ABORTED"
          ? "aborted"
          : "failed";
  });
  const streamCounts = async () =>
    JSON.parse(
      await readFile(path.join(root!, "pdf-streams.json"), "utf8"),
    ) as { opened: number; closed: number; active: number };
  try {
    const alice = await account(request);
    const bob = await account(request);
    await page.goto("/login");
    await page
      .getByRole("button", { name: "Sign in with email", exact: true })
      .click();
    await page.locator('input[type="email"]').fill(alice.credentials.email);
    await page
      .locator('input[type="password"]')
      .fill(alice.credentials.password);
    await page.getByRole("button", { name: /sign in/i }).click();
    await page.waitForURL("**/nav");
    await page.goto("/library");
    phase = "picker-import";
    const [picker] = await Promise.all([
      page.waitForEvent("filechooser"),
      page.getByRole("button", { name: "Add a book", exact: true }).click(),
    ]);
    const [receipt] = await Promise.all([
      page.waitForResponse(
        async (response) => {
          const path = new URL(response.url()).pathname;
          if (
            !/^\/api\/content\/uploads\/[^/]+$/.test(path) ||
            path.endsWith("/sessions")
          )
            return false;
          const { status } = await response.json();
          return status === "ready" || status === "failed";
        },
        { timeout: 90_000 },
      ),
      picker.setFiles({
        name: "managed-delivery.pdf",
        mimeType: "application/pdf",
        buffer: bytes,
      }),
    ]);
    const upload = await receipt.json();
    expect(upload.status, upload.error?.code).toBe("ready");
    const progress = page.getByTestId("content-upload-progress");
    await expect(progress).toContainText("Files added", { timeout: 90_000 });
    await progress
      .getByRole("button", { name: "Dismiss upload status", exact: true })
      .click();
    const catalogResponse = await fetchSafe(
      probes,
      "/api/content/catalog/pdf",
      { headers: alice.headers },
    );
    expect(catalogResponse.status()).toBe(200);
    const catalog = await catalogResponse.json();
    expect(catalog.items).toHaveLength(1);
    const book = catalog.items[0];
    const sourceId = `pdf:${book.id}:0`;
    const bundleResponse = await fetchSafe(
      probes,
      `/api/content/bundle?${new URLSearchParams({ source_id: sourceId })}`,
      { headers: alice.headers },
    );
    expect(bundleResponse.status()).toBe(200);
    const bundle = await bundleResponse.json();
    // No /Lang and only short page labels: the UI locale isn't evidence.
    expect(bundle.metadata).toMatchObject({
      document_revision: revision,
      page_count: 2,
      content_language: "und",
      language_source: "unknown",
      language_revision: revision,
    });
    const hint: string = bundle.metadata.document_delivery_url;
    expect(
      /^\/api\/content\/delivery\/pdf\/[1-9][0-9]*\?revision=sha256%3A[a-f0-9]{64}$/.test(
        hint,
      ),
    ).toBe(true);
    const beforeMetadata = await streamCounts();
    const head = await fetchSafe(probes, hint, {
      method: "HEAD",
      headers: { ...alice.headers, "X-NoQuitLingo-Accept-Delivery": "v3" },
    });
    expect(head.status()).toBe(200);
    expect(head.headers()["content-length"]).toBe(String(bytes.length));
    expect(head.headers()["content-type"]).toBe("application/pdf");
    const etag = head.headers().etag;
    const unchanged = await fetchSafe(probes, hint, {
      headers: { ...alice.headers, "If-None-Match": etag },
    });
    expect(unchanged.status()).toBe(304);
    expect(await streamCounts()).toEqual(beforeMetadata);
    for (const headers of [{}, bob.headers]) {
      const denied = await fetchSafe(probes, hint, { method: "HEAD", headers });
      expect([401, 404]).toContain(denied.status());
    }
    // The direct probe context has no current browser user's refresh cookie.
    for (const [range, start, end] of [
      ["bytes=0-31", 0, 31],
      ["bytes=262140-262180", 262140, 262180],
      ["bytes=-29", bytes.length - 29, bytes.length - 1],
    ] as const) {
      const response = await fetchSafe(probes, hint, {
        headers: {
          ...alice.headers,
          Range: range,
          "If-Range": etag,
          "X-NoQuitLingo-Accept-Delivery": "v3",
        },
      });
      expect(response.status()).toBe(206);
      expect(response.headers()["content-range"]).toBe(
        `bytes ${start}-${end}/${bytes.length}`,
      );
      expect(response.headers()["content-length"]).toBe(
        String(end - start + 1),
      );
      expect(response.headers()).toMatchObject({
        "cache-control": "private, max-age=0",
        "x-noquitlingo-local-retention": "v1",
        "x-noquitlingo-content-key": `pdf-document/${upload.source_item_id}/document`,
        "x-noquitlingo-content-revision": revision,
      });
      expect(
        (await response.body()).equals(bytes.subarray(start, end + 1)),
      ).toBe(true);
    }
    // Make only page two retainable. The first PDF.js canvas must still work.
    const pageAsset = (url: URL, index: number) =>
      url.pathname === "/api/content/asset" &&
      url.searchParams.get("source_id") === sourceId &&
      url.searchParams.get("path") === `pages/${index}`;
    await page.route(
      (url) => pageAsset(url, 0),
      (route) => route.abort("failed"),
    );
    let secondPageReads = 0;
    page.on("request", (request) => {
      if (pageAsset(new URL(request.url()), 1)) secondPageReads++;
    });
    phase = "first-canvas";
    const route = `/pdf/${encodeURIComponent(book.id)}`;
    await page.goto(route);
    await rendered(page, 1);
    expect((await bodyProbes(page)).length).toBeGreaterThan(0);
    expect(requests.some((read) => read.negotiated)).toBe(true);
    expect(requests.some((read) => read.range && read.status === 206)).toBe(
      true,
    );
    phase = "next-page-and-reopen";
    expect(secondPageReads).toBe(0);
    const cachedSecond = page.waitForResponse(
      (reply) => pageAsset(new URL(reply.url()), 1) && reply.ok(),
      { timeout: 30_000 },
    );
    await page.getByRole("button", { name: "Next page", exact: true }).click();
    await rendered(page, 2);
    await (await cachedSecond).finished();
    const progressUrl = `/api/content/progress?${new URLSearchParams({ source_type: "pdf", source_id: sourceId })}`;
    await expect
      .poll(
        async () =>
          (
            await (
              await fetchSafe(probes, progressUrl, { headers: alice.headers })
            ).json()
          ).anchor?.index,
        { timeout: 20_000 },
      )
      .toBe(1);
    await page.getByRole("button", { name: "Library", exact: true }).click();
    await page.waitForURL("**/library");
    await expect.poll(async () => (await streamCounts()).active).toBe(0);
    await expect
      .poll(() => requests.every((read) => Boolean(read.terminal)))
      .toBe(true);
    bodies.push(...(await bodyProbes(page)));
    await page.goto(route);
    await rendered(page, 2);
    await page.getByRole("button", { name: "Library", exact: true }).click();
    await page.waitForURL("**/library");
    await expect.poll(async () => (await streamCounts()).active).toBe(0);
    await expect
      .poll(() => requests.every((read) => Boolean(read.terminal)))
      .toBe(true);
    bodies.push(...(await bodyProbes(page)));
    expect(
      bodies.some((body) => body.range && body.bytes === body.length),
    ).toBe(true);
    expect(
      bodies.every(
        (body) =>
          body.bytes <= body.length &&
          (body.eof || body.consumerCancelled || body.aborted),
      ),
    ).toBe(true);
    phase = "page-cache-offline-reopen";
    const beforeOffline = requests.length;
    // Start new reader lifetimes with only the app shell and identity services
    // available. Content HTTP, including PDF bytes and page images, is blocked.
    await page.addInitScript(() => {
      if (
        location.protocol !== "http:" ||
        sessionStorage.getItem("pdfOffline") !== "1"
      )
        return;
      Object.defineProperty(navigator, "onLine", {
        configurable: true,
        value: false,
      });
    });
    await page.evaluate(() => sessionStorage.setItem("pdfOffline", "1"));
    await page.route("**/api/content/**", (request) =>
      request.abort("internetdisconnected"),
    );
    const reopen = async () => {
      await page.goto("about:blank");
      await page.goto(route);
      const image = page.locator('img[data-pdf-cached-page="1"]');
      await expect(image).toBeVisible({ timeout: 15_000 });
      await expect
        .poll(() =>
          image.evaluate((node) => {
            const img = node as HTMLImageElement;
            if (
              !img.complete ||
              !img.naturalWidth ||
              !img.src.startsWith("blob:")
            )
              return false;
            const canvas = document.createElement("canvas");
            canvas.width = 400;
            canvas.height = 600;
            const ctx = canvas.getContext("2d")!;
            ctx.drawImage(img, 0, 0, 400, 600);
            return (
              ctx
                .getImageData(0, 0, 400, 600)
                .data.filter((value, i) => i % 4 === 0 && value < 200).length >
              100
            );
          }),
        )
        .toBe(true);
    };
    const miss = async () => {
      await page
        .getByRole("button", { name: "Previous page", exact: true })
        .click();
      await expect(
        page.getByText("Page 1 isn’t available offline."),
      ).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Reload page 1" }),
      ).toHaveText("");
    };
    await reopen();
    await miss();
    // A missing page must not overwrite the durable page-two bookmark.
    await reopen();
    await miss();
    expect(requests).toHaveLength(beforeOffline);
    phase = "page-cache-reconnect";
    await page.unroute("**/api/content/**");
    await page.evaluate(() => {
      sessionStorage.removeItem("pdfOffline");
      Reflect.deleteProperty(navigator, "onLine");
      window.dispatchEvent(new Event("online"));
    });
    await rendered(page, 1);
    await page.goto("about:blank");
    await expect.poll(async () => (await streamCounts()).active).toBe(0);
    phase = "withdrawal";
    const removed = await fetchSafe(
      probes,
      `/api/content/library-entries/reading/${encodeURIComponent(book.id)}`,
      { method: "DELETE", headers: alice.headers },
    );
    expect(removed.status()).toBe(200);
    for (const method of ["GET", "HEAD"]) {
      const response = await fetchSafe(probes, hint, {
        method,
        headers: {
          ...alice.headers,
          Range: "bytes=0-31",
          "If-None-Match": etag,
          "X-NoQuitLingo-Accept-Delivery": "v3",
        },
      });
      expect(response.status()).toBe(404);
      expect(response.headers()["cache-control"]).toBe("private, no-store");
      expect(
        response.headers()["x-noquitlingo-local-retention"],
      ).toBeUndefined();
    }
    await page.goto(route);
    await expect(
      page.getByRole("heading", { name: "PDF unavailable", exact: true }),
    ).toBeVisible();
    await expect(page.locator('canvas[aria-label*="PDF page"]')).toHaveCount(0);
    const counts = await streamCounts();
    expect(counts.opened).toBeGreaterThan(3);
    expect(counts.closed).toBe(counts.opened);
    expect(counts.active).toBe(0);
    expect(requests.some((read) => read.terminal === "failed")).toBe(false);
    expect(capabilitiesInUrls).toBe(0);
    expect(pageErrors).toBe(0);
    passed = true;
  } finally {
    await probes.dispose();
    // Strict aggregate evidence only: no account tokens, content, paths or raw errors.
    await writeFile(
      path.join(root!, "pdf-browser-evidence.json"),
      JSON.stringify(
        {
          passed,
          phase,
          pageErrors,
          capabilitiesInUrls,
          requests,
          bodies,
          streams: await streamCounts(),
        },
        null,
        2,
      ),
    );
  }
});
