import { afterEach, expect, it, vi } from "vitest";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { createCacheScope } from "../../clientCache/identity";
import { createIndexedDbLocalDataStorage } from "../indexedDbStorage";
import { LocalDataRuntime } from "../runtime";
import {
  projectReviewWorkspacePage,
  reviewWorkspaceResource,
} from "./reviewWorkspace";
import { projectedRecord } from "../records";
import { localInputDigest } from "../identity";
import { readLearningTaskStates } from "./learning";
import { readPodcastTaskStates } from "./podcastClips";

const cleanup: (() => void)[] = [];
afterEach(() => {
  cleanup.splice(0).forEach((dispose) => dispose());
  vi.unstubAllGlobals();
});
const targetId = (id: number) =>
  `00000000-0000-4000-8000-${String(id).padStart(12, "0")}`;
const source = (id: string) => ({
  id,
  title: id,
  cover_url: null,
  index_initial: "B",
  sort_key: id,
  unit_count: 1,
  entry_count: 2,
  eligible_task_count: 1,
});
const book = (id: string, size = 1) => ({
  ...source(id),
  unit_count: size,
  entry_count: size * 2,
  eligible_task_count: size,
  units: Array.from({ length: size }, (_, index) => ({
    id: `${id}:chapter:${index}`,
    source_id: id,
    source_title: id,
    title: `Chapter ${index}`,
    source_type: "epub",
    unit_index: index,
    cover_url: null,
    revision: "v1",
    entry_count: 2,
    eligible_task_count: 1,
    preview: "Saved context.",
  })),
});
const page = (ids: string[], cursor: string | null, version = "first") => ({
  items: ids.map(source),
  total_count: 3,
  entry_count: 6,
  eligible_task_count: 3,
  next_cursor: cursor,
  version,
  complete: true,
  initials: { B: 3 },
});
async function fixture() {
  vi.stubGlobal("BroadcastChannel", undefined);
  vi.stubGlobal("IDBKeyRange", IDBKeyRange);
  const storage = await createIndexedDbLocalDataStorage(new IDBFactory());
  const runtime = new LocalDataRuntime(async () => storage);
  runtime.setAvailable(false);
  runtime.setScope(createCacheScope("https://review.test", "a"));
  const context = await runtime.context();
  cleanup.push(() => runtime.dispose());
  const request = vi.fn(async (_path: string) =>
    Response.json(page(["book:1", "book:2"], "next")),
  );
  const resource = (size: number) =>
    reviewWorkspaceResource(
      request,
      "sources",
      { category: "reading", query: "fox" },
      size,
      2,
    );
  return { runtime, context, request, resource };
}

