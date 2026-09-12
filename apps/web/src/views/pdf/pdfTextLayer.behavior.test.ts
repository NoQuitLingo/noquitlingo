import { beforeEach, describe, expect, it, vi } from "vitest";

const pdfjsMocks = vi.hoisted(() => ({
  renderTask: { promise: Promise.resolve(), cancel: vi.fn() },
  hasLegacyRenderer: true,
  renderTextLayer: vi.fn(),
  TextLayer: vi.fn(),
}));

vi.mock("pdfjs-dist", () => ({
  get renderTextLayer() {
    return pdfjsMocks.hasLegacyRenderer
      ? pdfjsMocks.renderTextLayer
      : undefined;
  },
  get TextLayer() {
    return pdfjsMocks.TextLayer;
  },
}));

import { renderPdfTextLayer } from "./pdfTextLayer";

describe("renderPdfTextLayer", () => {
  beforeEach(() => {
    pdfjsMocks.hasLegacyRenderer = true;
    pdfjsMocks.renderTask.cancel.mockClear();
    pdfjsMocks.renderTextLayer.mockReset();
    pdfjsMocks.renderTextLayer.mockReturnValue(pdfjsMocks.renderTask);
    pdfjsMocks.TextLayer.mockReset();
  });

  it("clears and renders a PDF.js text layer", async () => {
    const container = document.createElement("div");
    container.append(document.createElement("span"));
    const textContentSource = { items: [{ str: "byte pair encoding" }] };
    const viewport = { width: 300, height: 100 };

    pdfjsMocks.renderTextLayer.mockImplementation(
      ({ container: target }: { container: HTMLElement }) => {
        target.append(document.createElement("span"));
        return pdfjsMocks.renderTask;
      },
    );

    const task = await renderPdfTextLayer({
      container,
      textContentSource,
      viewport,
    });
    await task?.promise;

    expect(container).toHaveClass("textLayer");
    expect(container.childElementCount).toBe(1);
    expect(pdfjsMocks.renderTextLayer).toHaveBeenCalledWith({
      container,
      textContentSource,
      viewport,
    });
    await expect(task?.promise).resolves.toBeUndefined();
    task?.cancel?.();
    expect(pdfjsMocks.renderTask.cancel).toHaveBeenCalledTimes(1);
  });

  it("falls back to selectable spans when PDF.js TextLayer renders no nodes", async () => {
    pdfjsMocks.hasLegacyRenderer = false;
    pdfjsMocks.TextLayer.mockImplementation(function TextLayerMock(this: {
      render: () => Promise<void>;
    }) {
      this.render = () => Promise.resolve();
    });
    const container = document.createElement("div");
    const textContentSource = {
      items: [
        {
          str: "opaque",
          width: 60,
          height: 12,
          transform: [1, 0, 0, 1, 30, 80],
        },
        {
          str: "panel",
          width: 44,
          height: 12,
          transform: [1, 0, 0, 1, 96, 80],
        },
      ],
    };
    const viewport = { width: 300, height: 100 };

    const task = await renderPdfTextLayer({
      container,
      textContentSource,
      viewport,
    });
    await task?.promise;

    expect(container).toHaveTextContent("opaque panel");
    expect(container.querySelectorAll("span")).toHaveLength(2);
    expect(container.querySelector("span")).toHaveStyle({
      position: "absolute",
    });
  });
});
