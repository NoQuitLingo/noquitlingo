import { expect, test, type Page, type Route } from "@playwright/test";
import { fulfillReadingResponse } from "./helpers/apiMock";
import {
  fulfillIdleInteractionRoute,
  assertInteractionRequestMethod,
  interactionIdleGetPaths,
  readingUnits,
  contentProgressProtocol,
  learningProtocol,
  studyData,
} from "./helpers/interactionLocalData";

const smokeUser = {
  id: "smoke-user",
  email: "smoke@example.com",
  username: "smoke",
  avatar_url: null,
  role: "user",
  is_active: true,
  created_at: "2026-05-09T00:00:00.000Z",
};

const smokeApiMethods = {
  GET: [
    ...interactionIdleGetPaths,
    "/api/auth/registration-status",
    "/api/auth/me",
    "/api/settings/preferences",
    "/api/settings/wordbooks/active-entries",
    "/api/content/uploads/sessions",
    "/api/content/continue",
    "/api/content/source-summary",
    "/api/content/catalog/epub",
    "/api/content/catalog/comic",
    "/api/content/catalog/plain_text",
    "/api/content/units/epub",
    "/api/content/bundle",
    "/api/content/reading/core",
    "/api/content/reading/state",
    "/api/content/progress",
    "/api/content/progress/resolve",
    "/api/practice/today",
    "/api/learning/highlight-state",
    "/api/learning/local/prepare/study/epub%3Atime-machine%3A0",
    "/api/vocabulary/logs",
    "/api/vocabulary/unfamiliar-items",
  ],
  POST: [
    "/api/logs",
    "/api/sentence-study/detect-collocations-batch",
    "/api/sentence-study/prefetch-collocations",
    "/api/content/activity",
    "/api/content/progress/replay",
    "/api/learning/local/evidence",
    "/api/analytics/events/batch",
  ],
};

async function fulfillJson(route: Route, json: unknown) {
  await route.fulfill({ json });
}

async function fulfillSyncedPreferences(route: Route) {
  await fulfillJson(route, {
    schema_version: 1,
    revision: 0,
    preferences: {},
    field_updated_at: {},
    updated_at: null,
  });
}

async function mockLoginApis(page: Page) {
  await page.route("**/api/**", async (route) => {
    assertInteractionRequestMethod(route, smokeApiMethods);
    const url = new URL(route.request().url());
    if (!url.pathname.startsWith("/api/")) {
      await route.continue();
      return;
    }

    if (url.pathname === "/api/auth/registration-status") {
      await fulfillJson(route, { registration_allowed: true });
      return;
    }
    if (url.pathname === "/api/logs") {
      await route.fulfill({ status: 204 });
      return;
    }
    if (url.pathname === "/api/settings/wordbooks/active-entries") {
      await fulfillJson(route, { words: [] });
      return;
    }

    throw new Error(`Unhandled login smoke API route: ${url.pathname}`);
  });
}

async function mockAuthenticatedNavApis(page: Page) {
  await page.addInitScript(() => {
    window.localStorage.setItem("access_token", "smoke-token");
    window.localStorage.setItem(
      "token_expiry",
      String(Date.now() + 60 * 60 * 1000),
    );
  });

  await page.route("**/api/**", async (route) => {
    assertInteractionRequestMethod(route, smokeApiMethods);
    const url = new URL(route.request().url());
    if (!url.pathname.startsWith("/api/")) {
      await route.continue();
      return;
    }

    if (await fulfillIdleInteractionRoute(route, url)) return;
    switch (url.pathname) {
      case "/api/auth/me":
        await fulfillJson(route, smokeUser);
        return;
      case "/api/settings/preferences":
        await fulfillSyncedPreferences(route);
        return;
      case "/api/content/uploads/sessions":
        await fulfillJson(route, { items: [] });
        return;
      case "/api/content/continue":
      case "/api/content/catalog/epub":
      case "/api/content/catalog/comic":
      case "/api/content/catalog/plain_text":
        await fulfillJson(route, { items: [] });
        return;
      case "/api/content/source-summary":
        await fulfillJson(route, {
          schema_version: "1",
          collections: {
            reading: { count: 0, previews: [] },
            podcast: { count: 0, previews: [] },
            audiobook: { count: 0, previews: [] },
            "visual-reading": { count: 0, previews: [] },
          },
        });
        return;
      case "/api/practice/today":
        await fulfillJson(route, {
          day: { session_count: 0 },
          active_session: null,
        });
        return;
      case "/api/podcast/feeds":
        await fulfillJson(route, []);
        return;
      case "/api/logs":
        await route.fulfill({ status: 204 });
        return;
      case "/api/settings/wordbooks/active-entries":
        await fulfillJson(route, { words: [] });
        return;
      default:
        throw new Error(`Unhandled nav smoke API route: ${url.pathname}`);
    }
  });
}

