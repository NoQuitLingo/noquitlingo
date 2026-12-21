import { expect, test } from "@playwright/test";
import {
  fulfillCommonAuthenticatedRoute,
  fulfillNavBootstrapRoute,
  installAuthenticatedSession,
  installStrictApiMock,
} from "./helpers/apiMock";
import { readingUnits } from "./helpers/interactionLocalData";

test("Standalone Study keeps the catalog usable when the last EPUB unit is stale", async ({
  page,
}) => {
  await installAuthenticatedSession(page);
  const unitsRequests: string[] = [];
  await installStrictApiMock(page, "Study stale resume", async (route, url) => {
    if (url.pathname === "/api/content/catalog/epub") {
      await route.fulfill({
        json: {
          items: [
            { id: "first-book", title: "First book", size_bytes: 1024 },
            { id: "saved-book", title: "Saved book", size_bytes: 1024 },
          ],
        },
      });
      return true;
    }
    if (url.pathname === "/api/sentence-study/last-session") {
      await route.fulfill({ json: { source_id: "epub:saved-book@u2:0" } });
      return true;
    }
    if (url.pathname === "/api/content/units/epub") {
      const item = url.searchParams.get("item_id") ?? "";
      unitsRequests.push(item);
      if (item === "saved-book") {
        await route.fulfill({
          json: readingUnits(item, [
            {
              source_id: "epub:saved-book@u3:0",
              title: "Available chapter",
              sentence_count: 3,
            },
          ]),
        });
      } else if (item === "first-book") {
        await route.fulfill({ json: readingUnits(item, []) });
      } else {
        await route.fulfill({
          status: 404,
          json: { detail: "Book not found" },
        });
      }
      return true;
    }
    if (await fulfillCommonAuthenticatedRoute(route, url)) return true;
    return fulfillNavBootstrapRoute(route, url);
  });

  await page.goto("/sentence-study", { waitUntil: "domcontentloaded" });
  await expect(
    page.getByRole("button", { name: "Saved book", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Available chapter", exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
  expect(unitsRequests).toEqual(["saved-book"]);
});

test("Study catalog failure remains unavailable until a successful retry", async ({
  page,
}) => {
  await installAuthenticatedSession(page);
  let phase: "failed" | "held" | "ready" | "empty" | "denied" = "failed";
  let catalogRequests = 0;
  let releaseRetry!: () => void;
  const retryBarrier = new Promise<void>((resolve) => {
    releaseRetry = resolve;
  });
  await installStrictApiMock(
    page,
    "Study entry recovery",
    async (route, url) => {
      if (url.pathname === "/api/content/catalog/epub") {
        catalogRequests++;
        if (phase === "held") await retryBarrier;
        await route.fulfill({
          status: phase === "failed" ? 503 : phase === "denied" ? 403 : 200,
          json:
            phase === "failed"
              ? { detail: "private catalog diagnostic" }
              : {
                  items:
                    phase === "empty"
                      ? []
                      : [
                          {
                            id: "study-recovery",
                            title: "Recovery book",
                            size_bytes: 1024,
                          },
                        ],
                },
        });
        return true;
      }
      if (url.pathname === "/api/sentence-study/last-session") {
        await route.fulfill({ json: null });
        return true;
      }
      if (url.pathname === "/api/content/units/epub") {
        expect(url.searchParams.get("item_id")).toBe("study-recovery");
        await route.fulfill({
          json: readingUnits("study-recovery", [
            {
              source_id: "epub:study-recovery@u3:0",
              title: "Chapter 1",
              sentence_count: 3,
            },
          ]),
        });
        return true;
      }
      if (await fulfillCommonAuthenticatedRoute(route, url)) return true;
      return fulfillNavBootstrapRoute(route, url);
    },
  );

  await page.goto("/sentence-study?book_id=study-recovery");
  await expect(page.getByRole("alert")).toHaveCount(1);
  await expect(page.getByText("No books found in the library.")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Refresh Library" }),
  ).toHaveCount(0);
  await expect(page.getByText("private catalog diagnostic")).toHaveCount(0);
  await expect(
    page.getByRole("alert").getByRole("button", { name: "Back", exact: true }),
  ).toBeVisible();

  const retry = page.getByRole("alert").getByRole("button", {
    name: "Try loading book again",
    exact: true,
  });
  const beforeRetry = catalogRequests;
  phase = "held";
  try {
    await retry.click();
    await expect.poll(() => catalogRequests).toBeGreaterThan(beforeRetry);
    await expect(page.getByText("No books found in the library.")).toHaveCount(
      0,
    );
  } finally {
    phase = "ready";
    releaseRetry();
  }
  await expect(
    page.getByRole("button", { name: "Recovery book", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Chapter 1", exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);

  phase = "empty";
  await page.goto("/sentence-study");
  await expect(page.getByText("No books found in the library.")).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);

  phase = "denied";
  await page.reload();
  await expect(page.getByRole("alert")).toHaveCount(1);
  await expect(page.getByText("No books found in the library.")).toHaveCount(0);
  phase = "empty";
  await retry.click();
  await expect(page.getByText("No books found in the library.")).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
});
