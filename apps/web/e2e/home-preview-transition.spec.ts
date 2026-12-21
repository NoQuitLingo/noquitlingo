import { expect, test } from "@playwright/test";
import {
  fulfillCommonAuthenticatedRoute,
  fulfillNavBootstrapRoute,
  installAuthenticatedSession,
  installStrictApiMock,
} from "./helpers/apiMock";
import { readingUnits } from "./helpers/interactionLocalData";

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6pGQAAAAASUVORK5CYII=",
  "base64",
);
const summary = (id: string) => ({
  schema_version: "1.0",
  collections: {
    reading: {
      count: 1,
      previews: [
        {
          id: `epub:${id}`,
          source_type: "epub",
          item_id: id,
          title: `${id} book`,
          subtitle: "Local EPUB Library",
          thumbnail_url: `/api/content/asset?source_id=epub:${id}&path=cover.png`,
        },
      ],
    },
    podcast: { count: 0, previews: [] },
    audiobook: { count: 0, previews: [] },
    "visual-reading": { count: 0, previews: [] },
  },
});

test("failed cold Home artwork retires skeletons without blocking cards or other sections", async ({
  page,
}) => {
  await installAuthenticatedSession(page);
  let release!: () => void;
  const coverWait = new Promise<void>((resolve) => {
    release = resolve;
  });
  await installStrictApiMock(page, "Home cover failure", async (route, url) => {
    if (url.pathname === "/api/content/source-summary") {
      await route.fulfill({ json: summary("Old") });
      return true;
    }
    if (url.pathname === "/api/content/continue") {
      await route.fulfill({
        json: {
          items: [
            {
              id: "podcast:resume",
              source_type: "podcast",
              content_id: "resume",
              mode: "podcast_normal",
              title: "Continue podcast",
              path: "/podcast",
              cover_image_url:
                summary("Old").collections.reading.previews[0].thumbnail_url,
            },
          ],
        },
      });
      return true;
    }
    if (url.pathname === "/api/content/asset") {
      await coverWait;
      await route.fulfill({ status: 403, json: {} });
      return true;
    }
    if (await fulfillCommonAuthenticatedRoute(route, url)) return true;
    return fulfillNavBootstrapRoute(route, url);
  });
  const summaryLoaded = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/content/source-summary" &&
      response.ok(),
  );
  await page.goto("/nav");
  // Cold Vite/bootstrap work is not part of the cover visibility deadline.
  // Artwork remains explicitly held until both skeletons are observed.
  await summaryLoaded;
  const source = page.getByRole("button", { name: "Old book", exact: true });
  const resume = page.getByTestId("continue-items-rail").getByRole("button");
  try {
    await expect(source.locator("[data-cover-loading-skeleton]")).toBeVisible();
    await expect(resume.locator("[data-cover-loading-skeleton]")).toBeVisible();
  } finally {
    release();
  }
  await expect(
    source.locator("[data-cover-loading-skeleton]"),
  ).not.toBeVisible();
  await expect(
    resume.locator("[data-cover-loading-skeleton]"),
  ).not.toBeVisible();
  await expect(source).toBeEnabled();
  await expect(resume).toBeEnabled();
});

