import { createHash, randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  expect,
  test,
  type APIRequestContext,
  type APIResponse,
  type Locator,
  type Page,
  type Request,
  type Response,
} from "@playwright/test";

// The existing Python harness owns App/SQLite/local bytes/Vite/Chromium and drain.
// No API, image decode, React hook, Blob, fetch or publication is substituted.
// Server-default transport only: not edge/cloud, Mobile or Electron acceptance.
const root = process.env.LUMORALINGO_MANAGED_AUDIOBOOK_FIXTURE;
test.skip(
  !root || process.env.LUMORALINGO_MANAGED_ORIGINAL_IMAGES !== "1",
  "Run the original-image node in tests/e2e/test_managed_audiobook_browser.py",
);
test.describe.configure({ retries: 0 });
test.use({
  trace: "off",
  video: "off",
  screenshot: "off",
  actionTimeout: 15_000,
  navigationTimeout: 30_000,
});
test.setTimeout(150_000);

const deliveryPrefix = "/api/content/delivery/";
const assetPath = "/api/content/asset";
const accept = "X-Lumora-Accept-Delivery";
const limit = 2 * 1024 * 1024;
const originalPath =
  /^\/api\/content\/delivery\/image\/([1-9][0-9]{0,9})\/(images\/[0-9a-f]{64})$/;
type Headers = Record<string, string>;
type ImageId = "small-png" | "small-jpeg" | "large-png";
type FixtureImage = {
  id: ImageId;
  path: string;
  alt: string;
  media_type: "image/png" | "image/jpeg";
  width: number;
  height: number;
  size_bytes: number;
  zip_member_bytes: number;
  sha256: string;
};
type Fixture = {
  filename: string;
  title: string;
  chapter_title: string;
  images: FixtureImage[];
};
type Core = {
  id: string;
  source_type: string;
  sentence_count: number;
  blocks: Array<{ type: string; image_path?: string; alt?: string }>;
  metadata: {
    artifact_key: string;
    content_profile: string;
    progress_unit: string;
    image_delivery_urls?: Record<string, unknown>;
  };
};
type BrowserRead = {
  lane: "original" | "asset" | "unexpected-delivery";
  method: string;
  resourceType: string;
  sameOrigin: boolean;
  bearerPresent: boolean;
  negotiated: boolean;
  credentialFree: boolean;
  status?: number;
  mime?: string;
  privateNoStore?: boolean;
  image?: ImageId;
  byteCount?: number;
  sha256?: string;
};
const digest = (bytes: Buffer) =>
  createHash("sha256").update(bytes).digest("hex");
const privateNoStore = (value = "") => {
  const directives = value
    .toLowerCase()
    .split(",")
    .map((part) => part.trim());
  return directives.includes("private") && directives.includes("no-store");
};
const mime = (value = "") => {
  const type = value.split(";")[0].trim().toLowerCase();
  return [
    "image/png",
    "image/jpeg",
    "application/json",
    "application/vnd.lumora.delivery+json",
  ].includes(type)
    ? type
    : "other";
};
const credentialFree = (url: URL) =>
  !url.username &&
  !url.password &&
  ![...url.searchParams.keys()].some((key) =>
    /token|auth|capability|secret|signature|credential|x-amz|x-bz|local_profile/i.test(
      key,
    ),
  );

