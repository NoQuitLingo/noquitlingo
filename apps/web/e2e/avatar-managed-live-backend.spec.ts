import { createHash, randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import {
  expect,
  test,
  type APIRequestContext,
  type Page,
  type Request,
} from "@playwright/test";
import { SIGNUP_TERMS_VERSION } from "../../../packages/api/src/legalDocuments";

// Reuse the Python-owned App/SQLite/local-storage/runtime and real authentication.
// These are real PNG inputs, not API/media mocks. The shared fixture's controlled
// ASR engine is unused. This journey makes no native/Electron/migration claims.
const root = process.env.NOQUITLINGO_MANAGED_AUDIOBOOK_FIXTURE;
test.skip(
  !root,
  "Run the avatar node in tests/e2e/test_managed_audiobook_browser.py",
);
test.use({
  trace: "off",
  video: "off",
  screenshot: "off",
  actionTimeout: 15_000,
  navigationTimeout: 30_000,
});
test.setTimeout(180_000);

const avatarPrefix = "/api/auth/avatars/";
const uploadPath = "/api/auth/me/avatar";
const pngs = [
  // Solid RGB PNGs: red 24x12, blue 12x24. Production must normalize to 512x512 WebP.
  "iVBORw0KGgoAAAANSUhEUgAAABgAAAAMCAIAAAD3UuoiAAAAH0lEQVR4nGPcpyHHQA3ARBVTGEYNIgaMBjZhMPjCCACk8QEc9kPSAwAAAABJRU5ErkJggg==",
  "iVBORw0KGgoAAAANSUhEUgAAAAwAAAAYCAIAAABBUIs9AAAAH0lEQVR4nGMUidrHQAgwEVQxqmg0CMCAiYEIwDSqCABkkgFcDK04BAAAAABJRU5ErkJggg==",
].map((value) => Buffer.from(value, "base64"));
const sha256 = (bytes: Buffer) =>
  createHash("sha256").update(bytes).digest("hex");
type Headers = Record<string, string>;
type DomObservation = {
  route: string;
  profile: string | null;
  images: Array<{
    src: string;
    complete: boolean;
    width: number;
    height: number;
  }>;
};
type BrowserRead = {
  phase: string;
  method: string;
  path: string;
  queryKeys: string[];
  bearer: boolean;
  resourceType: string;
  status?: number;
  cacheControl?: string;
  contentType?: string;
  failure?: string;
};

function redact(text: string) {
  return text
    .replace(/Bearer\s+\S+/gi, "Bearer [redacted]")
    .replace(/eyJ[\w-]+\.[\w-]+\.[\w-]+/g, "[redacted-token]")
    .replace(
      /([?&](?:access_token|token|refresh_token)=)[^&\s]+/gi,
      "$1[redacted]",
    );
}

async function account(request: APIRequestContext, name: "alice" | "bob") {
  const nonce = randomUUID();
  const credentials = {
    email: `managed-avatar-${name}-${nonce}@example.com`,
    username: `avatar-${name}-${nonce.slice(0, 8)}`,
    password: `${nonce}!Aa9`,
  };
  expect(
    (
      await request.post("/api/auth/register", {
        data: { ...credentials, terms_version: SIGNUP_TERMS_VERSION },
        timeout: 15_000,
      })
    ).status(),
  ).toBe(201);
  const login = await request.post("/api/auth/login", {
    data: credentials,
    timeout: 15_000,
  });
  expect(login.status()).toBe(200);
  const { access_token } = await login.json();
  return { credentials, headers: { Authorization: `Bearer ${access_token}` } };
}

async function signIn(
  page: Page,
  user: Awaited<ReturnType<typeof account>>,
  destination: "/nav" | "/settings",
) {
  await page
    .getByRole("button", { name: "Sign in with email", exact: true })
    .click();
  await page
    .getByRole("textbox", { name: "Email address", exact: true })
    .fill(user.credentials.email);
  await page
    .getByLabel("Password", { exact: true })
    .fill(user.credentials.password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.waitForURL(destination);
}

const avatarButton = (page: Page) =>
  page.getByRole("button", { name: "Account avatar", exact: true });

async function settings(page: Page, user: Awaited<ReturnType<typeof account>>) {
  if (new URL(page.url()).pathname !== "/settings")
    await page.goto("/settings");
  await expect(
    page.getByRole("heading", { name: "Account Settings", exact: true }),
  ).toBeVisible();
  await expect(avatarButton(page).locator("..")).toContainText(
    user.credentials.username,
  );
  await expect(avatarButton(page)).toBeEnabled();
}

test("real avatar picker, normalized private bytes, replacement and saved-account retirement", async ({
  page,
  request,
}) => {
  let phase = "register";
  const completed: string[] = [];
  const browserReads: BrowserRead[] = [];
  const observedRequests = new Map<Request, BrowserRead>();
  const dom: Array<DomObservation & { phase: string }> = [];
  const consoleMessages: Array<{ phase: string; type: string; text: string }> =
    [];
  const pageErrors: string[] = [];
  const httpErrors: Array<{ phase: string; path: string; status: number }> = [];
  const serverBytes: Array<{
    phase: string;
    method: string;
    path: string;
    conditional: boolean;
    expected: number;
    status: number;
    cacheControl?: string;
    contentType?: string;
    etag?: string;
    contentLength?: string;
    bodyLength: number;
    sha256?: string;
    error?: string;
  }> = [];
  const uploads: Array<{
    phase: string;
    status: number;
    avatarUrl?: string;
    inputSha256: string;
    error?: string;
  }> = [];
  const retirements: Array<{ phase: string; src: string; readable: boolean }> =
    [];
  let failure: string | undefined;

  page.on("request", (req) => {
    const url = new URL(req.url());
    if (!url.pathname.startsWith(avatarPrefix)) return;
    const read: BrowserRead = {
      phase,
      method: req.method(),
      path: url.pathname,
      queryKeys: [...url.searchParams.keys()],
      bearer: /^Bearer \S+$/.test(req.headers().authorization ?? ""),
      resourceType: req.resourceType(),
    };
    observedRequests.set(req, read);
    browserReads.push(read);
  });
  page.on("response", (response) => {
    const read = observedRequests.get(response.request());
    if (read) {
      read.status = response.status();
      read.cacheControl = response.headers()["cache-control"];
      read.contentType = response.headers()["content-type"];
    }
    const pathname = new URL(response.url()).pathname;
    if (pathname.startsWith("/api/") && response.status() >= 400) {
      httpErrors.push({ phase, path: pathname, status: response.status() });
    }
  });
  page.on("requestfailed", (req) => {
    const read = observedRequests.get(req);
    if (read)
      read.failure = redact(req.failure()?.errorText ?? "request failed");
  });
  page.on("console", (message) => {
    if (["error", "warning"].includes(message.type())) {
      consoleMessages.push({
        phase,
        type: message.type(),
        text: redact(message.text()),
      });
    }
  });
  page.on("pageerror", (error) => pageErrors.push(redact(error.message)));

  // Passive DOM observation across SPA changes and full reloads. Do not replace
  // fetch, URL methods, image decoding, auth storage, or any product callback.
  await page.exposeFunction(
    "recordManagedAvatarDom",
    (value: DomObservation) => {
      dom.push({
        phase,
        ...value,
        images: value.images.map((image) => ({
          ...image,
          src: redact(image.src),
        })),
      });
    },
  );
  await page.addInitScript(() => {
    let previous = "";
    const observe = () => {
      const button = document.querySelector(
        'button[aria-label="Account avatar"]',
      );
      const value = {
        route: location.pathname,
        profile:
          button?.parentElement?.innerText ??
          document
            .querySelector('[data-noquitlingo-account-avatar="true"]')
            ?.closest("button")
            ?.getAttribute("aria-label") ??
          null,
        images: [...document.querySelectorAll("img")]
          .filter(
            (img) =>
              img.src.startsWith("blob:") ||
              img.src.includes("/api/auth/avatars/"),
          )
          .map((img) => ({
            src: img.currentSrc || img.src,
            complete: img.complete,
            width: img.naturalWidth,
            height: img.naturalHeight,
          })),
      };
      const next = JSON.stringify(value);
      if (next === previous) return;
      previous = next;
      void (
        window as unknown as {
          recordManagedAvatarDom: (snapshot: typeof value) => Promise<void>;
        }
      ).recordManagedAvatarDom(value);
    };
    new MutationObserver(observe).observe(document, {
      subtree: true,
      childList: true,
      attributes: true,
    });
    document.addEventListener("load", observe, true);
  });

  const check = async (
    label: string,
    method: "GET" | "HEAD",
    url: string,
    headers: Headers,
    expected: number,
    etag?: string,
  ) => {
    const response = await request.fetch(url, {
      method,
      headers: { ...headers, ...(etag ? { "If-None-Match": etag } : {}) },
      timeout: 15_000,
      maxRedirects: 0,
    });
    const body = await response.body();
    const metadata = response.headers();
    serverBytes.push({
      phase: label,
      method,
      path: url,
      conditional: Boolean(etag),
      expected,
      status: response.status(),
      cacheControl: metadata["cache-control"],
      contentType: metadata["content-type"],
      etag: metadata.etag,
      contentLength: metadata["content-length"],
      bodyLength: body.length,
      sha256:
        response.status() === 200 && method === "GET"
          ? sha256(body)
          : undefined,
      error:
        response.status() >= 400 ? redact(body.toString("utf8")) : undefined,
    });
    expect(response.status(), `${label}: ${method} ${url}`).toBe(expected);
    if (expected === 200 || expected === 304) {
      expect(metadata["cache-control"]).toBe("private, no-store");
      expect(metadata.etag).toBeTruthy();
      if (expected === 200) expect(metadata["content-type"]).toBe("image/webp");
    }
    if (method === "HEAD" || expected === 304) expect(body.length).toBe(0);
    return { body, metadata };
  };

  const qualify = async (url: string, headers: Headers) => {
    const { body, metadata } = await check(
      `${phase}: complete bytes`,
      "GET",
      url,
      headers,
      200,
    );
    expect(body.toString("ascii", 0, 4)).toBe("RIFF");
    expect(body.toString("ascii", 8, 12)).toBe("WEBP");
    expect(body.length).toBe(Number(metadata["content-length"]));
    expect(body.length).toBeLessThanOrEqual(2 * 1024 * 1024);
    const head = await check(`${phase}: metadata`, "HEAD", url, headers, 200);
    expect(head.metadata["content-length"]).toBe(metadata["content-length"]);
    expect(head.metadata.etag).toBe(metadata.etag);
    for (const method of ["GET", "HEAD"] as const) {
      await check(
        `${phase}: admitted validator`,
        method,
        url,
        headers,
        304,
        metadata.etag,
      );
    }
    const me = await request.get("/api/auth/me", { headers, timeout: 15_000 });
    expect(me.status()).toBe(200);
    expect((await me.json()).avatar_url).toBe(url);
    return { body, etag: metadata.etag };
  };

  const deny = async (
    label: string,
    url: string,
    headers: Headers,
    status: number,
    etag: string,
  ) => {
    for (const method of ["GET", "HEAD"] as const) {
      for (const validator of [undefined, etag]) {
        await check(label, method, url, headers, status, validator);
      }
    }
  };

  const presented = async (
    previous: string | null = null,
    image = avatarButton(page).locator("img"),
  ) => {
    await expect(image).toBeVisible();
    if (previous) await expect(image).not.toHaveAttribute("src", previous);
    await expect
      .poll(() =>
        image.evaluate((element) => {
          const img = element as HTMLImageElement;
          return {
            complete: img.complete,
            width: img.naturalWidth,
            height: img.naturalHeight,
          };
        }),
      )
      .toEqual({ complete: true, width: 512, height: 512 });
    const src = await image.evaluate(
      (element) => (element as HTMLImageElement).currentSrc,
    );
    expect(src).toMatch(/^blob:/);
    await expect(page.locator('img[src*="/api/auth/avatars/"]')).toHaveCount(0);
    return src;
  };

  const upload = async (input: Buffer) => {
    const before = browserReads.length;
    const previous = await avatarButton(page).evaluate(
      (element) => element.querySelector("img")?.currentSrc ?? null,
    );
    const [response] = await Promise.all([
      page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === uploadPath &&
          response.request().method() === "POST",
      ),
      (async () => {
        const picker = page.waitForEvent("filechooser");
        await avatarButton(page).click();
        // Same filename on every selection exercises the committed/remounted
        // picker, not setInputFiles on a stale element or an API-driven upload.
        await (
          await picker
        ).setFiles({
          name: "avatar.png",
          mimeType: "image/png",
          buffer: input,
        });
      })(),
    ]);
    const body = await response.json();
    uploads.push({
      phase,
      status: response.status(),
      avatarUrl: body.avatar_url,
      inputSha256: sha256(input),
      error:
        response.status() >= 400 ? redact(JSON.stringify(body)) : undefined,
    });
    expect(response.status()).toBe(200);
    expect(body.avatar_url).toMatch(/^\/api\/auth\/avatars\/[\da-f-]{36}$/);
    expect(body).not.toHaveProperty("avatar_object_id");
    const src = await presented(previous);
    await expect(avatarButton(page)).toBeEnabled();
    expect(
      browserReads
        .slice(before)
        .some((read) => read.path === body.avatar_url && read.status === 200),
    ).toBe(true);
    return { url: body.avatar_url as string, src };
  };

  const retired = async (sources: string[]) => {
    await expect
      .poll(() =>
        page
          .locator('img[src^="blob:"]')
          .evaluateAll(
            (images, old) =>
              images.some((img) => old.includes((img as HTMLImageElement).src)),
            sources,
          ),
      )
      .toBe(false);
    // This intentionally probes retired, local Blob URLs (not API/media mocks).
    // A failure to fetch is expected and is recorded separately from HTTP reads.
    const results = await page.evaluate(
      async (urls) =>
        Promise.all(
          urls.map(async (src) => {
            try {
              const response = await fetch(src);
              return { src, readable: response.ok };
            } catch {
              return { src, readable: false };
            }
          }),
        ),
      sources,
    );
    retirements.push(...results.map((result) => ({ phase, ...result })));
    expect(results.every((result) => !result.readable)).toBe(true);
  };

  try {
    const alice = await account(request, "alice");
    const bob = await account(request, "bob");
    await page.goto("/login");
    await signIn(page, alice, "/nav");
    await settings(page, alice);

    phase = "Alice initial picker";
    const first = await upload(pngs[0]);
    const firstBytes = await qualify(first.url, alice.headers);
    expect(firstBytes.body.equals(pngs[0])).toBe(false);
    await deny("anonymous first avatar", first.url, {}, 401, firstBytes.etag);
    await deny(
      "Bob cannot read Alice first avatar",
      first.url,
      bob.headers,
      404,
      firstBytes.etag,
    );
    completed.push(phase);

    phase = "Alice replacement picker";
    const replacement = await upload(pngs[1]);
    expect(replacement.url).not.toBe(first.url);
    expect(replacement.src).not.toBe(first.src);
    const replacementBytes = await qualify(replacement.url, alice.headers);
    expect(replacementBytes.body.equals(firstBytes.body)).toBe(false);
    await retired([first.src]);
    await deny(
      "Alice own retired key",
      first.url,
      alice.headers,
      404,
      firstBytes.etag,
    );
    completed.push(phase);

    phase = "Add-account login and saved presentation";
    const beforeLogin = browserReads.length;
    await page
      .getByRole("button", { name: "Add Account", exact: true })
      .click();
    await expect(page).toHaveURL(/\/login\?/);
    await page.getByRole("button", { name: /Accounts & servers/ }).click();
    const options = page.getByRole("dialog", {
      name: "Accounts & servers",
      exact: true,
    });
    await expect(
      options.getByText(alice.credentials.email, { exact: true }),
    ).toBeVisible();
    await expect(options.locator("img")).toHaveCount(0);
    await expect(page.locator('img[src^="blob:"]')).toHaveCount(0);
    expect(browserReads.slice(beforeLogin)).toEqual([]);
    await options
      .getByRole("button", { name: "Close dialog", exact: true })
      .click();
    completed.push(phase);

    phase = "Bob signed in without an avatar";
    const beforeBob = browserReads.length;
    await signIn(page, bob, "/settings");
    // Opening the account picker is still Alice’s session. Changing the
    // active account must revoke her in-memory avatar, not just hide it.
    await retired([replacement.src]);
    await settings(page, bob);
    await expect(avatarButton(page).locator("img")).toHaveCount(0);
    const switchToAlice = page.getByRole("button", {
      name: `Switch to ${alice.credentials.email}`,
      exact: true,
    });
    await expect(switchToAlice).toBeVisible();
    await expect(switchToAlice.locator("img")).toHaveCount(0);
    expect(browserReads.slice(beforeBob)).toEqual([]);
    completed.push(phase);

    phase = "Bob independent same-image picker";
    const independent = await upload(pngs[1]);
    expect(independent.url).not.toBe(replacement.url);
    const bobBytes = await qualify(independent.url, bob.headers);
    // Exact HTTP body equality is independent from browser naturalWidth/Blob
    // presentation. It does not claim a DOM pixel comparison or native behavior.
    expect(bobBytes.body.equals(replacementBytes.body)).toBe(true);
    await deny(
      "anonymous Alice replacement",
      replacement.url,
      {},
      401,
      replacementBytes.etag,
    );
    await deny(
      "Bob still cannot read Alice after identical upload",
      replacement.url,
      bob.headers,
      404,
      replacementBytes.etag,
    );
    await deny("anonymous Bob avatar", independent.url, {}, 401, bobBytes.etag);
    await deny(
      "Alice cannot read Bob avatar",
      independent.url,
      alice.headers,
      404,
      bobBytes.etag,
    );
    completed.push(phase);

    phase = "Actual saved-account switch Bob to Alice";
    const bobSources = await page
      .locator('img[src^="blob:"]')
      .evaluateAll((images) =>
        images.map((img) => (img as HTMLImageElement).src),
      );
    const beforeSwitchDom = dom.length;
    await switchToAlice.click();
    // Switching may land on Home. Observe the new owner's real presentation
    // there before navigating; forcing Settings first could conceal a leak.
    const aliceMenu = page.getByRole("button", {
      name: `Open account menu for ${alice.credentials.username}`,
      exact: true,
    });
    await expect(aliceMenu).toBeVisible();
    await retired([independent.src]);
    expect(bobSources).not.toContain(
      await presented(null, aliceMenu.locator("img")),
    );
    const aliceDom = dom
      .slice(beforeSwitchDom)
      .filter((entry) => entry.profile?.includes(alice.credentials.username));
    expect(aliceDom.length).toBeGreaterThan(0);
    expect(
      aliceDom
        .flatMap((entry) => entry.images)
        .some((image) => bobSources.includes(image.src)),
    ).toBe(false);
    await page
      .getByRole("navigation")
      .getByRole("button", { name: "Settings", exact: true })
      .click();
    await expect(avatarButton(page).locator("..")).toContainText(
      alice.credentials.username,
    );
    const restored = await presented();
    await expect(
      page.getByRole("button", {
        name: `Switch to ${bob.credentials.email}`,
        exact: true,
      }),
    ).toBeVisible();
    completed.push(phase);

    phase = "Actual sign-out and saved-login presentation";
    await page.getByRole("button", { name: "Log out", exact: true }).click();
    await page.waitForURL("**/login");
    await expect(
      page.getByRole("button", { name: "Sign in with email", exact: true }),
    ).toBeVisible();
    await retired([restored]);
    await expect(page.locator('img[src^="blob:"]')).toHaveCount(0);
    const afterLogout = browserReads.length;
    await page.getByRole("button", { name: /Accounts & servers/ }).click();
    await expect(
      options.getByText(bob.credentials.email, { exact: true }),
    ).toBeVisible();
    await expect(options.locator("img")).toHaveCount(0);
    expect(browserReads.slice(afterLogout)).toEqual([]);
    completed.push(phase);

    phase = "Use Bob saved session";
    await options
      .getByRole("button")
      .filter({ hasText: bob.credentials.email })
      .click();
    await page.waitForURL("/settings");
    await settings(page, bob);
    expect(await presented()).not.toBe(restored);
    completed.push(phase);

    expect(browserReads.length).toBeGreaterThan(0);
    for (const read of browserReads) {
      expect(
        read,
        "Every application avatar read uses authenticated fetch, never a raw img or query capability",
      ).toMatchObject({
        method: "GET",
        bearer: true,
        queryKeys: [],
        resourceType: "fetch",
      });
      if (read.status !== undefined) {
        expect(read.status).toBe(200);
        expect(read.cacheControl).toBe("private, no-store");
      }
    }
    expect(
      dom
        .flatMap((entry) => entry.images)
        .every((image) => image.src.startsWith("blob:")),
    ).toBe(true);
    expect(pageErrors).toEqual([]);
  } catch (error) {
    failure = redact(
      error instanceof Error ? (error.stack ?? error.message) : String(error),
    );
    throw error;
  } finally {
    const finalText = await page
      .locator("body")
      .innerText({ timeout: 2_000 })
      .catch(() => "Page unavailable");
    // Synthetic identities/statuses only, no credentials, auth headers, tokens,
    // browser storage, screenshots or traces. Preserve evidence on every failure.
    await writeFile(
      path.join(root!, "avatar-browser-evidence.json"),
      JSON.stringify(
        {
          phase,
          completed,
          failure,
          uploads,
          serverByteObservations: serverBytes,
          browserObservations: {
            reads: browserReads,
            dom,
            retirements,
            consoleMessages,
            pageErrors,
            httpErrors,
            finalText: redact(finalText),
          },
        },
        null,
        2,
      ),
    );
  }
});