it("pages complete books and reconciles nested and off-page chapter counts", async () => {
  const f = await fixture();
  const books = [book("book:1", 105), book("book:2")];
  const tasks = [
    { source_id: "book:1", unit_id: "book:1:chapter:104" },
    { source_id: "book:2", unit_id: "book:2:chapter:0" },
  ].map((owner, index) => ({
    ...owner,
    key: `reading_target:${targetId(index + 12)}`,
    kind: "reading_target",
    learning_language: "en" as const,
    item_id: targetId(index + 12),
    eligible: true,
    cycle: 0,
  }));
  await f.context.commit({
    origin: "local",
    upserts: tasks.map((task) =>
      projectedRecord(
        "review-items",
        `reading-target:${localInputDigest(task.item_id)}`,
        {
          snapshot: {
            protocol_version: 3,
            learning_language: "en",
            domain: "reading-target",
            target: task.item_id,
          },
          completed: true,
          head: "pending",
          data: { cycle: 0 },
        },
      ),
    ),
  });
  const request = vi.fn(async (path: string) => {
    const params = new URL(path, "https://review.test").searchParams;
    const next = params.has("cursor");
    const current = books[next ? 1 : 0];
    return Response.json({
      ...page([], next ? null : "next-book"),
      items: [
        {
          ...current,
          units: current.units.map((unit) => ({
            ...unit,
            private_token: "not-retainable",
          })),
        },
      ],
      total_count: 2,
      entry_count: 212,
      eligible_task_count: 106,
      contributions: tasks.map((task) => ({
        key: task.key,
        counted: true,
        task,
      })),
    });
  });
  const resource = (size: number) =>
    reviewWorkspaceResource(
      request,
      "books",
      { category: "reading", query: "needle" },
      size,
      1,
    );
  await resource(1).synchronize(f.context);
  const first = (await resource(1).read(f.context)).data!;
  expect(first).toMatchObject({
    hasMore: true,
    total_count: 2,
    entry_count: 212,
    eligible_task_count: 104,
    eligibleCountReady: true,
    retained: true,
  });
  expect(first.items).toHaveLength(1);
  expect(first.items[0].units).toHaveLength(105);
  expect(first.items[0].eligible_task_count).toBe(104);
  expect(first.items[0].units[103].eligible_task_count).toBe(1);
  expect(first.items[0].units[104].eligible_task_count).toBe(0);
  expect(first.items[0].units[0]).not.toHaveProperty("private_token");

  await resource(2).synchronize(f.context);
  const restored = (await resource(2).read(f.context)).data!;
  expect(restored.items.map((row) => row.id)).toEqual(["book:1", "book:2"]);
  expect(restored.items[0].units).toHaveLength(105);
  expect(restored.items[1].units[0].eligible_task_count).toBe(0);
  expect(restored.items[1].eligible_task_count).toBe(0);
  expect(restored.eligible_task_count).toBe(104);
  expect(restored.hasMore).toBe(false);
  expect(
    request.mock.calls.map(([path]) => {
      const url = new URL(path, "https://review.test");
      return [
        url.pathname,
        url.searchParams.get("query"),
        url.searchParams.get("limit"),
        url.searchParams.get("cursor"),
      ];
    }),
  ).toEqual([
    ["/api/review-workspace/books", "needle", "1", null],
    ["/api/review-workspace/books", "needle", "1", "next-book"],
  ]);
});

it.each(["incomplete", "foreign", "duplicate"])(
  "rejects a %s bundled chapter list",
  (failure) => {
    const current = book("book:1");
    if (failure === "incomplete") current.units = [];
    if (failure === "foreign") current.units[0].source_id = "another-book";
    if (failure === "duplicate") {
      current.units.push(current.units[0]);
      current.unit_count = 2;
    }
    expect(() =>
      projectReviewWorkspacePage("books", {
        ...page([], null),
        total_count: 1,
        items: [current],
      }),
    ).toThrow("invalid-data");
  },
);

it("extends saved windows, retains full counts and restarts changed membership", async () => {
  const f = await fixture();
  f.request.mockResolvedValueOnce(
    Response.json({
      ...page([], "next"),
      items: [
        source("book:1"),
        {
          ...source("historical:reading"),
          material_status: "unresolved",
          eligible_task_count: 0,
        },
      ],
      eligible_task_count: 2,
    }),
  );
  await f.resource(2).synchronize(f.context);
  expect(f.request.mock.calls[0][0]).not.toContain("query=");
  expect((await f.resource(2).read(f.context)).data).toMatchObject({
    total_count: 3,
    eligible_task_count: 2,
    hasMore: true,
  });
  f.request.mockResolvedValueOnce(
    Response.json({ ...page(["book:3"], null), eligible_task_count: 2 }),
  );
  await f.resource(4).synchronize(f.context);
  expect(
    (await f.resource(4).read(f.context)).data?.items.map((row) => [
      row.id,
      row.material_status,
      row.eligible_task_count,
    ]),
  ).toEqual([
    ["book:1", "canonical", 1],
    ["historical:reading", "unresolved", 0],
    ["book:3", "canonical", 1],
  ]);
  f.request.mockResolvedValueOnce(
    Response.json(page(["book:4"], null, "changed")),
  );
  await f.resource(4).synchronize({ ...f.context, refreshRequested: true });
  expect(
    (await f.resource(4).read(f.context)).data?.items.map((row) => row.id),
  ).toEqual(["book:4"]);
});

