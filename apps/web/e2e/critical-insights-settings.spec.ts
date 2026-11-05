import { expect, test, type Page } from "@playwright/test";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import {
  fulfillCommonAuthenticatedRoute,
  fulfillJson,
  fulfillNavBootstrapRoute,
  installAuthenticatedSession,
  installStrictApiMock,
} from "./helpers/apiMock";
import { fulfillIdleInteractionRoute } from "./helpers/interactionLocalData";

async function mockWeakPointsApis(page: Page) {
  const requests: Array<Record<string, string>> = [];
  const makeItem = (overrides: Record<string, unknown>) => ({
    text: "context clue",
    item_type: "word",
    encounter_count: 4,
    last_seen_at: "2026-06-28T00:00:00.000Z",
    source_types: ["reading"],
    in_review_queue: true,
    next_due_at: "2026-06-30T00:00:00.000Z",
    review_count: 2,
    sample_contexts: [
      {
        source_type: "reading",
        source_id: "epub:weak-book:0",
        context_sentence:
          "The reader used the surrounding paragraph as a context clue before answering.",
        seen_at: "2026-06-28T00:00:00.000Z",
      },
    ],
    ...overrides,
  });

  await installAuthenticatedSession(page);
  await installStrictApiMock(
    page,
    "critical weak points",
    async (route, url) => {
      if (url.pathname === "/api/vocabulary/unfamiliar-items") {
        const requestParams = Object.fromEntries(url.searchParams.entries());
        requests.push(requestParams);
        const itemType = url.searchParams.get("item_type") || "all";
        const query = url.searchParams.get("q") || "";
        const offset = Number(url.searchParams.get("offset") || "0");
        const limit = Number(url.searchParams.get("limit") || "40");

        if (query === "phrase" || itemType === "phrase") {
          await fulfillJson(route, {
            items: [
              makeItem({
                text: "collocation phrase",
                item_type: "phrase",
                encounter_count: 7,
                source_types: ["podcast"],
                sample_contexts: [
                  {
                    source_type: "podcast",
                    source_id: "podcast:weak-feed:episode",
                    context_sentence:
                      "This collocation phrase appeared while the learner reviewed a podcast transcript.",
                    seen_at: "2026-06-29T00:00:00.000Z",
                  },
                ],
              }),
            ],
            total: 1,
            limit,
            offset,
          });
          return true;
        }

        await fulfillJson(route, {
          items:
            offset > 0
              ? [
                  makeItem({
                    text: "syntax pattern",
                    encounter_count: 2,
                    source_types: ["sentence_study"],
                    in_review_queue: false,
                  }),
                ]
              : [makeItem({})],
          total: 2,
          limit,
          offset,
        });
        return true;
      }

      if (await fulfillCommonAuthenticatedRoute(route, url)) return true;
      return false;
    },
  );

  return { requests };
}

