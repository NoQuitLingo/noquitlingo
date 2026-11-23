import { createHash, randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  expect,
  test,
  type APIRequestContext,
  type Page,
  type Request,
  type Response,
} from "@playwright/test";

// Python owns a fresh App/SQLite/local-store/Vite lifecycle. No route, response,
// native preparation, publication, authentication, fetch or image-decoder mocks.
// Default server delivery only: this is not S3/Cloudflare/native/Electron proof.
const root = process.env.LUMORALINGO_MANAGED_AUDIOBOOK_FIXTURE;
test.skip(
  !root,
  "Run the cover node in tests/e2e/test_managed_audiobook_browser.py",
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

const prefix = "/api/content/delivery/";
const accept = "X-Lumora-Accept-Delivery";
const sourceId = "builtin:reading:local";
const shelfPath = `/api/content/local-source-library?${new URLSearchParams({ source_id: sourceId })}`;
const variants = ["cover-thumb", "cover-large"] as const;
type Variant = (typeof variants)[number];
type Headers = Record<string, string>;
type Fixture = {
  title: string;
  filename: string;
  variants: Record<
    Variant,
    {
      filename: string;
      width: number;
      height: number;
      size_bytes: number;
      sha256: string;
    }
  >;
};
type ShelfItem = {
  item_db_id: number;
  item_id: string;
  title: string;
  item_type: string;
  cover?: { thumbnail_url?: string; image_url?: string; version?: string };
};
type BrowserRead = {
  path: string;
  method: string;
  resourceType: string;
  sameOrigin: boolean;
  bearerPresent: boolean;
  negotiated: boolean;
  versionOnly: boolean;
  status?: number;
  contentType?: string;
  privateNoStore?: boolean;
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
// Strict output allowlists, not redaction of arbitrary URL/exception/header text.
const evidencePath = (url: URL) =>
  /^\/api\/content\/delivery\/cover\/[1-9][0-9]{0,9}\/(cover-thumb|cover-large)$/.test(
    url.pathname,
  )
    ? url.pathname
    : `${prefix}<unexpected>`;
const contentType = (value = "") => {
  const type = value.split(";")[0].trim().toLowerCase();
  return [
    "image/webp",
    "application/json",
    "application/vnd.lumora.delivery+json",
  ].includes(type)
    ? type
    : "other";
};
const credentialUrl = (url: URL) =>
  Boolean(url.username || url.password) ||
  [...url.searchParams.keys()].some((key) =>
    /token|auth|capability|secret|signature|credential|x-amz|x-bz|local_profile/i.test(
      key,
    ),
  ) ||
  /eyJ[\w-]+\.[\w-]+\.[\w-]+/.test(url.href);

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
    // Playwright's raw network call log can include Authorization. Never retain it.
    throw new Error("Owned backend request did not complete");
  }
}
async function getJson(
  request: APIRequestContext,
  url: string,
  headers: Headers,
) {
  const response = await fetchSafe(request, url, { headers });
  expect(response.status()).toBe(200);
  return response.json();
}
async function account(request: APIRequestContext, name: "alice" | "bob") {
  const nonce = randomUUID();
  const credentials = {
    email: `managed-cover-${name}-${nonce}@example.com`,
    username: `cover-${name}-${nonce.slice(0, 8)}`,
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
  const { access_token } = await login.json();
  return { credentials, headers: { Authorization: `Bearer ${access_token}` } };
}
async function uploadReading(page: Page, filename: string) {
  const picker = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Add files", exact: true }).click();
  await (await picker).setFiles(path.join(root!, filename));
  // Same real Books flow as reading-managed-live-backend: its domain chooser
  // already supplied Reading. An EPUB must not enter the generic Comic chooser.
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
  item: ShelfItem,
  variant: Variant,
  origin: string,
) {
  // Check booleans so a malformed credential-bearing URL cannot enter a failure
  // diff. The returned URL is the actual metadata value, never an invented ordinal.
  expect(typeof value === "string").toBe(true);
  let url: URL;
  try {
    url = new URL(value as string, origin);
  } catch {
    throw new Error("Invalid structured cover URL");
  }
  expect(credentialUrl(url)).toBe(false);
  expect(url.origin === origin && !url.hash).toBe(true);
  expect(url.pathname === `${prefix}cover/${item.item_db_id}/${variant}`).toBe(
    true,
  );
  expect([...url.searchParams.keys()]).toEqual(["v"]);
  expect(
    Boolean(item.cover?.version) &&
      url.searchParams.get("v") === item.cover?.version,
  ).toBe(true);
  return url.pathname + url.search;
}

test("Books uses one negotiated prepared-cover GET and live authorization survives warm validators and withdrawal", async ({
  page,
  request,
  playwright,
  baseURL,
}) => {
  // Independent direct-backend context: no browser/login refresh cookie can turn
  // an anonymous or other-account probe into an owner read.
  const probes = await playwright.request.newContext({
    baseURL: process.env.VITE_API_TARGET,
  });
  const origin = new URL(baseURL!).origin;
  const startedAt = new Date().toISOString();
  const started = Date.now();
  let phase = "registration";
  let passed = false;
  let pageErrors = 0;
  let credentialUrls = 0;
  let externalTransportReads = 0;
  let externalDecorativeReads = 0;
  let documentRequestCount = 0;
  let legacyAssetReads = 0;
  let deliveryRequestCount = 0;
  let coverResponse: Response | undefined;
  const completed: string[] = [];
  const browserReads: BrowserRead[] = [];
  const pending = new WeakMap<Request, BrowserRead>();
  const http: Array<{
    phase: string;
    path: string;
    method: string;
    bearerPresent: boolean;
    negotiated: boolean;
    conditional: boolean;
    status: number;
    contentType: string;
    privateNoStore: boolean;
    byteCount: number;
    exactBytes?: boolean;
  }> = [];
  let decoded: {
    complete: boolean;
    width: number;
    height: number;
    blob: boolean;
  } | null = null;

  page.on("pageerror", () => pageErrors++);
  page.on("request", (req) => {
    const url = new URL(req.url());
    if (credentialUrl(url)) credentialUrls++;
    if (/^https?:$/.test(url.protocol) && url.origin !== origin) {
      // initializeBrowserAssets loads decorative Google Fonts. Those CSS/font
      // requests are not cover delivery hops; retain only their aggregate count.
      if (["fetch", "xhr", "image"].includes(req.resourceType()))
        externalTransportReads++;
      else externalDecorativeReads++;
    }
    if (req.resourceType() === "document") documentRequestCount++;
    if (url.pathname === "/api/content/asset") legacyAssetReads++;
    if (!url.pathname.startsWith(prefix)) return;
    deliveryRequestCount++;
    // Bounded even for a broken automatic retry loop; never persist raw requests.
    if (browserReads.length >= 16) return;
    const read: BrowserRead = {
      path: evidencePath(url),
      method: ["GET", "HEAD", "POST"].includes(req.method())
        ? req.method()
        : "other",
      resourceType: req.resourceType().slice(0, 24),
      sameOrigin: url.origin === origin,
      bearerPresent: /^Bearer \S+$/.test(req.headers().authorization ?? ""),
      negotiated: req.headers()[accept.toLowerCase()] === "v1",
      versionOnly:
        url.searchParams.has("v") &&
        [...url.searchParams.keys()].every((key) => key === "v"),
    };
    pending.set(req, read);
    browserReads.push(read);
  });
  page.on("response", (response) => {
    const read = pending.get(response.request());
    if (!read) return;
    read.status = response.status();
    read.contentType = contentType(response.headers()["content-type"]);
    read.privateNoStore = privateNoStore(response.headers()["cache-control"]);
    if (
      !coverResponse &&
      read.method === "GET" &&
      read.path.endsWith("/cover-thumb")
    )
      coverResponse = response;
  });

  const probe = async (
    method: "GET" | "HEAD",
    url: string,
    headers: Headers,
    expected: number,
    bytes: Buffer,
    negotiated: boolean,
    etag?: string,
  ) => {
    const response = await fetchSafe(probes, url, {
      method,
      headers: {
        ...headers,
        ...(negotiated ? { [accept]: "v1" } : {}),
        ...(etag ? { "If-None-Match": etag } : {}),
      },
    });
    const body = await response.body();
    const metadata = response.headers();
    const exactBytes =
      expected === 200 && method === "GET" ? body.equals(bytes) : undefined;
    expect(http.length).toBeLessThan(80);
    http.push({
      phase,
      path: evidencePath(new URL(url, origin)),
      method,
      bearerPresent: Boolean(headers.Authorization),
      negotiated,
      conditional: Boolean(etag),
      status: response.status(),
      contentType: contentType(metadata["content-type"]),
      privateNoStore: privateNoStore(metadata["cache-control"]),
      byteCount: body.length,
      exactBytes,
    });
    expect(response.status(), `${phase}: ${method}`).toBe(expected);
    expect(privateNoStore(metadata["cache-control"])).toBe(true);
    expect(
      metadata.vary
        ?.toLowerCase()
        .split(",")
        .map((value) => value.trim()),
    ).toContain(accept.toLowerCase());
    expect(Boolean(metadata.location)).toBe(false);
    if (expected === 200 || expected === 304) {
      expect(Boolean(metadata.etag)).toBe(true);
      if (etag) expect(metadata.etag === etag).toBe(true);
      if (expected === 200) {
        expect(contentType(metadata["content-type"])).toBe("image/webp");
        expect(Number(metadata["content-length"])).toBe(bytes.length);
        expect(metadata["x-content-type-options"]).toBe("nosniff");
        if (method === "GET") expect(exactBytes).toBe(true);
      }
    } else {
      expect(body.equals(bytes)).toBe(false);
      expect(contentType(metadata["content-type"])).not.toBe("image/webp");
    }
    if (method === "HEAD" || expected === 304) expect(body.length).toBe(0);
    return metadata.etag;
  };
  const deny = async (
    url: string,
    headers: Headers,
    status: number,
    bytes: Buffer,
    etag: string,
  ) => {
    for (const negotiated of [false, true]) {
      for (const method of ["GET", "HEAD"] as const) {
        for (const validator of [undefined, etag]) {
          await probe(
            method,
            url,
            headers,
            status,
            bytes,
            negotiated,
            validator,
          );
        }
      }
    }
  };

  try {
    const fixture: Fixture = JSON.parse(
      await readFile(path.join(root!, "cover-fixture.json"), "utf8"),
    );
    const alice = await account(request, "alice");
    const bob = await account(request, "bob");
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

    phase = "Books picker and real preparation";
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
    const { upload_id } = await created.json();
    const ready = await getJson(
      probes,
      `/api/content/uploads/${encodeURIComponent(upload_id)}`,
      alice.headers,
    );
    expect(ready).toMatchObject({
      status: "ready",
      content_kind: "reading",
      format: "epub",
      title: fixture.title,
    });
    const card = page.getByRole("button", {
      name: `Open ${fixture.title} details`,
      exact: true,
    });
    await expect(card).toBeVisible();
    const shelf = await getJson(probes, shelfPath, alice.headers);
    const items: ShelfItem[] = shelf.sources.find(
      (source: { source_id: string }) => source.source_id === sourceId,
    ).items;
    expect(items.length).toBe(1);
    const item = items[0];
    expect(item.item_db_id).toBe(ready.source_item_id);
    expect(item.item_id).toBe(ready.item_id);
    expect(item.item_type).toBe("book");
    expect(item.title).toBe(fixture.title);
    expect(Number.isSafeInteger(item.item_db_id) && item.item_db_id > 0).toBe(
      true,
    );
    const urls = {
      "cover-thumb": selectedUrl(
        item.cover?.thumbnail_url,
        item,
        "cover-thumb",
        origin,
      ),
      "cover-large": selectedUrl(
        item.cover?.image_url,
        item,
        "cover-large",
        origin,
      ),
    };
    completed.push(phase);

    phase = "prepared thumbnail selected and decoded Blob";
    const image = card.getByRole("img", { name: fixture.title, exact: true });
    await expect(image).toBeVisible();
    const observe = () =>
      image.evaluate((element) => {
        const img = element as HTMLImageElement;
        return {
          complete: img.complete,
          width: img.naturalWidth,
          height: img.naturalHeight,
          blob: img.currentSrc.startsWith("blob:"),
        };
      });
    await expect.poll(observe).toEqual({
      complete: true,
      width: fixture.variants["cover-thumb"].width,
      height: fixture.variants["cover-thumb"].height,
      blob: true,
    });
    decoded = await observe();
    await expect(page.locator('img[src*="/api/content/"]')).toHaveCount(0);
    expect(Boolean(coverResponse)).toBe(true);
    const observed = new URL(coverResponse!.url());
    expect(observed.pathname + observed.search === urls["cover-thumb"]).toBe(
      true,
    );
    const thumb = await readFile(
      path.join(root!, fixture.variants["cover-thumb"].filename),
    );
    expect((await coverResponse!.body()).equals(thumb)).toBe(true);
    completed.push(phase);

    const validated: Array<{ url: string; bytes: Buffer; etag: string }> = [];
    for (const variant of variants) {
      const bytes = await readFile(
        path.join(root!, fixture.variants[variant].filename),
      );
      expect(bytes.length).toBe(fixture.variants[variant].size_bytes);
      expect(digest(bytes)).toBe(fixture.variants[variant].sha256);
      expect(bytes.length).toBeLessThanOrEqual(2 * 1024 * 1024);
      const url = urls[variant];
      phase = `${variant}: exact direct HTTP bytes and conditional metadata`;
      let etag = "";
      for (const negotiated of [false, true]) {
        const current = await probe(
          "GET",
          url,
          alice.headers,
          200,
          bytes,
          negotiated,
        );
        if (etag) expect(current === etag).toBe(true);
        etag = current;
        expect(
          await probe("HEAD", url, alice.headers, 200, bytes, negotiated),
        ).toBe(etag);
        for (const method of ["GET", "HEAD"] as const)
          await probe(method, url, alice.headers, 304, bytes, negotiated, etag);
      }
      completed.push(phase);
      phase = `${variant}: anonymous and other account denied after hot reads`;
      await deny(url, {}, 401, bytes, etag);
      await deny(url, bob.headers, 404, bytes, etag);
      validated.push({ url, bytes, etag });
      completed.push(phase);
    }

    phase = "public own-account Library Entry withdrawal";
    const removal = await fetchSafe(
      probes,
      `/api/content/library-entries/reading/${encodeURIComponent(item.item_id)}`,
      { method: "DELETE", headers: alice.headers },
    );
    expect(removal.status()).toBe(200);
    expect(await removal.json()).toMatchObject({
      kind: "reading",
      item_id: item.item_id,
      status: "removed",
      learning_data_retained: true,
    });
    completed.push(phase);
    phase = "old GET HEAD and matching validators denied after withdrawal";
    for (const { url, bytes, etag } of validated)
      await deny(url, alice.headers, 404, bytes, etag);
    // Removal is deliberately API-driven. Do not claim client invalidation or
    // force a reload of an independently cached shelf to test this HTTP boundary.
    const withdrawnShelf = await getJson(probes, shelfPath, alice.headers);
    expect(
      withdrawnShelf.sources.flatMap(
        (source: { items: ShelfItem[] }) => source.items,
      ).length,
    ).toBe(0);
    completed.push(phase);

    // Exactly one ordinary client GET, returning bytes in that very response:
    // neither resolver POST, server /read hop, raw asset fallback nor edge fetch.
    // Only the explicit /login and /library navigations. A Vite-triggered full
    // reload during a non-frozen run loses the in-memory upload owner and is not
    // evidence of either a stable one-read journey or a product retry loop.
    expect(documentRequestCount).toBe(2);
    expect(deliveryRequestCount).toBe(1);
    expect(browserReads).toEqual([
      {
        path: evidencePath(new URL(urls["cover-thumb"], origin)),
        method: "GET",
        resourceType: "fetch",
        sameOrigin: true,
        bearerPresent: true,
        negotiated: true,
        versionOnly: true,
        status: 200,
        contentType: "image/webp",
        privateNoStore: true,
      },
    ]);
    expect(credentialUrls).toBe(0);
    expect(externalTransportReads).toBe(0);
    expect(legacyAssetReads).toBe(0);
    expect(pageErrors).toBe(0);
    passed = true;
  } finally {
    // No credentials, complete headers, query values, provider URLs, Blob URLs,
    // console/DOM text, request bodies or raw errors. Exclusive create preserves
    // any previous artifact; the focused runner uses a fresh evidence directory.
    await writeFile(
      path.join(root!, "cover-negotiation-browser-evidence.json"),
      JSON.stringify(
        {
          startedAt,
          elapsedMs: Date.now() - started,
          phase,
          passed,
          completed,
          decoded,
          deliveryRequestCount,
          browserReads,
          http,
          credentialUrls,
          externalTransportReads,
          externalDecorativeReads,
          documentRequestCount,
          legacyAssetReads,
          pageErrors,
        },
        null,
        2,
      ),
      { flag: "wx" },
    );
    await probes.dispose();
  }
});