it("grows no-store windows without persisting their rows or repeating the first page", async () => {
  const f = await fixture();
  await f.resource(2).synchronize(f.context);
  f.request.mockImplementation(async (path) =>
    Response.json(
      new URL(path, "https://review.test").searchParams.has("cursor")
        ? page(["book:3"], null)
        : page(["book:1", "book:2"], "next"),
      { headers: { "cache-control": "no-store" } },
    ),
  );
  const resource = f.resource(4);
  await resource.synchronize(f.context);
  expect((await resource.read(f.context)).data).toMatchObject({
    retained: false,
    hasMore: false,
    items: [{ id: "book:1" }, { id: "book:2" }, { id: "book:3" }],
  });
  expect(
    (await f.context.query({ collection: "resource-snapshots", limit: 100 }))
      .records,
  ).toHaveLength(0);
  // Another runtime/window cannot recover non-retainable content from storage.
  expect((await f.resource(4).read(f.context)).data).toBeUndefined();
});

it("overlays a no-store entry window and subtracts an answered owner only once", async () => {
  const f = await fixture();
  const task = {
    key: `reading_target:${targetId(12)}`,
    kind: "reading_target",
    learning_language: "en" as const,
    item_id: targetId(12),
    source_id: "book:1",
    unit_id: "unit:1",
    eligible: true,
    cycle: 0,
    due_at: null,
    queue_kind: null,
  };
  const request = async () =>
    Response.json(
      {
        ...page([], null),
        items: ["word", "phrase"].map((kind) => ({
          id: kind,
          kind,
          task,
          text: kind,
          context: "A saved sentence.",
          revision: "v1",
          sentence_index: 1,
        })),
        total_count: 2,
        entry_count: 2,
        eligible_task_count: 1,
      },
      { headers: { "cache-control": "no-store" } },
    );
  const resource = reviewWorkspaceResource(
    request,
    "entries",
    { category: "reading", unit_id: "unit:1" },
    40,
  );
  await resource.synchronize(f.context);
  await f.context.commit({
    origin: "local",
    upserts: [
      projectedRecord(
        "review-items",
        `reading-target:${localInputDigest(targetId(12))}`,
        {
          snapshot: {
            protocol_version: 3,
            learning_language: "en",
            domain: "reading-target",
            target: targetId(12),
          },
          completed: true,
          head: "unconfirmed",
          data: { cycle: 0 },
        },
      ),
    ],
  });
  const result = (await resource.read(f.context)).data!;
  expect(result.retained).toBe(false);
  expect(result.eligible_task_count).toBe(0);
  expect(result.items.map((item) => item.task.eligible)).toEqual([
    false,
    false,
  ]);
  expect(result.entry_count).toBe(2);
});

it.each([false, true])(
  "reconciles off-page counts from this snapshot without double subtraction (no-store=%s)",
  async (noStore) => {
    const f = await fixture();
    const task = {
      key: `reading_target:${targetId(12)}`,
      kind: "reading_target",
      learning_language: "en" as const,
      item_id: targetId(12),
      source_id: "book:2",
      unit_id: "unit:2",
      eligible: true,
      cycle: 0,
      due_at: null,
      queue_kind: null,
    };
    await f.context.commit({
      origin: "local",
      upserts: [
        projectedRecord(
          "review-items",
          `reading-target:${localInputDigest(targetId(12))}`,
          {
            snapshot: {
              protocol_version: 3,
              learning_language: "en",
              domain: "reading-target",
              target: targetId(12),
            },
            completed: true,
            head: "pending",
            data: { cycle: 0 },
          },
        ),
      ],
    });
    let counted = true;
    const request = vi.fn(async (path: string) => {
      expect(
        new URL(path, "https://review.test").searchParams.getAll(
          "probe_task_keys",
        ),
      ).toEqual([`reading_target:${targetId(12)}`]);
      return Response.json(
        {
          ...page(["book:1", "book:2"], "next", counted ? "before" : "after"),
          eligible_task_count: counted ? 3 : 2,
          items: [
            source("book:1"),
            { ...source("book:2"), eligible_task_count: counted ? 1 : 0 },
          ],
          contributions: [
            { key: task.key, counted, task: counted ? task : null },
          ],
        },
        noStore ? { headers: { "cache-control": "no-store" } } : undefined,
      );
    });
    const resource = reviewWorkspaceResource(
      request,
      "sources",
      { category: "reading" },
      2,
      2,
    );
    await resource.synchronize(f.context);
    expect((await resource.read(f.context)).data).toMatchObject({
      eligibleCountReady: true,
      eligible_task_count: 2,
      items: [{ eligible_task_count: 1 }, { eligible_task_count: 0 }],
    });
    counted = false;
    await resource.synchronize({ ...f.context, refreshRequested: true });
    expect((await resource.read(f.context)).data?.eligible_task_count).toBe(2);
  },
);

