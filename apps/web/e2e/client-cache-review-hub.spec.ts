import { expect, test } from "@playwright/test";
import { readCommittedLocalData } from "./helpers/retainedContent";
import { learningEnvelope } from "./helpers/interactionLocalData";
import {
  fulfillCommonAuthenticatedRoute,
  fulfillNavBootstrapRoute,
  fulfillReadingResponse,
  installAuthenticatedSession,
  installStrictApiMock,
} from "./helpers/apiMock";
import { reloadWithControlledCacheRestoration } from "./helpers/clientCache";

test("review workspace silently restores previews before held reads, retains transient failures, withdraws denied data and launches a fresh target", async ({
  page,
}) => {
  await page.clock.install();
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    return ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) ||
      ["data:", "blob:"].includes(url.protocol)
      ? route.fallback()
      : route.abort("blockedbyclient");
  });
  await installAuthenticatedSession(page);
  let phase = "cold";
  const calls: Array<{ phase: string; path: string; validator?: string }> = [];
  const preparedTargets: string[] = [];
  const evidenceCommands: string[] = [];
  let attemptId: string | null = null;
  let completedHeldReads = 0;
  let release!: () => void;
  const barrier = new Promise<void>((resolve) => {
    release = resolve;
  });
  const launchSource = "epub:new-book:0";
  const targetId = "00000000-0000-4000-8000-000000000099";
  const sentence = "Prepared review material remains revision-bound.";
  const revision = "a".repeat(64);
  const basis = () => `sha256:${(attemptId ? "c" : "b").repeat(64)}`;
  const currentTask = (requestedPhase: string) => {
    const launch = requestedPhase === "launch";
    const id = launch ? targetId : "00000000-0000-4000-8000-000000000012";
    return {
      key: `reading_target:${id}`,
      kind: "reading_target",
      learning_language: "en",
      item_id: id,
      source_id: launch ? "book:2" : "book:1",
      unit_id: launch ? launchSource : "epub:book:0",
      eligible: true,
      cycle: 0,
      due_at: "2026-09-08T00:00:00Z",
      queue_kind: null,
    };
  };
  await installStrictApiMock(
    page,
    "review workspace cache",
    async (route, url) => {
      if (url.pathname.startsWith("/api/review-workspace/")) {
        const requestedPhase = phase;
        calls.push({
          phase: requestedPhase,
          path: url.pathname,
          validator: route.request().headers()["if-none-match"],
        });
        expect(route.request().method()).toBe("GET");
        expect(url.searchParams.get("category")).toBe("reading");
        if (requestedPhase === "held") await barrier;
        if (["held", "denied"].includes(requestedPhase)) {
          await route.fulfill({
            status: requestedPhase === "denied" ? 403 : 503,
            json: { detail: "private review backend diagnostic" },
          });
          if (requestedPhase === "held") completedHeldReads += 1;
          return true;
        }
        const saved = ["cold", "warm"].includes(requestedPhase);
        const title = saved ? "Saved review chapter" : "Updated review chapter";
        const task = currentTask(requestedPhase);
        const sourceTitle = saved
          ? "Saved review source"
          : "Updated review source";
        const source = {
          id: task.source_id,
          title: sourceTitle,
          material_status: "canonical",
          cover_url: null,
          index_initial: saved ? "S" : "U",
          sort_key: sourceTitle.toLowerCase(),
          unit_count: 1,
          entry_count: 1,
          eligible_task_count: 1,
        };
        let items: unknown[];
        switch (url.pathname) {
          case "/api/review-workspace/sources":
            items = [source];
            break;
          case "/api/review-workspace/books":
            items = [
              {
                ...source,
                units: [
                  {
                    id: task.unit_id,
                    source_id: task.source_id,
                    source_title: sourceTitle,
                    source_type: "epub",
                    title,
                    material_status: "canonical",
                    cover_url: null,
                    unit_index: 0,
                    revision,
                    preview: "Saved sentence preview",
                    entry_count: 1,
                    eligible_task_count: 1,
                    episode_id: null,
                  },
                ],
              },
            ];
            break;
          case "/api/review-workspace/tasks":
            items = [task];
            break;
          case "/api/review-workspace/entries":
            items = [
              {
                id: `reading_target:${targetId}`,
                task,
                kind: "sentence",
                material_status: "canonical",
                text: sentence,
                context: sentence,
                sentence_index: 0,
                revision,
              },
            ];
            break;
          default:
            throw new Error(`Unexpected workspace path: ${url.pathname}`);
        }
        await route.fulfill({
          json: {
            items,
            total_count: 1,
            entry_count: 1,
            eligible_task_count: 1,
            next_cursor: null,
            version: saved
              ? "review-v1"
              : requestedPhase === "launch"
                ? "review-v3"
                : "review-v2",
            complete: true,
            contributions: [{ key: task.key, counted: true, task }],
          },
        });
        return true;
      }
      if (
        url.pathname ===
        `/api/learning/local/prepare/reading-target/${targetId}`
      ) {
        expect(route.request().method()).toBe("GET");
        preparedTargets.push(targetId);
        await route.fulfill({
          json: {
            ...learningEnvelope,
            domain: "reading-target",
            target: targetId,
            content_revision: revision,
            basis: basis(),
            data: {
              target: {
                id: targetId,
                learning_language: "en",
                source_id: launchSource,
                source_type: "epub",
                sentence_index: 0,
                sentence_text: sentence,
                kind: "sentence",
                text: sentence,
              },
              eligible: true,
              cycle: 0,
              attempt: attemptId
                ? { id: attemptId, evidence_count: 0, strongest_help: "none" }
                : null,
            },
          },
        });
        return true;
      }
      if (url.pathname === "/api/sentence-study/detect-collocations-batch") {
        expect(route.request().method()).toBe("POST");
        expect(route.request().postDataJSON().sentences).toEqual([sentence]);
        await route.fulfill({ json: { results: { [sentence]: [] } } });
        return true;
      }
      if (url.pathname === "/api/vocabulary/logs") {
        expect(route.request().method()).toBe("GET");
        expect(Object.fromEntries(url.searchParams)).toEqual({
          learning_language: "en",
          limit: "200",
          offset: "0",
          source_id: launchSource,
        });
        await route.fulfill({ json: [] });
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
          full_text: sentence,
          sentence_count: 1,
          sentences: [sentence],
          blocks: [
            { type: "paragraph", text: sentence, sentences: [sentence] },
          ],
          metadata: {
            artifact_key: revision,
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
          ...learningEnvelope,
          domain: "reading-target",
          target: targetId,
          content_revision: revision,
          command: { type: "target.start" },
        });
        evidenceCommands.push(body.command.type);
        if (attemptId) expect(body.command.attempt_id).toBe(attemptId);
        attemptId = body.command.attempt_id;
        await route.fulfill({
          json: {
            ...learningEnvelope,
            operation_id: body.operation_id,
            domain: "reading-target",
            target: targetId,
            content_revision: revision,
            command_type: body.command.type,
            basis: basis(),
            result: {
              attempt_id: attemptId,
              evidence_count: 0,
              strongest_help: "none",
            },
          },
        });
        return true;
      }
      if (await fulfillCommonAuthenticatedRoute(route, url)) return true;
      return fulfillNavBootstrapRoute(route, url);
    },
  );
  const chapters = page.getByRole("main", { name: "Chapters", exact: true });
  const savedTitle = chapters.getByRole("button", {
    name: "Saved review chapter",
    exact: true,
  });
  const updatedTitle = chapters.getByRole("button", {
    name: "Updated review chapter",
    exact: true,
  });
  const review = page.getByRole("button", {
    name: "Review this selection",
    exact: true,
  });
  // Chapters now live inside book disclosures. Save a real expansion and
  // exercise the return route that restores it across document reloads.
  await page.goto("/review?category=reading&restore=1");
  const savedBook = chapters.getByRole("button", {
    name: "Saved review source 1 item",
    exact: true,
  });
  await expect(savedBook).toHaveAttribute("aria-expanded", "false");
  await savedBook.click();
  await expect(savedBook).toHaveAttribute("aria-expanded", "true");
  await expect(savedTitle).toBeVisible();
  await expect
    .poll(() => calls.map((call) => call.path).sort())
    .toEqual(["/api/review-workspace/books", "/api/review-workspace/sources"]);
  // Both actual committed directory/chapter snapshots must exist before restart.
  await expect
    .poll(async () => {
      const local = await readCommittedLocalData(page);
      return local.records
        .filter(
          (row) =>
            row.collection === "resource-snapshots" &&
            row.parent === "learning:workspace:reading",
        )
        .map((row) => {
          const checkpoint = local.checkpoints.find(
            (checkpoint) => checkpoint.id === row.id,
          );
          return {
            titles: local.records
              .filter((child) => child.parent === row.id)
              .flatMap((child) => [
                child.value.title,
                ...(child.value.units ?? []).map(
                  (unit: { title: string }) => unit.title,
                ),
              ]),
            coverage: checkpoint?.coverage,
            snapshot: checkpoint?.snapshot,
          };
        })
        .sort((a, b) => a.titles.length - b.titles.length);
    })
    .toEqual([
      {
        titles: ["Saved review source"],
        coverage: "complete",
        snapshot: "review-v1",
      },
      {
        titles: ["Saved review source", "Saved review chapter"],
        coverage: "complete",
        snapshot: "review-v1",
      },
    ]);
  phase = "warm";
  await reloadWithControlledCacheRestoration(
    page,
    async () => ({
      saved: await savedTitle.isVisible(),
      reads: calls.filter((call) => call.phase === "warm").length,
    }),
    { saved: true, reads: 2 },
  );
  await expect(updatedTitle).toHaveCount(0);
  await expect(savedTitle).toBeVisible();
  const retainedTitleY = (await savedTitle.boundingBox())?.y;
  await expect
    .poll(() => calls.filter((call) => call.phase === "warm").length)
    .toBe(2);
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
      2,
    );
    await expect
      .poll(() => calls.filter((call) => call.phase === "held").length)
      .toBe(2);
    expect(
      calls.filter((call) => call.phase === "held" && call.validator),
    ).toHaveLength(0);
    await expect(savedTitle).toBeVisible();
    await expect(
      page.getByText(/saved preview|reviewHub.cachedPreview/i),
    ).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Try again", exact: true }),
    ).toHaveCount(0);
    await expect(review).toBeEnabled();
  } finally {
    release();
  }
  await expect.poll(() => completedHeldReads).toBe(2);
  await page.clock.runFor(100);
  // A transient background failure must not insert recovery chrome or move admitted rows.
  await expect(
    page.getByRole("button", { name: "Try again", exact: true }),
  ).toHaveCount(0);
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(savedTitle).toBeVisible();
  expect((await savedTitle.boundingBox())?.y).toBe(retainedTitleY);
  await expect(page.getByText("private review backend diagnostic")).toHaveCount(
    0,
  );
  phase = "denied";
  await reloadWithControlledCacheRestoration(
    page,
    () => calls.filter((call) => call.phase === "denied").length,
    2,
  );
  const retryChapters = chapters.getByRole("button", {
    name: "Try again",
    exact: true,
  });
  await expect(retryChapters).toBeVisible();
  await expect(savedBook).toHaveCount(0);
  await expect(savedTitle).toHaveCount(0);
  await expect(
    chapters.getByText("No matching items", { exact: true }),
  ).toHaveCount(0);
  const deniedCalls = calls.length;
  await page.clock.fastForward(10_000);
  expect(calls).toHaveLength(deniedCalls);
  phase = "recovered";
  await retryChapters.click();
  await expect(updatedTitle).toBeVisible();
  // Directory and chapter admission are independent; retry each denied owner.
  await page
    .getByRole("complementary", { name: "Choose a source" })
    .getByRole("button", { name: "Try again", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Try again", exact: true }),
  ).toHaveCount(0);
  phase = "launch";
  await review.click();
  await expect(page).toHaveURL(
    (url) =>
      url.pathname === "/reading" &&
      url.searchParams.get("source_id") === launchSource &&
      url.searchParams.get("review_workspace") === "1" &&
      url.searchParams.get("review_task") === `reading_target:${targetId}`,
  );
  const renderedSentence = page.locator('[data-review-sentence-idx="0"]');
  await expect(renderedSentence).toBeVisible();
  await expect(renderedSentence).toHaveAttribute(
    "data-sentence-text",
    sentence,
  );
  await expect(renderedSentence).toContainText(sentence);
  await expect(
    page.locator('[data-testid="review-target-continue"]:visible'),
  ).toBeEnabled();
  expect(
    calls.filter(
      (call) =>
        call.phase === "launch" && call.path === "/api/review-workspace/tasks",
    ),
  ).toHaveLength(1);
  expect(preparedTargets.length).toBeGreaterThan(0);
  expect(new Set(preparedTargets)).toEqual(new Set([targetId]));
  expect(evidenceCommands).toEqual(["target.start"]);
});
