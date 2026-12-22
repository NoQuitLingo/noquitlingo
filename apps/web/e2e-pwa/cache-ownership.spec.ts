import { test, expect } from "@playwright/test";

test("production worker retires implicit caches, keeps explicit downloads and never masks fresh account reads", async ({
  page,
}) => {
  // A static document lets us seed a previous installation before registration.
  await page.goto("/noquitlingo-icon-bubble.svg");
  await page.evaluate(async () => {
    for (const name of [
      "podcast-api-cache",
      "images-cache",
      "podcast-audio-cache",
    ]) {
      const store = await caches.open(name);
      await store.put(
        "/api/podcast/feed/42",
        Response.json({ owner: "old-account" }),
      );
      await store.put(
        "/api/podcast/episode/42/artwork",
        new Response("old-artwork"),
      );
    }
    const downloads = await caches.open(
      "podcast-audio-cache::fixture-explicit",
    );
    await downloads.put(
      "/fixture-audio",
      new Response(new Blob(["0123456789"], { type: "audio/mpeg" })),
    );
  });
  let currentAccount = "account-a";
  let feedReads = 0;
  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/api/podcast/feed/42") {
      feedReads++;
      await route.fulfill({
        json: { owner: currentAccount },
        headers: { "Cache-Control": "no-store" },
      });
    } else if (url.pathname === "/api/podcast/episode/42/artwork") {
      await route.fulfill({
        body: "new-artwork",
        contentType: "image/png",
        headers: { "Cache-Control": "no-store" },
      });
    } else if (url.pathname === "/api/auth/registration-status") {
      await route.fulfill({ json: { registration_allowed: true } });
    } else {
      await route.fulfill({ status: 401, json: { error: "auth.required" } });
    }
  });
  await page.goto("/login");
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  await expect
    .poll(() =>
      page.evaluate(() => Boolean(navigator.serviceWorker.controller)),
    )
    .toBe(true);
  const names = await page.evaluate(() => caches.keys());
  expect(names).not.toEqual(
    expect.arrayContaining([
      "podcast-api-cache",
      "images-cache",
      "podcast-audio-cache",
    ]),
  );
  for (const retired of [
    "podcast-api-cache",
    "images-cache",
    "podcast-audio-cache",
  ])
    expect(names).not.toContain(retired);
  expect(names).toContain("podcast-audio-cache::fixture-explicit");

  const readOwner = () =>
    page.evaluate(async () => (await fetch("/api/podcast/feed/42")).json());
  expect(await readOwner()).toEqual({ owner: "account-a" });
  currentAccount = "account-b";
  expect(await readOwner()).toEqual({ owner: "account-b" });
  expect(feedReads).toBe(2);
  expect(
    await page.evaluate(async () =>
      (await fetch("/api/podcast/episode/42/artwork")).text(),
    ),
  ).toBe("new-artwork");
  const range = await page.evaluate(async () => {
    const downloads = await caches.open(
      "podcast-audio-cache::fixture-explicit",
    );
    const saved = await downloads.match("/fixture-audio");
    if (!saved) throw new Error("Explicit download missing");
    // Same full-response -> Blob URL path used by offline.ts. The browser owns
    // Range handling here; an unscoped Workbox audio route is not required.
    const local = URL.createObjectURL(await saved.blob());
    try {
      const response = await fetch(local, { headers: { Range: "bytes=2-5" } });
      return {
        status: response.status,
        body: await response.text(),
        contentRange: response.headers.get("content-range"),
      };
    } finally {
      URL.revokeObjectURL(local);
    }
  });
  expect(range).toEqual({
    status: 206,
    body: "2345",
    contentRange: "bytes 2-5/10",
  });
});
