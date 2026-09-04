import { beforeEach, describe, expect, it, vi } from "vitest";

const { apiGetMock, apiPostMock } = vi.hoisted(() => ({
  apiGetMock: vi.fn(),
  apiPostMock: vi.fn(),
}));

vi.mock("../auth", () => ({
  apiGet: apiGetMock,
  apiPost: apiPostMock,
}));

import { contentOcrApi } from "./contentOcr";

describe("contentOcrApi", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("requests current page OCR status with encoded target parameters", async () => {
    apiGetMock.mockResolvedValue({ status: "missing" });

    await contentOcrApi.getStatus("comic:book one:0", {
      kind: "page",
      id: "12",
    });

    expect(apiGetMock).toHaveBeenCalledWith(
      "/api/content/ocr?source_id=comic%3Abook%20one%3A0&target_kind=page&target_id=12",
      undefined,
    );
  });

  it("posts manual current-target OCR scans", async () => {
    const target = { kind: "page" as const, id: "2", index: 2 };
    apiPostMock.mockResolvedValue({ status: "ready" });

    await contentOcrApi.scan("comic:book-one:0", target, undefined, {
      force: true,
    });

    expect(apiPostMock).toHaveBeenCalledWith(
      "/api/content/ocr/scan",
      {
        source_id: "comic:book-one:0",
        target,
        trigger: "manual_current_target",
        force: true,
      },
      undefined,
    );
  });

  it("binds PDF OCR requests to the expected document revision", async () => {
    const documentRevision = `sha256:${"a".repeat(64)}`;
    const target = { kind: "page" as const, id: "2", index: 2 };
    apiGetMock.mockResolvedValue({ status: "missing" });
    apiPostMock.mockResolvedValue({ status: "ready" });

    await contentOcrApi.getStatus("pdf:book-one:0", target, undefined, {
      documentRevision,
    });
    await contentOcrApi.scan("pdf:book-one:0", target, undefined, {
      force: true,
      documentRevision,
    });

    expect(apiGetMock).toHaveBeenCalledWith(
      `/api/content/ocr?source_id=pdf%3Abook-one%3A0&target_kind=page&target_id=2&document_revision=${encodeURIComponent(documentRevision)}`,
      undefined,
    );
    expect(apiPostMock).toHaveBeenCalledWith(
      "/api/content/ocr/scan",
      {
        source_id: "pdf:book-one:0",
        document_revision: documentRevision,
        target,
        trigger: "manual_current_target",
        force: true,
      },
      undefined,
    );
  });

  it("starts and reads item OCR jobs", async () => {
    apiPostMock.mockResolvedValue({ job_id: 4, status: "queued" });
    apiGetMock.mockResolvedValue({ job: { job_id: 4, status: "queued" } });

    await contentOcrApi.startItemJob("comic:book-one:0", { force: true });
    await contentOcrApi.getItemJob("comic:book one:0");

    expect(apiPostMock).toHaveBeenCalledWith("/api/content/ocr/jobs", {
      source_id: "comic:book-one:0",
      scope: "item",
      trigger: "manual_item_batch",
      force: true,
    });
    expect(apiGetMock).toHaveBeenCalledWith(
      "/api/content/ocr/jobs?source_id=comic%3Abook%20one%3A0&scope=item",
      undefined,
    );
  });
});