for (const reducedMotion of ["no-preference", "reduce"] as const) {
  test(`Home fades a refreshed cover only after loading (${reducedMotion})`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion });
    await installAuthenticatedSession(page);
    const runtimeErrors: string[] = [];
    page.on("pageerror", (error) => runtimeErrors.push(error.message));
    let refreshing = false;
    let releaseInitialCover!: () => void;
    const initialCoverWait = new Promise<void>((resolve) => {
      releaseInitialCover = resolve;
    });
    let releaseSummary!: () => void;
    let releaseCover!: () => void;
    const summaryWait = new Promise<void>((resolve) => {
      releaseSummary = resolve;
    });
    const coverWait = new Promise<void>((resolve) => {
      releaseCover = resolve;
    });
    await installStrictApiMock(
      page,
      "home cover transition",
      async (route, url) => {
        if (url.pathname === "/api/content/source-summary") {
          if (refreshing) await summaryWait;
          await route.fulfill({ json: summary(refreshing ? "New" : "Old") });
          return true;
        }
        if (url.pathname === "/api/content/asset") {
          if (url.searchParams.get("source_id") === "epub:New") await coverWait;
          else await initialCoverWait;
          await route.fulfill({ body: png, contentType: "image/png" });
          return true;
        }
        if (url.pathname === "/api/content/units/epub") {
          expect(url.searchParams.get("item_id")).toBe("New");
          await route.fulfill({
            json: readingUnits("New", [
              {
                id: "epub:New:0",
                source_id: "epub:New:0",
                title: "New chapter",
                sentence_count: 2,
                status: "not_started",
              },
            ]),
          });
          return true;
        }
        if (url.pathname === "/api/content/local-source-library") {
          await route.fulfill({
            json: { schema_version: "1.0", sources: [] },
          });
          return true;
        }
        if (url.pathname === "/api/content/index/status") {
          await route.fulfill({
            json: {
              schema_version: "1.0",
              scope: "reading",
              status: "idle",
              rerun_requested: false,
              generation: 1,
              stats: {},
            },
          });
          return true;
        }
        if (await fulfillCommonAuthenticatedRoute(route, url)) return true;
        return fulfillNavBootstrapRoute(route, url);
      },
    );
    const summaryLoaded = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/api/content/source-summary" &&
        response.ok(),
    );
    await page.goto("/nav");
    await summaryLoaded;
    const old = page.getByRole("button", { name: "Old book", exact: true });
    await expect(old).toBeEnabled();
    const initialSkeleton = old.locator("[data-cover-loading-skeleton]");
    try {
      await expect(initialSkeleton).toBeVisible();
    } finally {
      releaseInitialCover();
    }
    await expect
      .poll(() =>
        old
          .locator("img")
          .evaluate(
            (img: HTMLImageElement) => img.complete && img.naturalWidth > 0,
          ),
      )
      .toBe(true);
    await expect(initialSkeleton).not.toBeVisible();
    refreshing = true;
    try {
      // Home's explicit navigation action refreshes the mounted preview rail.
      await page.getByRole("button", { name: "Go home", exact: true }).click();
      await expect(old).toBeEnabled();
      releaseSummary();
      const incoming = page.locator('button[aria-label="New book"]');
      await expect(incoming).toBeAttached();
      await expect(incoming).toHaveCSS("opacity", "0");
      await expect(old).toBeEnabled();
      await expect(
        page.getByRole("button", { name: "New book", exact: true }),
      ).toHaveCount(0);
      const image = await incoming.locator("img").elementHandle();
      await old.scrollIntoViewIfNeeded();

      if (reducedMotion === "no-preference") {
        // Freeze actual CSS animations, not JS timers, for deterministic mid-fade checks.
        await page.evaluate(() => {
          const observer = new MutationObserver(() => {
            const entering = document.querySelector(".home-preview-enter");
            if (!entering) return;
            for (const animation of entering.parentElement!.getAnimations({
              subtree: true,
            })) {
              animation.pause();
              animation.currentTime = 120;
            }
            observer.disconnect();
          });
          observer.observe(document.body, {
            subtree: true,
            attributes: true,
            attributeFilter: ["class"],
          });
        });
      }
      releaseCover();
      if (reducedMotion === "no-preference") {
        await expect(incoming).toHaveClass(/home-preview-enter/);
        await expect(old).toBeDisabled();
        const layers = await incoming.evaluate((element) =>
          Array.from(element.parentElement!.children).map((layer) => ({
            opacity: Number(getComputedStyle(layer).opacity),
            duration: getComputedStyle(layer).animationDuration,
            top: layer.getBoundingClientRect().top,
            height: layer.getBoundingClientRect().height,
            titleTop: layer.querySelector("p")!.getBoundingClientRect().top,
          })),
        );
        expect(layers).toHaveLength(2);
        expect(layers[0].top).toBe(layers[1].top);
        expect(layers[0].height).toBe(layers[1].height);
        expect(layers[0].titleTop).toBe(layers[1].titleTop);
        for (const layer of layers) {
          expect(layer.opacity).toBeGreaterThan(0);
          expect(layer.opacity).toBeLessThan(1);
          expect(layer.duration).toBe("0.24s");
        }
        await incoming.evaluate((element) =>
          element
            .parentElement!.getAnimations({ subtree: true })
            .forEach((animation) => animation.finish()),
        );
      }
      await expect(
        page.getByRole("button", { name: "New book", exact: true }),
      ).toBeEnabled();
      await expect(old).toHaveCount(0);
      expect(await image!.evaluate((img) => img.isConnected)).toBe(true);
      await expect(incoming).toHaveCSS("opacity", "1");
      await incoming.click();
      await expect(page).toHaveURL(/\/reading\?book_id=New$/);
      await expect(
        page.getByRole("button", { name: /^Unit 01 New chapter/ }),
      ).toBeVisible();
      expect(runtimeErrors).toEqual([]);
    } finally {
      releaseSummary();
      releaseCover();
    }
  });
}
