import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  expect,
  test,
  type APIRequestContext,
  type Page,
  type Response,
} from "@playwright/test";
import { SIGNUP_TERMS_VERSION } from "../../../packages/api/src/legalDocuments";
import { removeLibraryEntryThroughUi } from "./helpers/libraryRemoval";

// The historical environment name now identifies a shared, Python-owned fixture:
// fresh SQLite, content, actual App, accounts and Vite/backend process lifetimes.
// Account preferences, authentication, HTTP, upload workers, image decoding
// and readers are real, with no interception.
const root = process.env.NOQUITLINGO_MANAGED_AUDIOBOOK_FIXTURE;
test.skip(!root, "Run tests/e2e/test_managed_audiobook_browser.py");
test.use({
  trace: "off",
  video: "off",
  screenshot: "off",
  actionTimeout: 15_000,
  navigationTimeout: 30_000,
});
test.setTimeout(210_000);

const catalogPath = "/api/content/catalog/comic";
const manifestPath = "/api/content/local-manifest";
const sessionsPath = "/api/content/uploads/sessions";
type Headers = Record<string, string>;
type ComicFixture = {
  filename: string;
  title: string;
  format: "zip" | "epub";
  pages: Array<{ width: number; height: number }>;
};
type ReadyComic = {
  item_id: string;
  source_item_id: number;
  asset_id: string;
  title: string;
};
type CatalogItem = {
  id: string;
  title: string;
  page_count: number;
  thumbnail_url: string;
};
type ComicBundle = {
  id: string;
  metadata: {
    document_revision: string;
    page_count: number;
    page_refs: Array<{ index: number; asset_path: string }>;
    image_delivery_urls?: Record<string, string>;
  };
};
type QualifiedComic = {
  fixture: ComicFixture;
  upload: ReadyComic;
  catalog: CatalogItem;
  bundle: ComicBundle;
  bundleUrl: string;
  manifestUrl: string;
  assets: Array<{ url: string; validator: string }>;
};

function observe(page: Page) {
  const evidence = {
    uploadRequests: [] as Array<{ method: string; path: string }>,
    uploadResponses: [] as Array<{
      status: number;
      path: string;
      sessionStatus?: string;
      uploadStatus?: string;
      errorCode?: string;
    }>,
    catalogs: [] as Array<{ status: number; items: CatalogItem[] }>,
    contentReads: [] as Array<{
      method: string;
      path: string;
      status: number;
      resourceType: string;
      sourceId: string | null;
      assetPath: string | null;
      revision: string | null;
      errorCode?: string;
    }>,
    ocrScans: 0,
  };
  page.on("request", (request) => {
    const pathname = new URL(request.url()).pathname;
    if (pathname.startsWith("/api/content/uploads")) {
      evidence.uploadRequests.push({
        method: request.method(),
        path: pathname,
      });
    }
    if (pathname === "/api/content/ocr/scan" && request.method() === "POST") {
      evidence.ocrScans++;
    }
  });
  page.on("response", async (response) => {
    const url = new URL(response.url());
    const pathname = url.pathname;
    if (
      [
        "/api/content/asset",
        "/api/content/bundle",
        manifestPath,
        "/api/content/progress",
        "/api/content/progress/sync",
      ].includes(pathname) ||
      /^\/api\/content\/delivery\/image\/[1-9][0-9]*\/pages\/[0-9]+$/.test(
        pathname,
      )
    ) {
      // Capture only public identity/status, never query tokens or binary bodies.
      const read: (typeof evidence.contentReads)[number] = {
        method: response.request().method(),
        path: pathname,
        status: response.status(),
        resourceType: response.request().resourceType(),
        sourceId: url.searchParams.get("source_id"),
        assetPath:
          url.searchParams.get("path") ??
          /\/pages\/[0-9]+$/.exec(pathname)?.[0].slice(1) ??
          null,
        revision:
          url.searchParams.get("document_revision") ??
          url.searchParams.get("revision"),
      };
      evidence.contentReads.push(read);
      if (response.status() >= 400) {
        const body = await response.json().catch(() => ({}));
        read.errorCode =
          typeof body.error === "string" ? body.error : body.error?.code;
      }
    } else if (pathname === catalogPath) {
      const body = await response.json().catch(() => ({}));
      evidence.catalogs.push({
        status: response.status(),
        items: body.items ?? [],
      });
    } else if (pathname.startsWith("/api/content/uploads")) {
      const body = await response.json().catch(() => ({}));
      evidence.uploadResponses.push({
        status: response.status(),
        path: pathname,
        sessionStatus: body.status,
        uploadStatus: body.upload?.status,
        errorCode: body.error?.code ?? body.upload?.error?.code,
      });
    }
  });
  return evidence;
}

