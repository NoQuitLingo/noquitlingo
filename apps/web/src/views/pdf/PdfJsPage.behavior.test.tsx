import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  PDF_CANVAS_MAX_DIMENSION,
  PDF_CANVAS_MAX_PIXELS,
  PdfJsPage,
  canReplayPdfNativeGeometry,
} from "./PdfJsPage";
import { getPdfHighlightSwatch } from "./pdfHighlightColors";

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
  const getClientRects = vi.fn(() => [fullRect] as unknown as DOMRectList);
  Object.defineProperty(Range.prototype, "getClientRects", {
    configurable: true,
    value: getClientRects,
  });
  return getClientRects;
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
  const className: unknown = element
    ? (element as { className: unknown }).className
    : "";
  if (typeof className === "string") return className;
  if (className && typeof className === "object" && "baseVal" in className) {
    return String((className as { baseVal?: string }).baseVal || "");
  }
  return "";
};

const originalNavigatorMaxTouchPointsDescriptor =
  Object.getOwnPropertyDescriptor(navigator, "maxTouchPoints");
const originalWindowOntouchStartDescriptor = Object.getOwnPropertyDescriptor(
  window,
  "ontouchstart",
);

const restoreTouchCapabilityGlobals = () => {
  if (originalNavigatorMaxTouchPointsDescriptor) {
    Object.defineProperty(
      navigator,
      "maxTouchPoints",
      originalNavigatorMaxTouchPointsDescriptor,
    );
  } else {
    delete (navigator as unknown as Record<string, unknown>).maxTouchPoints;
  }

  if (originalWindowOntouchStartDescriptor) {
    Object.defineProperty(
      window,
      "ontouchstart",
      originalWindowOntouchStartDescriptor,
    );
  } else {
    delete (window as Window & { ontouchstart?: unknown }).ontouchstart;
  }
};