// Raw Playwright HTTP errors can include auth headers or the legacy asset's
// query token. Keep those capabilities in memory, never in failure/evidence text.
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
    throw new Error("Owned backend request did not complete");
  }
}
async function jsonSafe(response: APIResponse | Response) {
  try {
    return await response.json();
  } catch {
    throw new Error("Owned backend JSON was unavailable");
  }
}
async function bytesSafe(response: APIResponse | Response) {
  try {
    return await response.body();
  } catch {
    throw new Error("Owned image response bytes were unavailable");
  }
}
async function getJson(
  request: APIRequestContext,
  url: string,
  headers: Headers,
) {
  const response = await fetchSafe(request, url, { headers });
  expect(response.status()).toBe(200);
  return jsonSafe(response);
}
async function account(request: APIRequestContext, name: "alice" | "bob") {
  const nonce = randomUUID();
  const credentials = {
    email: `managed-original-${name}-${nonce}@example.com`,
    username: `original-${name}-${nonce.slice(0, 8)}`,
    password: `${nonce}!Aa9`,
  };
  expect(
    (
      await fetchSafe(request, "/api/auth/register", {
        method: "POST",
        data: credentials,
      })
    ).status(),
  ).toBe(201);
  const login = await fetchSafe(request, "/api/auth/login", {
    method: "POST",
    data: credentials,
  });
  expect(login.status()).toBe(200);
  const { access_token } = await jsonSafe(login);
  return { credentials, headers: { Authorization: `Bearer ${access_token}` } };
}
async function uploadReading(page: Page, filename: string) {
  const picker = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Add files", exact: true }).click();
  await (await picker).setFiles(path.join(root!, filename));
  await expect(
    page.getByRole("dialog", { name: "Choose a category", exact: true }),
  ).toHaveCount(0);
  const progress = page.getByTestId("content-upload-progress");
  await expect(progress).toContainText("Files added", { timeout: 90_000 });
  await expect(progress).toContainText("1 of 1 finished");
  await progress
    .getByRole("button", { name: "Dismiss upload status", exact: true })
    .click();
}
function selectedUrl(
  value: unknown,
  itemId: number,
  revision: string,
  origin: string,
) {
  expect(typeof value === "string").toBe(true);
  let url: URL;
  try {
    url = new URL(value as string, origin);
  } catch {
    throw new Error("Invalid original-image hint");
  }
  const match = originalPath.exec(url.pathname);
  // Boolean comparisons prevent unexpected URLs or query values entering diffs.
  expect(Boolean(match) && Number(match?.[1]) === itemId).toBe(true);
  expect(url.origin === origin && !url.hash && credentialFree(url)).toBe(true);
  expect(value === `${url.pathname}?revision=${revision}`).toBe(true);
  return url.pathname + url.search; // Actual advertised value, never a guessed key.
}
async function decodedImage(
  image: Locator,
  expected: FixtureImage,
  blob: boolean,
) {
  await expect(image).toBeVisible();
  const observe = () =>
    image.evaluate((node) => {
      const img = node as HTMLImageElement;
      return {
        complete: img.complete,
        width: img.naturalWidth,
        height: img.naturalHeight,
        blob: img.currentSrc.startsWith("blob:"),
      };
    });
  await expect.poll(observe).toEqual({
    complete: true,
    width: expected.width,
    height: expected.height,
    blob,
  });
  // Real Chromium decoding, not a synthetic load event or a React hook call.
  const decoded = await image.evaluate(async (node) => {
    try {
      await (node as HTMLImageElement).decode();
      return true;
    } catch {
      return false;
    }
  });
  expect(decoded).toBe(true);
  return { image: expected.id, ...(await observe()), decoded };
}
const storeReads = async (): Promise<number> => {
  const { open_reads } = JSON.parse(
    await readFile(path.join(root!, "original-image-store-reads.json"), "utf8"),
  );
  expect(Number.isSafeInteger(open_reads) && open_reads >= 0).toBe(true);
  return open_reads;
};

