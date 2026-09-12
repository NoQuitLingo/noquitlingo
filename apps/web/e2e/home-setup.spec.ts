import { expect, test } from "@playwright/test";
import {
  fulfillCommonAuthenticatedRoute,
  fulfillNavBootstrapRoute,
  installAuthenticatedSession,
  installStrictApiMock,
} from "./helpers/apiMock";

test("new-user Home keeps setup optional and refreshes real inventory", async ({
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
    if (await fulfillCommonAuthenticatedRoute(route, url)) return true;
    return fulfillNavBootstrapRoute(route, url);
  });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/nav");
  await expect(
    page.getByRole("heading", { name: "Setup guide" }),
  ).toBeVisible();
  await expect(page.getByRole("progressbar")).toHaveAttribute(
    "aria-valuenow",
    "0",
  );
  await expect(
    page.getByRole("button", { name: /Open Reading Sources/ }),
  ).toHaveCount(0);
  await page.screenshot({
    path: testInfo.outputPath("empty-home.png"),
    fullPage: true,
  });
  await page.getByRole("button", { name: "Collapse setup guide" }).click();
  await expect(page.getByRole("button", { name: "Add a book" })).toHaveCount(0);
  await page.getByRole("button", { name: "Expand setup guide" }).click();
  await page.getByRole("button", { name: "I’ll do this later" }).click();
  await page.reload();
  await expect(
    page.getByRole("button", { name: "Show setup guide" }),
  ).toBeVisible();
  await expect(page.getByRole("progressbar")).toHaveCount(0);
  await page.getByRole("button", { name: "Show setup guide" }).click();
  await page.getByRole("button", { name: "Add a book" }).click();
  await expect(page.getByText("library/books", { exact: true })).toBeVisible();
  await expect(page.getByRole("progressbar")).toHaveAttribute(
    "aria-valuenow",
    "0",
  );
  await page.screenshot({
    path: testInfo.outputPath("book-instructions.png"),
    fullPage: true,
  });
  hasBook = true;
  await page.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect(page.getByRole("progressbar")).toHaveAttribute(
    "aria-valuenow",
    "1",
  );
  await expect(
    page.getByRole("button", { name: "Book One", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Open your library" }),
  ).toBeVisible();
  await page.screenshot({
    path: testInfo.outputPath("content-ready.png"),
    fullPage: true,
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(
    page.getByRole("button", { name: "Open your library" }),
  ).toBeVisible();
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
