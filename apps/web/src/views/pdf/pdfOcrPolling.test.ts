import { describe, expect, it, vi } from "vitest";

const pdfApiMocks = vi.hoisted(() => ({
  getPdfOcrStatus: vi.fn(),
}));

vi.mock("../../api/pdf", () => pdfApiMocks);

import { waitForPdfOcrTerminal } from "./pdfOcrPolling";

const DOCUMENT_REVISION = `sha256:${"a".repeat(64)}`;

describe("waitForPdfOcrTerminal", () => {
  it("polls queued OCR until a terminal revision-bound result", async () => {
    const queued = {
      status: "queued",
      source_id: "pdf:book:0",
      target: { kind: "page", id: "2", index: 2 },
    };
    const ready = {
      status: "ready",
      source_id: "pdf:book:0",
      target: { kind: "page", id: "2", index: 2 },
      result: { document_revision: DOCUMENT_REVISION },
    };
    pdfApiMocks.getPdfOcrStatus
      .mockResolvedValueOnce(queued)
      .mockResolvedValueOnce(ready);
    const onStatus = vi.fn();

    const response = await waitForPdfOcrTerminal(
      "pdf:book:0",
      2,
      DOCUMENT_REVISION,
      { intervalMs: 1, onStatus },
    );

    expect(response).toBe(ready);
    expect(onStatus).toHaveBeenCalledWith(queued);
    expect(pdfApiMocks.getPdfOcrStatus).toHaveBeenCalledTimes(2);
  });

  it("aborts queued polling when the reader target changes", async () => {
    pdfApiMocks.getPdfOcrStatus.mockResolvedValue({
      status: "queued",
      source_id: "pdf:book:0",
      target: { kind: "page", id: "2", index: 2 },
    });
    const controller = new AbortController();
    const polling = waitForPdfOcrTerminal("pdf:book:0", 2, DOCUMENT_REVISION, {
      intervalMs: 1000,
      signal: controller.signal,
    });
    await Promise.resolve();
    controller.abort();

    await expect(polling).rejects.toMatchObject({ name: "AbortError" });
  });
});
