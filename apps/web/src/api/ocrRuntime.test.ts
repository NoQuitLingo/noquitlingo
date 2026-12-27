import { afterEach, beforeEach, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  epoch: 0,
  tasks: new Set<string>(),
  get: vi.fn(),
  post: vi.fn(),
  invalidate: vi.fn(),
  completed: vi.fn(),
}));
vi.mock("./auth", () => ({
  apiGet: state.get,
  apiPost: state.post,
  apiPut: vi.fn(),
}));
vi.mock("./pageOcrCache", () => ({
  readWebPageOcr: vi.fn(),
  invalidateWebOcrResults: state.invalidate,
  captureWebOcrRuntime: () => {
    const epoch = state.epoch;
    return {
      isCurrent: () => epoch === state.epoch,
      assert: () => {
        if (epoch !== state.epoch) throw new Error("obsolete");
      },
    };
  },
}));
vi.mock("@noquitlingo/shared/current-activity", () => ({
  getSemanticBackgroundTasks: () => Array.from(state.tasks, (id) => ({ id })),
  visualActivity: {
    ocrStarted: ({ taskId }: { taskId: string }) => state.tasks.add(taskId),
    ocrProgress: vi.fn(),
    ocrCompleted: ({ taskId }: { taskId: string }) => {
      state.completed(taskId);
      state.tasks.delete(taskId);
    },
    ocrFailed: ({ taskId }: { taskId: string }) => state.tasks.delete(taskId),
  },
}));

import {
  scanComicOcrPage,
  startComicOcrItemJob,
  getComicOcrItemJob,
  resetWebComicOcrRuntime,
} from "./comic";
import { scanPdfOcrPage } from "./pdf";

beforeEach(() => {
  vi.useFakeTimers();
  state.epoch++;
  state.tasks.clear();
  vi.clearAllMocks();
});
afterEach(() => {
  state.epoch++;
  vi.clearAllTimers();
  vi.useRealTimers();
});

it("retires late comic scans and poll timers while PDF polling continues", async () => {
  state.post.mockImplementation(
    async (_path: string, body: { source_id: string }) => ({
      source_id: body.source_id,
      status: "queued",
    }),
  );
  await scanComicOcrPage("comic:same:0", 0);
  await scanPdfOcrPage("pdf:same:0", 0, "legacy-revision");
  let release!: (value: unknown) => void;
  state.post.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  const late = scanComicOcrPage("comic:late:0", 1);
  const rejected = expect(late).rejects.toMatchObject({ name: "AbortError" });
  resetWebComicOcrRuntime();
  release({ source_id: "comic:late:0", status: "queued" });
  await rejected;
  state.get.mockResolvedValue({ source_id: "pdf:same:0", status: "ready" });
  await vi.advanceTimersByTimeAsync(10_000);
  expect(state.get).toHaveBeenCalledTimes(1);
  expect(state.get.mock.calls[0][0]).toContain("pdf");
});

it.each(["comic", "pdf"])(
  "%s retires a late poll without deleting the replacement account's same-page owner",
  async (kind) => {
    const source = `${kind}:same:0`;
    const scan = () =>
      kind === "comic"
        ? scanComicOcrPage(source, 0)
        : scanPdfOcrPage(source, 0, "legacy-revision");
    state.post.mockResolvedValue({ source_id: source, status: "queued" });
    await scan();
    let release!: (value: unknown) => void;
    state.get.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    await vi.advanceTimersByTimeAsync(1000);
    expect(state.get).toHaveBeenCalledTimes(1);
    // Auth owns task reset. ABA must retire the old owner even on identical IDs.
    state.epoch += 2;
    state.tasks.clear();
    await scan();
    release({ source_id: source, status: "ready" });
    await vi.advanceTimersByTimeAsync(0);
    expect(state.completed).not.toHaveBeenCalled();
    state.get.mockResolvedValue({ source_id: source, status: "ready" });
    await vi.advanceTimersByTimeAsync(1000);
    expect(state.get).toHaveBeenCalledTimes(2);
    expect(state.completed).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(state.get).toHaveBeenCalledTimes(2);
  },
);

it.each(["completed", "failed", "cancelled"])(
  "invalidates completed-page projections when a tracked item becomes %s",
  async (status) => {
    const job = {
      job_id: 77,
      source_id: "comic:item:0",
      source_type: "comic",
      status: "processing",
      progress_percent: 50,
    };
    state.post.mockResolvedValue(job);
    await startComicOcrItemJob(job.source_id);
    state.get.mockResolvedValue({ job: { ...job, status } });
    await getComicOcrItemJob(job.source_id);
    expect(state.invalidate).toHaveBeenCalledOnce();
    await getComicOcrItemJob(job.source_id);
    expect(state.invalidate).toHaveBeenCalledOnce();
  },
);
