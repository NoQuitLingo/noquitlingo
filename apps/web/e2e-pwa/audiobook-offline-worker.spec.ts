import { expect, test } from "@playwright/test";

const scopeA = "a".repeat(24);
const scopeB = "b".repeat(24);
const pathFor = (scope: string) =>
  `/__lumora_offline_audio/${scope}/rss-book/track/${"c".repeat(64)}`;

async function bindOwner(
  page: import("@playwright/test").Page,
  type: "LUMORA_AUDIOBOOK_OWNER" | "LUMORA_AUDIOBOOK_OWNER_REVOKE",
  scopeHash: string,
) {
  await page.evaluate(
    async ({ type, scopeHash }) => {
      const registration = await navigator.serviceWorker.ready;
      const worker = navigator.serviceWorker.controller ?? registration.active;
      if (!worker) throw new Error("Service worker unavailable");
      await new Promise<void>((resolve) => {
        const channel = new MessageChannel();
        channel.port1.onmessage = () => resolve();
        worker.postMessage({ type, scopeHash }, [channel.port2]);
      });
    },
    { type, scopeHash },
  );
}

test("audiobook range cache is admitted for only the active retained owner", async ({
  page,
}) => {
  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/api/auth/registration-status") {
      await route.fulfill({ json: { registration_allowed: true } });
      return;
    }
    await route.fulfill({ status: 401, json: { error: "auth.required" } });
  });
  await page.goto("/login");
  await page.evaluate(async () => navigator.serviceWorker.ready);
  await expect
    .poll(() =>
      page.evaluate(() => Boolean(navigator.serviceWorker.controller)),
    )
    .toBe(true);

  await page.evaluate(
    async ({ scopeA, scopeB, pathA, pathB }) => {
      const first = await caches.open(`audiobook-audio-v1-${scopeA}`);
      await first.put(
        pathA,
        new Response(new Blob(["0123456789"], { type: "audio/mpeg" }), {
          headers: { "Content-Type": "audio/mpeg", "Content-Length": "10" },
        }),
      );
      const second = await caches.open(`audiobook-audio-v1-${scopeB}`);
      await second.put(
        pathB,
        new Response(new Blob(["abcdefghij"], { type: "audio/mpeg" }), {
          headers: { "Content-Type": "audio/mpeg", "Content-Length": "10" },
        }),
      );
    },
    { scopeA, scopeB, pathA: pathFor(scopeA), pathB: pathFor(scopeB) },
  );

  await bindOwner(page, "LUMORA_AUDIOBOOK_OWNER", scopeA);
  const ownerARange = await page.evaluate(async (url) => {
    const response = await fetch(url, { headers: { Range: "bytes=2-5" } });
    return {
      status: response.status,
      body: await response.text(),
      range: response.headers.get("content-range"),
    };
  }, pathFor(scopeA));
  expect(ownerARange).toEqual({
    status: 206,
    body: "2345",
    range: "bytes 2-5/10",
  });
  const ownerAHead = await page.evaluate(async (url) => {
    const response = await fetch(url, { method: "HEAD" });
    return {
      status: response.status,
      length: response.headers.get("content-length"),
      body: await response.text(),
    };
  }, pathFor(scopeA));
  expect(ownerAHead).toEqual({ status: 200, length: "10", body: "" });
  const ownerAUnsatisfied = await page.evaluate(async (url) => {
    const response = await fetch(url, { headers: { Range: "bytes=20-30" } });
    return {
      status: response.status,
      range: response.headers.get("content-range"),
    };
  }, pathFor(scopeA));
  expect(ownerAUnsatisfied).toEqual({ status: 416, range: "bytes */10" });
  expect(
    await page.evaluate(
      async (url) => (await fetch(url)).status,
      pathFor(scopeB),
    ),
  ).toBe(404);

  await bindOwner(page, "LUMORA_AUDIOBOOK_OWNER", scopeB);
  expect(
    await page.evaluate(
      async (url) => (await fetch(url)).status,
      pathFor(scopeA),
    ),
  ).toBe(404);
  expect(
    await page.evaluate(
      async (url) => (await fetch(url)).text(),
      pathFor(scopeB),
    ),
  ).toBe("abcdefghij");

  await page.reload();
  await page.evaluate(async () => navigator.serviceWorker.ready);
  expect(
    await page.evaluate(
      async (url) => (await fetch(url)).text(),
      pathFor(scopeB),
    ),
  ).toBe("abcdefghij");

  await bindOwner(page, "LUMORA_AUDIOBOOK_OWNER_REVOKE", scopeB);
  expect(
    await page.evaluate(
      async (url) => (await fetch(url)).status,
      pathFor(scopeB),
    ),
  ).toBe(404);
});
