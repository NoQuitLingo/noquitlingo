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
    pdfTextLayerMocks.renderPdfTextLayer.mockReset();
    pdfTextLayerMocks.renderPdfTextLayer.mockImplementation(async ({ container, textContentSource }) => {
      container.replaceChildren();
      const span = document.createElement("span");
      span.textContent = textContentSource.items.map((item: { str: string }) => item.str).join(" ");
      container.append(span);
      return { promise: Promise.resolve(), cancel: vi.fn() };
    });
  });

  it("renders the requested PDF.js page canvas and supports DOM text selection lookup", async () => {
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
    const onTextLookup = vi.fn();

    render(
      <PdfJsPage
        pdfDocument={documentProxy}
        pageNumber={1}
        scale={1.25}
        studyWords={new Set(["opaque"])}
        onTextLookup={onTextLookup}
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

    selectText(textLayerText.firstChild!, 0, "opaque".length);
    fireEvent.mouseUp(textLayerText);

    expect(onTextLookup).toHaveBeenCalledWith("opaque", "opaque");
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
        onTextLookup={vi.fn()}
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
        onTextLookup={vi.fn()}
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
    const onTextLookup = vi.fn();

    const { rerender } = render(
      <PdfJsPage
        pdfDocument={documentProxy}
        pageNumber={1}
        scale={1}
        studyWords={studyWords}
        onTextLookup={onTextLookup}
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
        onTextLookup={onTextLookup}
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
        onTextLookup={vi.fn()}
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
        onTextLookup={vi.fn()}
      />,
    );

    await screen.findByText("language learning can happen quickly");

    expect(document.querySelector('[data-pdf-highlight-text="happen"][data-study-highlight="true"]')).toBeNull();
  });

  it("looks up selected words and phrases from the PDF text layer", async () => {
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
    const onTextLookup = vi.fn();

    render(
      <PdfJsPage
        pdfDocument={documentProxy}
        pageNumber={1}
        scale={1}
        studyWords={new Set(["pair"])}
        onTextLookup={onTextLookup}
      />,
    );

    const textLayerText = await screen.findByText("byte pair encoding");

    selectText(textLayerText.firstChild!, 5, 9);
    fireEvent.mouseUp(textLayerText);

    expect(onTextLookup).toHaveBeenCalledWith("pair", "byte pair encoding");

    onTextLookup.mockClear();
    selectText(textLayerText.firstChild!, 0, "byte pair encoding".length);
    fireEvent.mouseUp(textLayerText);

    expect(onTextLookup).toHaveBeenCalledWith("byte pair encoding", "byte pair encoding");
  });

  it("does not look up text when mouseup has no PDF text selection", async () => {
    const page = {
      getViewport: vi.fn(() => ({ width: 300, height: 100 })),
      render: vi.fn(() => ({ promise: Promise.resolve() })),
      getTextContent: vi.fn().mockResolvedValue({
        items: [{ str: "byte pair encoding", width: 180, height: 14, transform: [1, 0, 0, 1, 30, 70] }],
      }),
    };
    const documentProxy = { getPage: vi.fn().mockResolvedValue(page) };
    const onTextLookup = vi.fn();

    render(
      <PdfJsPage
        pdfDocument={documentProxy}
        pageNumber={1}
        scale={1}
        studyWords={new Set()}
        onTextLookup={onTextLookup}
      />,
    );

    const textLayerText = await screen.findByText("byte pair encoding");
    fireEvent.mouseUp(textLayerText);

    expect(onTextLookup).not.toHaveBeenCalled();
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
    const onTextLookup = vi.fn();

    render(
      <PdfJsPage
        pdfDocument={documentProxy}
        pageNumber={1}
        scale={1}
        studyWords={new Set()}
        onTextLookup={onTextLookup}
      />,
    );

    const textLayerText = await screen.findByText("boundary text");
    const canvas = screen.getByLabelText("PDF page 1 canvas");

    selectText(textLayerText.firstChild!, 0, "boundary".length);
    fireEvent.mouseUp(canvas);

    expect(onTextLookup).not.toHaveBeenCalled();
    expect(window.getSelection()?.toString()).toBe("");
  });
});
