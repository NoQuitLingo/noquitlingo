import { expect, test } from "@playwright/test";
import { readCommittedLocalData } from "./helpers/retainedContent";
import {
  fulfillCommonAuthenticatedRoute,
  fulfillNavBootstrapRoute,
  fulfillReadingResponse,
  installAuthenticatedSession,
  installStrictApiMock,
} from "./helpers/apiMock";
import { reloadWithControlledCacheRestoration } from "./helpers/clientCache";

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
  const launchSource = "epub:new-book:0";
  const launchItem = {
    id: 99,
    unit_source_id: launchSource,
    source_type: "epub",
    title: "Updated review chapter",
    due_at: "2026-09-08T00:00:00Z",
    enrolled_at: "2026-09-08T00:00:00Z",
    metadata: {},
  };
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
        expect(route.request().method()).toBe("GET");
        const title = ["cold", "warm"].includes(requestedPhase)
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
      if (url.pathname === "/api/learning/local/prepare/reading/99") {
        expect(route.request().method()).toBe("GET");
        await route.fulfill({
          json: {
            protocol_version: 1,
            domain: "reading",
            target: "99",
            content_revision: "a".repeat(64),
            basis: `sha256:${"b".repeat(64)}`,
            data: {
              item: launchItem,
              eligible: true,
              sentence_total: 1,
              session_id: null,
              progress: null,
              signals: [],
              review_targets: [],
              highlight_sentence_indexes: [],
            },
          },
        });
        return true;
      }
      if (
        ["/api/content/reading/core", "/api/content/reading/state"].includes(
          url.pathname,
        ) &&
        url.searchParams.get("source_id") === launchSource
      ) {
        await fulfillReadingResponse(route, url, {
          id: launchSource,
          source_type: "epub",
          title: "Updated review chapter",
          full_text: "Prepared review material remains revision-bound.",
          sentence_count: 1,
          sentences: ["Prepared review material remains revision-bound."],
          blocks: [
            {
              type: "paragraph",
              text: "Prepared review material remains revision-bound.",
              sentences: ["Prepared review material remains revision-bound."],
            },
          ],
          metadata: {
            artifact_key: "a".repeat(64),
            filename: "new-book.epub",
            content_profile: "prose",
            progress_unit: "sentence",
          },
        });
        return true;
      }
      if (url.pathname === "/api/learning/local/evidence") {
        expect(route.request().method()).toBe("POST");
        const body = route.request().postDataJSON();
        expect(body).toMatchObject({
          domain: "reading",
          target: "99",
          content_revision: "a".repeat(64),
        });
        expect(["reading.start", "reading.progress"]).toContain(
          body.command.type,
        );
        await route.fulfill({
          json: {
            protocol_version: 1,
            operation_id: body.operation_id,
            domain: "reading",
            target: "99",
            content_revision: "a".repeat(64),
            command_type: body.command.type,
            basis: `sha256:${"b".repeat(64)}`,
            result: {
              session_id: 99,
              item: launchItem,
              resumed: false,
              progress: null,
              signals: [],
              review_targets: [],
              highlight_sentence_indexes: [],
            },
          },
        });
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
  // Establish all three actual committed snapshots/checkpoints before restart,
  // not three rows in the now-unrelated disposable preview cache.
  await expect
    .poll(async () => {
      const local = await readCommittedLocalData(page);
      return local.records
        .filter(
          (row) =>
            row.collection === "resource-snapshots" &&
            row.parent === "learning",
        )
        .map((row) => {
          const checkpoint = local.checkpoints.find(
            (checkpoint) => checkpoint.id === row.id,
          );
          return {
            representation: JSON.parse(row.id.slice("learning:".length))[1],
            coverage: checkpoint?.coverage,
            snapshot: checkpoint?.snapshot,
          };
        })
        .sort((a, b) => a.representation.localeCompare(b.representation));
    })
    .toEqual([
      {
        representation: "review-hub-podcast-v1",
        coverage: "complete",
        snapshot: '"review-v1"',
      },
      {
        representation: "review-hub-reading-v1",
        coverage: "complete",
        snapshot: '"review-v1"',
      },
      {
        representation: "review-hub-sentence-v1",
        coverage: "complete",
        snapshot: '"review-v1"',
      },
    ]);
  // Committed local snapshots stay silent while their independent reads settle.
  phase = "warm";
  await reloadWithControlledCacheRestoration(
    page,
    async () => ({
      saved: await page
        .getByRole("heading", { name: "Saved review chapter", exact: true })
        .isVisible(),
      reads: calls.filter((call) => call.phase === "warm").length,
    }),
    { saved: true, reads: 4 },
  );
  await expect(
    page.getByRole("heading", { name: "Updated review chapter", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: "Saved review chapter", exact: true }),
  ).toBeVisible();
  const retainedTitleY = (
    await page
      .getByRole("heading", { name: "Saved review chapter", exact: true })
      .boundingBox()
  )?.y;
  await expect
    .poll(() => calls.filter((call) => call.phase === "warm").length)
    .toBe(4);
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
    ).toHaveLength(0);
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
  // Background failure cannot insert recovery chrome into a usable preview.
  await expect(
    page.getByRole("button", { name: "Try again", exact: true }),
  ).toHaveCount(0);
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: "Saved review chapter", exact: true }),
  ).toBeVisible();
  expect(
    (
      await page
        .getByRole("heading", { name: "Saved review chapter", exact: true })
        .boundingBox()
    )?.y,
  ).toBe(retainedTitleY);
  await expect(page.getByText("private review backend diagnostic")).toHaveCount(
    0,
  );
  phase = "denied";
  // Revalidate through a real restart, not an obsolete partial-error Retry.
  await reloadWithControlledCacheRestoration(
    page,
    () => calls.filter((call) => call.phase === "denied").length,
    4,
  );
  await expect(
    page.getByRole("button", { name: "Try again", exact: true }),
  ).toBeVisible();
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
