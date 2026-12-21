import { expect, test, type Page } from "@playwright/test";
import {
  fulfillCommonAuthenticatedRoute,
  fulfillJson,
  installAuthenticatedSession,
  installStrictApiMock,
} from "./helpers/apiMock";

// Chromium's default headless scrollbar hiding masks the Windows layout shift.
test.use({
  launchOptions: { ignoreDefaultArgs: ["--hide-scrollbars"] },
  viewport: { width: 1440, height: 900 },
});

const navigationFeeds = Array.from({ length: 30 }, (_, index) => ({
  id: index + 1,
  title: `Navigation Feed ${index + 1}`,
  author: "Navigation fixture",
  episode_count: 1,
  image_url: null,
}));

function navigationEpisode(feedId: number) {
  return {
    id: 900 + feedId,
    guid: `navigation-episode-${feedId}`,
    title:
      feedId === 1
        ? "Continue Navigation Episode"
        : `Navigation Episode ${feedId}`,
    audio_url: "https://example.test/episode.mp3",
    duration_seconds: 600,
    position_seconds: feedId === 1 ? 120 : 0,
    is_finished: false,
    image_url: null,
  };
}

async function installPodcastTabs(page: Page, trendingGate?: Promise<void>) {
  await installAuthenticatedSession(page);
  await installStrictApiMock(
    page,
    "podcast tab navigation",
    async (route, url) => {
      if (await fulfillCommonAuthenticatedRoute(route, url)) return true;
      // Idle account preparation can read a subscribed feed's first page
      // without navigating to the detail view. Keep other reads strict.
      if (
        route.request().method() === "GET" &&
        url.search === "?limit=50&offset=0"
      ) {
        const feed = navigationFeeds.find(
          ({ id }) => url.pathname === `/api/podcast/feed/${id}`,
        );
        if (feed) {
          await fulfillJson(route, {
            feed,
            episodes: [navigationEpisode(feed.id)],
            total_episodes: feed.episode_count,
            is_subscribed: true,
          });
          return true;
        }
      }
      switch (url.pathname) {
        case "/api/podcast/feeds":
          await fulfillJson(route, navigationFeeds);
          return true;
        case "/api/podcast/trending":
          // Keep the short pending state observable across multiple frames.
          await (trendingGate ??
            new Promise((resolve) => setTimeout(resolve, 100)));
          await fulfillJson(
            route,
            Array.from({ length: 20 }, (_, index) => ({
              title: `Discovered Feed ${index + 1}`,
              author: "Navigation fixture",
              rss_url: `https://example.test/feed-${index}.xml`,
              artwork_url: null,
              is_subscribed: false,
            })),
          );
          return true;
        case "/api/podcast/recently-played":
        case "/api/podcast/categories":
        case "/api/podcast/favorites":
        case "/api/podcast/playlists":
          await fulfillJson(route, []);
          return true;
        case "/api/podcast/favorites/ids":
          await fulfillJson(route, { episode_ids: [] });
          return true;
        default:
          return false;
      }
    },
  );
}

for (const hasContinueListening of [false, true]) {
  test(`keeps Library cards in place when Continue Listening resolves (${hasContinueListening ? "populated" : "empty"})`, async ({
    page,
  }) => {
    // Isolate layout movement from the intentional 6px entrance animation.
    await page.emulateMedia({ reducedMotion: "reduce" });
    await installPodcastTabs(page);
    let releaseRecent!: () => void;
    const recentGate = new Promise<void>((resolve) => {
      releaseRecent = resolve;
    });
    await page.route("**/api/podcast/recently-played*", async (route) => {
      await recentGate;
      await fulfillJson(
        route,
        hasContinueListening
          ? [
              {
                episode: navigationEpisode(1),
                feed: navigationFeeds[0],
              },
            ]
          : [],
      );
    });
    await page.goto("/podcast");
    const card = page
      .getByRole("link")
      .filter({ hasText: "Navigation Feed 1" })
      .first();
    await expect(
      page.getByRole("status", { name: "Loading podcast subscriptions" }),
    ).toBeVisible();
    // The collection enters once, with Continue's final presence already known.
    await expect(card).toHaveCount(0);
    releaseRecent();
    await expect(card).toBeVisible();
    if (hasContinueListening)
      await expect(page.getByText("Continue Navigation Episode")).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    const before = (await card.boundingBox())!.y;
    await page.getByRole("button", { name: "Search", exact: true }).click();
    await expect(
      page.getByText("Discovered Feed 1", { exact: true }),
    ).toBeVisible();
    await page.evaluate(() => {
      const frames: number[] = [];
      let recording = true;
      const sample = () => {
        const card = document.querySelector('a[href="/podcast/feed/1"]');
        if (card?.checkVisibility())
          frames.push(card.getBoundingClientRect().y);
        if (recording) requestAnimationFrame(sample);
      };
      Reflect.set(window, "stopLibraryFrames", () => {
        recording = false;
        return frames;
      });
      sample();
    });
    await page
      .getByTestId("podcast-layout-scroller")
      .getByRole("button", { name: "Listen", exact: true })
      .click();
    await expect(card).toBeVisible();
    await page.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        ),
    );
    const frames: number[] = await page.evaluate(() =>
      Reflect.get(window, "stopLibraryFrames")(),
    );
    expect(frames.length).toBeGreaterThan(0);
    expect(
      frames.every((top) => top === before),
      JSON.stringify(frames),
    ).toBe(true);
  });
}

interface TabFrame {
  positions: number[];
  loading: boolean;
  width: number;
}

