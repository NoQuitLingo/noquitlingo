import { expect, test } from "@playwright/test";
import {
  fulfillCommonAuthenticatedRoute,
  fulfillNavBootstrapRoute,
  installAuthenticatedSession,
  installStrictApiMock,
} from "./helpers/apiMock";
import {
  readPersistedClientCacheEntries,
  reloadWithControlledCacheRestoration,
} from "./helpers/clientCache";

test("review hub silently restores previews before held reads, retains transient failures, withdraws denied data and launches from a fresh queue", async ({
  page,
}) => {
  await page.clock.install();
  await installAuthenticatedSession(page);
  let phase = "cold";
  const calls: Array<{ phase: string; path: string; validator?: string }> = [];
  let release!: () => void;
  const barrier = new Promise<void>((resolve) => {
    release = resolve;
  });
  await installStrictApiMock(
    page,
    "review preview cache",
    async (route, url) => {
      if (
        [
          "/api/review/queue",
          "/api/reading-review/queue",
          "/api/podcast-review/inventory",
        ].includes(url.pathname)
      ) {
        const requestedPhase = phase;
        calls.push({
          phase,
          path: url.pathname,
          validator: route.request().headers()["if-none-match"],
        });
        if (requestedPhase === "held") await barrier;
        if (
          requestedPhase === "held" ||
          requestedPhase === "failed" ||
          requestedPhase === "denied"
        ) {
          await route.fulfill({
            status: requestedPhase === "denied" ? 403 : 503,
            json: { detail: "private review backend diagnostic" },
          });
          return true;
        }
        const title =
          requestedPhase === "cold"
            ? "Saved review chapter"
            : "Updated review chapter";
        const body =
          url.pathname === "/api/review/queue"
            ? {
                count: 1,
                items: [{ id: 1, sentence_text: "Saved sentence preview" }],
              }
            : url.pathname === "/api/reading-review/queue"
              ? {
                  due_count: 1,
                  total_count: 2,
                  items: [
                    {
                      id: requestedPhase === "launch" ? 99 : 12,
                      unit_source_id:
                        requestedPhase === "launch"
                          ? "epub:new-book:0"
                          : "epub:book:0",
                      title,
                      due_at: "2026-09-08T00:00:00Z",
                      metadata: {},
                    },
                  ],
                }
              : {
                  due_count: 0,
                  new_count: 0,
                  pending_sync_count: 0,
                  upload_failed_count: 0,
                  first_due_clip: null,
                  first_new_clip: null,
                };
        await route.fulfill({ json: body, headers: { ETag: '"review-v1"' } });
        return true;
      }
      if (await fulfillCommonAuthenticatedRoute(route, url)) return true;
      return fulfillNavBootstrapRoute(route, url);
    },
  );
  await page.goto("/review?tab=reading");
  await expect(
    page.getByRole("heading", { name: "Saved review chapter", exact: true }),
  ).toBeVisible();
  await expect.poll(() => calls.length).toBe(4);
  // UI publication does not await optional persistence. Establish all three
  // durable previews before exercising the fast-restoration branch on restart.
  await expect
    .poll(async () =>
      (await readPersistedClientCacheEntries(page))
        .filter(
          (entry) =>
            entry.domain === "review-preview" && entry.etag === '"review-v1"',
        )
        .map((entry) => entry.representation)
        .sort(),
    )
    .toEqual([
      "review-hub-podcast-v1",
      "review-hub-reading-v1",
      "review-hub-sentence-v1",
    ]);
  // Fresh disk hits stay silent, even after the independent live read settles.
  phase = "warm";
  await reloadWithControlledCacheRestoration(
    page,
    async () => ({
      saved: await page
        .getByRole("heading", { name: "Saved review chapter", exact: true })
        .isVisible(),
      reads: calls.filter((call) => call.phase === "warm").length,
    }),
    { saved: true, reads: 1 },
  );
  await expect(
    page.getByRole("heading", { name: "Updated review chapter", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: "Saved review chapter", exact: true }),
  ).toBeVisible();
  await expect
    .poll(() => calls.filter((call) => call.phase === "warm").length)
    .toBe(1);
  await expect(
    page.getByText(/saved preview|reviewHub.cachedPreview/i),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Try again", exact: true }),
  ).toHaveCount(0);
  await page.clock.fastForward(6_000);
  phase = "held";
  try {
    await reloadWithControlledCacheRestoration(
      page,
      () => calls.filter((call) => call.phase === "held").length,
      4,
    );
    await expect
      .poll(() => calls.filter((call) => call.phase === "held").length)
      .toBe(4);
    expect(
      calls.filter((call) => call.phase === "held" && call.validator),
    ).toHaveLength(3);
    await expect(
      page.getByRole("heading", { name: "Saved review chapter", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByText(/saved preview|reviewHub.cachedPreview/i),
    ).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Try again", exact: true }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Continue article review" }),
    ).toBeVisible();
  } finally {
    release();
  }
  await expect(
    page.getByRole("button", { name: "Try again", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Saved review chapter", exact: true }),
  ).toBeVisible();
  await expect(page.getByText("private review backend diagnostic")).toHaveCount(
    0,
  );
  phase = "denied";
  await page.getByRole("button", { name: "Try again", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Saved review chapter", exact: true }),
  ).toHaveCount(0);
  await expect(page.getByText("All caught up", { exact: true })).toHaveCount(0);
  const deniedCalls = calls.length;
  await page.clock.fastForward(10_000);
  expect(calls).toHaveLength(deniedCalls);
  phase = "recovered";
  await page.getByRole("button", { name: "Try again", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Updated review chapter", exact: true }),
  ).toBeVisible();
  phase = "launch";
  await page.getByRole("button", { name: "Continue article review" }).click();
  await expect(page).toHaveURL(
    /\/reading\?source_id=epub%3Anew-book%3A0&review_item_id=99&review_mode=content_review/,
  );
  expect(
    calls.filter(
      (call) =>
        call.phase === "launch" && call.path === "/api/reading-review/queue",
    ),
  ).toHaveLength(1);
});
