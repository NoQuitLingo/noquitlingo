// @vitest-environment jsdom
import * as React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { QueryClientProvider } from "@tanstack/react-query";
import { createClientReadQueryClient } from "./clientReadQueryLifecycle";
import {
  apiGet,
  authService,
  lexicalMasteryApi,
  type ReviewWorkspaceEntry,
} from "@noquitlingo/api";
import { ClientReadCache } from "../clientCache/clientReadCache";
import { createMemoryCacheStorage } from "../clientCache/memoryStorage";
import { createCacheScope } from "../clientCache/identity";
import { projectedRecord } from "../localData/records";
import {
  learningSubjectResource,
  registerLearning,
} from "../localData/features/learning";
import { registerVocabulary } from "../localData/features/vocabulary";
import { useReadingTargetReview } from "./useReadingTargetReview";
import { localInputDigest } from "../localData/identity";
import { createHookLocalDataFixture } from "./testing/localDataFixture";
import { useReviewChapterSession } from "./useReviewChapterSession";
import { useReviewBrowseCheckpoint } from "./useReviewBrowseCheckpoint";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock("@noquitlingo/api", async (original) => ({
  ...(await original<typeof import("@noquitlingo/api")>()),
  apiGet: vi.fn(),
}));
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
    learning_language: "en",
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
  const unit = new URL(path, "https://review.test").searchParams.get("unit_id");
  const items = availableEntries.filter(
    (row) => !unit || row.task.unit_id === unit,
  );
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
function Harness({ preload = false }: { preload?: boolean }) {
  session = useReviewChapterSession({
    cache,
    request,
    preload,
    initialTaskKey: preload ? entry(1).task.key : undefined,
    scope: preload
      ? { category: "reading", query: "sentence" }
      : { category: "reading", unit_id: "epub:book:0" },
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
  vi.mocked(apiGet).mockReset();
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
  // Default consumers (including Web) do not acquire the next target.
  expect(session.data.nextChapter).toBeUndefined();
  expect(apiGet).not.toHaveBeenCalled();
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
            snapshot: {
              protocol_version: 3,
              learning_language: "en",
              domain: "reading-target",
              target: targetId(2),
            },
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

it("removes only matching words across contexts and keeps mastery on offline reopen", async () => {
  const word = { ...entry(2), kind: "word" as const, text: "Fragile" };
  const phrase = { ...entry(4), kind: "phrase" as const, text: "fragile box" };
  availableEntries = [
    entry(1),
    word,
    { ...entry(3), kind: "word", text: "fragile" },
    phrase,
  ];
  await act(async () => session.actions.refresh());
  await flush();
  act(() => session.actions.select(word));
  local.runtime.setAvailable(false);
  const dispose = registerVocabulary(local.runtime);
  try {
    await act(async () => {
      const saved = await lexicalMasteryApi.set({
        text: word.text,
        learning_language: "en",
        item_type: "word",
        mastered: true,
      });
      await session.actions.removeKnown(saved.canonical_text);
    });
    expect(session.data.current?.id).toBe(phrase.id);
    expect(session.data.completedKeys.size).toBe(0);
    expect(session.data.previousTask?.id).toBe("entry:1");
    await act(async () =>
      renderer!.update(
        <QueryClientProvider client={queries.client}>
          <Harness key="offline" />
        </QueryClientProvider>,
      ),
    );
    await flush();
    expect(session.data.items.map((item) => item.id)).toEqual([
      "entry:1",
      phrase.id,
    ]);
    await act(async () => session.actions.removeKnown("fragile box"));
    expect(session.data.current?.id).toBe("entry:1");
    expect(session.data.completedKeys.size).toBe(0);
  } finally {
    dispose();
  }
});

it("does not change the active sentence when its word is marked known from the agenda", async () => {
  availableEntries = [
    entry(1),
    { ...entry(2), kind: "word", text: "Sentence" },
    entry(3),
  ];
  await act(async () => session.actions.refresh());
  await flush();
  expect(session.data.nextTask?.id).toBe("entry:2");
  await act(async () => session.actions.removeKnown("sentence"));
  expect(session.data.current?.id).toBe("entry:1");
  expect(session.data.nextTask?.id).toBe("entry:3");
  expect(session.data.completedKeys.size).toBe(0);
});

it("retries navigation after mastering the last term without grading stale occurrences", async () => {
  const word = { ...entry(1), kind: "word" as const, text: "fragile" };
  availableEntries = [word, { ...entry(2), kind: "word", text: "Fragile" }];
  await act(async () => session.actions.refresh());
  await flush();
  act(() => session.actions.select(word));
  failNext = true;
  await act(async () => {
    await expect(session.actions.removeKnown("fragile")).rejects.toBeDefined();
  });
  expect(session.data.currentKnown).toBe(true);
  expect(session.data.items).toEqual([]);
  expect(session.data.completed).toBe(false);
  await act(async () => session.actions.removeKnown("fragile"));
  expect(session.data.completed).toBe(true);
  expect(session.data.completedKeys.size).toBe(0);
});

const preparedTarget = (row: ReviewWorkspaceEntry) => ({
  protocol_version: 3,
  learning_language: "en",
  domain: "reading-target",
  target: row.task.item_id,
  content_revision: "version",
  basis: "sha256:" + "a".repeat(64),
  data: {
    target: {
      id: row.task.item_id,
      learning_language: "en",
      source_type: "epub",
      source_id: row.task.unit_id,
      kind: row.kind,
      sentence_index: row.sentence_index,
      sentence_text: row.context,
      text: row.text,
    },
    eligible: true,
    cycle: 0,
    attempt: null,
  },
});

it("fences help and completion during mastery, unlocking only a failed save", async () => {
  const id = targetId(1);
  let review!: ReturnType<typeof useReadingTargetReview>;
  function Attempt() {
    review = useReadingTargetReview({ targetId: id, enabled: true });
    return null;
  }
  local.runtime.setAvailable(false);
  const dispose = registerLearning(local.runtime);
  try {
    vi.mocked(apiGet).mockResolvedValue(
      preparedTarget({ ...entry(1), kind: "word", text: "Sentence" }),
    );
    const context = await local.runtime.context();
    await learningSubjectResource("reading-target", id).synchronize(context);
    await act(async () => renderer!.update(<Attempt />));
    await flush();
    expect(review.data.ready).toBe(true);
    const { retireForMastery, complete, recordHelp } = review.actions;
    await act(async () => {
      await expect(
        retireForMastery(async () => {
          expect(await complete()).toBe(false);
          throw new Error("save failed");
        }),
      ).rejects.toThrow("save failed");
    });
    expect(review.data.busy).toBe(false);
    await act(async () => {
      expect(await retireForMastery(async () => {})).toBe(true);
    });
    expect(await recordHelp("hint")).toBe(false);
    expect(await complete()).toBe(false);
    const operations = await local.storage.operations(context.scope, 100);
    expect(operations).toHaveLength(1); // Starting the attempt was the only write.
  } finally {
    dispose();
  }
});

it.each([false, true])(
  "prepares the next chapter without answering and rechecks local eligibility (blocked: %s)",
  async (blocked) => {
    const destination = entry(3);
    destination.task.unit_id = "epub:book:1";
    availableEntries = [entry(1), destination];
    vi.mocked(apiGet).mockResolvedValue(preparedTarget(destination));
    await act(async () =>
      renderer!.update(
        <QueryClientProvider client={queries.client}>
          <Harness preload />
        </QueryClientProvider>,
      ),
    );
    await flush();
    expect(session.data.current?.id).toBe("entry:1");
    expect(session.data.nextChapter?.id).toBe("entry:3");
    expect(vi.mocked(apiGet).mock.calls.map(([path]) => path)).toEqual([
      `/api/learning/local/prepare/reading-target/${targetId(3)}`,
    ]);
    const context = await local.runtime.context();
    expect(await local.storage.operations(context.scope, 100)).toEqual([]);
    if (blocked) {
      await act(async () => {
        await context.commit({
          origin: "local",
          upserts: [
            projectedRecord(
              "review-items",
              `reading-target:${localInputDigest(targetId(3))}`,
              {
                snapshot: {
                  protocol_version: 3,
                  learning_language: "en",
                  domain: "reading-target",
                  target: targetId(3),
                },
                completed: true,
                head: "10000000-0000-4000-8000-000000000003",
                data: { cycle: 0 },
              },
            ),
          ],
        });
      });
    }
    request.mockClear();
    if (!blocked) {
      await act(async () => session.actions.advance(async () => false));
      await flush();
      expect(session.data.current?.id).toBe("entry:1");
      expect(session.data.currentCompleted).toBe(false);
    }
    await act(async () => session.actions.advance(async () => true));
    await flush();
    if (blocked) {
      expect(session.data.completed).toBe(true);
      expect(session.data.current?.id).toBe("entry:1");
      expect(request.mock.calls.some(([url]) => url.includes("/tasks?"))).toBe(
        true,
      );
    } else {
      expect(session.data.current?.id).toBe("entry:3");
      expect(request).not.toHaveBeenCalled();
    }
  },
);

it("revokes retained browsing on restriction or withdrawal even when the selected occurrence stays mounted", async () => {
  const browse = entry(2);
  browse.task.eligible = false;
  availableEntries = [browse];
  await act(async () => session.actions.refresh());
  await flush();
  await act(async () => session.actions.select(session.data.items[0]));
  await flush();
  expect(session.data.retainedBrowseEntry?.id).toBe(browse.id);

  const context = await local.runtime.context();
  const id = `reading-target:${localInputDigest(targetId(2))}`;
  await act(async () => {
    await context.commit({
      origin: "remote",
      upserts: [
        projectedRecord("review-items", id, {
          snapshot: { protocol_version: 3, learning_language: "en" },
          data: { cycle: 0 },
          failure: "restricted",
        }),
      ],
    });
  });
  await flush();
  expect(session.data.current?.id).toBe(browse.id);
  expect(session.data.retainedBrowseEntry).toBeUndefined();
  await act(async () => {
    await context.commit({
      origin: "remote",
      removals: [{ collection: "review-items", id }],
    });
  });
  await flush();
  expect(session.data.retainedBrowseEntry?.id).toBe(browse.id);
  availableEntries = [];
  await act(async () => session.actions.refresh());
  await flush();
  expect(session.data.current?.id).toBe(browse.id);
  expect(session.data.retainedBrowseEntry).toBeUndefined();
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