async function mockAuthenticatedReadingApis(page: Page) {
  const sourceId = "epub:time-machine:0";
  const firstSentence =
    "The Time Traveller was expounding a recondite matter to us.";
  const secondSentence = "His grey eyes shone and twinkled.";
  const progress = contentProgressProtocol(sourceId, 2);
  const learning = learningProtocol([
    {
      domain: "study",
      target: sourceId,
      data: studyData(sourceId, 2),
      commands: ["reading.lookup"],
    },
  ]);

  await page.addInitScript(() => {
    window.localStorage.setItem("access_token", "smoke-token");
    window.localStorage.setItem(
      "token_expiry",
      String(Date.now() + 60 * 60 * 1000),
    );
  });

  await page.route("**/api/**", async (route) => {
    assertInteractionRequestMethod(route, smokeApiMethods);
    const request = route.request();
    const url = new URL(request.url());
    if (await progress.handler(route, url)) return;
    if (await learning.handler(route, url)) return;
    if (await fulfillIdleInteractionRoute(route, url)) return;
    if (!url.pathname.startsWith("/api/")) {
      await route.continue();
      return;
    }

    switch (url.pathname) {
      case "/api/auth/me":
        await fulfillJson(route, smokeUser);
        return;
      case "/api/settings/preferences":
        await fulfillSyncedPreferences(route);
        return;
      case "/api/content/uploads/sessions":
        await fulfillJson(route, { items: [] });
        return;
      case "/api/learning/highlight-state":
        await fulfillJson(route, {
          schema_version: 2,
          revision: "v2:smoke-empty-highlight-state",
          generated_at: "2026-05-09T00:00:00.000Z",
          wordbook: { words: [], phrases: [] },
          unfamiliar: { words: [], phrases: [] },
          mastered: { words: [], phrases: [] },
        });
        return;
      case "/api/content/catalog/epub":
        await fulfillJson(route, {
          items: [
            {
              id: "time-machine",
              filename: "time-machine.epub",
              title: "The Time Machine",
              size_bytes: 123456,
            },
          ],
        });
        return;
      case "/api/content/catalog/plain_text":
        await fulfillJson(route, { items: [] });
        return;
      case "/api/content/units/epub":
        if (url.searchParams.get("item_id") !== "time-machine") {
          throw new Error(
            `Unhandled reading units item_id: ${url.searchParams.get("item_id")}`,
          );
        }
        await fulfillJson(
          route,
          readingUnits("time-machine", [
            {
              id: sourceId,
              source_id: sourceId,
              title: "Chapter 1: Introduction",
              sentence_count: 2,
              status: "not_started",
            },
          ]),
        );
        return;
      case "/api/content/bundle":
      case "/api/content/reading/core":
      case "/api/content/reading/state":
        if (url.searchParams.get("source_id") !== sourceId) {
          throw new Error(
            `Unhandled reading bundle source_id: ${url.searchParams.get("source_id")}`,
          );
        }
        await fulfillReadingResponse(route, url, {
          id: sourceId,
          source_type: "epub",
          title: "The Time Machine",
          sentence_count: 2,
          full_text: `${firstSentence} ${secondSentence}`,
          metadata: {
            filename: "time-machine.epub",
            document_revision: "a".repeat(64),
            source_item_id: "time-machine",
            content_profile: "prose",
            progress_unit: "sentence",
            capabilities: { supports_sentence_study: true },
            toc: [],
          },
          blocks: [
            {
              type: "paragraph",
              text: `${firstSentence} ${secondSentence}`,
              sentences: [firstSentence, secondSentence],
            },
          ],
          highlights: [],
          study_highlights: [],
          unclear_sentences: [],
        });
        return;
      case "/api/vocabulary/logs":
        await fulfillJson(route, []);
        return;
      case "/api/vocabulary/unfamiliar-items":
        await fulfillJson(route, {
          items: [],
          total: 0,
          limit: 500,
          offset: 0,
        });
        return;
      case "/api/sentence-study/detect-collocations-batch": {
        let body: { sentences?: string[] } = {};
        try {
          body = request.postDataJSON() as { sentences?: string[] };
        } catch {
          body = {};
        }
        await fulfillJson(route, {
          results: Object.fromEntries(
            (body.sentences || []).map((s) => [s, []]),
          ),
        });
        return;
      }
      case "/api/sentence-study/prefetch-collocations":
      case "/api/content/activity":
        await fulfillJson(route, {});
        return;
      case "/api/content/progress":
        await fulfillJson(route, {
          source_type: "epub",
          source_id: sourceId,
          anchor: { kind: "sentence", index: 0 },
        });
        return;
      case "/api/analytics/events/batch":
        await fulfillJson(route, {
          accepted: 1,
          deduped: 0,
          rejected: 0,
          errors: [],
        });
        return;
      case "/api/logs":
        await route.fulfill({ status: 204 });
        return;
      case "/api/settings/wordbooks/active-entries":
        await fulfillJson(route, { words: [] });
        return;
      default:
        throw new Error(`Unhandled reading smoke API route: ${url.pathname}`);
    }
  });
}

test("login page loads", async ({ page }) => {
  await mockLoginApis(page);

  await page.goto("/login");

  await expect(page.getByRole("button", { name: /sign in/i })).toBeVisible();
});

test("authenticated nav shell loads", async ({ page }) => {
  await mockAuthenticatedNavApis(page);

  await page.goto("/nav");

  await expect(
    page.getByRole("heading", { name: "Home", exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Add a book" })).toBeVisible();
});

test("authenticated reading entry loads a mocked chapter", async ({ page }) => {
  await mockAuthenticatedReadingApis(page);

  await page.goto("/reading?source_id=epub%3Atime-machine%3A0");

  await expect(
    page.getByRole("heading", { name: "The Time Machine" }),
  ).toBeVisible();
  await expect(
    page.getByText(/The Time Traveller was expounding/i),
  ).toBeVisible();
});
