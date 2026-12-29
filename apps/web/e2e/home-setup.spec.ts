import { expect, test } from "@playwright/test";
import {
  fulfillCommonAuthenticatedRoute,
  fulfillNavBootstrapRoute,
  installAuthenticatedSession,
  installStrictApiMock,
} from "./helpers/apiMock";

test("empty Home shares the welcome tour, remembers completion and shows new inventory", async ({
  page,
}, testInfo) => {
  let hasBook = false;
  await installAuthenticatedSession(page);
  await installStrictApiMock(page, "home setup", async (route, url) => {
    if (url.pathname === "/api/content/source-summary") {
      await route.fulfill({
        json: {
          schema_version: "1.0",
          collections: {
            reading: {
              count: hasBook ? 1 : 0,
              previews: hasBook
                ? [
                    {
                      id: "epub:901:book-one",
                      source_type: "epub",
                      item_id: "book-one",
                      title: "Book One",
                    },
                  ]
                : [],
            },
            podcast: { count: 0, previews: [] },
            audiobook: { count: 0, previews: [] },
            "visual-reading": { count: 0, previews: [] },
          },
        },
      });
      return true;
    }
    if (
      url.pathname === "/api/podcast/categories" ||
      url.pathname === "/api/podcast/trending"
    ) {
      await route.fulfill({ json: [] });
      return true;
    }
    if (await fulfillCommonAuthenticatedRoute(route, url)) return true;
    return fulfillNavBootstrapRoute(route, url);
  });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/nav");
  const welcome = page.getByRole("heading", {
    name: "Learn English with books and podcasts",
  });
  const orbit = page.getByRole("button", { name: "Setup guide", exact: true });
  await expect(welcome).toBeVisible();
  await page.getByRole("button", { name: "Dictionary", exact: true }).click();
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(
    page.getByRole("button", { name: "Choose a file" }),
  ).toBeEnabled();
  await page.getByRole("button", { name: "Skip to podcasts" }).click();
  await page.getByRole("button", { name: "Not now", exact: true }).click();
  await page.getByRole("button", { name: "Finish", exact: true }).click();
  await expect(orbit).toBeVisible();
  await page.reload();
  await expect(orbit).toBeVisible();
  await page.screenshot({
    path: testInfo.outputPath("empty-home.png"),
    fullPage: true,
  });

  hasBook = true;
  await page.getByRole("button", { name: "Home", exact: true }).click();
  const book = page.getByRole("button", { name: "Book One", exact: true });
  await expect(book).toBeVisible();
  await expect(orbit).toHaveCount(0);
  await expect(welcome).toHaveCount(0);
  await page.screenshot({
    path: testInfo.outputPath("content-ready.png"),
    fullPage: true,
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(book).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({
    path: testInfo.outputPath("narrow-home.png"),
    fullPage: true,
  });
});
