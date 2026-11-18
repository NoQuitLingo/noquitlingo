import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createCurrentActivityTestProbe } from "@lumoralingo/shared/current-activity";

const apiMocks = vi.hoisted(() => ({
  apiGet: vi.fn(),
  cachedOcrRead: vi.fn(async () => ({ status: "ready" })),
  invalidateCache: vi.fn(async () => true),
  apiPost: vi.fn(async () => ({ status: "completed" })),
  contentProgressApi: {
    getProgress: vi.fn(),
  },
  contentOcrApi: {
    getStatus: vi.fn(),
    scan: vi.fn(),
    startItemJob: vi.fn(),
    getItemJob: vi.fn(),
  },
}));

vi.mock("@lumoralingo/api", () => apiMocks);
vi.mock("../../lib/mobilePageOcrCache", () => ({
  readMobilePageOcr: apiMocks.cachedOcrRead,
}));
vi.mock("../../lib/mobileClientCache", () => ({
  getMobileClientCache: () => ({ invalidate: apiMocks.invalidateCache }),
}));

import {
  getComicOcrItemJob,
  getComicOcrStatus,
  getPdfBundle,
  getPdfOcrStatus,
  getPdfProgress,
  refreshVisualReadingIndex,
  resetMobileOcrRuntime,
  resetMobileComicOcrRuntime,
  scanPdfOcrPage,
  subscribeComicOcrItemJobs,
  type ContentOcrJobResponse,
  scanComicOcrPage,
  startComicOcrItemJob,
} from "./comicApi";

const activityProbe = createCurrentActivityTestProbe();
const subscriptions: Array<() => void> = [];
const job = (
  status: ContentOcrJobResponse["status"],
): ContentOcrJobResponse => ({
  job_id: 17,
  source_id: "comic:book-one:0",
  source_type: "comic",
  scope: "item",
  trigger: "manual_item_batch",
  status,
  total_targets: 4,
  processed_targets: 1,
  ready_targets: 1,
  no_text_targets: 0,
  failed_targets: 0,
  progress_percent: 25,
  created_at: "2026-09-05T00:00:00Z",
  updated_at: "2026-09-05T00:00:00Z",
});