it("probes local owners in bounded batches and restarts when the count version changes", async () => {
  const f = await fixture();
  await f.context.commit({
    origin: "local",
    upserts: Array.from({ length: 101 }, (_, index) => {
      const key = `reading_target:${targetId(index + 1)}`;
      return projectedRecord(
        "review-items",
        `review:accepted:${key}`,
        { key, transition: index + 1, operation: "accepted" },
        { parent: "review:accepted" },
      );
    }),
  });
  let calls = 0;
  const request = vi.fn(async (path: string) => {
    const params = new URL(path, "https://review.test").searchParams;
    const keys = params.getAll("probe_task_keys");
    expect(keys.length).toBeLessThanOrEqual(100);
    calls++;
    return Response.json({
      ...page(["book:1"], null, calls === 1 ? "old" : "changed"),
      contributions: keys.map((key) => ({ key, counted: false, task: null })),
    });
  });
  const resource = reviewWorkspaceResource(
    request,
    "sources",
    { category: "reading" },
    2,
    2,
  );
  await resource.synchronize(f.context);
  expect(request).toHaveBeenCalledTimes(4);
  expect((await resource.read(f.context)).data).toMatchObject({
    version: "changed",
    eligibleCountReady: true,
    eligible_task_count: 3,
  });
});

it("leaves an unproven offline count unresolved instead of calling it complete", async () => {
  const f = await fixture();
  const resource = f.resource(2);
  await resource.synchronize(f.context);
  await f.context.commit({
    origin: "local",
    upserts: [
      projectedRecord(
        "review-items",
        `reading-target:${localInputDigest(targetId(12))}`,
        {
          snapshot: {
            protocol_version: 3,
            learning_language: "en",
            domain: "reading-target",
            target: targetId(12),
          },
          completed: true,
          head: "pending",
          data: { cycle: 0 },
        },
      ),
    ],
  });
  expect((await resource.read(f.context)).data).toMatchObject({
    eligibleCountReady: false,
    eligible_task_count: 3,
  });
  expect(await resource.isSynchronizationComplete!(f.context)).toBe(false);
});

it("preserves acknowledgement watermarks across preparation and ignores another clip's pending head", async () => {
  const f = await fixture();
  await f.context.commit({
    origin: "local",
    upserts: [
      projectedRecord(
        "review-items",
        `review:accepted:reading_target:${targetId(12)}`,
        {
          key: `reading_target:${targetId(12)}`,
          transition: 20,
          operation: "accepted",
        },
        { parent: "review:accepted" },
      ),
      projectedRecord(
        "review-items",
        "review:accepted:podcast_clip:13",
        { key: "podcast_clip:13", transition: 21, operation: "clip-answer" },
        { parent: "review:accepted" },
      ),
      projectedRecord("review-items", "clip:answer:13", {
        session_id: "local:clip",
        operation: "clip-answer",
      }),
      projectedRecord("review-sessions", "local:clip", {
        head: "another-clip-answer",
      }),
    ],
  });
  const sentence = {
    key: `reading_target:${targetId(12)}`,
    kind: "reading_target",
    learning_language: "en" as const,
    item_id: targetId(12),
    cycle: 0,
  };
  expect(await readLearningTaskStates(f.context, [sentence])).toEqual(
    new Set([sentence.key]),
  );
  expect(
    await readLearningTaskStates(f.context, [{ ...sentence, cycle: 20 }]),
  ).toEqual(new Set());
  const clip = {
    key: "podcast_clip:13",
    kind: "podcast_clip",
    item_id: 13,
    cycle: 21,
  };
  expect(await readPodcastTaskStates(f.context, [clip])).toEqual(new Set());
  expect(
    await readPodcastTaskStates(f.context, [{ ...clip, cycle: 0 }]),
  ).toEqual(new Set([clip.key]));
});

