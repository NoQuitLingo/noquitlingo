import { expect, test, type Page } from "@playwright/test";
import { readCommittedLocalData } from "./helpers/retainedContent";
import {
  e2eAccessToken,
  fulfillCommonAuthenticatedRoute,
  fulfillNavBootstrapRoute,
  installAuthenticatedSession,
  installStrictApiMock,
} from "./helpers/apiMock";

const summary = (title: string) => ({
  schema_version: "1.0",
  collections: {
    reading: {
      count: 1,
      previews: [
        {
          id: "epub:cached-book",
          source_type: "epub",
          item_id: "cached-book",
          title,
          subtitle: "Local EPUB Library",
        },
      ],
    },
    podcast: { count: 0, previews: [] },
    audiobook: { count: 0, previews: [] },
    "visual-reading": { count: 0, previews: [] },
  },
});
const resume = (title: string) => ({
  items: [
    {
      id: "epub:cached-book:0",
      source_type: "epub",
      content_id: "cached-book",
      source_id: "epub:cached-book:0",
      mode: "reading",
      title,
      subtitle: "Chapter one",
      progress_percent: 35,
      path: "/reading?book_id=cached-book",
    },
  ],
});

async function readResumeValidatedAt(page: Page) {
  const rows = (await readCommittedLocalData(page)).checkpoints.filter((row) =>
    row.id.includes("navigation-continue-v1"),
  );
  if (rows.length !== 1 || !Number.isFinite(rows[0].synchronizedAt))
    throw new Error("Expected one committed Continue snapshot/checkpoint");
  return rows[0].synchronizedAt;
}

async function expectCommittedHome(
  page: Page,
  snapshots: { continue: string; summary: string },
) {
  await expect
    .poll(async () => {
      const local = await readCommittedLocalData(page);
      return local.records
        .filter(
          (row) =>
            row.collection === "resource-snapshots" &&
            row.parent === "navigation",
        )
        .map((row) => {
          const checkpoint = local.checkpoints.find(
            (checkpoint) => checkpoint.id === row.id,
          );
          return {
            representation: row.id.includes("navigation-continue-v1")
              ? "continue"
              : row.id.includes("source-summary-v1")
                ? "summary"
                : row.id,
            coverage: checkpoint?.coverage,
            snapshot: checkpoint?.snapshot,
          };
        })
        .sort((a, b) => a.representation.localeCompare(b.representation));
    })
    .toEqual([
      {
        representation: "continue",
        coverage: "complete",
        snapshot: snapshots.continue,
      },
      {
        representation: "summary",
        coverage: "complete",
        snapshot: snapshots.summary,
      },
    ]);
}