describe("mobile comic api", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetMobileOcrRuntime();
    activityProbe.clear();
    vi.clearAllMocks();
  });
  afterEach(() => {
    for (const unsubscribe of subscriptions.splice(0)) unsubscribe();
    resetMobileOcrRuntime();
    activityProbe.clear();
    vi.useRealTimers();
  });

  it("retires late comic work and polling while PDF observation continues", async () => {
    apiMocks.contentOcrApi.scan.mockResolvedValue({ status: "queued" });
    apiMocks.contentOcrApi.getStatus.mockResolvedValue({ status: "ready" });
    apiMocks.contentOcrApi.getItemJob.mockResolvedValue({
      job: job("processing"),
    });
    await scanComicOcrPage("comic:book-one:0", 1);
    await scanPdfOcrPage("pdf:reference:0", 1);
    await getComicOcrItemJob("comic:book-one:0");
    let release!: (value: unknown) => void;
    apiMocks.contentOcrApi.scan.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    const late = scanComicOcrPage("comic:late:0", 2);
    const rejected = expect(late).rejects.toMatchObject({ name: "AbortError" });
    resetMobileComicOcrRuntime();
    release({ status: "queued" });
    await rejected;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(apiMocks.contentOcrApi.getStatus).toHaveBeenCalledTimes(1);
    expect(apiMocks.contentOcrApi.getStatus).toHaveBeenCalledWith(
      "pdf:reference:0",
      expect.anything(),
      undefined,
    );
    expect(apiMocks.contentOcrApi.getItemJob).toHaveBeenCalledTimes(1);
  });

  it("keeps one item poll owner through slow reads and publishes terminal results", async () => {
    const listener = vi.fn();
    subscriptions.push(subscribeComicOcrItemJobs(listener));
    apiMocks.contentOcrApi.getItemJob.mockResolvedValueOnce({
      job: job("processing"),
    });
    await getComicOcrItemJob("comic:book-one:0");
    let resolve!: (value: { job: ContentOcrJobResponse }) => void;
    apiMocks.contentOcrApi.getItemJob.mockImplementation(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    await vi.advanceTimersByTimeAsync(2_000);
    const shared = getComicOcrItemJob("comic:book-one:0");
    await vi.advanceTimersByTimeAsync(6_000);
    expect(apiMocks.contentOcrApi.getItemJob).toHaveBeenCalledTimes(2);
    resolve({ job: job("processing") });
    await shared;
    apiMocks.contentOcrApi.getItemJob.mockResolvedValue({
      job: job("completed"),
    });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(apiMocks.contentOcrApi.getItemJob).toHaveBeenCalledTimes(3);
    expect(listener).toHaveBeenLastCalledWith({
      kind: "job",
      sourceId: "comic:book-one:0",
      job: expect.objectContaining({ status: "completed" }),
    });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(apiMocks.contentOcrApi.getItemJob).toHaveBeenCalledTimes(3);
  });

  it("shares an in-flight page poll with the reader and stops on completion", async () => {
    apiMocks.contentOcrApi.scan.mockResolvedValue({ status: "queued" });
    await scanComicOcrPage("comic:book-one:0", 3);
    let resolve!: (value: { status: string }) => void;
    apiMocks.contentOcrApi.getStatus.mockImplementation(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    await vi.advanceTimersByTimeAsync(1000);
    const reader = getComicOcrStatus("comic:book-one:0", 3);
    await vi.advanceTimersByTimeAsync(6000);
    expect(apiMocks.contentOcrApi.getStatus).toHaveBeenCalledTimes(1);
    resolve({ status: "ready" });
    await reader;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(apiMocks.contentOcrApi.getStatus).toHaveBeenCalledTimes(1);
  });

  it("retries a transient background page failure without multiplying timers", async () => {
    apiMocks.contentOcrApi.scan.mockResolvedValue({ status: "queued" });
    apiMocks.contentOcrApi.getStatus
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue({ status: "ready" });
    await scanComicOcrPage("comic:book-one:0", 3);
    await vi.advanceTimersByTimeAsync(1000);
    expect(apiMocks.contentOcrApi.getStatus).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(5000);
    expect(apiMocks.contentOcrApi.getStatus).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(apiMocks.contentOcrApi.getStatus).toHaveBeenCalledTimes(2);
  });

  it("coalesces default page reads without sharing explicit cancellation or revisions", async () => {
    const resolves: Array<(value: { status: string }) => void> = [];
    apiMocks.contentOcrApi.getStatus.mockImplementation(
      () => new Promise((resolve) => resolves.push(resolve)),
    );
    const first = getComicOcrStatus("comic:book-one:0", 1);
    const same = getComicOcrStatus("comic:book-one:0", 1);
    const controller = new AbortController();
    const isolated = getComicOcrStatus("comic:book-one:0", 1, undefined, {
      signal: controller.signal,
    });
    const revision = getPdfOcrStatus("pdf:book-one:0", 1, "sha256:revision");
    expect(apiMocks.contentOcrApi.getStatus).toHaveBeenCalledTimes(3);
    controller.abort();
    const cancelled = expect(isolated).rejects.toMatchObject({
      name: "AbortError",
    });
    for (const resolve of resolves) resolve({ status: "missing" });
    await Promise.all([first, same, revision, cancelled]);
    apiMocks.contentOcrApi.getStatus.mockResolvedValue({ status: "missing" });
    await getComicOcrStatus("comic:book-one:0", 1);
    expect(apiMocks.contentOcrApi.getStatus).toHaveBeenCalledTimes(4);
  });

  it("drops previous-account results and does not let old cleanup delete a new request", async () => {
    const listener = vi.fn();
    subscriptions.push(subscribeComicOcrItemJobs(listener));
    const resolves: Array<(value: { job: ContentOcrJobResponse }) => void> = [];
    apiMocks.contentOcrApi.getItemJob.mockImplementation(
      () => new Promise((resolve) => resolves.push(resolve)),
    );
    const old = getComicOcrItemJob("comic:book-one:0");
    resetMobileOcrRuntime();
    const next = getComicOcrItemJob("comic:book-one:0");
    const aborted = expect(old).rejects.toMatchObject({ name: "AbortError" });
    resolves[0]({ job: job("processing") });
    await aborted;
    const shared = getComicOcrItemJob("comic:book-one:0");
    expect(apiMocks.contentOcrApi.getItemJob).toHaveBeenCalledTimes(2);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenLastCalledWith({ kind: "reset" });
    resolves[1]({ job: job("completed") });
    await Promise.all([next, shared]);
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("notifies subscribers when a job is no longer present", async () => {
    const listener = vi.fn();
    subscriptions.push(subscribeComicOcrItemJobs(listener));
    apiMocks.contentOcrApi.getItemJob.mockResolvedValue({ job: null });
    await getComicOcrItemJob("comic:book-one:0");
    expect(listener).toHaveBeenCalledWith({
      kind: "job",
      sourceId: "comic:book-one:0",
      job: null,
    });
  });

  it("refreshes the visual-reading index through the public endpoint", async () => {
    await refreshVisualReadingIndex();

    expect(apiMocks.apiPost).toHaveBeenCalledWith(
      "/api/content/index/refresh?scope=visual-reading&wait=true",
      {},
    );
  });

  it("checks OCR status for a comic page through the shared content OCR API", async () => {
    const abortController = new AbortController();
    apiMocks.contentOcrApi.getStatus.mockResolvedValue({ status: "missing" });

    await getComicOcrStatus("comic:book-one:0", 7, undefined, {
      signal: abortController.signal,
    });

    expect(apiMocks.contentOcrApi.getStatus).toHaveBeenCalledWith(
      "comic:book-one:0",
      { kind: "page", id: "7" },
      { signal: abortController.signal },
    );
  });

  it("loads PDF bundles and progress through PDF source type contracts", async () => {
    apiMocks.apiGet.mockResolvedValue({ source_type: "pdf" });
    apiMocks.contentProgressApi.getProgress.mockResolvedValue({
      anchor: { kind: "page", index: 2 },
    });
    apiMocks.contentOcrApi.getStatus.mockResolvedValue({ status: "ready" });

    const documentRevision = `sha256:${"a".repeat(64)}`;
    await getPdfBundle("pdf:book-one:0");
    await getPdfProgress("pdf:book-one:0", documentRevision);
    await getPdfOcrStatus("pdf:book-one:0", 4, documentRevision);

    expect(apiMocks.apiGet).toHaveBeenCalledWith(
      "/api/content/bundle?source_id=pdf%3Abook-one%3A0",
    );
    expect(apiMocks.contentProgressApi.getProgress).toHaveBeenCalledWith(
      "pdf",
      "pdf:book-one:0",
      documentRevision,
    );
    expect(apiMocks.cachedOcrRead).toHaveBeenCalledWith(
      "pdf:book-one:0",
      4,
      documentRevision,
      expect.objectContaining({ onCached: expect.any(Function) }),
    );
  });

  it("scans a comic page and starts item OCR jobs through shared content OCR API", async () => {
    apiMocks.contentOcrApi.scan.mockResolvedValue({ status: "ready" });
    apiMocks.contentOcrApi.startItemJob.mockResolvedValue({
      job_id: 17,
      source_id: "comic:book-one:0",
      source_type: "comic",
      scope: "item",
      trigger: "manual_item_batch",
      status: "queued",
      total_targets: 4,
      processed_targets: 0,
      ready_targets: 0,
      no_text_targets: 0,
      failed_targets: 0,
      progress_percent: 0,
    });
    apiMocks.contentOcrApi.getItemJob.mockResolvedValue({ job: null });

    await scanComicOcrPage("comic:book-one:0", 3);
    await startComicOcrItemJob("comic:book-one:0");
    await getComicOcrItemJob("comic:book-one:0");

    expect(apiMocks.contentOcrApi.scan).toHaveBeenCalledWith(
      "comic:book-one:0",
      { kind: "page", id: "3", index: 3 },
      undefined,
      { force: true },
    );
    expect(apiMocks.contentOcrApi.startItemJob).toHaveBeenCalledWith(
      "comic:book-one:0",
      { force: true },
    );
    expect(apiMocks.contentOcrApi.getItemJob).toHaveBeenCalledWith(
      "comic:book-one:0",
      undefined,
    );
  });
});
