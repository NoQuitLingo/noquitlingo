import { expect, test } from "@playwright/test";
import {
  fulfillCommonAuthenticatedRoute,
  fulfillDictionaryRoute,
  fulfillNavBootstrapRoute,
  installAuthenticatedSession,
  installStrictApiMock,
} from "./helpers/apiMock";

test("Beta settings control cached Home, library and direct comic routes", async ({
  page,
}, testInfo) => {
  // Eight full document loads exercise persisted settings and direct URLs.
  // Budget for the whole journey without changing individual assertion limits.
  test.setTimeout(60_000);
  await installAuthenticatedSession(page);
  let comicReads = 0;
  await installStrictApiMock(page, "feature release", async (route, url) => {
    if (url.pathname === "/api/content/source-summary") {
      await route.fulfill({
        json: {
          schema_version: "1.0",
          collections: {
            reading: {
              count: 1,
              previews: [
                {
                  id: "pdf:reference:0",
                  source_type: "pdf",
                  item_id: "reference",
                  title: "PDF reference",
                },
              ],
            },
            audiobook: { count: 0, previews: [] },
            podcast: { count: 0, previews: [] },
            "visual-reading": {
              count: 1,
              previews: [
                {
                  id: "comic:panels",
                  source_type: "comic",
                  item_id: "panels",
                  title: "Beta comic",
                },
              ],
            },
          },
        },
      });
      return true;
    }
    if (url.pathname === "/api/content/continue") {
      await route.fulfill({
        json: {
          items: [
            {
              id: "comic:panels",
              source_type: "comic",
              content_id: "panels",
              mode: "visual_reading",
              title: "Comic in progress",
              path: "/comic/panels",
              source_collection_id: "visual-reading",
            },
            {
              id: "pdf:reference",
              source_type: "pdf",
              content_id: "reference",
              mode: "visual_reading",
              title: "PDF in progress",
              path: "/pdf/reference",
              source_collection_id: "reading",
            },
          ],
        },
      });
      return true;
    }
    if (url.pathname === "/api/content/local-source-library") {
      await route.fulfill({ json: { schema_version: "1.0", sources: [] } });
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
    if (url.pathname === "/api/content/catalog/comic") {
      comicReads++;
      await route.fulfill({ json: { source_type: "comic", items: [] } });
      return true;
    }
    if (url.pathname === "/api/settings/wordbooks") {
      await route.fulfill({ json: { items: [] } });
      return true;
    }
    if (url.pathname === "/api/dictionary/local-imports/capabilities") {
      await route.fulfill({
        json: {
          available: false,
          reason: "disabled",
          source_roots: [],
          max_concurrent_jobs: 0,
        },
      });
      return true;
    }
    if (await fulfillCommonAuthenticatedRoute(route, url)) return true;
    if (await fulfillDictionaryRoute(route, url)) return true;
    return fulfillNavBootstrapRoute(route, url);
  });
  await page.goto("/nav");
  await expect(
    page.getByRole("button", { name: "PDF reference", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("Comic in progress", { exact: true }),
  ).toHaveCount(0);
  await expect(page.getByText("Beta comic", { exact: true })).toHaveCount(0);
  await page.goto("/comic/panels");
  await expect(page).toHaveURL(/\/library$/);
  await expect(
    page
      .getByTestId("library-category-nav")
      .getByRole("link", { name: /Comics/ }),
  ).toHaveCount(0);
  expect(comicReads).toBe(0);

  await page.goto("/settings");
  const beta = page.getByRole("button", {
    name: "Beta features",
    exact: true,
    expanded: false,
  });
  const toggle = page.getByRole("button", { name: "Comics", exact: true });
  await beta.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await toggle.click();
  await page.reload();
  await beta.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await toggle.scrollIntoViewIfNeeded();
  await page.screenshot({
    path: testInfo.outputPath("beta-settings.png"),
    fullPage: true,
  });
  await page.goto("/nav");
  await expect(
    page.getByRole("button", { name: "Beta comic", exact: true }),
  ).toBeVisible();
  await expect(
    page
      .getByRole("button", { name: /Comic in progress Continue/ })
      .filter({ visible: true }),
  ).toBeVisible();
  await page.goto("/comic");
  await expect(
    page
      .getByTestId("library-category-nav")
      .getByRole("link", { name: "Comics (Beta)" }),
  ).toBeVisible();
  await expect.poll(() => comicReads).toBeGreaterThan(0);
  await page.goto("/settings");
  await beta.click();
  await toggle.click();
  await page.goto("/nav");
  await expect(
    page.getByRole("button", { name: "PDF reference", exact: true }),
  ).toBeVisible();
  await expect(page.getByText("Beta comic", { exact: true })).toHaveCount(0);
  await expect(
    page.getByText("Comic in progress", { exact: true }),
  ).toHaveCount(0);
  await page.screenshot({
    path: testInfo.outputPath("beta-disabled-home.png"),
    fullPage: true,
  });
});