it("allows a later due cycle while retaining unconfirmed domain evidence", async () => {
  const f = await fixture();
  await f.context.commit({
    origin: "local",
    upserts: [
      projectedRecord(
        "review-items",
        `reading-target:${localInputDigest(targetId(12))}`,
        {
          snapshot: {
            protocol_version: 3,
            learning_language: "en",
            domain: "reading-target",
            target: targetId(12),
          },
          completed: true,
          head: null,
          data: { cycle: 0 },
        },
      ),
      projectedRecord("review-items", "clip:answer:13", {
        session_id: "local:clip",
        answered_at: "2026-01-02T00:00:00Z",
      }),
      projectedRecord("review-sessions", "local:clip", { head: null }),
    ],
  });
  const previous = {
    key: `reading_target:${targetId(12)}`,
    kind: "reading_target",
    learning_language: "en" as const,
    item_id: targetId(12),
    cycle: 0,
    due_at: "2026-01-01T00:00:00Z",
  };
  expect(await readLearningTaskStates(f.context, [previous])).toEqual(
    new Set([previous.key]),
  );
  expect(
    await readLearningTaskStates(f.context, [{ ...previous, cycle: 1 }]),
  ).toEqual(new Set());
  const clip = {
    key: "podcast_clip:13",
    kind: "podcast_clip",
    item_id: 13,
    queue_kind: "due",
    due_at: "2026-02-01T00:00:00Z",
  };
  expect(await readPodcastTaskStates(f.context, [clip])).toEqual(new Set());
  await f.context.commit({
    origin: "local",
    upserts: [
      projectedRecord("review-sessions", "local:clip", {
        head: "pending-answer",
      }),
    ],
  });
  expect(await readPodcastTaskStates(f.context, [clip])).toEqual(
    new Set([clip.key]),
  );
});

it.each([false, true])(
  "withdraws denied membership and can renew admission (no-store=%s)",
  async (noStore) => {
    const f = await fixture();
    await f.resource(2).synchronize(f.context);
    f.request.mockRejectedValueOnce(new Error("offline"));
    await expect(f.resource(2).synchronize(f.context)).rejects.toBeDefined();
    expect((await f.resource(2).read(f.context)).data?.items).toHaveLength(2);
    f.request.mockResolvedValueOnce(Response.json({}, { status: 403 }));
    await expect(f.resource(2).synchronize(f.context)).rejects.toBeDefined();
    await expect(f.resource(2).read(f.context)).rejects.toMatchObject({
      code: "restricted",
    });
    await expect(f.resource(2).synchronize(f.context)).rejects.toMatchObject({
      code: "restricted",
    });
    f.request.mockResolvedValueOnce(
      Response.json(
        page(["book:5"], null, "new-admission"),
        noStore ? { headers: { "cache-control": "no-store" } } : undefined,
      ),
    );
    const recovered = f.resource(2);
    await recovered.synchronize({ ...f.context, refreshRequested: true });
    expect((await recovered.read(f.context)).data?.items[0].id).toBe("book:5");
    f.request.mockResolvedValueOnce(
      Response.json(page(["book:6"], null, "durable")),
    );
    await recovered.synchronize({ ...f.context, refreshRequested: true });
    expect((await recovered.read(f.context)).data).toMatchObject({
      retained: true,
      items: [{ id: "book:6" }],
    });
  },
);

it("withdraws a retained window when its count probe is denied", async () => {
  const f = await fixture();
  const resource = f.resource(2);
  await resource.synchronize(f.context);
  await f.context.commit({
    origin: "local",
    upserts: [
      projectedRecord(
        "review-items",
        `review:accepted:reading_target:${targetId(3)}`,
        {
          key: `reading_target:${targetId(3)}`,
          transition: 5,
          operation: "accepted",
        },
        { parent: "review:accepted" },
      ),
    ],
  });
  f.request.mockResolvedValueOnce(Response.json(page(["book:1"], null)));
  f.request.mockResolvedValueOnce(Response.json({}, { status: 403 }));
  await expect(resource.synchronize(f.context)).rejects.toBeDefined();
  await expect(resource.read(f.context)).rejects.toMatchObject({
    code: "restricted",
  });
});
