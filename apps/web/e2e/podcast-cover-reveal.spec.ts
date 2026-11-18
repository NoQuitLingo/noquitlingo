import { expect, test } from "@playwright/test";
import {
  fulfillCommonAuthenticatedRoute,
  fulfillNavBootstrapRoute,
  installAuthenticatedSession,
  installStrictApiMock,
} from "./helpers/apiMock";

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6pGQAAAAASUVORK5CYII=",
  "base64",
);

for (const scenario of [
  { reducedMotion: "no-preference", unavailable: false },
  { reducedMotion: "reduce", unavailable: false },
  { reducedMotion: "no-preference", unavailable: true },
] as const) {
  test(`Podcast covers reveal without staging text (${scenario.reducedMotion}, unavailable: ${scenario.unavailable})`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: scenario.reducedMotion });
    await installAuthenticatedSession(page);
    const runtimeErrors: string[] = [];
    page.on("pageerror", (error) => runtimeErrors.push(error.message));
    let release!: () => void;
    const coverWait = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route("https://covers.test/**", async (route) => {
      await coverWait;
      await route.fulfill({
        status: scenario.unavailable ? 403 : 200,
        body: scenario.unavailable ? "" : png,
        contentType: "image/png",
        headers: { "access-control-allow-origin": "*" },
      });
    });
    await installStrictApiMock(
      page,
      "podcast cover reveal",
      async (route, url) => {
        if (url.pathname === "/api/podcast/feeds") {
          await route.fulfill({
            json: [
              {
                id: 7,
                title: "Library Podcast",
                author: "Host",
                episode_count: 3,
                image_url: "https://covers.test/library.png",
                rss_url: "https://feeds.test/library.xml",
              },
            ],
          });
          return true;
        }
        if (url.pathname === "/api/podcast/recently-played") {
          await route.fulfill({
            json: [
              {
                episode: {
                  id: 42,
                  title: "Continue episode",
                  duration_seconds: 600,
                  position_seconds: 30,
                  image_url: "https://covers.test/continue.png",
                },
                feed: { id: 7, title: "Library Podcast" },
              },
            ],
          });
          return true;
        }
        if (await fulfillCommonAuthenticatedRoute(route, url)) return true;
        return fulfillNavBootstrapRoute(route, url);
      },
    );

    try {
      const subscriptionsLoaded = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === "/api/podcast/feeds" &&
          response.ok(),
      );
      await page.goto("/podcast");
      // Gate the cold application bootstrap, not the intentionally held artwork.
      await subscriptionsLoaded;
      const image = page.getByAltText("Library Podcast", { exact: true });
      const cover = image.locator("..");
      const placeholder = cover.locator("[data-cover-reveal-placeholder]");
      const title = page.getByRole("link").filter({ has: image });
      const options = page.getByRole("button", {
        name: "Podcast options for Library Podcast",
      });
      const resume = page.getByRole("button", { name: /Continue episode/ });
      await expect(title).toBeVisible();
      await expect(options).toBeEnabled();
      await expect(resume).toBeEnabled();
      await expect(placeholder).toHaveCSS("opacity", "1");
      const points = placeholder.locator(".cover-reveal-points");
      await expect(points.locator(".cover-reveal-point")).toHaveCount(4);
      await expect(points).toHaveCSS(
        "animation-name",
        scenario.reducedMotion === "reduce" ? "none" : "cover-points-orbit",
      );
      if (scenario.reducedMotion !== "reduce") {
        await expect(points).toHaveCSS("animation-play-state", "running");
      }
      await expect(resume.locator("[data-cover-reveal-placeholder]")).toHaveCSS(
        "opacity",
        "1",
      );
      await page.evaluate(async () => {
        await document.fonts.ready;
        await Promise.all(
          document
            .getAnimations()
            .filter(
              (animation) =>
                animation.effect?.getComputedTiming().iterations !== Infinity,
            )
            .map((animation) => animation.finished.catch(() => undefined)),
        );
      });
      if (scenario.reducedMotion === "no-preference" && !scenario.unavailable) {
        await test.info().attach("podcast-cover-loading", {
          body: await cover.screenshot(),
          contentType: "image/png",
        });
      }
      // Locator screenshots may scroll into view. Measure the reveal only
      // after that deliberate viewport change, not across the capture itself.
      const before = await title.boundingBox();

      await placeholder.evaluate((element) => {
        element.addEventListener("transitionrun", (event) => {
          if ((event as TransitionEvent).propertyName === "opacity") {
            element.setAttribute("data-test-transition-ran", "true");
          }
        });
      });
      release();
      await expect(image).toHaveAttribute(
        "data-client-media-state",
        scenario.unavailable ? "unavailable" : "ready",
      );
      await expect(placeholder).toHaveCSS("opacity", "0");
      await expect(points).toHaveCSS("animation-play-state", "paused");
      await expect(resume.locator("[data-cover-reveal-placeholder]")).toHaveCSS(
        "opacity",
        "0",
      );
      await expect(options).toBeEnabled();
      if (scenario.reducedMotion === "reduce") {
        await expect(placeholder).toHaveCSS("transition-duration", "0s");
        await expect(placeholder).not.toHaveAttribute(
          "data-test-transition-ran",
        );
      } else {
        await expect(placeholder).toHaveAttribute(
          "data-test-transition-ran",
          "true",
        );
      }
      expect((await title.boundingBox())?.y).toBe(before?.y);
      expect(runtimeErrors).toEqual([]);
    } finally {
      release();
    }
  });
}