async function mockPerformanceApis(page: Page) {
  const requests: Array<Record<string, string>> = [];
  const snapshotId = "00000000-0000-4000-8000-000000000001";
  await page.clock.install({ time: new Date("2026-06-29T12:00:00Z") });

  await installAuthenticatedSession(page);
  await installStrictApiMock(
    page,
    "critical performance",
    async (route, url) => {
      if (await fulfillCommonAuthenticatedRoute(route, url)) return true;

      if (
        url.pathname === "/api/performance/snapshots" &&
        route.request().method() === "POST"
      ) {
        const { timezone, candidate_event_ids } = route
          .request()
          .postDataJSON();
        // This journey has no pending local learning events. Small candidate
        // sets are reconciled inline, not by unrelated server receipt pages.
        expect(candidate_event_ids).toEqual([]);
        requests.push({ endpoint: "snapshot", timezone });
        await fulfillJson(route, {
          snapshot_id: snapshotId,
          as_of: "2026-06-29T12:00:00Z",
          timezone,
          units: "seconds-review-milliseconds",
          week_start: "monday",
          content_date_semantics: "recorded-local-date",
          event_date_semantics: "requested-timezone",
          coverage_start: "2025-06-29",
          coverage_end: "2026-06-29",
          daily: [
            {
              date: "2026-06-28",
              reading: 1200,
              visual_reading: 300,
              sentence_study: 900,
              voice: 300,
              sentence_review_ms: 300000,
              article_review_ms: 0,
              podcast: 600,
              podcast_normal: 420,
              podcast_intensive: 180,
            },
          ],
          feed_rows: 1,
          receipt_rows: 0,
          candidate_event_count: 0,
          included_event_ids: [],
          windows: [30, 84, 365].map((days) => ({
            days,
            start_inclusive: "2025-06-29",
            end_inclusive: "2026-06-29",
            feed_start_inclusive: "2025-06-29",
            boundary_through: "2025-06-29",
            boundary_days: [],
            sentence_review_ms: 300000,
            article_review_ms: 0,
            totals: {
              study_time: { total_minutes: 125, total_seconds: 7500 },
              reading_stats: { total_words: 2468, articles_count: 9 },
            },
          })),
        });
        return true;
      }
      if (
        url.pathname === `/api/performance/snapshots/${snapshotId}/feeds` &&
        route.request().method() === "GET"
      ) {
        expect(url.searchParams.get("offset")).toBe("0");
        expect(url.searchParams.get("limit")).toBe("200");
        requests.push({ endpoint: "feeds", snapshot_id: snapshotId });
        await fulfillJson(route, {
          snapshot_id: snapshotId,
          rows: [
            {
              date: "2026-06-28",
              feed_id: 7,
              title: "Performance Feed",
              image_url: null,
              normal_seconds: 420,
              intensive_seconds: 180,
            },
          ],
          next_offset: null,
        });
        return true;
      }
      if (url.pathname === "/api/sentence-study/profile") {
        requests.push({ endpoint: "sentence-profile" });
        await fulfillJson(route, {
          recommendation: "Keep reviewing context-rich sentences.",
          clear_rate: 0.72,
          unclear_count: 3,
          vocab_gap_count: 2,
          grammar_gap_count: 1,
          meaning_gap_count: 0,
          collocation_gap_count: 1,
          total_sentences_studied: 25,
          clear_count: 18,
        });
        return true;
      }

      return fulfillIdleInteractionRoute(route, url);
    },
  );

  return { requests };
}

async function mockSettingsApis(page: Page) {
  const wordbookLifetimeId = "61010000-0000-4000-8000-000000000001";
  await installAuthenticatedSession(page);
  await installStrictApiMock(page, "critical settings", async (route, url) => {
    switch (url.pathname) {
      case "/api/settings/wordbooks":
        await fulfillJson(route, {
          items: [
            {
              id: 6101,
              lifetime_id: wordbookLifetimeId,
              name: "Core Review Words",
              is_active: true,
              word_count: 3,
              phrase_count: 0,
              entry_count: 3,
              created_at: "2026-06-28T00:00:00.000Z",
              updated_at: "2026-06-28T00:00:00.000Z",
            },
          ],
        });
        return true;
      case "/api/settings/wordbooks/6101/entries":
        expect(route.request().method()).toBe("GET");
        expect(url.searchParams.get("book_lifetime_id")).toBe(
          wordbookLifetimeId,
        );
        expect(url.searchParams.get("offset")).toBe("0");
        expect(url.searchParams.get("limit")).toBe("200");
        await fulfillJson(route, {
          book_id: 6101,
          book_lifetime_id: wordbookLifetimeId,
          revision: "critical-wordbook:1",
          words: ["context", "phrase", "review"],
          phrases: [],
          total: 3,
          next_offset: null,
        });
        return true;
      case "/api/learning/highlight-state":
        expect(route.request().method()).toBe("GET");
        await fulfillJson(route, {
          schema_version: 2,
          revision: `v2:sha256:${"c".repeat(64)}`,
          generated_at: "2026-06-28T00:00:00.000Z",
          wordbook: { words: ["context", "phrase", "review"], phrases: [] },
          unfamiliar: { words: [], phrases: [] },
          mastered: { words: [], phrases: [] },
        });
        return true;
      case "/api/dictionary/sources":
        await fulfillJson(route, {
          items: [
            {
              source_id: "free_ecdict",
              format: "sqlite",
              artifact_version: 1,
              display_name: "Free ECDICT",
              kind: "free",
              status: "ready",
              capabilities: ["entry"],
              entry_count: 1200,
              license: { redistributable: true },
            },
            {
              source_id: "learner_terms",
              format: "sqlite",
              artifact_version: 1,
              display_name: "Learner Terms",
              kind: "custom",
              status: "ready",
              capabilities: ["entry"],
              entry_count: 42,
              license: { redistributable: true },
            },
          ],
          runtime: {
            state: "ready",
            source_count: 2,
            queryable_source_count: 2,
            issues: [],
          },
        });
        return true;
      case "/api/dictionary/local-imports/capabilities":
        await fulfillJson(route, {
          available: false,
          reason: "disabled",
          message: "Dictionary import disabled in E2E.",
          source_roots: [],
          work_dir: null,
          work_dir_writable: false,
          max_concurrent_jobs: 0,
        });
        return true;
      default:
        if (await fulfillCommonAuthenticatedRoute(route, url)) return true;
        return fulfillIdleInteractionRoute(route, url);
    }
  });
}