describe("PdfJsPage", () => {
  beforeEach(() => {
    restoreTouchCapabilityGlobals();
    Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
      configurable: true,
      value: vi.fn(() => ({
        canvas: document.createElement("canvas"),
        drawImage: vi.fn(),
      })),
    });
    window.getSelection()?.removeAllRanges();
    vi.restoreAllMocks();
    pdfTextLayerMocks.renderPdfTextLayer.mockReset();
    pdfTextLayerMocks.renderPdfTextLayer.mockImplementation(
      async ({ container, textContentSource }) => {
        container.replaceChildren();
        const span = document.createElement("span");
        span.textContent = textContentSource.items
          .map((item: { str: string }) => item.str)
          .join(" ");
        container.append(span);
        return { promise: Promise.resolve(), cancel: vi.fn() };
      },
    );
  });

  afterEach(() => {
    restoreTouchCapabilityGlobals();
  });

  it("renders the requested PDF.js page canvas and reports DOM text selections", async () => {
    const renderMock = vi.fn(() => ({ promise: Promise.resolve() }));
    const page = {
      rotate: 90,
      userUnit: 2,
      view: [10, 20, 610, 820],
      getViewport: vi.fn(({ scale }: { scale: number }) => ({
        width: 800 * scale,
        height: 600 * scale,
        rotation: 90,
        convertToPdfPoint: (x: number, y: number) =>
          [x / scale + 10, 820 - y / scale] as [number, number],
        convertToViewportPoint: (x: number, y: number) =>
          [(x - 10) * scale, (820 - y) * scale] as [number, number],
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

    const canvas = await screen.findByLabelText("PDF page 1 canvas");
    expect(canvas).toBeVisible();
    expect(canvas).toHaveClass("select-none");
    expect(
      Reflect.get((canvas as HTMLCanvasElement).style, "WebkitTouchCallout"),
    ).toBe("none");
    await waitFor(() => expect(renderMock).toHaveBeenCalled());
    expect(page.getViewport).toHaveBeenCalledWith({ scale: 1.25 });

    const textLayerText = await screen.findByText("opaque");
    const textLayer = textLayerText.closest(".textLayer");
    expect(textLayer).not.toBeNull();
    expect(textLayer).toHaveClass("noquitlingo-pdf-text-layer", "select-text");
    // A selectable PDF.js island must not share native paragraph selection with
    // reader chrome or preceding pages (WebKit otherwise anchors outside it).
    expect(textLayer?.parentElement).toHaveClass("select-none");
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
        rects: [
          expect.objectContaining({ left: 40, top: 50, width: 80, height: 14 }),
        ],
        menuAnchor: expect.objectContaining({ left: 80, top: 50 }),
        viewportWidth: 1000,
        viewportHeight: 750,
        pageBox: "cropBox",
        pageX: 10,
        pageY: 20,
        pageWidth: 600,
        pageHeight: 800,
        pageUserUnit: 2,
        pageRotation: 90,
        pdfQuadPoints: [
          {
            x1: 42,
            y1: 780,
            x2: 106,
            y2: 780,
            x3: 42,
            y3: 768.8,
            x4: 106,
            y4: 768.8,
          },
        ],
        selector: {
          exact: "opaque",
          prefix: null,
          suffix: null,
          pageTextHash: "fnv1a32-utf16:6f15601e",
          startOffset: 0,
          endOffset: 6,
        },
      }),
    );
    expect(window.getSelection()?.toString()).toBe("");
  });

  it("keeps inline PDF.js spans joined and preserves explicit line breaks in selected text", async () => {
    pdfTextLayerMocks.renderPdfTextLayer.mockImplementationOnce(
      async ({ container }) => {
        container.innerHTML =
          "<span>Read the light</span><span>house.</span><br>" +
          "<span>Check the tide.</span><br><span>Then go home.</span>";
        return { promise: Promise.resolve(), cancel: vi.fn() };
      },
    );
    const page = {
      getViewport: () => ({ width: 300, height: 100 }),
      render: () => ({ promise: Promise.resolve() }),
      getTextContent: async () => ({
        items: [
          { str: "Read the lighthouse.", hasEOL: true },
          { str: "Check the tide.", hasEOL: true },
          { str: "Then go home." },
        ],
      }),
    };
    const onTextSelection = vi.fn();
    render(
      <PdfJsPage
        pdfDocument={{ getPage: async () => page }}
        pageNumber={1}
        scale={1}
        studyWords={new Set()}
        onTextSelection={onTextSelection}
      />,
    );

    const first = await screen.findByText("Read the light");
    const middle = screen.getByText("Check the tide.");
    const last = screen.getByText("Then go home.");
    mockRangeRect({});

    selectText(middle.firstChild!, 10, 14);
    fireEvent.mouseUp(middle);
    expect(onTextSelection).toHaveBeenLastCalledWith(
      expect.objectContaining({
        text: "tide",
        selector: expect.objectContaining({
          exact: "tide",
          prefix: "Read the lighthouse. Check the",
          suffix: ". Then go home.",
          startOffset: 31,
          endOffset: 35,
        }),
      }),
    );

    const range = document.createRange();
    range.setStart(first.firstChild!, 9);
    range.setEnd(last.firstChild!, 7);
    window.getSelection()!.addRange(range);
    fireEvent.mouseUp(last);
    expect(onTextSelection).toHaveBeenLastCalledWith(
      expect.objectContaining({
        text: "lighthouse. Check the tide. Then go",
        selector: expect.objectContaining({
          exact: "lighthouse. Check the tide. Then go",
          prefix: "Read the",
          suffix: "home.",
          startOffset: 9,
          endOffset: 44,
        }),
      }),
    );
  });

  it("omits selector offsets when DOM text differs from canonical PDF text", async () => {
    pdfTextLayerMocks.renderPdfTextLayer.mockImplementationOnce(
      async ({ container, textContentSource }) => {
        const span = document.createElement("span");
        span.textContent = textContentSource.items
          .map((item: { str: string }) => item.str)
          .join("");
        container.replaceChildren(span);
        return { promise: Promise.resolve(), cancel: vi.fn() };
      },
    );
    const page = {
      getViewport: vi.fn(() => ({ width: 300, height: 100 })),
      render: vi.fn(() => ({ promise: Promise.resolve() })),
      getTextContent: vi.fn().mockResolvedValue({
        items: [{ str: "alpha" }, { str: "beta" }],
      }),
    };
    const onTextSelection = vi.fn();
    render(
      <PdfJsPage
        pdfDocument={{ getPage: vi.fn().mockResolvedValue(page) }}
        pageNumber={1}
        scale={1}
        studyWords={new Set()}
        onTextSelection={onTextSelection}
      />,
    );

    const text = await screen.findByText("alphabeta");
    mockRangeRect({ left: 0, top: 0, width: 40, height: 10 });
    selectText(text.firstChild!, 0, 5);
    fireEvent.mouseUp(text);

    expect(onTextSelection).toHaveBeenCalledWith(
      expect.objectContaining({
        selector: expect.objectContaining({
          exact: "alpha",
          pageTextHash: null,
          startOffset: null,
          endOffset: null,
        }),
      }),
    );
  });

  it("caps high-DPI canvas backing memory while preserving the CSS viewport", async () => {
    vi.spyOn(window, "devicePixelRatio", "get").mockReturnValue(4);
    const renderMock = vi.fn(
      (_options: {
        transform?: [number, number, number, number, number, number];
      }) => ({ promise: Promise.resolve() }),
    );
    const page = {
      getViewport: vi.fn(() => ({ width: 10_000, height: 8_000 })),
      render: renderMock,
      getTextContent: vi.fn().mockResolvedValue({ items: [] }),
    };

    render(
      <PdfJsPage
        pdfDocument={{ getPage: vi.fn().mockResolvedValue(page) }}
        pageNumber={1}
        scale={1}
        studyWords={new Set()}
        onTextSelection={vi.fn()}
      />,
    );

    const canvas = (await screen.findByLabelText(
      "PDF page 1 canvas",
    )) as HTMLCanvasElement;
    await waitFor(() => expect(renderMock).toHaveBeenCalled());

    expect(canvas.width).toBeLessThanOrEqual(PDF_CANVAS_MAX_DIMENSION);
    expect(canvas.height).toBeLessThanOrEqual(PDF_CANVAS_MAX_DIMENSION);
    expect(canvas.width * canvas.height).toBeLessThanOrEqual(
      PDF_CANVAS_MAX_PIXELS,
    );
    expect(canvas.style.width).toBe("10000px");
    expect(canvas.style.height).toBe("8000px");
    const renderOptions = renderMock.mock.calls[0]?.[0];
    expect(renderOptions?.transform?.[0]).toBeLessThan(1);
  });

  it("reports PDF text selections completed before touch end when the touch target is outside the text layer", async () => {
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
            str: "native selection",
            width: 120,
            height: 14,
            transform: [1, 0, 0, 1, 120, 680],
          },
        ],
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

    const textLayerText = await screen.findByText("native selection");
    const canvas = await screen.findByLabelText("PDF page 1 canvas");
    mockRangeRect({ left: 50, top: 70, width: 110, height: 16 });
    selectText(textLayerText.firstChild!, 0, "native".length);
    fireEvent.touchEnd(canvas);

    await waitFor(() =>
      expect(onTextSelection).toHaveBeenCalledWith(
        expect.objectContaining({
          text: "native",
          pageIndex: 0,
          rects: [
            expect.objectContaining({
              left: 50,
              top: 70,
              width: 110,
              height: 16,
            }),
          ],
        }),
      ),
    );
    expect(window.getSelection()?.toString()).toBe("native");
  });

  it("reports stabilized touch text selections from selectionchange when touchend is not delivered", async () => {
    Object.defineProperty(navigator, "maxTouchPoints", {
      configurable: true,
      value: 1,
    });
    Object.defineProperty(window, "ontouchstart", {
      configurable: true,
      value: null,
    });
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
            str: "android selection",
            width: 140,
            height: 14,
            transform: [1, 0, 0, 1, 120, 680],
          },
        ],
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

    const textLayerText = await screen.findByText("android selection");
    await waitFor(() => expect(renderMock).toHaveBeenCalled());
    await new Promise((resolve) => window.setTimeout(resolve, 0));
    mockRangeRect({ left: 60, top: 88, width: 130, height: 16 });
    selectText(textLayerText.firstChild!, 0, "android".length);
    document.dispatchEvent(new Event("selectionchange", { bubbles: true }));

    await waitFor(() =>
      expect(onTextSelection).toHaveBeenCalledWith(
        expect.objectContaining({
          text: "android",
          pageIndex: 0,
          rects: [
            expect.objectContaining({
              left: 60,
              top: 88,
              width: 130,
              height: 16,
            }),
          ],
        }),
      ),
    );
    expect(window.getSelection()?.toString()).toBe("android");
  });

  it("does not finalize touch text selections while the finger is still down", async () => {
    Object.defineProperty(navigator, "maxTouchPoints", {
      configurable: true,
      value: 1,
    });
    Object.defineProperty(window, "ontouchstart", {
      configurable: true,
      value: null,
    });
    const page = {
      getViewport: vi.fn(() => ({ width: 600, height: 800 })),
      render: vi.fn(() => ({ promise: Promise.resolve() })),
      getTextContent: vi.fn().mockResolvedValue({
        items: [
          {
            str: "extendable selection",
            width: 140,
            height: 14,
            transform: [1, 0, 0, 1, 120, 680],
          },
        ],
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

    const textLayerText = await screen.findByText("extendable selection");
    mockRangeRect({ left: 60, top: 88, width: 130, height: 16 });
    fireEvent.touchStart(textLayerText, {
      touches: [{ clientX: 80, clientY: 92 }],
    });
    selectText(textLayerText.firstChild!, 0, "extendable".length);
    document.dispatchEvent(new Event("selectionchange", { bubbles: true }));

    await new Promise((resolve) => window.setTimeout(resolve, 1400));
    expect(onTextSelection).not.toHaveBeenCalled();
    expect(window.getSelection()?.toString()).toBe("extendable");

    document.dispatchEvent(new Event("touchend", { bubbles: true }));

    await waitFor(() =>
      expect(onTextSelection).toHaveBeenCalledWith(
        expect.objectContaining({ text: "extendable" }),
      ),
    );
    expect(window.getSelection()?.toString()).toBe("extendable");
  });

  it("reports touch drag selections that move while the text selection changes", async () => {
    Object.defineProperty(navigator, "maxTouchPoints", {
      configurable: true,
      value: 1,
    });
    Object.defineProperty(window, "ontouchstart", {
      configurable: true,
      value: null,
    });
    const page = {
      getViewport: vi.fn(() => ({ width: 600, height: 800 })),
      render: vi.fn(() => ({ promise: Promise.resolve() })),
      getTextContent: vi.fn().mockResolvedValue({
        items: [
          {
            str: "drag selected phrase",
            width: 150,
            height: 14,
            transform: [1, 0, 0, 1, 120, 680],
          },
        ],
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

    const textLayerText = await screen.findByText("drag selected phrase");
    mockRangeRect({ left: 64, top: 92, width: 145, height: 16 });
    fireEvent.touchStart(textLayerText, {
      touches: [{ clientX: 72, clientY: 96 }],
    });
    fireEvent.touchMove(textLayerText, {
      touches: [{ clientX: 72, clientY: 132 }],
    });
    selectText(textLayerText.firstChild!, 0, "drag selected".length);
    document.dispatchEvent(new Event("selectionchange", { bubbles: true }));
    document.dispatchEvent(new Event("touchend", { bubbles: true }));

    await waitFor(() =>
      expect(onTextSelection).toHaveBeenCalledWith(
        expect.objectContaining({ text: "drag selected" }),
      ),
    );
  });

  it("keeps touch DOM selections alive after reporting so Android handles can extend them", async () => {
    Object.defineProperty(navigator, "maxTouchPoints", {
      configurable: true,
      value: 1,
    });
    Object.defineProperty(window, "ontouchstart", {
      configurable: true,
      value: null,
    });
    const page = {
      getViewport: vi.fn(() => ({ width: 600, height: 800 })),
      render: vi.fn(() => ({ promise: Promise.resolve() })),
      getTextContent: vi.fn().mockResolvedValue({
        items: [
          {
            str: "short selection becomes longer",
            width: 210,
            height: 14,
            transform: [1, 0, 0, 1, 120, 680],
          },
        ],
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

    const textLayerText = await screen.findByText(
      "short selection becomes longer",
    );
    mockRangeRect({ left: 68, top: 92, width: 180, height: 16 });
    fireEvent.touchStart(textLayerText, {
      touches: [{ clientX: 76, clientY: 98 }],
    });
    selectText(textLayerText.firstChild!, 0, "short".length);
    document.dispatchEvent(new Event("selectionchange", { bubbles: true }));
    document.dispatchEvent(new Event("touchend", { bubbles: true }));

    await waitFor(() =>
      expect(onTextSelection).toHaveBeenCalledWith(
        expect.objectContaining({ text: "short" }),
      ),
    );
    expect(window.getSelection()?.toString()).toBe("short");

    selectText(
      textLayerText.firstChild!,
      0,
      "short selection becomes longer".length,
    );
    document.dispatchEvent(new Event("selectionchange", { bubbles: true }));

    await waitFor(() =>
      expect(onTextSelection).toHaveBeenCalledWith(
        expect.objectContaining({ text: "short selection becomes longer" }),
      ),
    );
  });

  it("finalizes a pending touch selection from pointerup when Android WebView drops touchend", async () => {
    Object.defineProperty(navigator, "maxTouchPoints", {
      configurable: true,
      value: 1,
    });
    Object.defineProperty(window, "ontouchstart", {
      configurable: true,
      value: null,
    });
    const page = {
      getViewport: vi.fn(() => ({ width: 600, height: 800 })),
      render: vi.fn(() => ({ promise: Promise.resolve() })),
      getTextContent: vi.fn().mockResolvedValue({
        items: [
          {
            str: "missing touchend selection",
            width: 180,
            height: 14,
            transform: [1, 0, 0, 1, 120, 680],
          },
        ],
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

    const textLayerText = await screen.findByText("missing touchend selection");
    mockRangeRect({ left: 70, top: 96, width: 160, height: 16 });
    fireEvent.touchStart(textLayerText, {
      touches: [{ clientX: 78, clientY: 100 }],
    });
    selectText(textLayerText.firstChild!, 0, "missing".length);
    document.dispatchEvent(new Event("selectionchange", { bubbles: true }));
    document.dispatchEvent(new Event("pointerup", { bubbles: true }));

    await waitFor(() =>
      expect(onTextSelection).toHaveBeenCalledWith(
        expect.objectContaining({ text: "missing" }),
      ),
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
        items: [
          {
            str: "sharp text",
            width: 100,
            height: 14,
            transform: [1, 0, 0, 1, 30, 70],
          },
        ],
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

    expect(textLayer).toHaveClass("noquitlingo-pdf-text-layer");
    expect(textLayer).not.toHaveClass("text-transparent");
    expect(
      screen.getByText("A very long text item across the page"),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", {
        name: "A very long text item across the page",
      }),
    ).toBeNull();
    expect(getClassText(overlay)).toContain("pointer-events-none");
    expect(getClassText(overlay)).not.toContain("hover:");
  });

  it("does not re-render the PDF page when only the render-error callback changes", async () => {
    const renderMock = vi.fn(() => ({ promise: Promise.resolve() }));
    const page = {
      getViewport: vi.fn(() => ({ width: 300, height: 100 })),
      render: renderMock,
      getTextContent: vi.fn().mockResolvedValue({
        items: [
          {
            str: "stable text",
            width: 100,
            height: 14,
            transform: [1, 0, 0, 1, 30, 70],
          },
        ],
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

  it("updates late structured text and study highlights without clearing the canvas", async () => {
    const renderCanvas = vi.fn(() => ({
      promise: Promise.resolve(),
      cancel: vi.fn(),
    }));
    const page = {
      getViewport: vi.fn(() => ({ width: 300, height: 100 })),
      render: renderCanvas,
      getTextContent: vi
        .fn()
        .mockResolvedValue({ items: [{ str: "original" }] }),
    };
    const props = {
      pdfDocument: { getPage: vi.fn().mockResolvedValue(page) },
      pageNumber: 1,
      scale: 1,
      studyWords: new Set<string>(),
      onTextSelection: vi.fn(),
      onCanvasRenderSuccess: vi.fn(),
      onRenderSuccess: vi.fn(),
    };
    const { rerender } = render(<PdfJsPage {...props} />);
    await waitFor(() => expect(props.onRenderSuccess).toHaveBeenCalledOnce());
    const canvas = screen.getByLabelText("PDF page 1 canvas");
    const widthSetter = vi.spyOn(HTMLCanvasElement.prototype, "width", "set");
    const fallbackTextPage = {
      page_index: 0,
      coordinate_space: { width: 300, height: 100 },
      spans: [
        {
          id: "span",
          text: "updated",
          tokens: [
            {
              id: "token",
              text: "updated",
              bbox: { x: 20, y: 20, width: 80, height: 14 },
            },
          ],
        },
      ],
    };
    rerender(<PdfJsPage {...props} fallbackTextPage={fallbackTextPage} />);
    await waitFor(() => expect(props.onRenderSuccess).toHaveBeenCalledTimes(2));
    expect(screen.getByText("updated")).toBeInTheDocument();
    expect(screen.queryByText("original")).not.toBeInTheDocument();
    mockRangeRect({ left: 20, top: 20, width: 80, height: 14 });
    rerender(
      <PdfJsPage
        {...props}
        fallbackTextPage={fallbackTextPage}
        studyWords={new Set(["updated"])}
      />,
    );
    await waitFor(() => expect(props.onRenderSuccess).toHaveBeenCalledTimes(3));
    expect(
      document.querySelector('[data-pdf-highlight-text="updated"]'),
    ).not.toBeNull();
    expect(screen.getByLabelText("PDF page 1 canvas")).toBe(canvas);
    expect(widthSetter).not.toHaveBeenCalled();
    expect(renderCanvas).toHaveBeenCalledOnce();
    expect(props.onCanvasRenderSuccess).toHaveBeenCalledOnce();
    expect(props.pdfDocument.getPage).toHaveBeenCalledOnce();
  });

  it("keeps an in-flight canvas when text arrives and applies only the latest text after paint", async () => {
    let finishCanvas!: () => void;
    const cancel = vi.fn();
    const page = {
      getViewport: vi.fn(() => ({ width: 300, height: 100 })),
      render: vi.fn(() => ({
        promise: new Promise<void>((resolve) => {
          finishCanvas = resolve;
        }),
        cancel,
      })),
      getTextContent: vi.fn(),
    };
    const props = {
      pdfDocument: { getPage: vi.fn().mockResolvedValue(page) },
      pageNumber: 1,
      scale: 1,
      studyWords: new Set<string>(),
      onTextSelection: vi.fn(),
      onCanvasRenderSuccess: vi.fn(),
      onRenderSuccess: vi.fn(),
    };
    const { rerender } = render(<PdfJsPage {...props} />);
    await waitFor(() => expect(page.render).toHaveBeenCalledOnce());
    const fallbackTextPage = {
      page_index: 0,
      spans: [
        {
          id: "s",
          text: "latest",
          tokens: [
            {
              id: "t",
              text: "latest",
              bbox: { x: 10, y: 10, width: 40, height: 14 },
            },
          ],
        },
      ],
    };
    rerender(<PdfJsPage {...props} fallbackTextPage={fallbackTextPage} />);
    expect(cancel).not.toHaveBeenCalled();
    expect(screen.queryByText("latest")).not.toBeInTheDocument();
    await act(async () => finishCanvas());
    await waitFor(() => expect(props.onRenderSuccess).toHaveBeenCalledOnce());
    expect(screen.getByText("latest")).toBeInTheDocument();
    expect(page.getTextContent).not.toHaveBeenCalled();
    expect(page.render).toHaveBeenCalledOnce();
    expect(props.onCanvasRenderSuccess).toHaveBeenCalledOnce();
  });

  it("keeps structured words in visual lines without losing a cross-line range", async () => {
    const page = {
      getViewport: () => ({ width: 300, height: 200 }),
      render: () => ({ promise: Promise.resolve() }),
      getTextContent: vi.fn(),
    };
    const onTextSelection = vi.fn();
    render(
      <PdfJsPage
        pdfDocument={{ getPage: vi.fn().mockResolvedValue(page) }}
        pageNumber={1}
        scale={1}
        studyWords={new Set()}
        onTextSelection={onTextSelection}
        fallbackTextPage={{
          page_index: 0,
          spans: [
            {
              id: "span",
              text: "A garden has orange flowers",
              tokens: [
                {
                  id: "a",
                  text: "A",
                  bbox: { x: 20, y: 28, width: 8, height: 12 },
                },
                {
                  id: "g",
                  text: "garden",
                  bbox: { x: 32, y: 30, width: 42, height: 14 },
                },
                {
                  id: "h",
                  text: "has",
                  bbox: { x: 80, y: 31, width: 20, height: 12 },
                },
                {
                  id: "o",
                  text: "orange",
                  bbox: { x: 20, y: 58, width: 48, height: 14 },
                },
                {
                  id: "f",
                  text: "flowers",
                  bbox: { x: 73, y: 56, width: 54, height: 16 },
                },
              ],
            },
          ],
        }}
      />,
    );
    const garden = await screen.findByText("garden");
    const orange = screen.getByText("orange");
    expect(garden.parentElement).toBe(screen.getByText("has").parentElement);
    expect(orange.parentElement).not.toBe(garden.parentElement);
    expect(garden.closest(".noquitlingo-pdf-text-layer")).toHaveClass(
      "noquitlingo-pdf-structured-text",
    );
    expect(garden.parentElement?.style.marginTop).toBe("28px");
    expect(orange.parentElement?.style.marginTop).toBe("12px");
    expect(garden.style.top).toBe("2px");
    expect(garden.style.marginInlineStart).toBe("4px");

    mockRangeRects([
      { left: 32, top: 30, width: 68, height: 14 },
      { left: 20, top: 58, width: 48, height: 14 },
    ]);
    const range = document.createRange();
    range.setStart(garden.firstChild!, 0);
    range.setEnd(orange.firstChild!, 6);
    window.getSelection()!.addRange(range);
    fireEvent.mouseUp(orange);
    expect(onTextSelection).toHaveBeenCalledWith(
      expect.objectContaining({
        text: "garden has orange",
        selector: expect.objectContaining({
          exact: "garden has orange",
          startOffset: 2,
          endOffset: 19,
        }),
        rects: [
          { left: 32, top: 30, width: 68, height: 14 },
          { left: 20, top: 58, width: 48, height: 14 },
        ],
      }),
    );
  });

  it("cancels and observes a text task handed back after unmount", async () => {
    let handBackTask!: (task: {
      promise: Promise<void>;
      cancel: () => void;
    }) => void;
    pdfTextLayerMocks.renderPdfTextLayer.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          handBackTask = resolve;
        }),
    );
    const page = {
      getViewport: vi.fn(() => ({ width: 300, height: 100 })),
      render: vi.fn(() => ({ promise: Promise.resolve() })),
      getTextContent: vi
        .fn()
        .mockResolvedValue({ items: [{ str: "retired" }] }),
    };
    const onRenderError = vi.fn();
    const onRenderSuccess = vi.fn();
    const { unmount } = render(
      <PdfJsPage
        pdfDocument={{ getPage: vi.fn().mockResolvedValue(page) }}
        pageNumber={1}
        scale={1}
        studyWords={new Set()}
        onTextSelection={vi.fn()}
        onRenderError={onRenderError}
        onRenderSuccess={onRenderSuccess}
      />,
    );
    await waitFor(() =>
      expect(pdfTextLayerMocks.renderPdfTextLayer).toHaveBeenCalledOnce(),
    );
    unmount();
    let rejectTask!: (error: Error) => void;
    const promise = new Promise<void>((_resolve, reject) => {
      rejectTask = reject;
    });
    const cancel = vi.fn(() => rejectTask(new Error("Text layer cancelled")));
    await act(async () => handBackTask({ promise, cancel }));
    expect(cancel).toHaveBeenCalledOnce();
    expect(onRenderError).not.toHaveBeenCalled();
    expect(onRenderSuccess).not.toHaveBeenCalled();
  });

  it.each(["document", "page", "scale"])(
    "repaints a changed %s and ignores old pending text",
    async (changed) => {
      let resolveOldText!: (value: { items: { str: string }[] }) => void;
      const cancel = vi.fn();
      const page = {
        getViewport: vi.fn(() => ({ width: 300, height: 100 })),
        render: vi.fn(() => ({ promise: Promise.resolve(), cancel })),
        getTextContent: vi
          .fn()
          .mockImplementationOnce(
            () =>
              new Promise((resolve) => {
                resolveOldText = resolve;
              }),
          )
          .mockResolvedValue({ items: [{ str: "current" }] }),
      };
      const props = {
        pdfDocument: { getPage: vi.fn().mockResolvedValue(page) },
        pageNumber: 1,
        scale: 1,
        studyWords: new Set<string>(),
        onTextSelection: vi.fn(),
        onCanvasRenderSuccess: vi.fn(),
        onRenderSuccess: vi.fn(),
      };
      const { rerender, unmount } = render(<PdfJsPage {...props} />);
      await waitFor(() => expect(page.getTextContent).toHaveBeenCalledOnce());
      const nextProps = { ...props };
      if (changed === "document")
        nextProps.pdfDocument = { getPage: vi.fn().mockResolvedValue(page) };
      if (changed === "page") nextProps.pageNumber = 2;
      if (changed === "scale") nextProps.scale = 1.5;
      rerender(<PdfJsPage {...nextProps} />);
      await waitFor(() => expect(props.onRenderSuccess).toHaveBeenCalledOnce());
      await act(async () => resolveOldText({ items: [{ str: "stale" }] }));
      expect(screen.getByText("current")).toBeInTheDocument();
      expect(screen.queryByText("stale")).not.toBeInTheDocument();
      expect(page.render).toHaveBeenCalledTimes(2);
      expect(props.onCanvasRenderSuccess).toHaveBeenCalledTimes(2);
      expect(cancel).toHaveBeenCalledOnce();
      unmount();
      expect(cancel).toHaveBeenCalledTimes(2);
    },
  );

  it("lets only rendered PDF text receive mouse targeting", async () => {
    const page = {
      getViewport: vi.fn(() => ({ width: 300, height: 100 })),
      render: vi.fn(() => ({ promise: Promise.resolve() })),
      getTextContent: vi.fn().mockResolvedValue({
        items: [
          {
            str: "edge text",
            width: 90,
            height: 14,
            transform: [1, 0, 0, 1, 30, 70],
          },
        ],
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

  it("does not highlight words outside the explicit study set", async () => {
    mockRangeRect({ left: 20, top: 20, width: 80, height: 14 });
    const onRenderSuccess = vi.fn();
    const page = {
      getViewport: vi.fn(() => ({ width: 300, height: 100 })),
      render: vi.fn(() => ({ promise: Promise.resolve() })),
      getTextContent: vi.fn().mockResolvedValue({
        items: [
          {
            str: "language learning can happen quickly",
            width: 220,
            height: 14,
            transform: [1, 0, 0, 1, 30, 70],
          },
        ],
      }),
    };
    const documentProxy = { getPage: vi.fn().mockResolvedValue(page) };

    render(
      <PdfJsPage
        pdfDocument={documentProxy}
        pageNumber={1}
        scale={1}
        studyWords={new Set(["unrelated"])}
        onTextSelection={vi.fn()}
        onRenderSuccess={onRenderSuccess}
      />,
    );

    await waitFor(() => expect(onRenderSuccess).toHaveBeenCalledWith(true));
    expect(
      screen.getByText("language learning can happen quickly"),
    ).toBeInTheDocument();

    expect(
      document.querySelector(
        '[data-pdf-highlight-text="happen"][data-study-highlight="true"]',
      ),
    ).toBeNull();
  });

  it("skips study-highlight geometry when the study-word set is empty", async () => {
    const getClientRects = mockRangeRect({
      left: 30,
      top: 20,
      width: 80,
      height: 14,
    });
    const onRenderSuccess = vi.fn();
    const page = {
      getViewport: vi.fn(() => ({ width: 300, height: 100 })),
      render: vi.fn(() => ({ promise: Promise.resolve() })),
      getTextContent: vi.fn().mockResolvedValue({
        items: [
          {
            str: "no automatic highlights",
            width: 180,
            height: 14,
            transform: [1, 0, 0, 1, 30, 70],
          },
        ],
      }),
    };

    render(
      <PdfJsPage
        pdfDocument={{ getPage: vi.fn().mockResolvedValue(page) }}
        pageNumber={1}
        scale={1}
        studyWords={new Set()}
        onTextSelection={vi.fn()}
        onRenderSuccess={onRenderSuccess}
      />,
    );

    await waitFor(() => expect(onRenderSuccess).toHaveBeenCalled());
    expect(getClientRects).not.toHaveBeenCalled();
    expect(document.querySelectorAll("[data-pdf-highlight-text]")).toHaveLength(
      0,
    );
  });

  it("measures and renders only words that actually need a study highlight", async () => {
    const getClientRects = mockRangeRect({
      left: 30,
      top: 20,
      width: 80,
      height: 14,
    });
    const onRenderSuccess = vi.fn();
    const page = {
      getViewport: vi.fn(() => ({ width: 300, height: 100 })),
      render: vi.fn(() => ({ promise: Promise.resolve() })),
      getTextContent: vi.fn().mockResolvedValue({
        items: [
          {
            str: "language learning happens quickly",
            width: 220,
            height: 14,
            transform: [1, 0, 0, 1, 30, 70],
          },
        ],
      }),
    };

    render(
      <PdfJsPage
        pdfDocument={{ getPage: vi.fn().mockResolvedValue(page) }}
        pageNumber={1}
        scale={1}
        studyWords={new Set(["happens"])}
        onTextSelection={vi.fn()}
        onRenderSuccess={onRenderSuccess}
      />,
    );

    await waitFor(() => expect(onRenderSuccess).toHaveBeenCalled());
    expect(getClientRects).toHaveBeenCalledTimes(1);
    expect(document.querySelectorAll("[data-pdf-highlight-text]")).toHaveLength(
      1,
    );
    expect(
      document.querySelector('[data-pdf-highlight-text="happens"]'),
    ).toHaveAttribute("data-study-highlight", "true");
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
      expect.objectContaining({
        text: "byte pair encoding",
        context: "byte pair encoding",
      }),
    );
  });

  it("merges adjacent PDF text selection fragments on the same visual line", async () => {
    const page = {
      getViewport: vi.fn(() => ({ width: 300, height: 100 })),
      render: vi.fn(() => ({ promise: Promise.resolve() })),
      getTextContent: vi.fn().mockResolvedValue({
        items: [
          {
            str: "pos embeddings is usually",
            width: 180,
            height: 14,
            transform: [1, 0, 0, 1, 30, 70],
          },
        ],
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
    selectText(
      textLayerText.firstChild!,
      0,
      "pos embeddings is usually".length,
    );
    fireEvent.mouseUp(textLayerText);

    expect(onTextSelection).toHaveBeenCalledWith(
      expect.objectContaining({
        rects: [
          expect.objectContaining({
            left: 30,
            top: 18,
            width: 180,
            height: 18,
          }),
        ],
      }),
    );
  });

  it("does not report text when mouseup has no PDF text selection", async () => {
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
        items: [
          {
            str: "boundary text",
            width: 120,
            height: 14,
            transform: [1, 0, 0, 1, 30, 70],
          },
        ],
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
        items: [
          {
            str: "highlighted text",
            width: 120,
            height: 14,
            transform: [1, 0, 0, 1, 30, 70],
          },
        ],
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
    expect(highlight).toHaveAttribute("fill", getPdfHighlightSwatch("blue"));
    expect(highlight).toHaveAttribute("opacity", "0.46");

    fireEvent.click(highlight!);

    expect(onSavedHighlightClick).toHaveBeenCalledWith(
      expect.objectContaining({ highlightId: 10, pageIndex: 0 }),
    );
  });

  it("prefers revision-bound PDF user-space quads when rendering saved highlights", async () => {
    const page = {
      rotate: 0,
      view: [0, 0, 100, 100],
      getViewport: vi.fn(() => ({
        width: 200,
        height: 200,
        convertToPdfPoint: (x: number, y: number) =>
          [x / 2, 100 - y / 2] as [number, number],
        convertToViewportPoint: (x: number, y: number) =>
          [x * 2, (100 - y) * 2] as [number, number],
      })),
      render: vi.fn(() => ({ promise: Promise.resolve() })),
      getTextContent: vi.fn().mockResolvedValue({
        items: [{ str: "native highlight" }],
      }),
    };
    const onSavedHighlightClick = vi.fn();

    render(
      <PdfJsPage
        pdfDocument={{ getPage: vi.fn().mockResolvedValue(page) }}
        pageNumber={1}
        scale={2}
        studyWords={new Set()}
        onTextSelection={vi.fn()}
        onSavedHighlightClick={onSavedHighlightClick}
        savedHighlights={[
          {
            id: 11,
            text: "native highlight",
            color: "green",
            pageIndex: 0,
            rects: [{ left: 0.7, top: 0.7, width: 0.1, height: 0.1 }],
            coordinateSpace: "pdf_user_space_v1",
            pageBox: "cropBox",
            pageX: 0,
            pageY: 0,
            pageWidth: 100,
            pageHeight: 100,
            pageUserUnit: 1,
            pageRotation: 0,
            pdfQuadPoints: [
              {
                x1: 10,
                y1: 90,
                x2: 30,
                y2: 90,
                x3: 10,
                y3: 80,
                x4: 30,
                y4: 80,
              },
            ],
          },
        ]}
      />,
    );

    await screen.findByText("native highlight");
    const highlight = document.querySelector('[data-saved-highlight-id="11"]');
    expect(highlight?.tagName.toLowerCase()).toBe("polygon");
    expect(highlight).toHaveAttribute(
      "data-pdf-coordinate-space",
      "pdf_user_space_v1",
    );
    expect(highlight).toHaveAttribute("points", "20,20 60,20 60,40 20,40");

    fireEvent.click(highlight!);
    expect(onSavedHighlightClick).toHaveBeenCalledWith({
      highlightId: 11,
      pageIndex: 0,
      menuAnchor: { left: 40, top: 20 },
    });
  });

  it("falls back when saved native geometry does not match the current PDF page", () => {
    const highlight = {
      id: 11,
      text: "native highlight",
      color: "green" as const,
      pageIndex: 0,
      rects: [{ left: 0.1, top: 0.1, width: 0.2, height: 0.1 }],
      coordinateSpace: "pdf_user_space_v1" as const,
      pageBox: "cropBox" as const,
      pageX: 10,
      pageY: 20,
      pageWidth: 100,
      pageHeight: 200,
      pageUserUnit: 2,
      pageRotation: 90 as const,
      pdfQuadPoints: [
        {
          x1: 10,
          y1: 20,
          x2: 20,
          y2: 20,
          x3: 10,
          y3: 30,
          x4: 20,
          y4: 30,
        },
      ],
    };
    const pageGeometry = {
      viewportWidth: 400,
      viewportHeight: 200,
      pageX: 10,
      pageY: 20,
      pageWidth: 100,
      pageHeight: 200,
      pageUserUnit: 2,
      pageRotation: 90 as const,
      convertToViewportPoint: (x: number, y: number) =>
        [x, y] as [number, number],
    };

    expect(canReplayPdfNativeGeometry(highlight, pageGeometry)).toBe(true);
    expect(
      canReplayPdfNativeGeometry(highlight, {
        ...pageGeometry,
        pageUserUnit: 1,
      }),
    ).toBe(false);
    expect(
      canReplayPdfNativeGeometry({ ...highlight, pageX: null }, pageGeometry),
    ).toBe(false);
  });

  it("renders the active text selection as an overlay after the DOM selection is cleared", async () => {
    const page = {
      getViewport: vi.fn(() => ({ width: 300, height: 100 })),
      render: vi.fn(() => ({ promise: Promise.resolve() })),
      getTextContent: vi.fn().mockResolvedValue({
        items: [
          {
            str: "active selection text",
            width: 140,
            height: 14,
            transform: [1, 0, 0, 1, 30, 70],
          },
        ],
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
        activeSelection={{
          text: "active selection",
          context: "active selection text",
          pageIndex: 0,
          pageNumber: 1,
          menuAnchor: { left: 80, top: 40 },
          rects: [{ left: 42, top: 55, width: 120, height: 18 }],
        }}
      />,
    );

    await screen.findByText("active selection text");
    const activeSelection = document.querySelector(
      '[data-active-pdf-selection="true"]',
    );
    expect(activeSelection).not.toBeNull();
    expect(activeSelection).toHaveAttribute("x", "42");
    expect(activeSelection).toHaveAttribute("y", "55");
    expect(activeSelection).toHaveAttribute("width", "120");
    expect(activeSelection).toHaveAttribute("height", "18");
  });

  it("does not report text selection after a touch scroll gesture", async () => {
    const page = {
      getViewport: vi.fn(() => ({ width: 300, height: 100 })),
      render: vi.fn(() => ({ promise: Promise.resolve() })),
      getTextContent: vi.fn().mockResolvedValue({
        items: [
          {
            str: "scroll text",
            width: 120,
            height: 14,
            transform: [1, 0, 0, 1, 30, 70],
          },
        ],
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

    const textLayerText = await screen.findByText("scroll text");
    mockRangeRect({ left: 40, top: 50, width: 80, height: 14 });
    selectText(textLayerText.firstChild!, 0, "scroll".length);

    fireEvent.touchStart(textLayerText, {
      touches: [{ clientX: 24, clientY: 30 }],
    });
    fireEvent.touchMove(textLayerText, {
      touches: [{ clientX: 24, clientY: 58 }],
    });
    fireEvent.touchEnd(textLayerText, {
      changedTouches: [{ clientX: 24, clientY: 58 }],
    });

    await new Promise((resolve) => window.setTimeout(resolve, 80));
    expect(onTextSelection).not.toHaveBeenCalled();
  });

  it("keeps the PDF overlay pass-through while saved highlight rects stay clickable", async () => {
    const page = {
      getViewport: vi.fn(() => ({ width: 300, height: 100 })),
      render: vi.fn(() => ({ promise: Promise.resolve() })),
      getTextContent: vi.fn().mockResolvedValue({
        items: [
          {
            str: "selectable text",
            width: 120,
            height: 14,
            transform: [1, 0, 0, 1, 30, 70],
          },
        ],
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