test("prose originals use sparse negotiated Blob delivery while a large original keeps its asset route and live admission", async ({
  page,
  request,
  playwright,
  baseURL,
}) => {
  // Never use page.request/browser cookies for anonymous or foreign-account probes.
  const probes = await playwright.request.newContext({
    baseURL: process.env.VITE_API_TARGET,
  });
  const origin = new URL(baseURL!).origin;
  let phase = "registration";
  let passed = false;
  let observingReader = false;
  let pageErrors = 0;
  let externalTransportReads = 0;
  let documentRequests = 0;
  let originalRequests = 0;
  let assetRequests = 0;
  let unexpectedDeliveryRequests = 0;
  const completed: string[] = [];
  const browserReads: BrowserRead[] = [];
  const transfers: Array<{
    request: Request;
    response?: Response;
    read: BrowserRead;
  }> = [];
  const activeApiRequests = new Set<Request>();
  const pendingCategories = () => {
    const counts: Record<string, number> = {};
    for (const req of activeApiRequests) {
      const pathname = new URL(req.url()).pathname;
      const category =
        pathname === "/api/content/uploads/events"
          ? "upload-events"
          : pathname === "/api/content/reading/state"
            ? "reading-state"
            : pathname.startsWith("/api/sentence-study/")
              ? "sentence-study"
              : pathname.startsWith("/api/content/delivery/image/")
                ? "original-image"
                : pathname === assetPath
                  ? "asset"
                  : pathname.startsWith("/api/content/")
                    ? "content"
                    : "other-api";
      counts[category] = (counts[category] ?? 0) + 1;
    }
    return counts;
  };
  let pendingBeforeRetirement: Record<string, number> | null = null;
  const decoded: Awaited<ReturnType<typeof decodedImage>>[] = [];
  const selected: Array<{
    image: ImageId;
    hinted: boolean;
    itemId?: number;
    variant?: string;
    revision?: string;
  }> = [];
  const http: Array<{
    phase: string;
    image: ImageId;
    method: string;
    negotiated: boolean;
    conditional: boolean;
    status: number;
    mime: string;
    privateNoStore: boolean;
    byteCount: number;
    sha256?: string;
    storeOpens: number;
  }> = [];
  let preview: {
    sameBlob: boolean;
    closeRetainedBlob: boolean;
    additionalRemoteReads: number;
  } | null = null;

  page.on("pageerror", () => pageErrors++);
  page.on("request", (req) => {
    const url = new URL(req.url());
    if (!/^https?:$/.test(url.protocol)) return;
    if (req.resourceType() === "document") documentRequests++;
    if (url.pathname.startsWith("/api/")) activeApiRequests.add(req);
    if (
      url.origin !== origin &&
      ["fetch", "xhr", "image"].includes(req.resourceType())
    )
      externalTransportReads++;
    if (!observingReader) return;
    let lane: BrowserRead["lane"];
    if (originalPath.test(url.pathname)) {
      lane = "original";
      originalRequests++;
    } else if (url.pathname === assetPath) {
      lane = "asset";
      assetRequests++;
    } else if (
      url.pathname.startsWith(deliveryPrefix) &&
      !url.pathname.startsWith(`${deliveryPrefix}cover/`)
    ) {
      lane = "unexpected-delivery";
      unexpectedDeliveryRequests++;
    } else return;
    if (transfers.length >= 32) return; // Bound evidence even for a broken retry loop.
    const read: BrowserRead = {
      lane,
      method: ["GET", "HEAD", "POST"].includes(req.method())
        ? req.method()
        : "other",
      resourceType: ["fetch", "xhr", "image"].includes(req.resourceType())
        ? req.resourceType()
        : "other",
      sameOrigin: url.origin === origin,
      bearerPresent: /^Bearer \S+$/.test(req.headers().authorization ?? ""),
      negotiated: req.headers()[accept.toLowerCase()] === "v2",
      credentialFree: credentialFree(url),
    };
    transfers.push({ request: req, read });
    browserReads.push(read);
  });
  page.on("requestfinished", (req) => activeApiRequests.delete(req));
  page.on("requestfailed", (req) => activeApiRequests.delete(req));
  page.on("response", (response) => {
    const transfer = transfers.find(
      (entry) => entry.request === response.request(),
    );
    if (!transfer) return;
    transfer.response = response;
    transfer.read.status = response.status();
    transfer.read.mime = mime(response.headers()["content-type"]);
    transfer.read.privateNoStore = privateNoStore(
      response.headers()["cache-control"],
    );
  });

  try {
    const fixture: Fixture = JSON.parse(
      await readFile(path.join(root!, "original-image-fixture.json"), "utf8"),
    );
    expect(fixture.images.map((image) => image.id)).toEqual([
      "small-png",
      "small-jpeg",
      "large-png",
    ]);
    for (const image of fixture.images) {
      expect(image.sha256).toMatch(/^[0-9a-f]{64}$/);
      for (const size of [image.size_bytes, image.zip_member_bytes]) {
        if (image.id === "large-png") expect(size).toBeGreaterThan(limit);
        else expect(size > 0 && size <= limit).toBe(true);
      }
    }
    const alice = await account(request, "alice");
    const bob = await account(request, "bob");
    expect((await probes.storageState()).cookies.length).toBe(0);
    await page.goto("/login");
    await page
      .getByRole("textbox", { name: "Email address", exact: true })
      .fill(alice.credentials.email);
    await page
      .getByLabel("Password", { exact: true })
      .fill(alice.credentials.password);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await page.waitForURL("**/nav");
    completed.push(phase);

    phase = "Books picker and indexed prose gateway";
    await page.goto("/library");
    const [created] = await Promise.all([
      page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === "/api/content/uploads" &&
          response.request().method() === "POST",
      ),
      uploadReading(page, fixture.filename),
    ]);
    expect([200, 202]).toContain(created.status());
    const { upload_id } = await jsonSafe(created);
    const ready = await getJson(
      probes,
      `/api/content/uploads/${encodeURIComponent(upload_id)}`,
      alice.headers,
    );
    expect(
      ready.status === "ready" &&
        ready.content_kind === "reading" &&
        ready.format === "epub",
    ).toBe(true);
    expect(
      Number.isSafeInteger(ready.source_item_id) && ready.source_item_id > 0,
    ).toBe(true);
    const catalog = await getJson(
      probes,
      "/api/content/catalog/epub",
      alice.headers,
    );
    const books = catalog.items.filter(
      (item: { title: string }) => item.title === fixture.title,
    );
    expect(books.length).toBe(1);
    const units = await getJson(
      probes,
      `/api/content/units/epub/${encodeURIComponent(books[0].id)}`,
      alice.headers,
    );
    expect(units.units.length).toBe(1);
    expect(units.units[0].sentence_count).toBeGreaterThanOrEqual(24);
    await page
      .getByRole("button", {
        name: `Open ${fixture.title} details`,
        exact: true,
      })
      .click();
    await expect(
      page.getByRole("heading", { name: fixture.title, exact: true }),
    ).toBeVisible();
    await page.getByRole("button", { name: /^Reading\b/ }).click();
    await expect(page).toHaveURL(
      /\/reading\?book_id=managed-[0-9a-f-]+\.epub$/,
    );
    const chapter = page
      .getByRole("main")
      .getByRole("button")
      .filter({
        has: page.getByRole("heading", {
          name: fixture.chapter_title,
          level: 3,
          exact: true,
        }),
      });
    await expect(chapter).toHaveCount(1);
    await expect(chapter).toContainText("Read Now");
    completed.push(phase);

    phase = "actual reader core and sparse image hints";
    observingReader = true;
    const [coreResponse] = await Promise.all([
      page.waitForResponse((response) => {
        const url = new URL(response.url());
        return (
          url.pathname === "/api/content/reading/core" &&
          url.searchParams.get("source_id") === units.units[0].source_id &&
          response.request().method() === "GET"
        );
      }),
      chapter.click(),
    ]);
    expect(coreResponse.status()).toBe(200);
    const core: Core = await jsonSafe(coreResponse);
    expect(
      core.id === units.units[0].source_id && core.source_type === "epub",
    ).toBe(true);
    expect(core.sentence_count).toBeGreaterThanOrEqual(24);
    expect(core.metadata.content_profile).toBe("prose");
    expect(core.metadata.progress_unit).toBe("sentence");
    const revision = core.metadata.artifact_key;
    expect(/^[0-9a-f]{64}$/.test(revision)).toBe(true);
    const blocks = core.blocks.filter((block) => block.type === "image");
    expect(blocks.length).toBe(3);
    const hints = core.metadata.image_delivery_urls ?? {};
    const smallImages = fixture.images.filter(
      (image) => image.id !== "large-png",
    );
    expect(
      Object.keys(hints).sort().join("|") ===
        smallImages
          .map((image) => image.path)
          .sort()
          .join("|"),
    ).toBe(true);
    const targets = new Map<ImageId, string>();
    for (const image of fixture.images) {
      const matching = blocks.filter((block) => block.alt === image.alt);
      expect(matching.length).toBe(1);
      expect(matching[0].image_path === image.path).toBe(true);
      const hinted = Object.hasOwn(hints, matching[0].image_path!);
      expect(hinted).toBe(image.id !== "large-png");
      if (hinted) {
        const url = selectedUrl(
          hints[matching[0].image_path!],
          ready.source_item_id,
          revision,
          origin,
        );
        targets.set(image.id, url);
        selected.push({
          image: image.id,
          hinted,
          itemId: ready.source_item_id,
          variant: originalPath.exec(new URL(url, origin).pathname)![2],
          revision,
        });
      } else selected.push({ image: image.id, hinted });
    }
    expect(new Set(targets.values()).size).toBe(2);
    await expect(
      page.getByRole("heading", {
        name: fixture.chapter_title,
        level: 1,
        exact: true,
      }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Show WordWise hints", exact: true }),
    ).toBeVisible();
    completed.push(phase);

    const forImage = (expected: FixtureImage) =>
      transfers.filter(({ request: req }) => {
        const url = new URL(req.url());
        return (
          url.pathname + url.search === targets.get(expected.id) ||
          (url.pathname === assetPath &&
            url.searchParams.get("path") === expected.path)
        );
      });
    for (const expected of fixture.images) {
      phase = `${expected.id}: real decoded original and HTTP digest`;
      const image = page
        .getByRole("main")
        .getByRole("img", { name: expected.alt, exact: true });
      await image.scrollIntoViewIfNeeded();
      decoded.push(
        await decodedImage(image, expected, expected.id !== "large-png"),
      );
      const matches = forImage(expected);
      expect(matches.length).toBe(1);
      const transfer = matches[0];
      expect(Boolean(transfer.response)).toBe(true);
      const response = transfer.response!;
      const bytes = await bytesSafe(response);
      transfer.read.image = expected.id;
      transfer.read.byteCount = bytes.length;
      transfer.read.sha256 = digest(bytes);
      expect(response.status()).toBe(200);
      expect(bytes.length).toBe(expected.size_bytes);
      expect(digest(bytes)).toBe(expected.sha256);
      expect(mime(response.headers()["content-type"])).toBe(
        expected.media_type,
      );
      if (expected.id !== "large-png") {
        expect(transfer.read).toMatchObject({
          lane: "original",
          method: "GET",
          resourceType: "fetch",
          sameOrigin: true,
          bearerPresent: true,
          negotiated: true,
          credentialFree: true,
          privateNoStore: true,
        });
        const observed = new URL(transfer.request.url());
        expect(
          observed.pathname + observed.search === targets.get(expected.id),
        ).toBe(true);
      } else {
        expect(transfer.read).toMatchObject({
          lane: "asset",
          method: "GET",
          resourceType: "image",
          sameOrigin: true,
          negotiated: false,
        });
        // Inspect the raw URL only in memory: the baseline can carry a query token.
        const legacy = new URL((await image.getAttribute("src")) ?? "", origin);
        expect(
          legacy.pathname === assetPath &&
            legacy.searchParams.get("path") === expected.path,
        ).toBe(true);
        expect(legacy.searchParams.get("source_id") === core.id).toBe(true);
        expect(legacy.searchParams.get("document_revision") === revision).toBe(
          true,
        );
      }
      completed.push(phase);

      if (expected.id === "small-png") {
        phase = "real preview reuses the same acquired Blob";
        const src = await image.getAttribute("src");
        expect(Boolean(src?.startsWith("blob:"))).toBe(true);
        const before = forImage(expected).length;
        await image.click();
        const dialog = page.getByRole("dialog", {
          name: `Image preview: ${expected.alt}`,
          exact: true,
        });
        await expect(dialog).toBeVisible();
        const previewImage = dialog.getByRole("img", {
          name: expected.alt,
          exact: true,
        });
        await decodedImage(previewImage, expected, true);
        const sameBlob = await previewImage.evaluate(
          (node, acquired) =>
            (node as HTMLImageElement).currentSrc === acquired,
          src,
        );
        await dialog
          .getByRole("button", { name: "Close image preview", exact: true })
          .click();
        await expect(dialog).toHaveCount(0);
        await decodedImage(image, expected, true);
        const closeRetainedBlob = await image.evaluate(
          (node, acquired) =>
            (node as HTMLImageElement).currentSrc === acquired,
          src,
        );
        preview = {
          sameBlob,
          closeRetainedBlob,
          additionalRemoteReads: forImage(expected).length - before,
        };
        expect(preview).toEqual({
          sameBlob: true,
          closeRetainedBlob: true,
          additionalRemoteReads: 0,
        });
        completed.push(phase);
      }
    }
    phase = "retire completed image readers before private HTTP probes";
    // Own the image response lifetimes, not global API idleness: upload events
    // and other unrelated subscriptions are not image-body work. Every observed
    // image must have finished successfully before provider-open deltas below.
    // Retirement is not a claim about mounted-client withdrawal invalidation.
    pendingBeforeRetirement = pendingCategories();
    await page.goto("about:blank");
    for (const transfer of transfers) {
      expect(Boolean(transfer.response)).toBe(true);
      expect(await transfer.response!.finished()).toBeNull();
    }
    // Check the complete retired journey, including hidden measurement/probe
    // requests and any late reads while the visible originals were settling.
    expect(originalRequests).toBe(2);
    expect(assetRequests).toBe(1);
    expect(unexpectedDeliveryRequests).toBe(0);
    expect(browserReads.length).toBe(3);
    expect(externalTransportReads).toBe(0);
    expect(pageErrors).toBe(0);
    expect(documentRequests).toBe(2); // No full reload/HMR restart during import/read.
    expect(await storeReads()).toBeGreaterThan(0);

    const probe = async (
      image: FixtureImage,
      method: "GET" | "HEAD",
      headers: Headers,
      expectedStatus: number,
      negotiated: boolean,
      etag?: string,
    ) => {
      const before = await storeReads();
      const response = await fetchSafe(probes, targets.get(image.id)!, {
        method,
        headers: {
          ...headers,
          ...(negotiated ? { [accept]: "v2" } : {}),
          ...(etag ? { "If-None-Match": etag } : {}),
        },
      });
      const body = await bytesSafe(response);
      const metadata = response.headers();
      const storeOpens = (await storeReads()) - before;
      const fullImage = expectedStatus === 200 && method === "GET";
      http.push({
        phase,
        image: image.id,
        method,
        negotiated,
        conditional: Boolean(etag),
        status: response.status(),
        mime: mime(metadata["content-type"]),
        privateNoStore: privateNoStore(metadata["cache-control"]),
        byteCount: body.length,
        sha256: fullImage ? digest(body) : undefined,
        storeOpens,
      });
      expect(response.status(), `${phase}: ${method}`).toBe(expectedStatus);
      expect(privateNoStore(metadata["cache-control"])).toBe(true);
      expect(Boolean(metadata.location)).toBe(false);
      expect(
        metadata.vary
          ?.toLowerCase()
          .split(",")
          .map((part) => part.trim()),
      ).toContain(accept.toLowerCase());
      // A pass-through store-open observer proves HEAD/304/denial do not fetch
      // bytes. Successful GET is the positive control, with one exact ZIP member.
      expect(storeOpens).toBe(fullImage ? 1 : 0);
      if (expectedStatus === 200 || expectedStatus === 304) {
        expect(/^"[0-9a-f]{64}"$/.test(metadata.etag ?? "")).toBe(true);
        if (etag) expect(metadata.etag === etag).toBe(true);
        if (expectedStatus === 200) {
          expect(mime(metadata["content-type"])).toBe(image.media_type);
          expect(Number(metadata["content-length"])).toBe(image.size_bytes);
          expect(metadata["x-content-type-options"]).toBe("nosniff");
          if (fullImage) {
            expect(body.length).toBe(image.size_bytes);
            expect(digest(body)).toBe(image.sha256);
          }
        }
      } else {
        expect(mime(metadata["content-type"]).startsWith("image/")).toBe(false);
        expect(digest(body) === image.sha256).toBe(false);
      }
      if (method === "HEAD" || expectedStatus === 304)
        expect(body.length).toBe(0);
      await response.dispose();
      return metadata.etag;
    };
    const deny = async (
      image: FixtureImage,
      headers: Headers,
      status: number,
      etag: string,
    ) => {
      for (const negotiated of [false, true])
        for (const method of ["GET", "HEAD"] as const)
          for (const validator of [undefined, etag])
            await probe(image, method, headers, status, negotiated, validator);
    };
    const validated: Array<{ image: FixtureImage; etag: string }> = [];
    for (const image of smallImages) {
      phase = `${image.id}: exact HTTP bytes and metadata-only HEAD/304`;
      let etag = "";
      for (const negotiated of [false, true]) {
        const current = await probe(
          image,
          "GET",
          alice.headers,
          200,
          negotiated,
        );
        if (etag) expect(current === etag).toBe(true);
        etag = current;
        expect(await probe(image, "HEAD", alice.headers, 200, negotiated)).toBe(
          etag,
        );
        for (const method of ["GET", "HEAD"] as const)
          await probe(image, method, alice.headers, 304, negotiated, etag);
      }
      completed.push(phase);
      phase = `${image.id}: anonymous and foreign denial after hot reads`;
      await deny(image, {}, 401, etag);
      await deny(image, bob.headers, 404, etag);
      validated.push({ image, etag });
      completed.push(phase);
    }

    phase = "public library withdrawal";
    const removal = await fetchSafe(
      probes,
      `/api/content/library-entries/reading/${encodeURIComponent(ready.item_id)}`,
      {
        method: "DELETE",
        headers: alice.headers,
      },
    );
    expect(removal.status()).toBe(200);
    const removed = await jsonSafe(removal);
    expect(
      removed.kind === "reading" &&
        removed.item_id === ready.item_id &&
        removed.status === "removed" &&
        removed.learning_data_retained === true,
    ).toBe(true);
    completed.push(phase);
    phase = "withdrawn GET HEAD and matching validators denied";
    for (const { image, etag } of validated)
      await deny(image, alice.headers, 404, etag);
    expect(
      (await getJson(probes, "/api/content/catalog/epub", alice.headers)).items
        .length,
    ).toBe(0);
    expect((await probes.storageState()).cookies.length).toBe(0);
    completed.push(phase);
    passed = true;
  } finally {
    // Strict allowlist only. No raw URL/query, Blob capability, header, cookie,
    // account, exception, console, DOM, response payload, trace, video or screenshot.
    try {
      await writeFile(
        path.join(root!, "original-image-browser-evidence.json"),
        JSON.stringify(
          {
            phase,
            passed,
            completed,
            selected,
            decoded,
            preview,
            browserReads,
            http,
            originalRequests,
            assetRequests,
            unexpectedDeliveryRequests,
            externalTransportReads,
            documentRequests,
            pageErrors,
            pendingBeforeRetirement,
            pendingRequests: pendingCategories(),
          },
          null,
          2,
        ),
        { flag: "wx" },
      );
    } finally {
      await probes.dispose();
    }
  }
});
