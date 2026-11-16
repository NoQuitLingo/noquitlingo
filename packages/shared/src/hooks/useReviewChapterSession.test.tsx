// @vitest-environment jsdom
import * as React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { QueryClientProvider } from "@tanstack/react-query";
import { createClientReadQueryClient } from "./clientReadQueryLifecycle";
import { authService, type ReviewWorkspaceEntry } from "@lumoralingo/api";
import { ClientReadCache } from "../clientCache/clientReadCache";
import { createMemoryCacheStorage } from "../clientCache/memoryStorage";
import { createCacheScope } from "../clientCache/identity";
import { projectedRecord } from "../localData/records";
import { localInputDigest } from "../localData/identity";
import { createHookLocalDataFixture } from "./testing/localDataFixture";
import { useReviewChapterSession } from "./useReviewChapterSession";
import { useReviewBrowseCheckpoint } from "./useReviewBrowseCheckpoint";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
let cache: ClientReadCache;
let local: Awaited<ReturnType<typeof createHookLocalDataFixture>>;
let renderer: ReactTestRenderer | undefined;
let queries: ReturnType<typeof createClientReadQueryClient>;
let session: ReturnType<typeof useReviewChapterSession>;
let checkpoint: ReturnType<typeof useReviewBrowseCheckpoint>;
let failNext: boolean;
let availableEntries: ReviewWorkspaceEntry[];
const targetId = (id: number) =>
  `00000000-0000-4000-8000-${String(id).padStart(12, "0")}`;
const entry = (id: number): ReviewWorkspaceEntry => ({
  id: `entry:${id}`,
  kind: "sentence",
  material_status: "canonical",
  text: `Sentence ${id}.`,
  context: `Sentence ${id}.`,
  sentence_index: id,
  revision: "version",
  task: {
    key: `reading_target:${targetId(id)}`,
    kind: "reading_target",
    item_id: targetId(id),
    source_id: "book:1",
    unit_id: "epub:book:0",
    eligible: true,
    cycle: 0,
    due_at: "2026-01-01T00:00:00Z",
    queue_kind: null,
  },
});
const request = vi.fn(async (path: string) => {
  const taskRead = path.includes("/tasks?");
  if (taskRead && failNext) {
    failNext = false;
    throw new Error("offline");
  }
  const items = availableEntries;
  return Response.json({
    items: taskRead ? items.map((row) => row.task) : items,
    total_count: items.length,
    entry_count: items.length,
    eligible_task_count: items.length,
    next_cursor: null,
    version: String(items.length),
    complete: true,
  });
});
function Harness() {
  session = useReviewChapterSession({
    cache,
    request,
    scope: { category: "reading", unit_id: "epub:book:0" },
    initialUnitId: "epub:book:0",
  });
  checkpoint = useReviewBrowseCheckpoint(cache, {
    category: "reading",
    query: "",
    density: "context",
    view: "chapters",
  });
  return null;
}
async function flush() {
  await act(async () => {
    for (let i = 0; i < 12; i++) await vi.advanceTimersByTimeAsync(1);
  });
}
beforeEach(async () => {
  vi.useFakeTimers();
  cache = new ClientReadCache(createMemoryCacheStorage());
  const scope = createCacheScope("https://review.test", "a");
  authService.setSessionScope(scope);
  cache.setScope(scope);
  local = await createHookLocalDataFixture(cache);
  queries = createClientReadQueryClient(cache);
  failNext = false;
  availableEntries = [entry(1), entry(2)];
  request.mockClear();
  await act(async () => {
    renderer = create(
      <QueryClientProvider client={queries.client}>
        <Harness />
      </QueryClientProvider>,
    );
  });
  await flush();
});
afterEach(async () => {
  await act(async () => renderer?.unmount());
  local.dispose();
  queries.dispose();
  cache.dispose();
  vi.useRealTimers();
});

it("holds the accepted task through an advance failure and retries without leaving controls busy", async () => {
  expect(session.data.current?.task.item_id).toBe(targetId(1));
  request.mockClear();
  await act(async () => session.actions.advance());
  await flush();
  expect(session.data.current?.task.item_id).toBe(targetId(2));
  expect(request).not.toHaveBeenCalled();
  await act(async () => {
    await (
      await local.runtime.context()
    ).commit({
      origin: "local",
      upserts: [
        projectedRecord(
          "review-items",
          `reading-target:${localInputDigest(targetId(2))}`,
          {
            completed: true,
            head: "10000000-0000-4000-8000-000000000002",
            data: { cycle: 0 },
          },
        ),
      ],
    });
  });
  await flush();
  expect(session.data.current?.task.item_id).toBe(targetId(2));
  failNext = true;
  await act(async () => {
    await expect(session.actions.advance()).rejects.toBeDefined();
  });
  expect(session.data.advancing).toBe(false);
  expect(session.data.current?.task.item_id).toBe(targetId(2));
  availableEntries = [entry(1), entry(2), entry(3)];
  await act(async () => session.actions.advance());
  await flush();
  expect(session.data.advancing).toBe(false);
  expect(session.data.current?.task.item_id).toBe(targetId(3));
  expect(session.data.completedKeys).toEqual(
    new Set([`reading_target:${targetId(1)}`, `reading_target:${targetId(2)}`]),
  );
});

it("advances offline using the entry window already retained by the chapter", async () => {
  expect(session.data.current?.task.item_id).toBe(targetId(1));
  local.runtime.setAvailable(false);
  request.mockClear();
  await act(async () => {
    await session.actions.advance();
  });
  await flush();
  expect(session.data.current?.task.item_id).toBe(targetId(2));
  expect(request).not.toHaveBeenCalled();
});

it("retires a pending advance after manually selecting A to B to A", async () => {
  await act(async () => session.actions.select(entry(2)));
  await act(async () => session.actions.advance());
  await flush();
  expect(session.data.current?.task.item_id).toBe(targetId(1));
  let release!: (response: Response) => void;
  request.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  let outcome!: Promise<unknown>;
  await act(async () => {
    outcome = session.actions.advance().catch((error) => error);
  });
  await flush();
  await act(async () => {
    session.actions.select(entry(2));
  });
  await act(async () => {
    session.actions.select(entry(1));
  });
  await act(async () => {
    release(
      Response.json({
        items: [entry(1).task, entry(2).task],
        total_count: 2,
        entry_count: 2,
        eligible_task_count: 2,
        next_cursor: null,
        version: "one",
        complete: true,
      }),
    );
    expect(await outcome).toMatchObject({ code: "retired" });
  });
  expect(session.data.current?.task.item_id).toBe(targetId(1));
  expect(session.data.advancing).toBe(false);
});

it("restores a committed browse checkpoint under the same admission", async () => {
  expect(checkpoint.loaded).toBe(true);
  await act(async () => {
    await checkpoint.save({
      scroll: 320,
      sidebar: 0,
      expanded: ["epub:book:0"],
      anchor: "epub:book:0",
    });
  });
  await act(async () => {
    renderer?.update(
      <QueryClientProvider client={queries.client}>
        <Harness key="restored" />
      </QueryClientProvider>,
    );
  });
  await flush();
  expect(checkpoint.loaded).toBe(true);
  expect(checkpoint.value).toMatchObject({
    scroll: 320,
    expanded: ["epub:book:0"],
    anchor: "epub:book:0",
  });
});
