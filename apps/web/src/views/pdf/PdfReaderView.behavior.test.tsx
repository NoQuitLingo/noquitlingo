import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import PdfReaderView from "./PdfReaderView";

const pdfApiMocks = vi.hoisted(() => ({
  getPdfBundle: vi.fn(),
  getPdfProgress: vi.fn(),
  putPdfProgress: vi.fn(),
  getPdfOcrStatus: vi.fn(),
  scanPdfOcrPage: vi.fn(),
}));

const mediaUrlMocks = vi.hoisted(() => ({
  buildContentAssetUrl: vi.fn((sourceId: string, assetPath: string) =>
    `/asset/${encodeURIComponent(sourceId)}/${encodeURIComponent(assetPath)}`,
  ),
}));

const sharedMocks = vi.hoisted(() => ({
  handleWordClick: vi.fn(),
  closeInspector: vi.fn(),
}));

const apiClientMocks = vi.hoisted(() => ({
  getUnfamiliarItems: vi.fn(),
  invalidateUnfamiliarItemsCache: vi.fn(),
}));

const authApiMocks = vi.hoisted(() => ({
  apiPut: vi.fn(),
}));

const pdfDocumentLoaderMocks = vi.hoisted(() => ({
  loadPdfDocument: vi.fn(),
}));

const pdfTextLayerMocks = vi.hoisted(() => ({
  renderPdfTextLayer: vi.fn(),
}));

const contentAnnotationMocks = vi.hoisted(() => ({
  getContentAnnotations: vi.fn(),
  createContentAnnotation: vi.fn(),
  deleteContentAnnotation: vi.fn(),
}));

const clipboardMocks = vi.hoisted(() => ({
  writeText: vi.fn(),
}));

vi.mock("../../api/pdf", () => pdfApiMocks);

vi.mock("../../utils/mediaUrl", () => mediaUrlMocks);

vi.mock("../../api/client", () => apiClientMocks);

vi.mock("../../api/auth", () => authApiMocks);

vi.mock("./pdfDocumentLoader", () => pdfDocumentLoaderMocks);

vi.mock("./pdfTextLayer", () => pdfTextLayerMocks);

vi.mock("../../api/contentAnnotations", () => contentAnnotationMocks);

vi.mock("@lumoralingo/shared", () => ({
  useWordExplainer: () => ({
    selectedWord: "opaque",
    isPhrase: false,
    inspectorData: { found: true },
    isInspecting: false,
    contextExplanation: "",
    isExplaining: false,
    explainStyle: "default",
    currentSentenceContext: "The rule was opaque.",
    handleWordClick: sharedMocks.handleWordClick,
    closeInspector: sharedMocks.closeInspector,
    changeExplainStyle: vi.fn(),
    generatedImage: null,
    isGeneratingImage: false,
    imagePrompt: null,
    generateImage: vi.fn(),
  }),
}));

vi.mock("../../components/reading/WordInspector", () => ({
  default: (props: {
    selectedWord: string | null;
    onMarkAsKnown: (word: string) => void | Promise<void>;
    lookupSourceMeta?: { sourceType?: string; sourceId?: string | null };
  }) => (
    <aside aria-label="Word inspector">
      <span>{props.selectedWord}</span>
      <span>{props.lookupSourceMeta?.sourceType}</span>
      <span>{props.lookupSourceMeta?.sourceId}</span>
      <button type="button" onClick={() => void props.onMarkAsKnown("opaque")}>
        Mark known
      </button>
    </aside>
  ),
}));

vi.mock("../../components/layout/AppTopNav", () => ({
  default: () => <nav aria-label="Primary navigation" />,
}));

const renderReader = () =>
  render(
    <MemoryRouter initialEntries={["/pdf/sample-pdf"]}>
      <Routes>
        <Route path="/pdf/:itemId" element={<PdfReaderView />} />
      </Routes>
    </MemoryRouter>,
  );

const createPdfDocumentMock = (pageCount: number, textByPage?: Record<number, string>) => ({
  numPages: pageCount,
  getPage: vi.fn(async (pageNumber: number) => {
    const text = textByPage?.[pageNumber] ?? "opaque";
    return {
      getViewport: vi.fn(({ scale }: { scale: number }) => ({
        width: 800 * scale,
        height: 1000 * scale,
      })),
      render: vi.fn(() => ({ promise: Promise.resolve() })),
      getTextContent: vi.fn().mockResolvedValue({
        items: [
          {
            str: text,
            width: 80,
            height: 18,
            transform: [1, 0, 0, 1, 120, 850],
          },
        ],
      }),
    };
  }),
});

