import { beforeEach, describe, expect, it, vi } from "vitest";

const apiMocks = vi.hoisted(() => ({
  apiGet: vi.fn(),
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

import {
  getComicOcrItemJob,
  getComicOcrStatus,
  getPdfBundle,
  getPdfOcrStatus,
  getPdfProgress,
  refreshVisualReadingIndex,
  scanComicOcrPage,
  startComicOcrItemJob,
} from "./comicApi";

describe("mobile comic api", () => {
  beforeEach(() => {
    vi.clearAllMocks();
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
    expect(apiMocks.contentOcrApi.getStatus).toHaveBeenCalledWith(
      "pdf:book-one:0",
      { kind: "page", id: "4" },
      undefined,
      { documentRevision },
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