test("weak points supports expansion, pagination, search, and server filters", async ({
  page,
}) => {
  const { requests } = await mockWeakPointsApis(page);

  await page.goto("/weak-points");

  await expect(
    page.getByRole("heading", { name: "Weak Points" }),
  ).toBeVisible();
  await expect(page.getByText("context clue")).toBeVisible();
  await expect(
    page.getByText("1 loaded / 2 total unfamiliar items"),
  ).toBeVisible();

  await page.getByRole("button", { name: "Expand All" }).click();
  await expect(
    page.getByText(/surrounding paragraph as a context clue/),
  ).toBeVisible();

  await page.getByRole("button", { name: "Load More" }).click();

  await expect(page.getByText("syntax pattern")).toBeVisible();
  await expect
    .poll(() => requests.some((request) => request.offset === "1"))
    .toBe(true);

  await page.getByPlaceholder("Search weak points").fill("phrase");
  await expect(page.getByText("collocation phrase")).toBeVisible();

  await page.getByRole("button", { name: /Type: All Types/ }).click();
  await page.getByRole("button", { name: "Phrases" }).click();
  await expect
    .poll(() =>
      requests.some(
        (request) => request.item_type === "phrase" && request.q === "phrase",
      ),
    )
    .toBe(true);

  await page.getByRole("button", { name: /Sort: Most Recent/ }).click();
  await page.getByRole("button", { name: "Most Seen" }).click();
  await expect
    .poll(() =>
      requests.some(
        (request) =>
          request.item_type === "phrase" &&
          request.sort === "count" &&
          request.q === "phrase",
      ),
    )
    .toBe(true);
});