async function account(request: APIRequestContext, name: "alice" | "bob") {
  const id = randomUUID();
  const credentials = {
    email: `managed-comic-${name}-${id}@example.com`,
    username: `comic-${name}-${id.slice(0, 8)}`,
    password: `${id}!Aa9`,
  };
  const created = await request.post("/api/auth/register", {
    data: { ...credentials, terms_version: SIGNUP_TERMS_VERSION },
    timeout: 15_000,
  });
  expect(created.status()).toBe(201);
  const login = await request.post("/api/auth/login", {
    data: credentials,
    timeout: 15_000,
  });
  expect(login.status()).toBe(200);
  const { access_token } = await login.json();
  const headers = { Authorization: `Bearer ${access_token}` };
  const preferences = await request.patch("/api/settings/preferences", {
    headers,
    data: { changes: { betaFeaturesEnabled: true } },
    timeout: 15_000,
  });
  expect(preferences.status()).toBe(200);
  return { credentials, headers };
}

async function signIn(
  page: Page,
  credentials: Awaited<ReturnType<typeof account>>["credentials"],
) {
  await page.goto("/login");
  await page
    .getByRole("button", { name: "Sign in with email", exact: true })
    .click();
  await page.locator('input[type="email"]').fill(credentials.email);
  await page.locator('input[type="password"]').fill(credentials.password);
  await page.getByRole("button", { name: /sign in/i }).click();
  await page.waitForURL("**/nav");
  const [catalog] = await Promise.all([
    page.waitForResponse(
      (response) => new URL(response.url()).pathname === catalogPath,
    ),
    page.goto("/comic"),
  ]);
  expect(catalog.status()).toBe(200);
  expect((await catalog.json()).items).toEqual([]);
  await expect(
    page.getByRole("heading", { name: "No comics yet", exact: true }),
  ).toBeVisible();
}

async function getJson(
  request: APIRequestContext,
  url: string,
  headers: Headers,
) {
  const response = await request.get(url, { headers, timeout: 15_000 });
  expect(response.status(), new URL(url, "http://fixture").pathname).toBe(200);
  return response.json();
}

const destinationDialog = (page: Page) =>
  page.getByRole("dialog", { name: "Choose a category", exact: true });
const comicCard = (page: Page, title: string) =>
  page
    .getByRole("button")
    .filter({ has: page.getByText(title, { exact: true }) });

async function dropFile(page: Page, fixture: ComicFixture) {
  const payload = await readFile(path.join(root!, fixture.filename));
  const transfer = await page.evaluateHandle(
    ({ bytes, name, type }) => {
      const data = new DataTransfer();
      data.items.add(new File([Uint8Array.from(bytes)], name, { type }));
      return data;
    },
    {
      bytes: Array.from(payload),
      name: fixture.filename,
      type:
        fixture.format === "epub" ? "application/epub+zip" : "application/zip",
    },
  );
  try {
    // Dispatch a real File/DataTransfer through the app-wide DOM drag handlers,
    // not the picker or a private upload function. Bytes come from the owned ZIP.
    await page.dispatchEvent("body", "dragenter", { dataTransfer: transfer });
    await expect(page.getByTestId("content-upload-drop-overlay")).toBeVisible();
    await page.dispatchEvent("body", "dragover", { dataTransfer: transfer });
    await page.dispatchEvent("body", "drop", { dataTransfer: transfer });
  } finally {
    await transfer.dispose();
  }
}

