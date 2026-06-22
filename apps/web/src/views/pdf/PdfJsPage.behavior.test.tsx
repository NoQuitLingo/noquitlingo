import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { PdfJsPage } from "./PdfJsPage";

const pdfTextLayerMocks = vi.hoisted(() => ({
  renderPdfTextLayer: vi.fn(),
}));

vi.mock("./pdfTextLayer", () => pdfTextLayerMocks);

const selectText = (textNode: ChildNode, start: number, end: number) => {
  const range = document.createRange();
  range.setStart(textNode, start);
  range.setEnd(textNode, end);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
};

const mockRangeRect = (rect: Partial<DOMRect>) => {
  const fullRect = {
    left: 30,
    top: 20,
    right: 130,
    bottom: 36,
    width: 100,
    height: 16,
    x: 30,
    y: 20,
    toJSON: () => ({}),
    ...rect,
  } as DOMRect;
  Object.defineProperty(Range.prototype, "getClientRects", {
    configurable: true,
    value: vi.fn(() => [fullRect] as unknown as DOMRectList),
  });
};

const mockRangeRects = (rects: Array<Partial<DOMRect>>) => {
  const fullRects = rects.map((rect) => ({
    left: 30,
    top: 20,
    right: 130,
    bottom: 36,
    width: 100,
    height: 16,
    x: 30,
    y: 20,
    toJSON: () => ({}),
    ...rect,
  })) as DOMRect[];
  Object.defineProperty(Range.prototype, "getClientRects", {
    configurable: true,
    value: vi.fn(() => fullRects as unknown as DOMRectList),
  });
};

const getClassText = (element: Element | null | undefined) => {
  const className: unknown = element ? (element as { className: unknown }).className : "";
  if (typeof className === "string") return className;
  if (className && typeof className === "object" && "baseVal" in className) {
    return String((className as { baseVal?: string }).baseVal || "");
  }
  return "";
};

