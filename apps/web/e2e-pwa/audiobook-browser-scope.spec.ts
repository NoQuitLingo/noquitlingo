import { expect, test } from "@playwright/test";

test.use({ trace: "off", screenshot: "off" });

test("browser worker no longer serves audiobook files while general PWA and Podcast retention survive", async ({
  page,
  context,
}) => {
  const legacyPath = `/__noquitlingo_offline_audio/${"a".repeat(24)}/book/track/${"b".repeat(64)}`;
  await page.goto("/noquitlingo-icon-bubble.svg");
  await page.evaluate(async (path) => {
    const previous = await caches.open(`audiobook-audio-v1-${"a".repeat(24)}`);
    await previous.put(
      path,
      new Response("retired-audiobook-payload", {
        headers: { "Content-Type": "audio/mpeg" },
      }),
    );
    const podcast = await caches.open("podcast-audio-cache::explicit-fixture");
    await podcast.put("/podcast-fixture", new Response("keep-podcast"));
  }, legacyPath);
  let legacyNetworkReads = 0;
  await page.route(`**${legacyPath}`, async (route) => {
    legacyNetworkReads++;
    await route.fulfill({ status: 404, body: "not-managed-browser-audio" });
  });
  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    await route.fulfill(
      path === "/api/auth/registration-status"
        ? { json: { registration_allowed: true } }
        : { status: 401, json: { error: "auth.required" } },
    );
  });
  await page.goto("/login");
  await page.evaluate(async () => navigator.serviceWorker.ready);
  await expect
    .poll(() =>
      page.evaluate(() => Boolean(navigator.serviceWorker.controller)),
    )
    .toBe(true);
  const response = await page.evaluate(async (path) => {
    const result = await fetch(path, { headers: { Range: "bytes=0-5" } });
    return { status: result.status, body: await result.text() };
  }, legacyPath);
  expect(response).toEqual({ status: 404, body: "not-managed-browser-audio" });
  expect(legacyNetworkReads).toBe(1);
  expect(
    await page.evaluate(async () => {
      const cache = await caches.open("podcast-audio-cache::explicit-fixture");
      return (await cache.match("/podcast-fixture"))?.text();
    }),
  ).toBe("keep-podcast");
  await context.setOffline(true);
  await page.reload();
  await expect(page.locator("form").first()).toBeVisible();
  expect(
    await page.evaluate(() => Boolean(navigator.serviceWorker.controller)),
  ).toBe(true);
});
