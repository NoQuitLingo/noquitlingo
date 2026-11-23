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

// Python owns create_app(), SQLite, roots and ports. Only external image/LLM
// provider seams are controlled. No routes, SSE, auth, storage, native image
// validation, browser fetch/Blob methods or image decoding are mocked.
const root = process.env.LUMORALINGO_MANAGED_AUDIOBOOK_FIXTURE;
test.skip(
  !root || process.env.LUMORALINGO_MANAGED_IMAGE_PROVIDER !== "1",
  "Run the generated-image node in tests/e2e/test_managed_audiobook_browser.py",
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

const prefix = "/api/generated-images/";
const generatePath = `${prefix}generate`;
const explainPath = "/api/sentence-study/explain-word";
const sentence = "A small bird waited near the wooden gate.";
const sha256 = (bytes: Buffer) =>
  createHash("sha256").update(bytes).digest("hex");
type Headers = Record<string, string>;
type ProviderCounts = {
  image_calls: number;
  explanation_calls: number;
  suitability_calls: number;
  collocation_calls: number;
  unexpected_llm_calls: number;
};
type BrowserRead = {
  phase: string;
  method: string;
  sameBackend: boolean;
  path: string;
  queryKeys: string[];
  bearerPresent: boolean;
  resourceType: string;
  status?: number;
  contentType?: string;
  cacheControl?: string;
};

async function account(request: APIRequestContext, name: "alice" | "bob") {
  const nonce = randomUUID();
  const credentials = {
    email: `managed-image-${name}-${nonce}@example.com`,
    username: `image-${name}-${nonce.slice(0, 8)}`,
    password: `${nonce}!Aa9`,
  };
  expect(
    (await request.post("/api/auth/register", { data: credentials })).status(),
  ).toBe(201);
  const login = await request.post("/api/auth/login", { data: credentials });
  expect(login.status()).toBe(200);
  const { access_token } = await login.json();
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

const providerCounts = async (): Promise<ProviderCounts> =>
  JSON.parse(
    await readFile(path.join(root!, "generated-image-provider.json"), "utf8"),
  );

// HTTP probes use the owned backend directly, independently of Vite's proxy and
// the browser's Blob presentation. This context has no login/refresh cookies.
test("reader visualization preserves private bytes, shares the active-user cache and rejects revoked sessions", async ({
  page,
  request,
  playwright,
  baseURL,
}) => {
  const probes = await playwright.request.newContext({
    baseURL: process.env.VITE_API_TARGET,
    timeout: 15_000,
  });
  const webOrigin = new URL(baseURL!).origin;
  let phase = "registration";
  let passed = false;
  let pageErrorCount = 0;
  let externalImageReads = 0;
  const completed: string[] = [];
  const browserReads: BrowserRead[] = [];
  const pendingReads = new Map<Request, BrowserRead>();
  const http: Array<{
    phase: string;
    method: string;
    conditional: boolean;
    expected: number;
    status: number;
    contentType?: string;
    cacheControl?: string;
    byteLength: number;
    sha256?: string;
  }> = [];
  const streams: Array<{ status: number; types: string[] }> = [];
  const decoded: Array<{
    complete: boolean;
    width: number;
    height: number;
    blob: boolean;
  }> = [];
  let closedBlobReadable: boolean | null = null;
  let counts: ProviderCounts | null = null;

  page.on("pageerror", () => pageErrorCount++);
  page.on("request", (req) => {
    const url = new URL(req.url());
    const imageRead = url.pathname.startsWith(prefix) && req.method() === "GET";
    if (
      (imageRead || req.resourceType() === "image") &&
      /^https?:$/.test(url.protocol) &&
      url.origin !== webOrigin
    )
      externalImageReads++;
    if (!imageRead) return;
    const read: BrowserRead = {
      phase,
      method: req.method(),
      sameBackend: url.origin === webOrigin,
      path: url.pathname,
      queryKeys: [...url.searchParams.keys()],
      bearerPresent: /^Bearer \S+$/.test(req.headers().authorization ?? ""),
      resourceType: req.resourceType(),
    };
    pendingReads.set(req, read);
    browserReads.push(read);
  });
  page.on("response", (response) => {
    const read = pendingReads.get(response.request());
    if (!read) return;
    read.status = response.status();
    read.contentType = response.headers()["content-type"];
    read.cacheControl = response.headers()["cache-control"];
  });

  try {
    const fixture = JSON.parse(
      await readFile(path.join(root!, "reading-fixture.json"), "utf8"),
    ) as { title: string; filename: string };
    const png = await readFile(path.join(root!, "generated-image.png"));
    const alice = await account(request, "alice");
    const bob = await account(request, "bob");
    // Real preference mutation avoids unrelated external TTS when selecting a
    // word. Do not replace browser storage or the settings owner to achieve it.
    const preferences = await request.patch("/api/settings/preferences", {
      headers: alice.headers,
      data: { changes: { autoPronounce: false, uiLocalePreference: "en-US" } },
    });
    expect(preferences.status()).toBe(200);
    expect((await preferences.json()).preferences.autoPronounce).toBe(false);
    expect((await providerCounts()).image_calls).toBe(0);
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

    phase = "upload and open book gateway";
    await page.goto("/library");
    await uploadReading(page, fixture.filename);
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
    // Books opens the book_id gateway. Its chapter card calls loadArticle in
    // place; no source_id navigation occurs until a different entry path is used.
    await expect(page).toHaveURL(
      /\/reading\?book_id=managed-[0-9a-f-]+\.epub$/,
    );
    await expect(
      page.getByRole("banner").getByRole("button", {
        name: fixture.title,
        exact: true,
      }),
    ).toBeVisible();
    completed.push(phase);

    phase = "select chapter and await reader";
    const chapter = page
      .getByRole("main")
      .getByRole("button")
      .filter({
        has: page.getByRole("heading", {
          name: "A quiet garden",
          level: 3,
          exact: true,
        }),
      });
    await expect(chapter).toHaveCount(1);
    await expect(chapter).toContainText("Read Now");
    await chapter.click();
    await expect(
      page.getByRole("textbox", { name: "Filter articles…", exact: true }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("heading", {
        name: "A quiet garden",
        level: 1,
        exact: true,
      }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Show WordWise hints", exact: true }),
    ).toBeVisible();
    const bird = page.getByRole("main").locator('[data-word="bird"]').first();
    await expect(bird).toBeVisible();
    await expect(bird).toHaveAttribute("data-sentence", sentence);
    completed.push(phase);

    const inspector = page.getByRole("dialog", {
      name: "Lookup bird",
      exact: true,
    });
    const openLookup = async () => {
      const responsePromise = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === explainPath &&
          response.request().method() === "POST",
      );
      await bird.click();
      const response = await responsePromise;
      expect(response.status()).toBe(200);
      expect(response.headers()["content-type"]).toContain("text/event-stream");
      const events = (await response.text())
        .split(/\r?\n/)
        .filter((line) => line.startsWith("data:"))
        .map(
          (line) =>
            JSON.parse(line.slice(5)) as {
              type: string;
              suitable?: boolean;
              image_prompt?: string;
            },
        );
      const types = events.map((event) => event.type);
      streams.push({ status: response.status(), types });
      expect(types).toContain("chunk");
      expect(types).not.toContain("error");
      expect(types.at(-1)).toBe("done");
      const imageCheck = events.find((event) => event.type === "image_check");
      expect(imageCheck?.suitable).toBe(true);
      expect(typeof imageCheck?.image_prompt).toBe("string");
      expect(imageCheck?.image_prompt?.length).toBeGreaterThan(0);
      await expect(inspector).toContainText(
        "A bird is a small animal with feathers and wings.",
      );
      await expect(
        inspector.getByRole("button", {
          name: "Generate Visualization",
          exact: true,
        }),
      ).toBeVisible();
      return imageCheck!.image_prompt!;
    };

    const visualize = async (imagePrompt: string) => {
      const generated = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === generatePath &&
          response.request().method() === "POST",
        { timeout: 45_000 },
      );
      const fetched = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === `${prefix}bird` &&
          response.request().method() === "GET",
        { timeout: 45_000 },
      );
      await inspector
        .getByRole("button", { name: "Generate Visualization", exact: true })
        .click();
      const response = await generated;
      expect(response.status()).toBe(200);
      expect(response.request().postDataJSON()).toEqual({
        word: "bird",
        sentence,
        image_prompt: imagePrompt,
      });
      const { image_url: imagePath } = (await response.json()) as {
        image_url: string;
      };
      expect(imagePath).toMatch(
        /^\/api\/generated-images\/bird\?context_hash=[0-9a-f]{16}$/,
      );
      const byteResponse = await fetched;
      expect(byteResponse.status()).toBe(200);
      expect(new URL(byteResponse.url()).origin).toBe(webOrigin);
      expect(
        new URL(byteResponse.url()).pathname +
          new URL(byteResponse.url()).search,
      ).toBe(imagePath);
      expect((await byteResponse.body()).equals(png)).toBe(true);
      const image = inspector.getByRole("img", {
        name: "AI visualization for bird",
        exact: true,
      });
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
        width: 24,
        height: 12,
        blob: true,
      });
      decoded.push(await observe());
      await expect(
        page.locator('img[src*="/api/generated-images/"]'),
      ).toHaveCount(0);
      const src = await image.getAttribute("src");
      expect(src).toMatch(/^blob:/);
      return { imagePath, src: src! };
    };

    const probe = async (
      method: "GET" | "HEAD",
      url: string,
      headers: Headers,
      expected: number,
      etag?: string,
    ) => {
      const response = await probes.fetch(url, {
        method,
        headers: { ...headers, ...(etag ? { "If-None-Match": etag } : {}) },
        maxRedirects: 0,
      });
      const body = await response.body();
      const metadata = response.headers();
      http.push({
        phase,
        method,
        conditional: Boolean(etag),
        expected,
        status: response.status(),
        contentType: metadata["content-type"],
        cacheControl: metadata["cache-control"],
        byteLength: body.length,
        sha256: expected === 200 && method === "GET" ? sha256(body) : undefined,
      });
      expect(response.status(), `${phase}: ${method}`).toBe(expected);
      if (expected === 200 || expected === 304) {
        expect(metadata["cache-control"]).toBe("private, no-store");
        expect(metadata["x-content-type-options"]).toBe("nosniff");
        expect(metadata.etag).toBeTruthy();
        if (expected === 200) {
          expect(metadata["content-type"]).toBe("image/png");
          expect(Number(metadata["content-length"])).toBe(png.length);
          if (method === "GET") expect(body.equals(png)).toBe(true);
        }
        if (etag) expect(metadata.etag).toBe(etag);
      } else {
        expect(body.equals(png)).toBe(false);
        expect(metadata["content-type"] ?? "").not.toMatch(/^image\//);
      }
      if (method === "HEAD" || expected === 304) expect(body.length).toBe(0);
      return metadata.etag;
    };
    const denied = async (url: string, headers: Headers, etag: string) => {
      // Auth must precede both metadata and validator shortcuts after hot reads.
      for (const method of ["GET", "HEAD"] as const) {
        for (const validator of [undefined, etag]) {
          await probe(method, url, headers, 401, validator);
        }
      }
    };

    phase = "real explanation SSE and visualization";
    const imagePrompt = await openLookup();
    expect(
      streams[0].types.filter((type) => type === "chunk").length,
    ).toBeGreaterThan(1);
    const first = await visualize(imagePrompt);
    expect((await providerCounts()).image_calls).toBe(1);
    const etag = await probe("GET", first.imagePath, alice.headers, 200);
    expect(await probe("HEAD", first.imagePath, alice.headers, 200)).toBe(etag);
    await probe("GET", first.imagePath, alice.headers, 304, etag);
    completed.push(phase);

    phase = "anonymous denied after hot read";
    await denied(first.imagePath, {}, etag);
    completed.push(phase);

    phase = "close and reopen retires Blob, not cached bytes";
    await inspector
      .getByRole("button", { name: "Close dictionary", exact: true })
      .click();
    await expect(inspector).toHaveCount(0);
    closedBlobReadable = await page.evaluate(async (src) => {
      try {
        return (await fetch(src)).ok;
      } catch {
        return false;
      }
    }, first.src);
    expect(closedBlobReadable).toBe(false);
    const reopened = await visualize(await openLookup());
    expect(reopened.imagePath).toBe(first.imagePath);
    expect(reopened.src).not.toBe(first.src);
    expect((await providerCounts()).image_calls).toBe(1);
    completed.push(phase);

    phase = "second active account shares image without library membership";
    const catalog = await request.get("/api/content/catalog/epub", {
      headers: bob.headers,
    });
    expect(catalog.status()).toBe(200);
    expect((await catalog.json()).items).toEqual([]);
    expect(await probe("GET", first.imagePath, bob.headers, 200)).toBe(etag);
    const shared = await request.post(generatePath, {
      headers: bob.headers,
      data: { word: "bird", sentence, image_prompt: imagePrompt },
    });
    expect(shared.status()).toBe(200);
    expect((await shared.json()).image_url).toBe(first.imagePath);
    expect((await providerCounts()).image_calls).toBe(1);
    completed.push(phase);

    phase = "revoked session denied after hot shared read";
    // Public password rotation really revokes all old tokens; logout alone only
    // discards a client token and cannot establish server-side revocation.
    const rotated = await request.post("/api/auth/change-password", {
      headers: bob.headers,
      data: {
        current_password: bob.credentials.password,
        new_password: `${randomUUID()}!Bb9`,
      },
    });
    expect(rotated.status()).toBe(200);
    await denied(first.imagePath, bob.headers, etag);
    await probe("GET", first.imagePath, alice.headers, 200);
    completed.push(phase);

    counts = await providerCounts();
    expect(counts.image_calls).toBe(1);
    expect(counts.explanation_calls).toBeGreaterThanOrEqual(1);
    expect(counts.suitability_calls).toBeGreaterThanOrEqual(2);
    expect(counts.unexpected_llm_calls).toBe(0);
    expect(browserReads).toHaveLength(2);
    for (const read of browserReads) {
      expect(read).toMatchObject({
        method: "GET",
        sameBackend: true,
        path: `${prefix}bird`,
        queryKeys: ["context_hash"],
        bearerPresent: true,
        resourceType: "fetch",
        status: 200,
        contentType: "image/png",
        cacheControl: "private, no-store",
      });
    }
    expect(externalImageReads).toBe(0);
    expect(pageErrorCount).toBe(0);
    passed = true;
  } finally {
    // Strict allowlist, deliberately no raw exceptions, console text, DOM text,
    // accounts, auth headers, request bodies, prompt bodies or Blob capabilities.
    counts = await providerCounts().catch(() => null);
    await writeFile(
      path.join(root!, "generated-image-browser-evidence.json"),
      JSON.stringify(
        {
          phase,
          passed,
          completed,
          providerCounts: counts,
          streams,
          decoded,
          closedBlobReadable,
          browserReads,
          http,
          externalImageReads,
          pageErrorCount,
        },
        null,
        2,
      ),
    );
    await probes.dispose();
  }
});
