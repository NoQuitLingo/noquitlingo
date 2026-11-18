import { expect, test } from "@playwright/test";
import {
  fulfillCommonAuthenticatedRoute,
  fulfillNavBootstrapRoute,
  installAuthenticatedSession,
  installStrictApiMock,
} from "./helpers/apiMock";

for (const pending of ["cover", "directory"] as const) {
  test(`Books metadata is actionable while ${pending} remains pending`, async ({
    page,
  }) => {
    await installAuthenticatedSession(page);
    let release!: () => void;
    const barrier = new Promise<void>((done) => {
      release = done;
    });
    let pendingRequests = 0;
    await installStrictApiMock(
      page,
      `independent Books ${pending}`,
      async (route, url) => {
        if (url.pathname === "/api/content/asset") {
          pendingRequests++;
          await barrier;
          await route.fulfill({ status: 404 });
          return true;
        }
        if (url.pathname === "/api/content/local-source-library") {
          const limit = Number(url.searchParams.get("items_limit") ?? 0);
          if (pending === "directory" && limit === 0) {
            pendingRequests++;
            await barrier;
          }
          await route.fulfill({
            json: {
              schema_version: "1.0",
              sources: [
                {
                  source_db_id: 1,
                  source_id: "builtin:reading:local",
                  source_type: "reading",
                  title: "Independent shelf",
                  item_count: 1,
                  items_limit: limit,
                  items_offset: 0,
                  has_more_items: false,
                  library_collections: [],
                  classification_status: {
                    status: "completed",
                    pending_item_count: 0,
                  },
                  items: limit
                    ? [
                        {
                          item_db_id: 1,
                          item_id: "independent-book",
                          title: "Independent book",
                          item_type: "epub",
                          index_status: "indexed",
                          mode_capabilities: { reading: "native" },
                          ...(pending === "cover"
                            ? {
                                cover_url:
                                  "/api/content/asset?source_id=epub%3Aindependent-book&asset_path=cover.jpg",
                              }
                            : {}),
                        },
                      ]
                    : [],
                },
              ],
            },
          });
          return true;
        }
        if (url.pathname === "/api/content/index/status") {
          await route.fulfill({
            json: {
              schema_version: "1.0",
              scope: "reading",
              status: "idle",
              generation: 1,
              rerun_requested: false,
              stats: {},
            },
          });
          return true;
        }
        if (await fulfillCommonAuthenticatedRoute(route, url)) return true;
        return fulfillNavBootstrapRoute(route, url);
      },
    );
    try {
      await page.goto("/library");
      await expect.poll(() => pendingRequests).toBeGreaterThan(0);
      const card = page.getByRole("button", {
        name: "Open Independent book details",
        exact: true,
      });
      // No image/decode deadline is permission to reveal already admitted JSON.
      await expect(card).toBeVisible({ timeout: 1000 });
      await card.click({ trial: true, timeout: 1000 });
      await expect(
        card.getByRole("heading", { name: "Independent book" }),
      ).toBeVisible();
      await card.click();
      await expect(
        page.getByRole("heading", { name: "Study Modes" }),
      ).toBeVisible();
      await page
        .getByRole("button", { name: "Back to Library", exact: true })
        .click();
      await expect(card).toBeVisible();
    } finally {
      release();
    }
  });
}