const findPdfHighlight = async (text: string) => {
  const normalized = text.toLowerCase().trim().replace(/\s+/g, " ");
  return waitFor(() => {
    const highlight = document.querySelector(`[data-pdf-highlight-text="${normalized}"]`);
    expect(highlight).not.toBeNull();
    return highlight as Element;
  });
};

const findPdfTextLayerText = async (text: string) =>
  waitFor(() => {
    const textLayer = document.querySelector(".textLayer");
    expect(textLayer).not.toBeNull();
    expect(textLayer).toHaveTextContent(text);
    return textLayer as HTMLElement;
  });

const getPdfOverlay = () => {
  const canvas = screen.getByLabelText(/^PDF page \d+ canvas$/);
  return canvas.parentElement?.querySelector("svg[aria-hidden='true']") as SVGElement | null;
};

const selectText = (textNode: ChildNode, start: number, end: number) => {
  const range = document.createRange();
  range.setStart(textNode, start);
  range.setEnd(textNode, end);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
};

const mockRangeClientRects = () => {
  const rect = {
    left: 100,
    top: 100,
    right: 160,
    bottom: 120,
    width: 60,
    height: 20,
    x: 100,
    y: 100,
    toJSON: () => ({}),
  } as DOMRect;
  Object.defineProperty(Range.prototype, "getClientRects", {
    configurable: true,
    value: vi.fn(() => [rect]),
  });
};

const mockReaderViewportWidth = (width: number) => {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function getMockRect(this: HTMLElement) {
    const element = this;
    const rectWidth = element.dataset.pdfReaderViewport === "true" ? width : 0;
    return {
      left: 0,
      top: 0,
      right: rectWidth,
      bottom: 800,
      width: rectWidth,
      height: 800,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    } as DOMRect;
  });
};