test("performance dashboard renders KPI data and refreshes when granularity changes", async ({
  page,
}) => {
  const { requests } = await mockPerformanceApis(page);

  await page.goto("/performance");

  await expect(page.getByText("Total Time")).toBeVisible();
  await expect(page.getByText("2h 5m")).toBeVisible();
  await expect(page.getByText("Words Read")).toBeVisible();
  await expect(page.getByText("2.5k")).toBeVisible();
  await expect(page.getByText("Articles")).toBeVisible();
  await expect(page.getByText("9")).toBeVisible();
  await expect(page.getByText("Clear Rate")).toBeVisible();
  await expect(page.getByText("72%")).toBeVisible();
  await expect(page.getByText("Performance Feed")).toBeVisible();

  await expect
    .poll(() => requests.map((request) => request.endpoint))
    .toEqual(expect.arrayContaining(["snapshot", "feeds", "sentence-profile"]));

  await page.getByRole("button", { name: "Week" }).click();

  // Retired /performance and /study-time reads are replaced by one committed
  // immutable snapshot. Changing the window reprojects it, never mixes pages.
  await expect(page.getByRole("button", { name: "Week" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(page.getByRole("button", { name: "Day" })).toHaveAttribute(
    "aria-pressed",
    "false",
  );
  await expect(page.getByText("2h 5m")).toBeVisible();
  await expect(page.getByText("Performance Feed")).toBeVisible();
  expect(
    requests
      .filter((request) => request.endpoint === "feeds")
      .every(
        (request) =>
          request.snapshot_id === "00000000-0000-4000-8000-000000000001",
      ),
  ).toBe(true);
});

for (const viewport of [
  { width: 1200, height: 900 },
  { width: 390, height: 844 },
]) {
  test(`optional analytics settings stay off without configuration at ${viewport.width}px`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    await page.emulateMedia({ reducedMotion: "reduce", colorScheme: "light" });
    await mockSettingsApis(page);
    const pageErrors: string[] = [];
    const captures: string[] = [];
    page.on("pageerror", () => pageErrors.push("pageerror"));
    page.on("request", (request) => {
      if (new URL(request.url()).pathname === "/batch/")
        captures.push("capture");
    });
    await page.goto("/settings");
    if (viewport.width < 768)
      await page.getByRole("button", { name: /^Preferences/ }).click();
    const heading = page.getByRole("heading", {
      name: "Usage analytics",
      exact: true,
    });
    const panel = page.locator("section").filter({ has: heading });
    const toggle = panel.getByRole("button", {
      name: "Share usage analytics",
      exact: true,
    });
    await panel.evaluate((element) =>
      element.scrollIntoView({ block: "center" }),
    );
    await expect(heading).toBeVisible();
    await expect(toggle).toBeDisabled();
    await expect(toggle).toHaveAttribute("aria-pressed", "false");
    await expect(
      panel.getByText(/not configured for this server/),
    ).toBeVisible();
    expect(
      await panel.evaluate(
        (element) => element.scrollWidth <= element.clientWidth,
      ),
    ).toBe(true);
    const bounds = await panel.boundingBox();
    expect(bounds!.x).toBeGreaterThanOrEqual(0);
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(viewport.width);
    const retention = panel.getByText(
      /Turning this off deletes unsent analytics/,
    );
    expect(
      await retention.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        const visible = document.elementFromPoint(
          rect.x + rect.width / 2,
          rect.bottom - 2,
        );
        return visible !== null && element.contains(visible);
      }),
    ).toBe(true);
    expect(pageErrors).toEqual([]);
    expect(captures).toEqual([]);
    // Opt-in review artifacts live outside the repository; normal CI stays light.
    const output = process.env.LUMORA_ANALYTICS_CAPTURE_DIR;
    if (output) {
      await mkdir(output, { recursive: true });
      await panel.screenshot({
        path: path.join(output, `settings-${viewport.width}.png`),
      });
    }
  });
}

for (const theme of ["light", "dark"] as const) {
  test(`navigation keeps the same hover and pressed background in ${theme} mode`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme: theme });
    await mockSettingsApis(page);
    await page.route("**/api/**", async (route) => {
      if (await fulfillNavBootstrapRoute(route, new URL(route.request().url())))
        return;
      await route.fallback();
    });
    await page.goto("/settings");
    const hoverColor =
      theme === "light" ? "rgb(245, 245, 245)" : "rgb(38, 38, 38)";
    for (const [label, path] of [
      ["Home", "/nav"],
      ["Settings", "/settings"],
    ]) {
      const button = page
        .locator("[data-lumoralingo-top-nav-tabs]")
        .getByRole("button", { name: label, exact: true });
      await button.hover();
      await expect(button).toHaveCSS("background-color", hoverColor);
      await expect(button).toHaveCSS("transition-property", "color");
      // Hold before navigation; releasing must not change the hover fill.
      await page.mouse.down();
      await expect(button).toHaveCSS("background-color", hoverColor);
      await page.mouse.up();
      await expect(page).toHaveURL(path);
      await expect(button).toHaveAttribute("aria-current", "page");
      await expect(button).toHaveCSS("background-color", hoverColor);
      await page.mouse.move(0, 0);
      await expect(button).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    }
  });

  test(`settings buttons visibly respond to hover in ${theme} mode`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme: theme });
    await mockSettingsApis(page);
    await page.goto("/settings");
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    const trigger = page.getByRole("button", {
      name: "Follow system",
      exact: true,
    });
    await expect(trigger).toBeVisible();
    const background = () =>
      trigger.evaluate((element) => getComputedStyle(element).backgroundColor);
    await page.mouse.move(0, 0);
    const normal = await background();
    await trigger.hover();
    await expect
      .poll(background, {
        message: "Settings dropdown must change background on hover",
      })
      .not.toBe(normal);
    await trigger.click();
    await expect(
      page.getByRole("button", { name: "ไทย", exact: true }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    const navButton = page.getByRole("button", { name: "Review", exact: true });
    await page.mouse.move(0, 0);
    const navBackground = await navButton.evaluate(
      (element) => getComputedStyle(element).backgroundColor,
    );
    await navButton.hover();
    await expect
      .poll(() =>
        navButton.evaluate(
          (element) => getComputedStyle(element).backgroundColor,
        ),
      )
      .not.toBe(navBackground);
    await navButton.focus();
    await expect(navButton).toBeFocused();
  });
}