describe("PdfJsPage", () => {
  beforeEach(() => {
    Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
      configurable: true,
      value: vi.fn(() => ({ canvas: document.createElement("canvas") })),
    });
    window.getSelection()?.removeAllRanges();
    vi.restoreAllMocks();
    pdfTextLayerMocks.renderPdfTextLayer.mockReset();
    pdfTextLayerMocks.renderPdfTextLayer.mockImplementation(async ({ container, textContentSource }) => {
      container.replaceChildren();
      const span = document.createElement("span");
      span.textContent = textContentSource.items.map((item: { str: string }) => item.str).join(" ");
      container.append(span);
      return { promise: Promise.resolve(), cancel: vi.fn() };
    });
  });

  it("renders the requested PDF.js page canvas and reports DOM text selections", async () => {
    const renderMock = vi.fn(() => ({ promise: Promise.resolve() }));
    const page = {
      getViewport: vi.fn(({ scale }: { scale: number }) => ({
        width: 600 * scale,
        height: 800 * scale,
      })),
      render: renderMock,
      getTextContent: vi.fn().mockResolvedValue({
        items: [
          {
            str: "opaque",
            width: 60,
            height: 14,
            transform: [1, 0, 0, 1, 120, 680],
          },
        ],
      }),
    };
    const documentProxy = {
      getPage: vi.fn().mockResolvedValue(page),
    };
    const onTextSelection = vi.fn();

    render(
      <PdfJsPage
        pdfDocument={documentProxy}
        pageNumber={1}
        scale={1.25}
        studyWords={new Set(["opaque"])}
        onTextSelection={onTextSelection}
      />,
    );

    expect(await screen.findByLabelText("PDF page 1 canvas")).toBeVisible();
    await waitFor(() => expect(renderMock).toHaveBeenCalled());
    expect(page.getViewport).toHaveBeenCalledWith({ scale: 1.25 });

    const textLayerText = await screen.findByText("opaque");
    const textLayer = textLayerText.closest(".textLayer");
    expect(textLayer).not.toBeNull();
    expect(textLayer).toHaveClass("lumora-pdf-text-layer");
    expect(textLayer).not.toHaveClass("text-transparent");

    mockRangeRect({ left: 40, top: 50, width: 80, height: 14 });
    selectText(textLayerText.firstChild!, 0, "opaque".length);
    fireEvent.mouseUp(textLayerText);

    expect(onTextSelection).toHaveBeenCalledWith(
      expect.objectContaining({
        text: "opaque",
        context: "opaque",
        pageIndex: 0,
        pageNumber: 1,
        rects: [expect.objectContaining({ left: 40, top: 50, width: 80, height: 14 })],
        menuAnchor: expect.objectContaining({ left: 80, top: 50 }),
      }),
    );
  });

  it("renders the canvas backing store at device-pixel resolution", async () => {
    Object.defineProperty(window, "devicePixelRatio", {
      configurable: true,
      value: 2,
    });
    const renderMock = vi.fn(() => ({ promise: Promise.resolve() }));
    const page = {
      getViewport: vi.fn(() => ({ width: 300, height: 400 })),
      render: renderMock,
      getTextContent: vi.fn().mockResolvedValue({
        items: [{ str: "sharp text", width: 100, height: 14, transform: [1, 0, 0, 1, 30, 70] }],
      }),
    };
    const documentProxy = { getPage: vi.fn().mockResolvedValue(page) };

    render(
      <PdfJsPage
        pdfDocument={documentProxy}
        pageNumber={1}
        scale={1}
        studyWords={new Set()}
        onTextSelection={vi.fn()}
      />,
    );

    const canvas = await screen.findByLabelText("PDF page 1 canvas");

    expect(canvas).toHaveAttribute("width", "600");
    expect(canvas).toHaveAttribute("height", "800");
    expect(canvas).toHaveStyle({ width: "300px", height: "400px" });
    expect(renderMock).toHaveBeenCalledWith(
      expect.objectContaining({
        transform: [2, 0, 0, 2, 0, 0],
      }),
    );
  });

  it("centers the rendered page and keeps the SVG overlay non-interactive", async () => {
    const page = {
      getViewport: vi.fn(({ scale }: { scale: number }) => ({
        width: 600 * scale,
        height: 800 * scale,
      })),
      render: vi.fn(() => ({ promise: Promise.resolve() })),
      getTextContent: vi.fn().mockResolvedValue({
        items: [
          {
            str: "A very long text item across the page",
            width: 420,
            height: 14,
            transform: [1, 0, 0, 1, 60, 680],
          },
        ],
      }),
    };
    const documentProxy = {
      getPage: vi.fn().mockResolvedValue(page),
    };

    render(
      <PdfJsPage
        pdfDocument={documentProxy}
        pageNumber={1}
        scale={1}
        studyWords={new Set()}
        onTextSelection={vi.fn()}
      />,
    );

    const canvas = await screen.findByLabelText("PDF page 1 canvas");
    const pageSurface = canvas.parentElement;
    expect(pageSurface).toHaveClass("mx-auto");

    await screen.findByText("A very long text item across the page");
    const textLayer = canvas.parentElement?.querySelector(".textLayer");
    const overlay = document.querySelector("svg[aria-hidden='true']");

    expect(textLayer).toHaveClass("lumora-pdf-text-layer");
    expect(textLayer).not.toHaveClass("text-transparent");
    expect(screen.getByText("A very long text item across the page")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "A very long text item across the page" })).toBeNull();
    expect(getClassText(overlay)).toContain("pointer-events-none");
    expect(getClassText(overlay)).not.toContain("hover:");
  });

  it("does not re-render the PDF page when only the render-error callback changes", async () => {
    const renderMock = vi.fn(() => ({ promise: Promise.resolve() }));
    const page = {
      getViewport: vi.fn(() => ({ width: 300, height: 100 })),
      render: renderMock,
      getTextContent: vi.fn().mockResolvedValue({
        items: [{ str: "stable text", width: 100, height: 14, transform: [1, 0, 0, 1, 30, 70] }],
      }),
    };
    const documentProxy = { getPage: vi.fn().mockResolvedValue(page) };
    const studyWords = new Set<string>();
    const onTextSelection = vi.fn();

    const { rerender } = render(
      <PdfJsPage
        pdfDocument={documentProxy}
        pageNumber={1}
        scale={1}
        studyWords={studyWords}
        onTextSelection={onTextSelection}
        onRenderError={vi.fn()}
      />,
    );

    await screen.findByText("stable text");
    expect(renderMock).toHaveBeenCalledTimes(1);

    rerender(
      <PdfJsPage
        pdfDocument={documentProxy}
        pageNumber={1}
        scale={1}
        studyWords={studyWords}
        onTextSelection={onTextSelection}
        onRenderError={vi.fn()}
      />,
    );

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(renderMock).toHaveBeenCalledTimes(1);
  });

  it("lets only rendered PDF text receive mouse targeting", async () => {
    const page = {
      getViewport: vi.fn(() => ({ width: 300, height: 100 })),
      render: vi.fn(() => ({ promise: Promise.resolve() })),
      getTextContent: vi.fn().mockResolvedValue({
        items: [{ str: "edge text", width: 90, height: 14, transform: [1, 0, 0, 1, 30, 70] }],
      }),
    };
    const documentProxy = { getPage: vi.fn().mockResolvedValue(page) };

    render(
      <PdfJsPage
        pdfDocument={documentProxy}
        pageNumber={1}
        scale={1}
        studyWords={new Set()}
        onTextSelection={vi.fn()}
      />,
    );

    const textLayerText = await screen.findByText("edge text");
    const textLayer = textLayerText.closest(".textLayer");

    expect(textLayer).toHaveClass("pointer-events-none");
    expect(textLayerText).toHaveClass("pointer-events-auto");
  });

  it("does not draw automatic study highlights on the PDF.js text layer", async () => {
    const page = {
      getViewport: vi.fn(() => ({ width: 300, height: 100 })),
      render: vi.fn(() => ({ promise: Promise.resolve() })),
      getTextContent: vi.fn().mockResolvedValue({
        items: [{ str: "language learning can happen quickly", width: 220, height: 14, transform: [1, 0, 0, 1, 30, 70] }],
      }),
    };
    const documentProxy = { getPage: vi.fn().mockResolvedValue(page) };

    render(
      <PdfJsPage
        pdfDocument={documentProxy}
        pageNumber={1}
        scale={1}
        studyWords={new Set(["happen"])}
        onTextSelection={vi.fn()}
      />,
    );

    await screen.findByText("language learning can happen quickly");

    expect(document.querySelector('[data-pdf-highlight-text="happen"][data-study-highlight="true"]')).toBeNull();
  });

  it("reports selected words and phrases from the PDF text layer", async () => {
    const page = {
      getViewport: vi.fn(() => ({ width: 300, height: 100 })),
      render: vi.fn(() => ({ promise: Promise.resolve() })),
      getTextContent: vi.fn().mockResolvedValue({
        items: [
          {
            str: "byte pair encoding",
            width: 180,
            height: 14,
            transform: [1, 0, 0, 1, 30, 70],
          },
        ],
      }),
    };
    const documentProxy = {
      getPage: vi.fn().mockResolvedValue(page),
    };
    const onTextSelection = vi.fn();

    render(
      <PdfJsPage
        pdfDocument={documentProxy}
        pageNumber={1}
        scale={1}
        studyWords={new Set(["pair"])}
        onTextSelection={onTextSelection}
      />,
    );

    const textLayerText = await screen.findByText("byte pair encoding");

    mockRangeRect({ left: 70, top: 30, width: 30, height: 12 });
    selectText(textLayerText.firstChild!, 5, 9);
    fireEvent.mouseUp(textLayerText);

    expect(onTextSelection).toHaveBeenCalledWith(
      expect.objectContaining({ text: "pair", context: "byte pair encoding" }),
    );

    onTextSelection.mockClear();
    selectText(textLayerText.firstChild!, 0, "byte pair encoding".length);
    fireEvent.mouseUp(textLayerText);

    expect(onTextSelection).toHaveBeenCalledWith(
      expect.objectContaining({ text: "byte pair encoding", context: "byte pair encoding" }),
    );
  });

  it("merges adjacent PDF text selection fragments on the same visual line", async () => {
    const page = {
      getViewport: vi.fn(() => ({ width: 300, height: 100 })),
      render: vi.fn(() => ({ promise: Promise.resolve() })),
      getTextContent: vi.fn().mockResolvedValue({
        items: [{ str: "pos embeddings is usually", width: 180, height: 14, transform: [1, 0, 0, 1, 30, 70] }],
      }),
    };
    const documentProxy = { getPage: vi.fn().mockResolvedValue(page) };
    const onTextSelection = vi.fn();

    render(
      <PdfJsPage
        pdfDocument={documentProxy}
        pageNumber={1}
        scale={1}
        studyWords={new Set()}
        onTextSelection={onTextSelection}
      />,
    );

    const textLayerText = await screen.findByText("pos embeddings is usually");
    mockRangeRects([
      { left: 30, top: 20, width: 100, height: 16 },
      { left: 145, top: 22, width: 7, height: 13 },
      { left: 145, top: 20, width: 7, height: 16 },
      { left: 150, top: 18, width: 60, height: 18 },
    ]);
    selectText(textLayerText.firstChild!, 0, "pos embeddings is usually".length);
    fireEvent.mouseUp(textLayerText);

    expect(onTextSelection).toHaveBeenCalledWith(
      expect.objectContaining({
        rects: [expect.objectContaining({ left: 30, top: 18, width: 180, height: 18 })],
      }),
    );
  });

  it("does not report text when mouseup has no PDF text selection", async () => {
    const page = {
      getViewport: vi.fn(() => ({ width: 300, height: 100 })),
      render: vi.fn(() => ({ promise: Promise.resolve() })),
      getTextContent: vi.fn().mockResolvedValue({
        items: [{ str: "byte pair encoding", width: 180, height: 14, transform: [1, 0, 0, 1, 30, 70] }],
      }),
    };
    const documentProxy = { getPage: vi.fn().mockResolvedValue(page) };
    const onTextSelection = vi.fn();

    render(
      <PdfJsPage
        pdfDocument={documentProxy}
        pageNumber={1}
        scale={1}
        studyWords={new Set()}
        onTextSelection={onTextSelection}
      />,
    );

    const textLayerText = await screen.findByText("byte pair encoding");
    fireEvent.mouseUp(textLayerText);

    expect(onTextSelection).not.toHaveBeenCalled();
  });

  it("clears an existing PDF text selection without lookup when clicking the page boundary", async () => {
    const page = {
      getViewport: vi.fn(() => ({ width: 300, height: 100 })),
      render: vi.fn(() => ({ promise: Promise.resolve() })),
      getTextContent: vi.fn().mockResolvedValue({
        items: [{ str: "boundary text", width: 120, height: 14, transform: [1, 0, 0, 1, 30, 70] }],
      }),
    };
    const documentProxy = { getPage: vi.fn().mockResolvedValue(page) };
    const onTextSelection = vi.fn();

    render(
      <PdfJsPage
        pdfDocument={documentProxy}
        pageNumber={1}
        scale={1}
        studyWords={new Set()}
        onTextSelection={onTextSelection}
      />,
    );

    const textLayerText = await screen.findByText("boundary text");
    const canvas = screen.getByLabelText("PDF page 1 canvas");

    selectText(textLayerText.firstChild!, 0, "boundary".length);
    fireEvent.mouseUp(canvas);

    expect(onTextSelection).not.toHaveBeenCalled();
    expect(window.getSelection()?.toString()).toBe("");
  });

  it("renders saved PDF highlights as clickable colored overlays", async () => {
    const page = {
      getViewport: vi.fn(() => ({ width: 300, height: 100 })),
      render: vi.fn(() => ({ promise: Promise.resolve() })),
      getTextContent: vi.fn().mockResolvedValue({
        items: [{ str: "highlighted text", width: 120, height: 14, transform: [1, 0, 0, 1, 30, 70] }],
      }),
    };
    const documentProxy = { getPage: vi.fn().mockResolvedValue(page) };
    const onSavedHighlightClick = vi.fn();

    render(
      <PdfJsPage
        pdfDocument={documentProxy}
        pageNumber={1}
        scale={1}
        studyWords={new Set()}
        onTextSelection={vi.fn()}
        onSavedHighlightClick={onSavedHighlightClick}
        savedHighlights={[
          {
            id: 10,
            text: "highlighted text",
            color: "blue",
            pageIndex: 0,
            rects: [{ left: 0.1, top: 0.2, width: 0.3, height: 0.04 }],
          },
        ]}
      />,
    );

    await screen.findByText("highlighted text");

    const highlight = document.querySelector('[data-saved-highlight-id="10"]');
    expect(highlight).not.toBeNull();
    expect(highlight).toHaveAttribute("data-saved-highlight-color", "blue");
    expect(highlight).toHaveAttribute("pointer-events", "auto");

    fireEvent.click(highlight!);

    expect(onSavedHighlightClick).toHaveBeenCalledWith(
      expect.objectContaining({ highlightId: 10, pageIndex: 0 }),
    );
  });

  it("keeps the PDF overlay pass-through while saved highlight rects stay clickable", async () => {
    const page = {
      getViewport: vi.fn(() => ({ width: 300, height: 100 })),
      render: vi.fn(() => ({ promise: Promise.resolve() })),
      getTextContent: vi.fn().mockResolvedValue({
        items: [{ str: "selectable text", width: 120, height: 14, transform: [1, 0, 0, 1, 30, 70] }],
      }),
    };
    const documentProxy = { getPage: vi.fn().mockResolvedValue(page) };

    render(
      <PdfJsPage
        pdfDocument={documentProxy}
        pageNumber={1}
        scale={1}
        studyWords={new Set()}
        onTextSelection={vi.fn()}
        savedHighlights={[
          {
            id: 11,
            text: "selectable text",
            color: "yellow",
            pageIndex: 0,
            rects: [{ left: 0.1, top: 0.2, width: 0.3, height: 0.04 }],
          },
        ]}
      />,
    );

    await screen.findByText("selectable text");

    const overlay = document.querySelector("svg[aria-hidden='true']");
    const highlight = document.querySelector('[data-saved-highlight-id="11"]');
    expect(getClassText(overlay)).toContain("pointer-events-none");
    expect(highlight).toHaveAttribute("pointer-events", "auto");
  });
});