async function uploadReady(
  page: Page,
  request: APIRequestContext,
  headers: Headers,
  fixture: ComicFixture,
  submit: () => Promise<unknown>,
): Promise<ReadyComic> {
  const [created] = await Promise.all([
    page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === sessionsPath &&
        response.request().method() === "POST",
    ),
    submit(),
  ]);
  expect(created.status()).toBe(201);
  expect(created.request().postDataJSON()).toMatchObject({
    content_kind: "comic",
    input_kind: "file",
    files: [{ relative_path: fixture.filename }],
  });
  const { session_id } = await created.json();
  expect(session_id).toEqual(expect.any(String));
  const progress = page.getByTestId("content-upload-progress");
  await expect(progress).toContainText("Files added", { timeout: 90_000 });
  await expect(progress).toContainText("1 of 1 finished");
  const session = await getJson(
    request,
    `${sessionsPath}/${encodeURIComponent(session_id)}`,
    headers,
  );
  expect(session).toMatchObject({
    status: "linked",
    content_kind: "comic",
    input_kind: "file",
    upload: {
      status: "ready",
      content_kind: "comic",
      format: fixture.format,
      title: fixture.title,
      item_id: expect.any(String),
      source_item_id: expect.any(Number),
      asset_id: expect.any(String),
    },
  });
  await progress
    .getByRole("button", { name: "Dismiss upload status", exact: true })
    .click();
  return session.upload;
}

async function refreshedItem(
  page: Page,
  evidence: ReturnType<typeof observe>,
  since: number,
  upload: ReadyComic,
) {
  const freshItems = () =>
    evidence.catalogs
      .slice(since)
      .filter((read) => read.status === 200)
      .flatMap((read) => read.items);
  // No navigation, reload, explicit refresh or API-driven UI mutation between
  // selection and these assertions. The still-mounted shelf must refresh itself.
  await expect
    .poll(() => freshItems().map((item) => item.id), {
      timeout: 20_000,
      message: "Ready upload must trigger a real mounted Comic catalog refresh",
    })
    .toContain(upload.item_id);
  const item = freshItems().find((item) => item.id === upload.item_id)!;
  expect(item).toMatchObject({ title: upload.title, page_count: 2 });
  await expect(comicCard(page, item.title)).toBeVisible();
  return item;
}

function originalImageHeaders(
  upload: ReadyComic,
  bundle: ComicBundle,
  assetPath: string,
) {
  return {
    "cache-control": "private, max-age=0",
    "x-noquitlingo-local-retention": "v1",
    "x-noquitlingo-content-key": `original-image/${upload.source_item_id}/${assetPath}`,
    "x-noquitlingo-content-revision": bundle.metadata.document_revision,
    etag: expect.stringMatching(/^"[a-f0-9]{64}"$/),
  };
}