describe("PdfReaderView", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  beforeEach(() => {
    Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
      configurable: true,
      value: vi.fn(() => ({ canvas: document.createElement("canvas") })),
    });
    window.getSelection()?.removeAllRanges();
    pdfApiMocks.getPdfBundle.mockReset();
    pdfApiMocks.getPdfProgress.mockReset();
    pdfApiMocks.putPdfProgress.mockReset();
    pdfApiMocks.getPdfOcrStatus.mockReset();
    pdfApiMocks.scanPdfOcrPage.mockReset();
    mediaUrlMocks.buildContentAssetUrl.mockClear();
    sharedMocks.handleWordClick.mockClear();
    sharedMocks.closeInspector.mockClear();
    apiClientMocks.getUnfamiliarItems.mockReset();
    apiClientMocks.getUnfamiliarItems.mockResolvedValue({ items: [] });
    apiClientMocks.invalidateUnfamiliarItemsCache.mockReset();
    authApiMocks.apiPut.mockReset();
    authApiMocks.apiPut.mockResolvedValue({});
    pdfDocumentLoaderMocks.loadPdfDocument.mockReset();
    pdfDocumentLoaderMocks.loadPdfDocument.mockResolvedValue(createPdfDocumentMock(2));
    pdfTextLayerMocks.renderPdfTextLayer.mockReset();
    pdfTextLayerMocks.renderPdfTextLayer.mockImplementation(async ({ container, textContentSource }) => {
      container.replaceChildren();
      const span = document.createElement("span");
      span.textContent = textContentSource.items.map((item: { str: string }) => item.str).join(" ");
      container.append(span);
      return { promise: Promise.resolve(), cancel: vi.fn() };
    });
    contentAnnotationMocks.getContentAnnotations.mockReset();
    contentAnnotationMocks.getContentAnnotations.mockResolvedValue({ items: [] });
    contentAnnotationMocks.createContentAnnotation.mockReset();
    contentAnnotationMocks.createContentAnnotation.mockImplementation(async (payload) => ({
      id: 42,
      user_id: "u1",
      created_at: "2026-06-21T00:00:00Z",
      updated_at: "2026-06-21T00:00:00Z",
      ...payload,
    }));
    contentAnnotationMocks.deleteContentAnnotation.mockReset();
    contentAnnotationMocks.deleteContentAnnotation.mockResolvedValue({ status: "ok" });
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: clipboardMocks.writeText.mockResolvedValue(undefined),
      },
    });
    clipboardMocks.writeText.mockClear();

    pdfApiMocks.getPdfBundle.mockResolvedValue({
      id: "sample-pdf",
      source_type: "pdf",
      title: "Sample PDF",
      blocks: [
        {
          type: "image",
          page_index: 0,
          image_path: "pages/0",
          image_width: 800,
          image_height: 1000,
          alt: "Page 1",
        },
        {
          type: "image",
          page_index: 1,
          image_path: "pages/1",
          image_width: 800,
          image_height: 1000,
          alt: "Page 2",
        },
      ],
      metadata: { page_count: 2, document_asset_path: "document" },
    });
    pdfApiMocks.getPdfProgress.mockResolvedValue({
      source_type: "pdf",
      source_id: "pdf:sample-pdf:0",
      anchor: { kind: "page", index: 0 },
      updated_at: null,
    });
    pdfApiMocks.putPdfProgress.mockResolvedValue({
      source_type: "pdf",
      source_id: "pdf:sample-pdf:0",
      anchor: { kind: "page", index: 1 },
      updated_at: null,
    });
    pdfApiMocks.getPdfOcrStatus.mockResolvedValue({
      status: "missing",
      source_id: "pdf:sample-pdf:0",
    });
  });

  it("fetches the PDF bundle and renders the first page image", async () => {
    renderReader();

    expect(await screen.findByRole("heading", { name: "Sample PDF" })).toBeVisible();
    expect(pdfApiMocks.getPdfBundle).toHaveBeenCalledWith("pdf:sample-pdf:0");

    expect(await screen.findByLabelText("PDF page 1 canvas")).toBeVisible();
    expect(await findPdfTextLayerText("opaque")).toHaveClass("textLayer");
    expect(getPdfOverlay()).not.toBeNull();
    expect(screen.getByText("Page 1 of 2")).toBeVisible();
  });

  it("opens PDF selection actions and only looks up after Lookup is clicked", async () => {
    const user = userEvent.setup();
    mockRangeClientRects();
    renderReader();

    const textLayer = await findPdfTextLayerText("opaque");
    const textNode = textLayer.firstChild?.firstChild;
    expect(textNode).toBeTruthy();
    selectText(textNode!, 0, "opaque".length);
    fireEvent.mouseUp(textLayer.firstChild as Element);

    expect(await screen.findByRole("toolbar", { name: "PDF selection actions" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Lookup" })).toBeVisible();
    expect(sharedMocks.handleWordClick).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Lookup" }));

    await waitFor(() =>
      expect(sharedMocks.handleWordClick).toHaveBeenCalledWith("opaque", "opaque", "opaque", {
        sourceType: "pdf",
        sourceId: "pdf:sample-pdf:0",
      }),
    );
  });

  it("creates a persistent colored PDF highlight from the selection menu", async () => {
    const user = userEvent.setup();
    mockRangeClientRects();
    renderReader();

    const textLayer = await findPdfTextLayerText("opaque");
    const textNode = textLayer.firstChild?.firstChild;
    selectText(textNode!, 0, "opaque".length);
    fireEvent.mouseUp(textLayer.firstChild as Element);

    await user.click(await screen.findByRole("button", { name: "Blue" }));

    await waitFor(() =>
      expect(contentAnnotationMocks.createContentAnnotation).toHaveBeenCalledWith({
        source_type: "pdf",
        source_id: "pdf:sample-pdf:0",
        annotation_type: "highlight",
        page_index: 0,
        text: "opaque",
        rects: [{ left: 0.125, top: 0.1, width: 0.075, height: 0.02 }],
        color: "blue",
      }),
    );
    expect(await waitFor(() => document.querySelector('[data-saved-highlight-id="42"]'))).not.toBeNull();
  });

  it("creates a default yellow PDF highlight when clicking the Highlight action", async () => {
    const user = userEvent.setup();
    mockRangeClientRects();
    renderReader();

    const textLayer = await findPdfTextLayerText("opaque");
    const textNode = textLayer.firstChild?.firstChild;
    selectText(textNode!, 0, "opaque".length);
    fireEvent.mouseUp(textLayer.firstChild as Element);

    await user.click(await screen.findByRole("button", { name: "Highlight" }));

    await waitFor(() =>
      expect(contentAnnotationMocks.createContentAnnotation).toHaveBeenCalledWith(
        expect.objectContaining({ color: "yellow", text: "opaque" }),
      ),
    );
  });

  it("copies selected PDF text without lookup", async () => {
    const user = userEvent.setup();
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: clipboardMocks.writeText.mockResolvedValue(undefined) },
    });
    mockRangeClientRects();
    renderReader();

    const textLayer = await findPdfTextLayerText("opaque");
    const textNode = textLayer.firstChild?.firstChild;
    selectText(textNode!, 0, "opaque".length);
    fireEvent.mouseUp(textLayer.firstChild as Element);

    await user.click(await screen.findByRole("button", { name: "Copy" }));

    expect(clipboardMocks.writeText).toHaveBeenCalledWith("opaque");
    expect(sharedMocks.handleWordClick).not.toHaveBeenCalled();
  });

  it("dismisses PDF selection actions with Escape", async () => {
    mockRangeClientRects();
    renderReader();

    const textLayer = await findPdfTextLayerText("opaque");
    const textNode = textLayer.firstChild?.firstChild;
    selectText(textNode!, 0, "opaque".length);
    fireEvent.mouseUp(textLayer.firstChild as Element);

    expect(await screen.findByRole("toolbar", { name: "PDF selection actions" })).toBeVisible();
    fireEvent.keyDown(window, { key: "Escape" });

    await waitFor(() =>
      expect(screen.queryByRole("toolbar", { name: "PDF selection actions" })).toBeNull(),
    );
    expect(window.getSelection()?.toString()).toBe("");
  });

  it("dismisses PDF selection actions when clicking outside", async () => {
    mockRangeClientRects();
    renderReader();

    const textLayer = await findPdfTextLayerText("opaque");
    const textNode = textLayer.firstChild?.firstChild;
    selectText(textNode!, 0, "opaque".length);
    fireEvent.mouseUp(textLayer.firstChild as Element);

    expect(await screen.findByRole("toolbar", { name: "PDF selection actions" })).toBeVisible();
    fireEvent.mouseDown(document.body);

    await waitFor(() =>
      expect(screen.queryByRole("toolbar", { name: "PDF selection actions" })).toBeNull(),
    );
  });

  it("removes overlapping saved PDF highlights from the selection menu", async () => {
    const user = userEvent.setup();
    mockRangeClientRects();
    contentAnnotationMocks.getContentAnnotations.mockResolvedValueOnce({
      items: [
        {
          id: 7,
          user_id: "u1",
          source_type: "pdf",
          source_id: "pdf:sample-pdf:0",
          annotation_type: "highlight",
          page_index: 0,
          text: "opaque",
          rects: [{ left: 0.125, top: 0.1, width: 0.075, height: 0.02 }],
          color: "yellow",
          created_at: "2026-06-21T00:00:00Z",
          updated_at: "2026-06-21T00:00:00Z",
        },
      ],
    });
    renderReader();

    await waitFor(() =>
      expect(document.querySelector('[data-saved-highlight-id="7"]')).not.toBeNull(),
    );
    const textLayer = await findPdfTextLayerText("opaque");
    const textNode = textLayer.firstChild?.firstChild;
    selectText(textNode!, 0, "opaque".length);
    fireEvent.mouseUp(textLayer.firstChild as Element);

    await user.click(await screen.findByRole("button", { name: "Remove highlight" }));

    await waitFor(() => expect(contentAnnotationMocks.deleteContentAnnotation).toHaveBeenCalledWith(7));
    expect(document.querySelector('[data-saved-highlight-id="7"]')).toBeNull();
  });

  it("opens remove actions when clicking an existing saved PDF highlight", async () => {
    const user = userEvent.setup();
    contentAnnotationMocks.getContentAnnotations.mockResolvedValueOnce({
      items: [
        {
          id: 7,
          user_id: "u1",
          source_type: "pdf",
          source_id: "pdf:sample-pdf:0",
          annotation_type: "highlight",
          page_index: 0,
          text: "opaque",
          rects: [{ left: 0.125, top: 0.1, width: 0.075, height: 0.02 }],
          color: "yellow",
          created_at: "2026-06-21T00:00:00Z",
          updated_at: "2026-06-21T00:00:00Z",
        },
      ],
    });
    renderReader();

    const highlight = await waitFor(() => {
      const node = document.querySelector('[data-saved-highlight-id="7"]');
      expect(node).not.toBeNull();
      return node as Element;
    });
    fireEvent.click(highlight);

    expect(await screen.findByRole("toolbar", { name: "PDF selection actions" })).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Remove highlight" }));

    await waitFor(() => expect(contentAnnotationMocks.deleteContentAnnotation).toHaveBeenCalledWith(7));
  });

  it("loads the PDF.js document asset from bundle metadata", async () => {
    renderReader();

    await screen.findByRole("heading", { name: "Sample PDF" });

    await waitFor(() =>
      expect(pdfDocumentLoaderMocks.loadPdfDocument).toHaveBeenCalledWith(
        "pdf:sample-pdf:0",
        "document",
      ),
    );
  });

  it("does not flash the fallback page image while the PDF.js document is loading", async () => {
    pdfDocumentLoaderMocks.loadPdfDocument.mockReturnValueOnce(new Promise(() => undefined));

    renderReader();

    expect(await screen.findByRole("heading", { name: "Sample PDF" })).toBeVisible();
    await waitFor(() => expect(pdfDocumentLoaderMocks.loadPdfDocument).toHaveBeenCalled());

    expect(screen.queryByLabelText("Page 1")).toBeNull();
    expect(document.querySelector('img[src*="pages%2F0"]')).toBeNull();
    expect(screen.getByText("Loading PDF document...")).toBeVisible();
  });

  it("moves between pages and persists PDF page progress", async () => {
    const user = userEvent.setup();
    renderReader();

    await screen.findByLabelText("PDF page 1 canvas");
    await user.click(screen.getByRole("button", { name: "Next page" }));

    await waitFor(() =>
      expect(pdfApiMocks.putPdfProgress).toHaveBeenCalledWith("pdf:sample-pdf:0", 1),
    );
    expect(screen.getByLabelText("PDF page 2 canvas")).toBeVisible();
    expect(screen.getByText("Page 2 of 2")).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Previous page" }));

    await waitFor(() =>
      expect(pdfApiMocks.putPdfProgress).toHaveBeenCalledWith("pdf:sample-pdf:0", 0),
    );
    expect(screen.getByLabelText("PDF page 1 canvas")).toBeVisible();
  });

  it("turns PDF pages with reader keyboard shortcuts", async () => {
    renderReader();

    await screen.findByLabelText("PDF page 1 canvas");
    fireEvent.keyDown(window, { key: "ArrowRight" });

    await waitFor(() =>
      expect(pdfApiMocks.putPdfProgress).toHaveBeenCalledWith("pdf:sample-pdf:0", 1),
    );
    expect(screen.getByLabelText("PDF page 2 canvas")).toBeVisible();

    fireEvent.keyDown(window, { key: "ArrowLeft" });

    await waitFor(() =>
      expect(pdfApiMocks.putPdfProgress).toHaveBeenCalledWith("pdf:sample-pdf:0", 0),
    );
    expect(screen.getByLabelText("PDF page 1 canvas")).toBeVisible();
  });

  it("does not turn PDF pages from keyboard shortcuts while text is selected", async () => {
    mockRangeClientRects();
    renderReader();

    const textLayer = await findPdfTextLayerText("opaque");
    const textNode = textLayer.firstChild?.firstChild;
    selectText(textNode!, 0, "opaque".length);
    fireEvent.mouseUp(textLayer.firstChild as Element);

    expect(await screen.findByRole("toolbar", { name: "PDF selection actions" })).toBeVisible();
    fireEvent.keyDown(window, { key: "ArrowRight" });

    expect(screen.getByLabelText("PDF page 1 canvas")).toBeVisible();
    expect(pdfApiMocks.putPdfProgress).not.toHaveBeenCalledWith("pdf:sample-pdf:0", 1);
  });

  it("uses a floating page navigator and opens jump input from the page indicator", async () => {
    const user = userEvent.setup();
    renderReader();

    await screen.findByLabelText("PDF page 1 canvas");

    expect(screen.getByRole("navigation", { name: "PDF page navigation" })).toBeVisible();
    expect(screen.queryByLabelText("Jump to page")).toBeNull();

    await user.click(screen.getByRole("button", { name: "Open page jump" }));

    expect(screen.getByLabelText("Jump to page")).toBeVisible();
  });

  it("keeps the PDF page navigator as an overlay outside scroll content flow", async () => {
    renderReader();

    await screen.findByLabelText("PDF page 1 canvas");

    const navigator = screen.getByRole("navigation", { name: "PDF page navigation" });
    expect(navigator).toHaveClass("absolute");
    expect(navigator).toHaveClass("bottom-[calc(var(--app-mobile-bottom-nav-height,3.9rem)+env(safe-area-inset-bottom)+0.5rem)]");
    expect(navigator).not.toHaveClass("sticky");
    expect(navigator.closest("[data-pdf-reader-viewport]")).toBeNull();
  });

  it("uses compact mobile PDF page controls", async () => {
    renderReader();

    await screen.findByLabelText("PDF page 1 canvas");

    expect(screen.getByRole("button", { name: "Previous page" })).toHaveClass("h-9", "w-9", "sm:h-11", "sm:w-11");
    expect(screen.getByRole("button", { name: "Next page" })).toHaveClass("h-9", "w-9", "sm:h-11", "sm:w-11");
    expect(screen.getByRole("button", { name: "Open page jump" })).toHaveClass("min-w-20", "text-xs", "sm:min-w-24", "sm:text-sm");
  });

  it("centers shorter PDF pages vertically without pushing tall pages offscreen", async () => {
    renderReader();

    const canvas = await screen.findByLabelText("PDF page 1 canvas");
    const pageWrapper = canvas.closest("[data-pdf-page-frame]");

    expect(pageWrapper).toHaveClass("my-auto");
  });

  it("turns PDF pages from safe side gutters", async () => {
    const user = userEvent.setup();
    renderReader();

    await screen.findByLabelText("PDF page 1 canvas");
    await user.click(screen.getByRole("button", { name: "Next page gutter" }));

    await waitFor(() =>
      expect(pdfApiMocks.putPdfProgress).toHaveBeenCalledWith("pdf:sample-pdf:0", 1),
    );
    expect(screen.getByLabelText("PDF page 2 canvas")).toBeVisible();
  });

  it("does not turn PDF pages from gutter drags", async () => {
    renderReader();

    await screen.findByLabelText("PDF page 1 canvas");
    const gutter = screen.getByRole("button", { name: "Next page gutter" });
    fireEvent.pointerDown(gutter, { clientX: 10, clientY: 10, pointerId: 1 });
    fireEvent.pointerUp(gutter, { clientX: 42, clientY: 10, pointerId: 1 });

    expect(screen.getByLabelText("PDF page 1 canvas")).toBeVisible();
    expect(pdfApiMocks.putPdfProgress).not.toHaveBeenCalledWith("pdf:sample-pdf:0", 1);
  });

  it("does not turn PDF pages from gutters while text is selected", async () => {
    const user = userEvent.setup();
    mockRangeClientRects();
    renderReader();

    const textLayer = await findPdfTextLayerText("opaque");
    const textNode = textLayer.firstChild?.firstChild;
    selectText(textNode!, 0, "opaque".length);
    fireEvent.mouseUp(textLayer.firstChild as Element);

    expect(await screen.findByRole("toolbar", { name: "PDF selection actions" })).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Next page gutter" }));

    expect(screen.getByLabelText("PDF page 1 canvas")).toBeVisible();
    expect(pdfApiMocks.putPdfProgress).not.toHaveBeenCalledWith("pdf:sample-pdf:0", 1);
  });

  it("disables side gutters when manual zoom makes the PDF horizontally scrollable", async () => {
    const user = userEvent.setup();
    mockReaderViewportWidth(800);
    renderReader();

    const canvas = await screen.findByLabelText("PDF page 1 canvas");
    await waitFor(() => expect(canvas).toHaveStyle({ width: "800px" }));
    await user.click(screen.getByRole("button", { name: "Zoom in" }));
    await waitFor(() => expect(Number.parseFloat(canvas.style.width)).toBeCloseTo(880));

    await user.click(screen.getByRole("button", { name: "Next page gutter" }));

    expect(screen.getByLabelText("PDF page 1 canvas")).toBeVisible();
    expect(pdfApiMocks.putPdfProgress).not.toHaveBeenCalledWith("pdf:sample-pdf:0", 1);
  });

  it("jumps to a typed page and resets zoom to fit width", async () => {
    const user = userEvent.setup();
    renderReader();

    await screen.findByLabelText("PDF page 1 canvas");
    await user.click(screen.getByRole("button", { name: "Zoom in" }));
    await user.click(screen.getByRole("button", { name: "Open page jump" }));
    await user.clear(screen.getByLabelText("Jump to page"));
    await user.type(screen.getByLabelText("Jump to page"), "2{Enter}");

    await waitFor(() =>
      expect(pdfApiMocks.putPdfProgress).toHaveBeenCalledWith("pdf:sample-pdf:0", 1),
    );
    expect(screen.getByLabelText("PDF page 2 canvas")).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Fit width" }));

    expect(await screen.findByText("100%", { selector: "span" })).toBeVisible();
  });

  it("defaults to a capped fit-width PDF zoom for clearer first render", async () => {
    mockReaderViewportWidth(900);

    renderReader();

    const canvas = await screen.findByLabelText("PDF page 1 canvas");

    await waitFor(() => expect(canvas).toHaveStyle({ width: "860px" }));
    expect(await screen.findByText("108%", { selector: "span" })).toBeVisible();
  });

  it("returns to fit-width zoom after manual PDF zoom", async () => {
    const user = userEvent.setup();
    mockReaderViewportWidth(900);

    renderReader();

    const canvas = await screen.findByLabelText("PDF page 1 canvas");
    await waitFor(() => expect(canvas).toHaveStyle({ width: "860px" }));

    await user.click(screen.getByRole("button", { name: "Zoom in" }));
    await waitFor(() => expect(canvas).toHaveStyle({ width: "940px" }));

    await user.click(screen.getByRole("button", { name: "Fit width" }));

    await waitFor(() => expect(canvas).toHaveStyle({ width: "860px" }));
    expect(await screen.findByText("108%", { selector: "span" })).toBeVisible();
  });

  it("renders PDF.js text layer selection without interactive word overlays", async () => {
    apiClientMocks.getUnfamiliarItems.mockResolvedValue({
      items: [{ text: "opaque", item_type: "word" }],
    });
    pdfDocumentLoaderMocks.loadPdfDocument.mockResolvedValueOnce(createPdfDocumentMock(1));
    pdfApiMocks.getPdfBundle.mockResolvedValueOnce({
      id: "sample-pdf",
      source_type: "pdf",
      title: "Sample PDF",
      blocks: [
        {
          type: "image",
          page_index: 0,
          image_path: "pages/0",
          image_width: 800,
          image_height: 1000,
          alt: "Page 1",
        },
      ],
      metadata: {
        page_count: 1,
        document_asset_path: "document",
        text_layer: {
          pages: [
            {
              page_index: 0,
              coordinate_space: "rendered_page_pixels",
              spans: [
                {
                  id: "s0",
                  text: "The rule was opaque.",
                  reading_order: 0,
                  bbox: { x: 80, y: 120, width: 260, height: 28 },
                  tokens: [
                    {
                      id: "t0",
                      text: "opaque",
                      normalized: "opaque",
                      bbox: { x: 230, y: 120, width: 80, height: 28 },
                    },
                  ],
                },
              ],
            },
          ],
        },
      },
    });

    renderReader();

    const textLayer = await findPdfTextLayerText("opaque");
    expect(textLayer).toHaveClass("select-text");
    const overlay = getPdfOverlay();
    expect(overlay).not.toBeNull();
    expect(screen.queryByRole("button", { name: "opaque" })).toBeNull();

    const inspector = screen.getByRole("complementary", { name: "Word inspector" });
    expect(inspector).toHaveTextContent("pdf");
    expect(inspector).toHaveTextContent("pdf:sample-pdf:0");
  });

  it("does not highlight single tokens from unfamiliar phrases", async () => {
    apiClientMocks.getUnfamiliarItems.mockResolvedValue({
      items: [{ text: "from scratch", item_type: "phrase" }],
    });
    pdfDocumentLoaderMocks.loadPdfDocument.mockResolvedValueOnce(
      createPdfDocumentMock(1, { 1: "from" }),
    );
    pdfApiMocks.getPdfBundle.mockResolvedValueOnce({
      id: "sample-pdf",
      source_type: "pdf",
      title: "Sample PDF",
      blocks: [
        {
          type: "image",
          page_index: 0,
          image_path: "pages/0",
          image_width: 800,
          image_height: 1000,
          alt: "Page 1",
        },
      ],
      metadata: {
        page_count: 1,
        document_asset_path: "document",
        text_layer: {
          pages: [
            {
              page_index: 0,
              spans: [
                {
                  id: "s0",
                  text: "Build from scratch.",
                  reading_order: 0,
                  bbox: { x: 80, y: 120, width: 260, height: 28 },
                  tokens: [
                    {
                      id: "t0",
                      text: "from",
                      normalized: "from",
                      bbox: { x: 120, y: 120, width: 40, height: 28 },
                    },
                  ],
                },
              ],
            },
          ],
        },
      },
    });

    renderReader();

    await findPdfTextLayerText("from");
    expect(document.querySelector('[data-pdf-highlight-text="from"][data-study-highlight="true"]')).toBeNull();
  });

  it("does not pass unfamiliar words into the PDF.js page as automatic study highlights", async () => {
    mockRangeClientRects();
    apiClientMocks.getUnfamiliarItems.mockResolvedValue({
      items: [{ text: "happen", item_type: "word" }],
    });
    const pdfDocument = createPdfDocumentMock(1, { 1: "language learning can happen quickly" });
    pdfDocumentLoaderMocks.loadPdfDocument.mockResolvedValueOnce(pdfDocument);
    pdfApiMocks.getPdfBundle.mockResolvedValueOnce({
      id: "sample-pdf",
      source_type: "pdf",
      title: "Sample PDF",
      blocks: [
        {
          type: "image",
          page_index: 0,
          image_path: "pages/0",
          image_width: 800,
          image_height: 1000,
          alt: "Page 1",
        },
      ],
      metadata: {
        page_count: 1,
        document_asset_path: "document",
      },
    });

    renderReader();

    await findPdfTextLayerText("language learning can happen quickly");

    await waitFor(() => expect(apiClientMocks.getUnfamiliarItems).toHaveBeenCalled());
    expect(document.querySelector('[data-pdf-highlight-text="happen"][data-study-highlight="true"]')).toBeNull();
  });

  it("marks PDF lookup words as known and removes their highlight", async () => {
    const user = userEvent.setup();
    apiClientMocks.getUnfamiliarItems.mockResolvedValue({
      items: [{ text: "opaque", item_type: "word" }],
    });
    pdfDocumentLoaderMocks.loadPdfDocument.mockResolvedValueOnce(createPdfDocumentMock(1));
    pdfApiMocks.getPdfBundle.mockResolvedValueOnce({
      id: "sample-pdf",
      source_type: "pdf",
      title: "Sample PDF",
      blocks: [
        {
          type: "image",
          page_index: 0,
          image_path: "pages/0",
          image_width: 800,
          image_height: 1000,
          alt: "Page 1",
        },
      ],
      metadata: {
        page_count: 1,
        document_asset_path: "document",
        text_layer: {
          pages: [
            {
              page_index: 0,
              spans: [
                {
                  id: "s0",
                  text: "The rule was opaque.",
                  reading_order: 0,
                  bbox: { x: 80, y: 120, width: 260, height: 28 },
                  tokens: [
                    {
                      id: "t0",
                      text: "opaque",
                      normalized: "opaque",
                      bbox: { x: 230, y: 120, width: 80, height: 28 },
                    },
                  ],
                },
              ],
            },
          ],
        },
      },
    });

    renderReader();

    await findPdfTextLayerText("opaque");
    await user.click(screen.getByRole("button", { name: "Mark known" }));

    await waitFor(() =>
      expect(authApiMocks.apiPut).toHaveBeenCalledWith("/api/proficiency/word", {
        word: "opaque",
        status: "mastered",
      }),
    );
    expect(sharedMocks.closeInspector).toHaveBeenCalled();
    expect(apiClientMocks.invalidateUnfamiliarItemsCache).toHaveBeenCalled();
  });

  it("runs manual OCR for the current PDF page and renders ready regions", async () => {
    const user = userEvent.setup();
    pdfApiMocks.scanPdfOcrPage.mockResolvedValue({
      status: "ready",
      source_id: "pdf:sample-pdf:0",
      result: {
        source_id: "pdf:sample-pdf:0",
        target: { kind: "page", id: "0", index: 0 },
        status: "ready",
        image_width: 800,
        image_height: 1000,
        coordinate_space: "original_image_pixels",
        coordinate_unit: "pixel",
        geometry_backprojected: true,
        regions: [
          {
            id: "r0",
            text: "Scanned text",
            reading_order: 0,
            bbox: { x: 100, y: 160, width: 220, height: 40 },
            geometry_quality: "provider",
            geometry_source: "word_detector",
          },
        ],
      },
    });

    renderReader();

    await screen.findByLabelText("PDF page 1 canvas");
    await user.click(screen.getByRole("button", { name: "Scan page text" }));

    await waitFor(() =>
      expect(pdfApiMocks.scanPdfOcrPage).toHaveBeenCalledWith("pdf:sample-pdf:0", 0),
    );
    expect(screen.getByRole("button", { name: "Scanned text" })).toBeVisible();
    expect(screen.getByText("OCR ready")).toBeVisible();
  });
});