async function recordTabFrames(page: Page) {
  await page.evaluate(() => {
    const frames: TabFrame[] = [];
    let recording = true;
    const sample = () => {
      const scroller = document.querySelector(
        '[data-testid="podcast-layout-scroller"]',
      );
      frames.push({
        positions: Array.from(scroller?.querySelectorAll("nav button") ?? [])
          .filter((button) => button.checkVisibility())
          .map((button) => button.getBoundingClientRect().x),
        loading: Array.from(document.querySelectorAll(".animate-spin")).some(
          (element) => element.checkVisibility(),
        ),
        width: scroller?.clientWidth ?? 0,
      });
      if (recording) requestAnimationFrame(sample);
    };
    Reflect.set(window, "stopTabFrames", () => {
      recording = false;
      return frames;
    });
    sample();
  });
}

async function stopTabFrames(page: Page): Promise<TabFrame[]> {
  // Include a painted destination frame as well as the intermediate states.
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(resolve)),
  );
  return page.evaluate(() => Reflect.get(window, "stopTabFrames")());
}

test("keeps podcast tabs visible while a new tab module loads", async ({
  page,
}) => {
  await installPodcastTabs(page);
  let releaseModule!: () => void;
  let moduleRequested!: () => void;
  const moduleGate = new Promise<void>((resolve) => {
    releaseModule = resolve;
  });
  const requested = new Promise<void>((resolve) => {
    moduleRequested = resolve;
  });
  await page.route(
    "**/src/views/podcast/PodcastSearchView.tsx*",
    async (route) => {
      moduleRequested();
      await moduleGate;
      await route.continue();
    },
  );

  await page.goto("/podcast");
  await expect(
    page.getByText("Navigation Feed 1", { exact: true }),
  ).toBeVisible();
  await recordTabFrames(page);
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await requested;
  const frames = await stopTabFrames(page);
  releaseModule();
  await expect(
    page.getByPlaceholder("Search podcasts or paste a feed link…"),
  ).toBeVisible();
  expect(frames.every((frame) => frame.positions.length === 5)).toBe(true);
});

for (const reducedMotion of ["no-preference", "reduce"] as const) {
  test(`reveals late podcast results with the Home entrance (${reducedMotion})`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion });
    let releaseTrending!: () => void;
    const trendingGate = new Promise<void>((resolve) => {
      releaseTrending = resolve;
    });
    await installPodcastTabs(page, trendingGate);
    await page.goto("/podcast/search");
    await expect(page.getByRole("status")).toContainText("Searching podcasts…");
    await page.evaluate(() => {
      const entranceTargets: string[] = [];
      document.addEventListener("animationstart", (event) => {
        if (event.animationName === "navigation-content-entrance") {
          entranceTargets.push((event.target as HTMLElement).textContent ?? "");
        }
      });
      Reflect.set(window, "podcastEntranceTargets", entranceTargets);
    });
    releaseTrending();
    const feed = page.getByText("Discovered Feed 1", { exact: true });
    await expect(feed).toBeVisible();
    const readTargets = (): Promise<string[]> =>
      page.evaluate(() => Reflect.get(window, "podcastEntranceTargets"));
    if (reducedMotion === "no-preference") {
      // A visible element can precede its animationstart event.
      await expect
        .poll(readTargets)
        .toContainEqual(expect.stringContaining("Discovered Feed 1"));
    } else {
      await expect(
        page
          .locator(".navigation-content-entrance")
          .filter({ has: feed })
          .last(),
      ).toHaveCSS("animation-name", "none");
    }
    const entranceTargets = await readTargets();
    if (reducedMotion === "reduce")
      expect(entranceTargets).not.toContainEqual(
        expect.stringContaining("Discovered Feed 1"),
      );
    expect(
      entranceTargets.some((text) => text.includes("ListenSearchDownloads")),
    ).toBe(false);
  });
}

test("keeps all five tabs aligned without a loading flash across repeated visits", async ({
  page,
}) => {
  await installPodcastTabs(page);
  await page.goto("/podcast");
  // Force a classic scrollbar even on hosts that default to overlay scrollbars.
  await page.addStyleTag({
    content:
      '[data-testid="podcast-layout-scroller"]::-webkit-scrollbar { width: 12px; }',
  });
  await expect(
    page.getByText("Navigation Feed 1", { exact: true }),
  ).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  // Ensure the fixture actually exercises a classic scrollbar, not an overlay.
  const scroller = page.getByTestId("podcast-layout-scroller");
  expect(
    await scroller.evaluate((element) => {
      if (!(element instanceof HTMLElement))
        throw new Error("Expected an HTML podcast scroller");
      return element.offsetWidth - element.clientWidth;
    }),
  ).toBeGreaterThan(0);
  expect(
    await scroller.evaluate(
      (element) => element.scrollHeight > element.clientHeight,
    ),
  ).toBe(true);

  const visits = [
    ["Search", "Discovered Feed 1"],
    ["Downloads", "No downloaded episodes"],
    ["Favorites", "No favorite episodes yet"],
    ["Playlists", "No playlists yet"],
    ["Listen", "Navigation Feed 1"],
    ["Search", "Discovered Feed 1"],
    ["Listen", "Navigation Feed 1"],
  ];
  for (const [tab, readyText] of visits) {
    await recordTabFrames(page);
    await scroller.getByRole("button", { name: tab, exact: true }).click();
    await expect(page.getByText(readyText, { exact: true })).toBeVisible();
    const frames = await stopTabFrames(page);
    const initial = frames[0];
    expect(initial.positions).toHaveLength(5);
    expect(
      frames.every(
        (frame) =>
          frame.width === initial.width &&
          JSON.stringify(frame.positions) === JSON.stringify(initial.positions),
      ),
      `${tab}: ${JSON.stringify(frames)}`,
    ).toBe(true);
    expect(
      frames.some((frame) => frame.loading),
      `${tab}: ${JSON.stringify(frames)}`,
    ).toBe(false);
  }
});