async function readComic(
  page: Page,
  request: APIRequestContext,
  headers: Headers,
  fixture: ComicFixture,
  upload: ReadyComic,
) {
  const units = await getJson(
    request,
    `/api/content/units/comic/${encodeURIComponent(upload.item_id)}`,
    headers,
  );
  expect(units.units).toHaveLength(1);
  const sourceId = units.units[0].source_id;
  expect(sourceId).toEqual(expect.any(String));
  const imageResponses: Response[] = [];
  const observeImage = (response: Response) => {
    if (
      new URL(response.url()).pathname.startsWith(
        `/api/content/delivery/image/${upload.source_item_id}/pages/`,
      )
    )
      imageResponses.push(response);
  };
  page.on("response", observeImage);
  const [loaded, progress] = await Promise.all([
    page.waitForResponse((response) => {
      const url = new URL(response.url());
      return (
        response.request().method() === "GET" &&
        url.pathname === manifestPath &&
        url.searchParams.get("source_id") === sourceId
      );
    }),
    page.waitForResponse((response) => {
      const url = new URL(response.url());
      return (
        response.request().method() === "GET" &&
        url.pathname === "/api/content/progress" &&
        url.searchParams.get("source_id") === sourceId
      );
    }),
    comicCard(page, upload.title).click(),
  ]);
  expect(loaded.status()).toBe(200);
  const bundle = (await loaded.json()) as ComicBundle;
  expect(bundle.id).toBe(sourceId);
  expect(bundle.metadata.document_revision).toMatch(/^sha256:[a-f0-9]{64}$/);
  expect(bundle.metadata.page_count).toBe(2);
  expect(bundle.metadata.page_refs.map((ref) => ref.index)).toEqual([0, 1]);
  const hints = bundle.metadata.image_delivery_urls;
  expect(Object.keys(hints ?? {})).toEqual(["pages/0", "pages/1"]);
  for (const ref of bundle.metadata.page_refs) {
    const url = new URL(hints![ref.asset_path], page.url());
    expect(url.origin === new URL(page.url()).origin).toBe(true);
    expect(url.pathname).toBe(
      `/api/content/delivery/image/${upload.source_item_id}/${ref.asset_path}`,
    );
    expect([...url.searchParams.keys()]).toEqual(["revision"]);
    expect(url.searchParams.get("revision")).toBe(
      bundle.metadata.document_revision,
    );
  }
  // A false progress denial intentionally retires the protected reader. Valid
  // managed content must not depend on an archive in the old scanned library.
  expect(progress.status()).toBe(200);
  expect(progress.headers()["cache-control"]).toBe("no-store");
  expect((await progress.json()).document_revision).toBe(
    bundle.metadata.document_revision,
  );
  expect(new URL(page.url()).pathname).toBe(
    `/comic/${encodeURIComponent(upload.item_id)}`,
  );
  for (const [index, dimensions] of fixture.pages.entries()) {
    if (index) {
      // Image readiness proves rendering, not a remote bookmark ACK. Register
      // before Next and keep the reader mounted until this exact write lands.
      const [acknowledgment] = await Promise.all([
        page.waitForResponse((response) => {
          if (
            response.request().method() !== "POST" ||
            new URL(response.url()).pathname !== "/api/content/progress/sync"
          )
            return false;
          const body = response.request().postDataJSON();
          return (
            body.source_type === "comic" &&
            body.source_id === sourceId &&
            body.document_revision === bundle.metadata.document_revision &&
            body.anchor?.kind === "page" &&
            body.anchor.index === index
          );
        }),
        page.getByRole("button", { name: "Next page", exact: true }).click(),
      ]);
      expect(acknowledgment.status()).toBe(200);
      expect(await acknowledgment.json()).toMatchObject({
        source_type: "comic",
        source_id: sourceId,
        document_revision: bundle.metadata.document_revision,
        anchor: { kind: "page", index },
      });
    }
    const label = `Page ${index + 1}/2`;
    await expect(
      page
        .getByRole("button", {
          name: `Jump to comic page. ${label}`,
          exact: true,
        })
        .getByText(label, { exact: true }),
    ).toBeVisible();
    const image = page.getByRole("img", { name: label, exact: true });
    await expect(image).toBeVisible();
    await expect
      .poll(
        () =>
          image.evaluate((element) => {
            const img = element as HTMLImageElement;
            return {
              complete: img.complete,
              width: img.naturalWidth,
              height: img.naturalHeight,
            };
          }),
        { timeout: 15_000 },
      )
      .toEqual({ complete: true, ...dimensions });
    const presented = await image.evaluate(
      (element) => (element as HTMLImageElement).currentSrc,
    );
    expect(presented.startsWith("blob:")).toBe(true);
    const assetPath = bundle.metadata.page_refs[index].asset_path;
    const selected = new URL(hints![assetPath], page.url());
    const reads = imageResponses.filter(
      (response) => response.url() === selected.href,
    );
    expect(reads).toHaveLength(1);
    const read = reads[0];
    expect(read.status()).toBe(200);
    expect(read.request().resourceType()).toBe("fetch");
    expect(read.request().headers()["x-noquitlingo-accept-delivery"]).toBe(
      "v3",
    );
    expect(
      Boolean(read.request().headers().authorization?.startsWith("Bearer ")),
    ).toBe(true);
    expect(read.headers()).toMatchObject(
      originalImageHeaders(upload, bundle, assetPath),
    );
    expect(read.headers()["content-type"]).toMatch(/^image\/(png|jpeg|webp)/);
    expect(Number(read.headers()["content-length"])).toBeGreaterThan(0);
    expect(Number(read.headers()["content-length"])).toBeLessThanOrEqual(
      2 * 1024 * 1024,
    );
  }
  await page
    .getByRole("banner")
    .getByRole("button", { name: "Back", exact: true })
    .click();
  await expect(page).toHaveURL(/\/comic$/);
  page.off("response", observeImage);
  return bundle;
}

