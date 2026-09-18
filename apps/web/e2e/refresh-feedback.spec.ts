import { expect, test } from "@playwright/test";
import {
  fulfillCommonAuthenticatedRoute,
  fulfillNavBootstrapRoute,
  installAuthenticatedSession,
  installStrictApiMock,
} from "./helpers/apiMock";

test("a narrow library stays stable through an outage and only a manual refresh shows a dismissible notice", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.clock.install();
  await installAuthenticatedSession(page);
  let failing = false;
  let failedReads = 0;
  let indexRequests = 0;
  await installStrictApiMock(
    page,
    "quiet refresh feedback",
    async (route, url) => {
      if (url.pathname === "/api/content/local-source-library") {
        if (failing) {
          failedReads++;
          await route.fulfill({
            status: 503,
            json: { detail: "private refresh diagnostic" },
          });
        } else {
          const limit = Number(url.searchParams.get("items_limit") ?? 0);
          await route.fulfill({
            json: {
              schema_version: "1.0",
              sources: [
                {
                  source_db_id: 1,
                  source_id: "builtin:reading:local",
                  source_type: "reading",
                  title: "Reading library",
                  item_count: 2,
                  has_more_items: false,
                  library_collections: [],
                  classification_status: {
                    status: "completed",
                    pending_item_count: 0,
                  },
                  items: limit
                    ? [0, 1].map((index) => ({
                        item_db_id: index + 1,
                        item_id: `book-${index}`,
                        title: `Saved book ${index + 1}`,
                        item_type: "epub",
                        index_status: "indexed",
                        mode_capabilities: { reading: "native" },
                      }))
                    : [],
                },
              ],
            },
          });
        }
        return true;
      }
      if (url.pathname === "/api/content/index/refresh") {
        indexRequests++;
        await route.fulfill({
          status: failing ? 503 : 200,
          json: failing
            ? { detail: "private refresh diagnostic" }
            : { status: "queued" },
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

  await page.goto("/sources");
  const book = page.getByRole("button", {
    name: "Open Saved book 1 details",
    exact: true,
  });
  await expect(book).toBeVisible();
  const healthyBounds = await book.boundingBox();
  await page.clock.fastForward(61_000);
  failing = true;
  await page.reload();
  await expect.poll(() => failedReads).toBe(3);
  await expect(book).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(page.getByText(/couldn't refresh your shelf/)).toHaveCount(0);
  await expect(page.getByText(/private refresh diagnostic/)).toHaveCount(0);
  expect((await book.boundingBox())?.y).toBe(healthyBounds?.y);

  const refresh = page.getByRole("button", {
    name: "Refresh Shelf",
    exact: true,
  });
  await refresh.click();
  const notice = page.getByRole("status").filter({
    hasText: "Couldn't refresh the library.",
  });
  await expect(notice).toBeVisible();
  expect(indexRequests).toBe(1);
  expect((await book.boundingBox())?.y).toBe(healthyBounds?.y);
  await page.screenshot({
    path: testInfo.outputPath("library-refresh-notice.png"),
    animations: "disabled",
  });
  await page.getByRole("button", { name: "Dismiss notification" }).click();
  await page.clock.fastForward(400);
  await expect(notice).toHaveCount(0);
  await expect(refresh).toBeEnabled();
  await expect(book).toBeVisible();
  failing = false;
  await refresh.click();
  await expect(refresh).toBeEnabled();
  await expect(page.getByRole("alert")).toHaveCount(0);
  expect(indexRequests).toBe(2);
});
