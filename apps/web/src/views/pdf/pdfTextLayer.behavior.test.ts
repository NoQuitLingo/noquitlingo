import { beforeEach, describe, expect, it, vi } from "vitest";

const pdfjsMocks = vi.hoisted(() => ({
  renderTask: { promise: Promise.resolve(), cancel: vi.fn() },
  renderTextLayer: vi.fn(),
}));

vi.mock("pdfjs-dist", () => ({
  renderTextLayer: pdfjsMocks.renderTextLayer,
}));

import { renderPdfTextLayer } from "./pdfTextLayer";

describe("renderPdfTextLayer", () => {
  beforeEach(() => {
    pdfjsMocks.renderTask.cancel.mockClear();
    pdfjsMocks.renderTextLayer.mockReset();
    pdfjsMocks.renderTextLayer.mockReturnValue(pdfjsMocks.renderTask);
  });

  it("clears and renders a PDF.js text layer", async () => {
    const container = document.createElement("div");
    container.append(document.createElement("span"));
    const textContentSource = { items: [{ str: "byte pair encoding" }] };
    const viewport = { width: 300, height: 100 };

    const task = await renderPdfTextLayer({ container, textContentSource, viewport });

    expect(container).toHaveClass("textLayer");
    expect(container.childElementCount).toBe(0);
    expect(pdfjsMocks.renderTextLayer).toHaveBeenCalledWith({
      container,
      textContentSource,
      viewport,
    });
    expect(task).toBe(pdfjsMocks.renderTask);
  });
});