test("real Comic destination choice, shelf refresh, image reader and private withdrawal", async ({
  page,
  browser,
  request,
}) => {
  const fixtures = JSON.parse(
    await readFile(path.join(root!, "comic-fixture.json"), "utf8"),
  ) as ComicFixture[];
  expect(fixtures.map((fixture) => fixture.format)).toEqual(["zip", "epub"]);
  const aliceEvidence = observe(page);
  const alice = await account(request, "alice");
  await signIn(page, alice.credentials);
  const peerContext = await browser.newContext({
    baseURL: new URL(page.url()).origin,
  });
  const peer = await peerContext.newPage();
  const bobEvidence = observe(peer);
  const comics: QualifiedComic[] = [];
  const accessChecks: Array<{
    phase: string;
    method: string;
    status: number;
    url: string;
  }> = [];
  const check = async (
    phase: string,
    method: "GET" | "HEAD",
    url: string,
    headers: Headers,
    status: number,
  ) => {
    const response = await request.fetch(url, {
      method,
      headers,
      timeout: 15_000,
    });
    accessChecks.push({ phase, method, status: response.status(), url });
    expect(response.status(), `${phase} ${method} ${url}`).toBe(status);
    if (status === 404 && url.startsWith("/api/content/delivery/image/")) {
      expect(response.headers()["cache-control"]).toBe("private, no-store");
      expect(
        response.headers()["x-noquitlingo-local-retention"],
      ).toBeUndefined();
    }
    return response;
  };
  try {
    const aliceItems: Array<{
      fixture: ComicFixture;
      upload: ReadyComic;
      catalog: CatalogItem;
    }> = [];
    for (const fixture of fixtures) {
      await test.step(`Generic ${fixture.format} drag waits for explicit Comic confirmation`, async () => {
        const beforeRequests = aliceEvidence.uploadRequests.length;
        const beforeCatalogs = aliceEvidence.catalogs.length;
        await dropFile(page, fixture);
        const dialog = destinationDialog(page);
        await expect(dialog).toBeVisible();
        const confirm = dialog.getByRole("button", {
          name: "Add",
          exact: true,
        });
        await expect(confirm).toBeDisabled();
        await expect(dialog.getByRole("radio")).toHaveCount(2);
        await expect(
          dialog.getByRole("radio", {
            name: fixture.format === "zip" ? "Audiobooks" : "Books",
            exact: true,
          }),
        ).toBeVisible();
        expect(aliceEvidence.uploadRequests.slice(beforeRequests)).toEqual([]);
        await dialog
          .getByRole("radio", { name: "Comics", exact: true })
          .check();
        await expect(confirm).toBeEnabled();
        await expect(page.getByTestId("content-upload-progress")).toHaveCount(
          0,
        );
        expect(
          aliceEvidence.uploadRequests.slice(beforeRequests),
          "Even choosing a destination must not start an upload before Add confirms it",
        ).toEqual([]);
        const upload = await uploadReady(
          page,
          request,
          alice.headers,
          fixture,
          () => confirm.click(),
        );
        await expect(dialog).toHaveCount(0);
        const catalog = await refreshedItem(
          page,
          aliceEvidence,
          beforeCatalogs,
          upload,
        );
        aliceItems.push({ fixture, upload, catalog });
      });
    }

    for (const item of aliceItems) {
      await test.step(`Read both real ${item.fixture.format} image pages`, async () => {
        const bundle = await readComic(
          page,
          request,
          alice.headers,
          item.fixture,
          item.upload,
        );
        const identity = {
          source_id: bundle.id,
          document_revision: bundle.metadata.document_revision,
        };
        // Check access to both the reader's projection and the full bundle.
        const manifestUrl = `${manifestPath}?${new URLSearchParams({ source_id: bundle.id })}`;
        const bundleUrl = `/api/content/bundle?${new URLSearchParams(identity)}`;
        const assets = bundle.metadata.page_refs.map((ref) => ({
          url: `/api/content/asset?${new URLSearchParams({ ...identity, path: ref.asset_path })}`,
          // A wildcard conditional read must still enforce access to raw pages.
          validator: "*",
        }));
        // Keep legacy raw-route checks and independently qualify the new exact
        // original lane, including matching validators after the browser warmed it.
        for (const [assetPath, url] of Object.entries(
          bundle.metadata.image_delivery_urls!,
        )) {
          const head = await check(
            "Alice warm original",
            "HEAD",
            url,
            alice.headers,
            200,
          );
          const expected = originalImageHeaders(item.upload, bundle, assetPath);
          expect(head.headers()).toMatchObject(expected);
          const validator = head.headers().etag;
          const unchanged = await check(
            "Alice matching original validator",
            "GET",
            url,
            { ...alice.headers, "If-None-Match": validator },
            304,
          );
          expect(unchanged.headers()).toMatchObject({
            ...expected,
            etag: validator,
          });
          assets.push({ url, validator });
        }
        // The actual catalog supplies the cover path. Its prepared immutable
        // derivative supports a real matching ETag/304, unlike display pages.
        expect(item.catalog.thumbnail_url).toBeTruthy();
        const cover = new URL(item.catalog.thumbnail_url, page.url());
        expect(cover.origin).toBe(new URL(page.url()).origin);
        expect(cover.pathname).toBe("/api/content/asset");
        expect(cover.searchParams.get("source_id")).toBe(bundle.id);
        cover.searchParams.set(
          "document_revision",
          bundle.metadata.document_revision,
        );
        const coverUrl = cover.pathname + cover.search;
        const head = await check(
          "Alice warm cover",
          "HEAD",
          coverUrl,
          alice.headers,
          200,
        );
        const validator = head.headers().etag;
        expect(validator).toBeTruthy();
        await check(
          "Alice matching cover validator",
          "GET",
          coverUrl,
          { ...alice.headers, "If-None-Match": validator },
          304,
        );
        assets.push({ url: coverUrl, validator });
        comics.push({ ...item, bundle, bundleUrl, manifestUrl, assets });
      });
    }

    const bob = await account(request, "bob");
    await signIn(peer, bob.credentials);
    for (const comic of comics) {
      for (const url of [comic.bundleUrl, comic.manifestUrl]) {
        await check(
          "Bob before independent upload",
          "GET",
          url,
          bob.headers,
          404,
        );
      }
      for (const asset of comic.assets) {
        await check(
          "Bob before independent upload",
          "GET",
          asset.url,
          bob.headers,
          404,
        );
        await check(
          "Bob before independent upload",
          "HEAD",
          asset.url,
          bob.headers,
          404,
        );
      }
    }

    for (const comic of comics) {
      await test.step(`Comic shelf Add accepts overlapping ${comic.fixture.format} without a destination chooser`, async () => {
        const beforeCatalogs = bobEvidence.catalogs.length;
        const upload = await uploadReady(
          peer,
          request,
          bob.headers,
          comic.fixture,
          async () => {
            const picker = peer.waitForEvent("filechooser");
            await peer
              .getByRole("button", { name: "Add files", exact: true })
              .click();
            await (
              await picker
            ).setFiles(path.join(root!, comic.fixture.filename));
            await expect(destinationDialog(peer)).toHaveCount(0);
          },
        );
        await expect(destinationDialog(peer)).toHaveCount(0);
        expect(upload).toMatchObject({
          item_id: comic.upload.item_id,
          source_item_id: comic.upload.source_item_id,
          asset_id: comic.upload.asset_id,
        });
        await refreshedItem(peer, bobEvidence, beforeCatalogs, upload);
        const bundle = await getJson(request, comic.bundleUrl, bob.headers);
        expect(bundle.id).toBe(comic.bundle.id);
        expect(bundle.metadata.document_revision).toBe(
          comic.bundle.metadata.document_revision,
        );
      });
    }

    for (const comic of comics) {
      await test.step(`UI removal of Alice's ${comic.fixture.format} leaves Bob readable`, async () => {
        const progressUrl = `/api/content/progress?${new URLSearchParams({
          source_type: "comic",
          source_id: comic.bundle.id,
        })}`;
        // The real reader's second-page navigation must reach the server before
        // withdrawal. Do not seed or repair the bookmark from this test.
        await expect
          .poll(
            async () =>
              (await getJson(request, progressUrl, alice.headers)).anchor,
          )
          .toEqual({ kind: "page", index: 1 });
        await removeLibraryEntryThroughUi({
          page,
          kind: "comic",
          itemId: comic.upload.item_id,
          title: comic.upload.title,
          open: async () => {
            const card = page
              .getByRole("article")
              .filter({ has: comicCard(page, comic.upload.title) });
            await card
              .getByRole("button", {
                name: `More options for ${comic.upload.title}`,
                exact: true,
              })
              .click();
            await card
              .getByRole("button", {
                name: `Remove ${comic.upload.title} from your library`,
                exact: true,
              })
              .click();
          },
        });
        // Removal updates the mounted shelf from a local membership marker,
        // not a mandatory refetch. Check the server catalog independently.
        const remaining = comics.find((other) => other !== comic)!;
        await expect(comicCard(page, comic.upload.title)).toHaveCount(0);
        await expect(comicCard(page, remaining.upload.title)).toBeVisible();
        const catalog = await getJson(request, catalogPath, alice.headers);
        expect(catalog.items).toMatchObject([{ id: remaining.upload.item_id }]);
        for (const url of [comic.bundleUrl, comic.manifestUrl]) {
          await check("Alice after withdrawal", "GET", url, alice.headers, 404);
        }
        for (const asset of comic.assets) {
          await check(
            "Alice after withdrawal",
            "HEAD",
            asset.url,
            alice.headers,
            404,
          );
          await check(
            "Alice conditional after withdrawal",
            "GET",
            asset.url,
            { ...alice.headers, "If-None-Match": asset.validator },
            404,
          );
          await check(
            "Bob after Alice withdrawal",
            "HEAD",
            asset.url,
            bob.headers,
            200,
          );
          const readable = await check(
            "Bob after Alice withdrawal",
            "GET",
            asset.url,
            bob.headers,
            200,
          );
          expect(readable.headers()["content-type"]).toMatch(/^image\//);
          expect((await readable.body()).length).toBeGreaterThan(0);
        }
        const bundle = await readComic(
          peer,
          request,
          bob.headers,
          comic.fixture,
          comic.upload,
        );
        expect(bundle.id).toBe(comic.bundle.id);
        expect(bundle.metadata.document_revision).toBe(
          comic.bundle.metadata.document_revision,
        );

        const beforeReimportCatalogs = aliceEvidence.catalogs.length;
        const reimported = await uploadReady(
          page,
          request,
          alice.headers,
          comic.fixture,
          async () => {
            const picker = page.waitForEvent("filechooser");
            await page
              .getByRole("button", { name: "Add files", exact: true })
              .click();
            await (
              await picker
            ).setFiles(path.join(root!, comic.fixture.filename));
          },
        );
        expect(reimported).toMatchObject({
          item_id: comic.upload.item_id,
          source_item_id: comic.upload.source_item_id,
          asset_id: comic.upload.asset_id,
        });
        await refreshedItem(
          page,
          aliceEvidence,
          beforeReimportCatalogs,
          reimported,
        );
        const retainedProgress = await getJson(
          request,
          progressUrl,
          alice.headers,
        );
        expect(retainedProgress.anchor).toEqual({ kind: "page", index: 1 });
        expect(retainedProgress.document_revision).toBe(
          comic.bundle.metadata.document_revision,
        );
      });
    }
    expect(aliceEvidence.ocrScans + bobEvidence.ocrScans).toBe(0);
  } finally {
    await peerContext.close();
    // Owned synthetic evidence only; no credentials, authorization headers,
    // browser traces, videos or screenshots. Survives a failing assertion.
    await writeFile(
      path.join(root!, "comic-browser-evidence.json"),
      JSON.stringify(
        { alice: aliceEvidence, bob: bobEvidence, comics, accessChecks },
        null,
        2,
      ),
    );
  }
});