test("settings toggle responds to keyboard input and moves toward the inline end in LTR and RTL", async ({
  page,
}) => {
  await mockSettingsApis(page);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/settings");
  // Disable transitions before resetting either state, not mid-transition.
  await page.addStyleTag({
    content: "*, *::before, *::after { transition-duration: 0s !important; }",
  });
  const toggle = page
    .getByRole("heading", { name: "Auto-Pronunciation" })
    .locator("..")
    .getByRole("button");
  await expect(toggle).toBeVisible();
  for (const direction of ["ltr", "rtl"] as const) {
    await page.evaluate((value) => {
      document.documentElement.dir = value;
    }, direction);
    if ((await toggle.getAttribute("aria-pressed")) === "true")
      await toggle.click();
    await expect(toggle).toHaveAttribute("aria-pressed", "false");
    // Measure within the track so page layout shifts are not thumb movement.
    const thumbX = () =>
      toggle.evaluate((element) => {
        const thumb = element.querySelector("span")!;
        return (
          thumb.getBoundingClientRect().x - element.getBoundingClientRect().x
        );
      });
    const off = await thumbX();
    await toggle.focus();
    await page.keyboard.press("Space");
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
    if (direction === "ltr")
      await expect.poll(async () => (await thumbX()) - off).toBeGreaterThan(10);
    else
      await expect.poll(async () => (await thumbX()) - off).toBeLessThan(-10);
  }
});

test("settings bounds language choices and persists other preferences", async ({
  page,
}) => {
  await page.setViewportSize({ width: 900, height: 600 });
  await mockSettingsApis(page);

  await page.goto("/settings");

  await expect(page.getByRole("heading", { name: "App & UI" })).toBeVisible();

  const appLanguageTrigger = page.getByRole("button", {
    name: "Follow system",
  });
  await expect(appLanguageTrigger).toHaveAttribute("aria-haspopup", "listbox");
  await appLanguageTrigger.click();

  const languageMenu = page.locator("body > div.fixed").filter({
    has: page.getByRole("button", { name: "ไทย" }),
  });
  await expect(languageMenu).toBeVisible();
  const languageMenuBox = await languageMenu.boundingBox();
  const viewport = page.viewportSize();
  expect(languageMenuBox).not.toBeNull();
  expect(viewport).not.toBeNull();
  if (!languageMenuBox || !viewport) {
    throw new Error("Language menu geometry was unavailable");
  }
  expect(languageMenuBox.x).toBeGreaterThanOrEqual(0);
  expect(languageMenuBox.y).toBeGreaterThanOrEqual(0);
  expect(languageMenuBox.x + languageMenuBox.width).toBeLessThanOrEqual(
    viewport.width,
  );
  expect(languageMenuBox.y + languageMenuBox.height).toBeLessThanOrEqual(
    viewport.height,
  );
  await page.keyboard.press("Escape");

  await expect(page.getByText("Core Review Words").first()).toBeVisible();
  await expect(page.getByText("3 entries")).toBeVisible();

  await page
    .getByPlaceholder("http://127.0.0.1:8000/api/transcribe")
    .fill("http://127.0.0.1:9002/api/transcribe");

  await expect
    .poll(async () =>
      page.evaluate(() => {
        const raw = window.localStorage.getItem("user_settings");
        return raw ? JSON.parse(raw) : null;
      }),
    )
    .toMatchObject({
      transcriptionRemoteUrl: "http://127.0.0.1:9002/api/transcribe",
      activeWordbookWords: ["context", "phrase", "review"],
    });

  const learnerTerms = page.getByRole("checkbox", {
    name: "Learner Terms dictionary source",
  });
  await expect(learnerTerms).toHaveAttribute("aria-checked", "true");
  await learnerTerms.click();
  await expect(learnerTerms).toHaveAttribute("aria-checked", "false");

  await expect
    .poll(async () =>
      page.evaluate(() => {
        const raw = window.localStorage.getItem("user_settings");
        const settings = raw ? JSON.parse(raw) : {};
        return settings.enabledDictionarySourceIds;
      }),
    )
    .toEqual(["free_ecdict"]);
});