test("home JSON survives a page restart, paints before delayed validation, and replaces deleted old cards", async ({
  page,
}) => {
  await page.clock.install();
  await installAuthenticatedSession(page);
  let refreshing = false;
  let release!: () => void;
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  const revalidations: string[] = [];
  await installStrictApiMock(page, "home read cache", async (route, url) => {
    if (
      url.pathname === "/api/content/source-summary" ||
      url.pathname === "/api/content/continue"
    ) {
      if (refreshing) {
        revalidations.push(
          route.request().headers()["if-none-match"] ?? "missing",
        );
        await blocked;
      }
      const value = url.pathname.endsWith("source-summary")
        ? summary(refreshing ? "Updated Shelf Book" : "Cached Shelf Book")
        : resume(
            refreshing ? "Updated Resume Chapter" : "Cached Resume Chapter",
          );
      await route.fulfill({
        status: 200,
        headers: { ETag: refreshing ? '"home-v2"' : '"home-v1"' },
        json: value,
      });
      return true;
    }
    if (await fulfillCommonAuthenticatedRoute(route, url)) return true;
    return fulfillNavBootstrapRoute(route, url);
  });
  await page.goto("/nav");
  await expect(
    page.getByText("Cached Shelf Book", { exact: true }).first(),
  ).toBeVisible();
  await expect(
    page.getByText("Cached Resume Chapter", { exact: true }).first(),
  ).toBeVisible();
  // UI publication is not a restart receipt. Observe both committed business
  // snapshots and their checkpoints before advancing the independent clock.
  await expectCommittedHome(page, {
    continue: '"home-v1"',
    summary: '"home-v1"',
  });
  const restartAt = (await readResumeValidatedAt(page)) + 30 * 60_000;
  // Restart beyond the old fifteen-minute display cutoff using the original
  // persisted timestamp. Authentication remains within its independent lease.
  await page.clock.pauseAt(restartAt);
  refreshing = true;
  try {
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect
      .poll(
        async () => {
          // Run bootstrap's scheduled callbacks without letting host wall time
          // advance the lease while modules load or this worker is descheduled.
          await page.clock.runFor(5);
          return revalidations.length;
        },
        { intervals: [25] },
      )
      .toBe(2);
    expect(await page.evaluate(() => Date.now())).toBeGreaterThanOrEqual(
      restartAt,
    );
    // Normalized snapshots synchronize independently and are not conditional
    // disposable-cache hits. Restoring them never updates the committed as-of.
    expect(revalidations).toEqual(["missing", "missing"]);
    await page.clock.runFor(100);
    await expect(
      page.getByText("Cached Shelf Book", { exact: true }).first(),
    ).toBeVisible();
    await expect(
      page.getByText("Cached Resume Chapter", { exact: true }).first(),
    ).toBeVisible();
    await expect(
      page.getByText("Updated Shelf Book", { exact: true }).first(),
    ).not.toBeVisible();
    // Restoration must not renew age or add a second validation. Keep this
    // response within the HTTP deadline; the entry was aged before restarting.
    await page.clock.runFor(1_000);
    expect(await readResumeValidatedAt(page)).toBe(restartAt - 30 * 60_000);
    await expect(
      page.getByText("Cached Resume Chapter", { exact: true }).first(),
    ).toBeVisible();
    expect(revalidations).toHaveLength(2);
    await expect(
      page.getByText("We couldn't load your home screen. Try again."),
    ).toHaveCount(0);
    await expect(
      page.getByText("Cached Shelf Book", { exact: true }).first(),
    ).toBeVisible();
  } finally {
    release();
  }
  // Query batches publication on a scheduled callback. The lease clock is
  // intentionally paused above; advance its scheduler while awaiting validation.
  await expect
    .poll(async () => {
      await page.clock.runFor(50);
      return page.getByText("Updated Shelf Book", { exact: true }).count();
    })
    .toBeGreaterThan(0);
  await expect(
    page.getByText("Updated Shelf Book", { exact: true }).first(),
  ).toBeVisible();
  await expect(
    page.getByText("Updated Resume Chapter", { exact: true }).first(),
  ).toBeVisible();
  await expect(
    page.getByText("Cached Shelf Book", { exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByText("Cached Resume Chapter", { exact: true }),
  ).toHaveCount(0);
});

test("an eight-hour-old Home restores Continue and sources while validation remains pending", async ({
  page,
}, testInfo) => {
  // Measure layout, not the intentional navigation entrance's transient transform.
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.clock.install();
  await installAuthenticatedSession(page);
  let refreshing = false;
  let continueReads = 0;
  let summaryReads = 0;
  let releaseContinue!: () => void;
  let releaseSummary!: () => void;
  const continueWait = new Promise<void>((resolve) => {
    releaseContinue = resolve;
  });
  const summaryWait = new Promise<void>((resolve) => {
    releaseSummary = resolve;
  });
  await installStrictApiMock(
    page,
    "eight-hour Home return",
    async (route, url) => {
      if (
        url.pathname === "/api/dictionary/sources" ||
        url.pathname === "/api/settings/wordbooks"
      ) {
        await route.fulfill({ json: { items: [] } });
        return true;
      }
      if (url.pathname === "/api/dictionary/local-imports/capabilities") {
        await route.fulfill({
          json: {
            available: false,
            reason: "disabled",
            source_roots: [],
            work_dir: null,
            work_dir_writable: false,
            max_concurrent_jobs: 0,
          },
        });
        return true;
      }
      if (url.pathname === "/api/auth/refresh") {
        await route.fulfill({
          json: {
            access_token: e2eAccessToken,
            refresh_token: "e2e-refresh",
            token_type: "bearer",
            expires_in: 3600,
          },
        });
        return true;
      }
      if (url.pathname === "/api/content/source-summary") {
        if (refreshing) {
          summaryReads++;
          await summaryWait;
        }
        await route.fulfill({
          json: summary("Cached Shelf Book"),
          headers: { ETag: '"shelf-v1"' },
        });
        return true;
      }
      if (url.pathname === "/api/content/continue") {
        if (refreshing) {
          continueReads++;
          await continueWait;
        }
        await route.fulfill({
          json: resume("Cached Resume Chapter"),
          headers: { ETag: '"resume-v1"' },
        });
        return true;
      }
      if (await fulfillCommonAuthenticatedRoute(route, url)) return true;
      return fulfillNavBootstrapRoute(route, url);
    },
  );
  await page.goto("/nav");
  await expect(
    page.getByText("Cached Resume Chapter", { exact: true }).first(),
  ).toBeVisible();
  // Visible JSON is not a persistence ACK. Observe both committed business
  // snapshots and checkpoints, not the unrelated disposable JSON database.
  await expectCommittedHome(page, {
    continue: '"resume-v1"',
    summary: '"shelf-v1"',
  });
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await expect(page).toHaveURL(/\/settings/);
  await page.clock.setFixedTime(
    (await readResumeValidatedAt(page)) + 8 * 60 * 60_000 + 60_000,
  );
  refreshing = true;
  try {
    await page.getByRole("button", { name: "Home", exact: true }).click();
    await expect(page).toHaveURL(/\/nav/);
    await expect.poll(() => continueReads).toBe(1);
    await expect.poll(() => summaryReads).toBe(1);
    const shelf = page.getByRole("button", {
      name: "Cached Shelf Book",
      exact: true,
    });
    await expect(shelf).toBeEnabled();
    await expect(
      page.getByRole("heading", {
        name: "Learn English with books and podcasts",
        exact: true,
      }),
    ).toHaveCount(0);
    // An older Continue snapshot is usable, not merely reserved skeleton space.
    // This remount exercises Query admission as well as durable restoration.
    await expect(page.getByTestId("continue-items-rail")).toBeVisible();
    await expect(
      page.getByText("Cached Resume Chapter", { exact: true }).first(),
    ).toBeVisible();
    await expect(
      page.locator('[data-skeleton-section="continue"]'),
    ).toHaveCount(0);
    const sourceHeading = page.getByRole("button", {
      name: "Open Books",
      exact: true,
    });
    const top = (await sourceHeading.boundingBox())!.y;
    const sourceNode = await shelf.elementHandle();
    await page.screenshot({
      path: testInfo.outputPath("pending-continue.png"),
    });
    releaseContinue();
    await expect(
      page.getByText("Cached Resume Chapter", { exact: true }).first(),
    ).toBeVisible();
    await expect(
      page.getByRole("status", { name: "Loading home dashboard" }),
    ).toHaveCount(0);
    expect(
      Math.abs((await sourceHeading.boundingBox())!.y - top),
    ).toBeLessThanOrEqual(1);
    expect(await sourceNode!.evaluate((node) => node.isConnected)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath("ready-continue.png") });
    releaseSummary();
    await expect(shelf).toBeEnabled();
    expect(await sourceNode!.evaluate((node) => node.isConnected)).toBe(true);
    expect(continueReads).toBe(1);
    expect(summaryReads).toBe(1);
  } finally {
    releaseContinue();
    releaseSummary();
  }
});

test("home discards a forbidden cached source and does not loop background requests", async ({
  page,
}) => {
  await page.clock.install();
  await installAuthenticatedSession(page);
  let forbidden = false;
  let deniedRequests = 0;
  await installStrictApiMock(
    page,
    "home forbidden cache",
    async (route, url) => {
      if (url.pathname === "/api/content/source-summary") {
        if (forbidden) deniedRequests++;
        await route.fulfill({
          status: forbidden ? 403 : 200,
          json: forbidden ? {} : summary("Private Shelf Book"),
        });
        return true;
      }
      if (await fulfillCommonAuthenticatedRoute(route, url)) return true;
      return fulfillNavBootstrapRoute(route, url);
    },
  );
  await page.goto("/nav");
  await expect(
    page.getByText("Private Shelf Book", { exact: true }).first(),
  ).toBeVisible();
  await page.clock.fastForward(61_000);
  forbidden = true;
  await page.reload();
  await expect.poll(() => deniedRequests).toBe(1);
  await expect(
    page.getByText("Private Shelf Book", { exact: true }),
  ).toHaveCount(0);
  await page.clock.fastForward(120_000);
  expect(deniedRequests).toBe(1);
});
