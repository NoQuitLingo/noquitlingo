import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Link, MemoryRouter, Route, Routes } from "react-router-dom";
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
  buildContentAssetUrl: vi.fn(
    (sourceId: string, assetPath: string) =>
      `/asset/${encodeURIComponent(sourceId)}/${encodeURIComponent(assetPath)}`,
  ),
}));

const sharedMocks = vi.hoisted(() => ({
  handleWordClick: vi.fn(),
  closeInspector: vi.fn(),
}));

const highlightStateMocks = vi.hoisted(() => ({
  studyWordSet: new Set<string>(),
  studyPhraseSet: new Set<string>(),
  wordbookWordSet: new Set<string>(),
  wordbookPhraseSet: new Set<string>(),
  masteredWordSet: new Set<string>(),
  masteredPhraseSet: new Set<string>(),
}));

const apiClientMocks = vi.hoisted(() => ({
  invalidateUnfamiliarItemsCache: vi.fn(),
}));

const authApiMocks = vi.hoisted(() => ({
  apiPut: vi.fn(),
}));

const pdfDocumentLoaderMocks = vi.hoisted(() => ({
  loadPdfDocument: vi.fn(),
  destroyPdfDocument: vi.fn(),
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

vi.mock("../../hooks/useWordExplainer", () => ({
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
    openLookup: sharedMocks.handleWordClick,
    contextualLookupSession: null,
    conversation: undefined,
    closeInspector: sharedMocks.closeInspector,
    changeExplainStyle: vi.fn(),
    generatedImage: null,
    isGeneratingImage: false,
    imagePrompt: null,
    generateImage: vi.fn(),
  }),
}));

vi.mock("../../hooks/useHighlightState", () => ({
  useHighlightState: () => highlightStateMocks,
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
      <Link to="/pdf/next-pdf">Open next PDF</Link>
      <Routes>
        <Route path="/pdf/:itemId" element={<PdfReaderView />} />
      </Routes>
    </MemoryRouter>,
  );

const createPdfDocumentMock = (
  pageCount: number,
  textByPage?: Record<number, string>,
) => ({
  numPages: pageCount,
  destroy: vi.fn(async () => undefined),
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

const findPdfTextLayerText = async (text: string) =>
  waitFor(() => {
    const textLayer = document.querySelector(".textLayer");
    expect(textLayer).not.toBeNull();
    expect(textLayer).toHaveTextContent(text);
    return textLayer as HTMLElement;
  });

const getPdfOverlay = () => {
  const canvas = screen.getByLabelText(/^PDF page \d+ canvas$/);
  return canvas.parentElement?.querySelector(
    "svg[aria-hidden='true']",
  ) as SVGElement | null;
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
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function getMockRect(this: HTMLElement) {
      const element = this;
      const rectWidth =
        element.dataset.pdfReaderViewport === "true" ? width : 0;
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
    },
  );
};

const chooseReaderMode = async (
  user: ReturnType<typeof userEvent.setup>,
  mode: "Page" | "Scroll",
) => {
  await openReaderTools(user);
  await user.click(screen.getByRole("button", { name: `${mode} mode` }));
};

const openReaderTools = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(screen.getByRole("button", { name: "Reader tools" }));
  return screen.getByRole("group", { name: "PDF reader tools" });
};

describe("PdfReaderView", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  beforeEach(() => {
    highlightStateMocks.studyWordSet = new Set();
    highlightStateMocks.studyPhraseSet = new Set();
    highlightStateMocks.wordbookWordSet = new Set();
    highlightStateMocks.wordbookPhraseSet = new Set();
    highlightStateMocks.masteredWordSet = new Set();
    highlightStateMocks.masteredPhraseSet = new Set();
    window.localStorage.clear();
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
    apiClientMocks.invalidateUnfamiliarItemsCache.mockReset();
    authApiMocks.apiPut.mockReset();
    authApiMocks.apiPut.mockResolvedValue({});
    pdfDocumentLoaderMocks.loadPdfDocument.mockReset();
    pdfDocumentLoaderMocks.loadPdfDocument.mockResolvedValue(
      createPdfDocumentMock(2),
    );
    pdfDocumentLoaderMocks.destroyPdfDocument.mockReset();
    pdfDocumentLoaderMocks.destroyPdfDocument.mockImplementation(
      async (
        documentProxy: { destroy?: () => void | Promise<void> } | null,
      ) => {
        await documentProxy?.destroy?.();
      },
    );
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
    contentAnnotationMocks.getContentAnnotations.mockReset();
    contentAnnotationMocks.getContentAnnotations.mockResolvedValue({
      items: [],
    });
    contentAnnotationMocks.createContentAnnotation.mockReset();
    contentAnnotationMocks.createContentAnnotation.mockImplementation(
      async (payload) => ({
        id: 42,
        user_id: "u1",
        created_at: "2026-06-21T00:00:00Z",
        updated_at: "2026-06-21T00:00:00Z",
        ...payload,
      }),
    );
    contentAnnotationMocks.deleteContentAnnotation.mockReset();
    contentAnnotationMocks.deleteContentAnnotation.mockResolvedValue({
      status: "ok",
    });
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

    expect(
      await screen.findByRole("heading", { name: "Sample PDF" }),
    ).toBeVisible();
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

    expect(
      await screen.findByRole("toolbar", { name: "PDF selection actions" }),
    ).toBeVisible();
    expect(screen.getByRole("button", { name: "Lookup" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Highlight" })).toBeNull();
    expect(
      screen.getByRole("button", { name: "Highlight Yellow" }),
    ).toBeVisible();
    expect(sharedMocks.handleWordClick).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Lookup" }));

    await waitFor(() =>
      expect(sharedMocks.handleWordClick).toHaveBeenCalledWith({
        text: "opaque",
        sentence: "opaque",
        keyWord: "opaque",
        sceneKind: "pdf",
        source: {
          sourceType: "pdf",
          resourceId: "pdf:sample-pdf:0",
          sourceId: "pdf:sample-pdf:0:page:0",
          sourceTitle: "Sample PDF",
        },
        location: { pageIndex: 0 },
        contextWindow: [{ text: "opaque" }],
        lookupOrigin: undefined,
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

    await user.click(
      await screen.findByRole("button", { name: "Highlight Blue" }),
    );

    await waitFor(() =>
      expect(
        contentAnnotationMocks.createContentAnnotation,
      ).toHaveBeenCalledWith({
        source_type: "pdf",
        source_id: "pdf:sample-pdf:0",
        annotation_type: "highlight",
        page_index: 0,
        text: "opaque",
        rects: [{ left: 0.125, top: 0.1, width: 0.075, height: 0.02 }],
        color: "blue",
        coordinate_space: "page_normalized_top_left_v1",
        page_box: "cropBox",
        page_width: 800,
        page_height: 1000,
        page_rotation: 0,
        selector: { kind: "pdf-text-range", exact: "opaque" },
      }),
    );
    expect(
      await waitFor(() =>
        document.querySelector('[data-saved-highlight-id="42"]'),
      ),
    ).not.toBeNull();
  });

  it("creates a default yellow PDF highlight when clicking the Highlight action", async () => {
    const user = userEvent.setup();
    mockRangeClientRects();
    renderReader();

    const textLayer = await findPdfTextLayerText("opaque");
    const textNode = textLayer.firstChild?.firstChild;
    selectText(textNode!, 0, "opaque".length);
    fireEvent.mouseUp(textLayer.firstChild as Element);

    await user.click(
      await screen.findByRole("button", { name: "Highlight Yellow" }),
    );

    await waitFor(() =>
      expect(
        contentAnnotationMocks.createContentAnnotation,
      ).toHaveBeenCalledWith(
        expect.objectContaining({ color: "yellow", text: "opaque" }),
      ),
    );
  });

  it("copies selected PDF text without lookup", async () => {
    const user = userEvent.setup();
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: clipboardMocks.writeText.mockResolvedValue(undefined),
      },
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

    expect(
      await screen.findByRole("toolbar", { name: "PDF selection actions" }),
    ).toBeVisible();
    fireEvent.keyDown(window, { key: "Escape" });

    await waitFor(() =>
      expect(
        screen.queryByRole("toolbar", { name: "PDF selection actions" }),
      ).toBeNull(),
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

    expect(
      await screen.findByRole("toolbar", { name: "PDF selection actions" }),
    ).toBeVisible();
    fireEvent.mouseDown(document.body);

    await waitFor(() =>
      expect(
        screen.queryByRole("toolbar", { name: "PDF selection actions" }),
      ).toBeNull(),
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
      expect(
        document.querySelector('[data-saved-highlight-id="7"]'),
      ).not.toBeNull(),
    );
    const textLayer = await findPdfTextLayerText("opaque");
    const textNode = textLayer.firstChild?.firstChild;
    selectText(textNode!, 0, "opaque".length);
    fireEvent.mouseUp(textLayer.firstChild as Element);

    const removeHighlightButton = await screen.findByRole("button", {
      name: "Remove highlight",
    });
    expect(
      removeHighlightButton.querySelector(".lucide-trash-2"),
    ).not.toBeNull();
    expect(removeHighlightButton).toHaveTextContent("Remove");
    expect(removeHighlightButton).not.toHaveTextContent("Remove highlight");
    await user.click(removeHighlightButton);

    await waitFor(() =>
      expect(
        contentAnnotationMocks.deleteContentAnnotation,
      ).toHaveBeenCalledWith(7),
    );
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

    expect(
      await screen.findByRole("toolbar", { name: "PDF selection actions" }),
    ).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Remove highlight" }));

    await waitFor(() =>
      expect(
        contentAnnotationMocks.deleteContentAnnotation,
      ).toHaveBeenCalledWith(7),
    );
  });

  it("loads the PDF.js document asset from bundle metadata", async () => {
    renderReader();

    await screen.findByRole("heading", { name: "Sample PDF" });

    await waitFor(() =>
      expect(pdfDocumentLoaderMocks.loadPdfDocument).toHaveBeenCalledWith(
        "pdf:sample-pdf:0",
        "document",
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      ),
    );
  });

  it("destroys the loaded PDF.js document when leaving the reader", async () => {
    const pdfDocument = createPdfDocumentMock(2);
    pdfDocumentLoaderMocks.loadPdfDocument.mockResolvedValueOnce(pdfDocument);
    const view = renderReader();

    await screen.findByLabelText("PDF page 1 canvas");
    view.unmount();

    await waitFor(() => expect(pdfDocument.destroy).toHaveBeenCalledOnce());
  });

  it("does not flash the fallback page image while the PDF.js document is loading", async () => {
    pdfDocumentLoaderMocks.loadPdfDocument.mockReturnValueOnce(
      new Promise(() => undefined),
    );

    renderReader();

    expect(
      await screen.findByRole("heading", { name: "Sample PDF" }),
    ).toBeVisible();
    await waitFor(() =>
      expect(pdfDocumentLoaderMocks.loadPdfDocument).toHaveBeenCalled(),
    );

    expect(screen.queryByLabelText("Page 1")).toBeNull();
    expect(
      document.querySelector('[data-pdf-page-frame] img[src*="pages%2F0"]'),
    ).toBeNull();
    expect(screen.getByText("Loading PDF document...")).toBeVisible();
  });

  it("moves between pages and persists PDF page progress", async () => {
    const user = userEvent.setup();
    renderReader();

    await screen.findByLabelText("PDF page 1 canvas");
    await user.click(screen.getByRole("button", { name: "Next page" }));

    await waitFor(() =>
      expect(pdfApiMocks.putPdfProgress).toHaveBeenCalledWith(
        "pdf:sample-pdf:0",
        1,
      ),
    );
    expect(screen.getByLabelText("PDF page 2 canvas")).toBeVisible();
    expect(screen.getByText("Page 2 of 2")).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Previous page" }));

    await waitFor(() =>
      expect(pdfApiMocks.putPdfProgress).toHaveBeenCalledWith(
        "pdf:sample-pdf:0",
        0,
      ),
    );
    expect(screen.getByLabelText("PDF page 1 canvas")).toBeVisible();
  });

  it("restores saved PDF page progress when opening reading mode directly", async () => {
    pdfDocumentLoaderMocks.loadPdfDocument.mockResolvedValueOnce(
      createPdfDocumentMock(60),
    );
    pdfApiMocks.getPdfBundle.mockResolvedValueOnce({
      id: "sample-pdf",
      source_type: "pdf",
      title: "Sample PDF",
      blocks: Array.from({ length: 60 }, (_, index) => ({
        type: "image",
        page_index: index,
        image_path: `pages/${index}`,
        image_width: 800,
        image_height: 1000,
        alt: `Page ${index + 1}`,
      })),
      metadata: { page_count: 60, document_asset_path: "document" },
    });
    pdfApiMocks.getPdfProgress.mockResolvedValueOnce({
      source_type: "pdf",
      source_id: "pdf:sample-pdf:0",
      anchor: { kind: "page", index: 49 },
      updated_at: null,
    });

    renderReader();

    expect(await screen.findByLabelText("PDF page 50 canvas")).toBeVisible();
    expect(screen.getByText("Page 50 of 60")).toBeVisible();
  });

  it("scrolls restored continuous PDF reading progress into view", async () => {
    window.localStorage.setItem("lumoralingo.pdf.readerMode", "scroll");
    const scrollIntoView = vi.fn();
    vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(
      scrollIntoView,
    );
    pdfDocumentLoaderMocks.loadPdfDocument.mockResolvedValueOnce(
      createPdfDocumentMock(60),
    );
    pdfApiMocks.getPdfBundle.mockResolvedValueOnce({
      id: "sample-pdf",
      source_type: "pdf",
      title: "Sample PDF",
      blocks: Array.from({ length: 60 }, (_, index) => ({
        type: "image",
        page_index: index,
        image_path: `pages/${index}`,
        image_width: 800,
        image_height: 1000,
        alt: `Page ${index + 1}`,
      })),
      metadata: { page_count: 60, document_asset_path: "document" },
    });
    pdfApiMocks.getPdfProgress.mockResolvedValueOnce({
      source_type: "pdf",
      source_id: "pdf:sample-pdf:0",
      anchor: { kind: "page", index: 49 },
      updated_at: null,
    });

    renderReader();

    expect(await screen.findByLabelText("PDF page 50 canvas")).toBeVisible();
    expect(screen.getByText("Page 50 of 60")).toBeVisible();
    await waitFor(() =>
      expect(scrollIntoView).toHaveBeenCalledWith({ block: "start" }),
    );
  });

  it("switches between page and scroll PDF reading modes without losing the current page", async () => {
    const user = userEvent.setup();
    renderReader();

    await screen.findByLabelText("PDF page 1 canvas");
    expect(screen.getByRole("button", { name: "Reader tools" })).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Next page" }));
    await screen.findByLabelText("PDF page 2 canvas");
    await chooseReaderMode(user, "Scroll");

    expect(
      screen.getByRole("region", { name: "PDF continuous scroll" }),
    ).toBeVisible();
    expect(screen.getByText("Page 2 of 2")).toBeVisible();

    await chooseReaderMode(user, "Page");

    expect(
      screen.queryByRole("region", { name: "PDF continuous scroll" }),
    ).toBeNull();
    expect(screen.getByText("Page 2 of 2")).toBeVisible();
  });

  it("uses a compact expandable reader tools menu", async () => {
    const user = userEvent.setup();
    renderReader();

    await screen.findByLabelText("PDF page 1 canvas");

    expect(screen.getByRole("button", { name: "Reader tools" })).toBeVisible();
    expect(
      screen.queryByRole("group", { name: "PDF reader tools" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Reader mode: Page" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Open page thumbnails" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Open highlights" }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Fit width" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Scroll mode" })).toBeNull();

    await user.click(screen.getByRole("button", { name: "Reader tools" }));

    const readerToolsMenu = screen.getByRole("group", {
      name: "PDF reader tools",
    });
    expect(readerToolsMenu).toBeVisible();
    expect(readerToolsMenu).toHaveClass("z-50");
    expect(screen.queryByRole("button", { name: /Reader mode:/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Page mode" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Scroll mode" })).toBeVisible();
    expect(
      screen.queryByRole("button", { name: "Open page thumbnails" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Open highlights" }),
    ).toBeNull();
    expect(screen.getByRole("button", { name: "Fit width" })).toBeVisible();
    expect(
      screen.getByRole("group", { name: "PDF reader mode" }),
    ).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Scroll mode" }));

    await user.click(screen.getByRole("button", { name: "Reader tools" }));

    expect(screen.queryByRole("button", { name: /Reader mode:/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Scroll mode" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  it("remembers the selected PDF reader mode across reader entries", async () => {
    const user = userEvent.setup();
    window.localStorage.setItem("lumoralingo.pdf.readerMode", "scroll");

    renderReader();

    await screen.findByLabelText("PDF page 1 canvas");

    expect(
      screen.getByRole("region", { name: "PDF continuous scroll" }),
    ).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Reader tools" }));

    expect(screen.queryByRole("button", { name: /Reader mode:/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Scroll mode" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  it("renders continuous scroll page slots while mounting only nearby PDF pages", async () => {
    const user = userEvent.setup();
    pdfDocumentLoaderMocks.loadPdfDocument.mockResolvedValueOnce(
      createPdfDocumentMock(8),
    );
    pdfApiMocks.getPdfBundle.mockResolvedValueOnce({
      id: "sample-pdf",
      source_type: "pdf",
      title: "Sample PDF",
      blocks: Array.from({ length: 8 }, (_, index) => ({
        type: "image",
        page_index: index,
        image_path: `pages/${index}`,
        image_width: 800,
        image_height: 1000,
        alt: `Page ${index + 1}`,
      })),
      metadata: { page_count: 8, document_asset_path: "document" },
    });
    renderReader();

    await screen.findByLabelText("PDF page 1 canvas");
    await chooseReaderMode(user, "Scroll");

    expect(
      screen.getByRole("region", { name: "PDF continuous scroll" }),
    ).toBeVisible();
    expect(
      document.querySelectorAll("[data-pdf-scroll-page-index]"),
    ).toHaveLength(8);
    expect(screen.getAllByLabelText(/^PDF page \d+ canvas$/)).toHaveLength(4);
    expect(
      screen.queryByRole("navigation", { name: "PDF page navigation" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Previous page gutter" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Next page gutter" }),
    ).toBeNull();
  });

  it("keeps PDF text selection actions available in continuous scroll mode", async () => {
    const user = userEvent.setup();
    mockRangeClientRects();
    renderReader();

    await screen.findByLabelText("PDF page 1 canvas");
    await chooseReaderMode(user, "Scroll");
    const textLayer = await findPdfTextLayerText("opaque");
    const textNode = textLayer.firstChild?.firstChild;
    selectText(textNode!, 0, "opaque".length);
    fireEvent.mouseUp(textLayer.firstChild as Element);

    expect(
      await screen.findByRole("toolbar", { name: "PDF selection actions" }),
    ).toBeVisible();
    expect(screen.getByRole("button", { name: "Lookup" })).toBeVisible();
  });

  it("syncs the active PDF page from the most visible continuous scroll page", async () => {
    const user = userEvent.setup();
    const observerInstances: Array<{
      observe: ReturnType<typeof vi.fn>;
      disconnect: ReturnType<typeof vi.fn>;
      trigger: (entries: Array<Partial<IntersectionObserverEntry>>) => void;
    }> = [];
    vi.stubGlobal(
      "IntersectionObserver",
      vi.fn((callback: IntersectionObserverCallback) => {
        const instance = {
          observe: vi.fn(),
          unobserve: vi.fn(),
          disconnect: vi.fn(),
          trigger: (entries: Array<Partial<IntersectionObserverEntry>>) => {
            callback(
              entries as IntersectionObserverEntry[],
              instance as unknown as IntersectionObserver,
            );
          },
        };
        observerInstances.push(instance);
        return instance;
      }),
    );
    pdfDocumentLoaderMocks.loadPdfDocument.mockResolvedValueOnce(
      createPdfDocumentMock(8),
    );
    pdfApiMocks.getPdfBundle.mockResolvedValueOnce({
      id: "sample-pdf",
      source_type: "pdf",
      title: "Sample PDF",
      blocks: Array.from({ length: 8 }, (_, index) => ({
        type: "image",
        page_index: index,
        image_path: `pages/${index}`,
        image_width: 800,
        image_height: 1000,
        alt: `Page ${index + 1}`,
      })),
      metadata: { page_count: 8, document_asset_path: "document" },
    });
    renderReader();

    await screen.findByLabelText("PDF page 1 canvas");
    await chooseReaderMode(user, "Scroll");
    const thirdPageSlot = document.querySelector(
      '[data-pdf-scroll-page-index="2"]',
    );
    expect(thirdPageSlot).not.toBeNull();

    const pageObserver = observerInstances.find((instance) =>
      instance.observe.mock.calls.some(([target]) => target === thirdPageSlot),
    );
    expect(pageObserver).toBeDefined();
    pageObserver?.trigger([
      {
        target: thirdPageSlot as Element,
        isIntersecting: true,
        intersectionRatio: 0.9,
      },
    ]);

    await waitFor(() => expect(screen.getByText("Page 3 of 8")).toBeVisible());
    await waitFor(() =>
      expect(pdfApiMocks.putPdfProgress).toHaveBeenCalledWith(
        "pdf:sample-pdf:0",
        2,
      ),
    );
  });

  it("loads a far PDF page when the native scrollbar jumps before IntersectionObserver reports", async () => {
    const user = userEvent.setup();
    vi.stubGlobal(
      "IntersectionObserver",
      vi.fn(() => ({
        observe: vi.fn(),
        unobserve: vi.fn(),
        disconnect: vi.fn(),
      })),
    );
    pdfDocumentLoaderMocks.loadPdfDocument.mockResolvedValueOnce(
      createPdfDocumentMock(20),
    );
    pdfApiMocks.getPdfBundle.mockResolvedValueOnce({
      id: "sample-pdf",
      source_type: "pdf",
      title: "Sample PDF",
      blocks: Array.from({ length: 20 }, (_, index) => ({
        type: "image",
        page_index: index,
        image_path: `pages/${index}`,
        image_width: 800,
        image_height: 1000,
        alt: `Page ${index + 1}`,
      })),
      metadata: { page_count: 20, document_asset_path: "document" },
    });
    renderReader();

    await screen.findByLabelText("PDF page 1 canvas");
    await chooseReaderMode(user, "Scroll");
    const viewport = document.querySelector(
      "[data-pdf-reader-viewport]",
    ) as HTMLElement;
    Object.defineProperty(viewport, "getBoundingClientRect", {
      configurable: true,
      value: () => ({
        top: 0,
        bottom: 800,
        height: 800,
        left: 0,
        right: 400,
        width: 400,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }),
    });
    document
      .querySelectorAll<HTMLElement>("[data-pdf-scroll-page-index]")
      .forEach((slot) => {
        const index = Number.parseInt(
          slot.dataset.pdfScrollPageIndex || "0",
          10,
        );
        const top = 80 + (index - 10) * 700;
        Object.defineProperty(slot, "getBoundingClientRect", {
          configurable: true,
          value: () => ({
            top,
            bottom: top + 600,
            height: 600,
            left: 0,
            right: 400,
            width: 400,
            x: 0,
            y: top,
            toJSON: () => ({}),
          }),
        });
      });

    fireEvent.scroll(viewport);

    await waitFor(() =>
      expect(screen.getByText("Page 11 of 20")).toBeVisible(),
    );
    expect(await screen.findByLabelText("PDF page 11 canvas")).toBeVisible();
    expect(pdfApiMocks.putPdfProgress).toHaveBeenCalledWith(
      "pdf:sample-pdf:0",
      10,
    );
  });

  it("keeps mounting continuous scroll PDF pages when IntersectionObserver is unavailable", async () => {
    const user = userEvent.setup();
    vi.stubGlobal("IntersectionObserver", undefined);
    pdfDocumentLoaderMocks.loadPdfDocument.mockResolvedValueOnce(
      createPdfDocumentMock(8),
    );
    pdfApiMocks.getPdfBundle.mockResolvedValueOnce({
      id: "sample-pdf",
      source_type: "pdf",
      title: "Sample PDF",
      blocks: Array.from({ length: 8 }, (_, index) => ({
        type: "image",
        page_index: index,
        image_path: `pages/${index}`,
        image_width: 800,
        image_height: 1000,
        alt: `Page ${index + 1}`,
      })),
      metadata: { page_count: 8, document_asset_path: "document" },
    });
    renderReader();

    await screen.findByLabelText("PDF page 1 canvas");
    await chooseReaderMode(user, "Scroll");
    const viewport = document.querySelector(
      "[data-pdf-reader-viewport]",
    ) as HTMLElement;
    const sixthPageSlot = document.querySelector(
      '[data-pdf-scroll-page-index="5"]',
    ) as HTMLElement;
    expect(viewport).not.toBeNull();
    expect(sixthPageSlot).not.toBeNull();
    Object.defineProperty(viewport, "getBoundingClientRect", {
      configurable: true,
      value: () => ({
        top: 0,
        bottom: 800,
        height: 800,
        left: 0,
        right: 400,
        width: 400,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }),
    });
    const pageRectMocks: Array<ReturnType<typeof vi.fn>> = [];
    document
      .querySelectorAll<HTMLElement>("[data-pdf-scroll-page-index]")
      .forEach((slot) => {
        const index = Number.parseInt(
          slot.dataset.pdfScrollPageIndex || "0",
          10,
        );
        const top = 80 + (index - 5) * 700;
        const getBoundingClientRect = vi.fn(() => ({
          top,
          bottom: top + 600,
          height: 600,
          left: 0,
          right: 400,
          width: 400,
          x: 0,
          y: top,
          toJSON: () => ({}),
        }));
        pageRectMocks.push(getBoundingClientRect);
        Object.defineProperty(slot, "getBoundingClientRect", {
          configurable: true,
          value: getBoundingClientRect,
        });
      });

    fireEvent.scroll(viewport);

    await waitFor(() => expect(screen.getByText("Page 6 of 8")).toBeVisible());
    expect(await screen.findByLabelText("PDF page 6 canvas")).toBeVisible();
    expect(
      pageRectMocks.reduce((total, mock) => total + mock.mock.calls.length, 0),
    ).toBeLessThan(8);
  });

  it("keeps the active desktop thumbnail visible while scrolling continuously", async () => {
    const user = userEvent.setup();
    const observerInstances: Array<{
      observe: ReturnType<typeof vi.fn>;
      disconnect: ReturnType<typeof vi.fn>;
      trigger: (entries: Array<Partial<IntersectionObserverEntry>>) => void;
    }> = [];
    vi.stubGlobal(
      "IntersectionObserver",
      vi.fn((callback: IntersectionObserverCallback) => {
        const instance = {
          observe: vi.fn(),
          unobserve: vi.fn(),
          disconnect: vi.fn(),
          trigger: (entries: Array<Partial<IntersectionObserverEntry>>) => {
            callback(
              entries as IntersectionObserverEntry[],
              instance as unknown as IntersectionObserver,
            );
          },
        };
        observerInstances.push(instance);
        return instance;
      }),
    );
    pdfDocumentLoaderMocks.loadPdfDocument.mockResolvedValueOnce(
      createPdfDocumentMock(12),
    );
    pdfApiMocks.getPdfBundle.mockResolvedValueOnce({
      id: "sample-pdf",
      source_type: "pdf",
      title: "Sample PDF",
      blocks: Array.from({ length: 12 }, (_, index) => ({
        type: "image",
        page_index: index,
        image_path: `pages/${index}`,
        image_width: 800,
        image_height: 1000,
        alt: `Page ${index + 1}`,
      })),
      metadata: { page_count: 12, document_asset_path: "document" },
    });
    renderReader();

    await screen.findByLabelText("PDF page 1 canvas");
    await chooseReaderMode(user, "Scroll");
    const tenthPageSlot = document.querySelector(
      '[data-pdf-scroll-page-index="9"]',
    );
    expect(tenthPageSlot).not.toBeNull();
    const tenthThumbnail = screen.getByRole("button", {
      name: "Page thumbnail 10",
    });
    const thumbnailScrollIntoView = vi.fn();
    Object.defineProperty(tenthThumbnail, "scrollIntoView", {
      configurable: true,
      value: thumbnailScrollIntoView,
    });

    const pageObserver = observerInstances.find((instance) =>
      instance.observe.mock.calls.some(([target]) => target === tenthPageSlot),
    );
    expect(pageObserver).toBeDefined();
    pageObserver?.trigger([
      {
        target: tenthPageSlot as Element,
        isIntersecting: true,
        intersectionRatio: 0.9,
      },
    ]);

    await waitFor(() =>
      expect(thumbnailScrollIntoView).toHaveBeenCalledWith({
        block: "nearest",
      }),
    );
  });

  it("keeps previously loaded desktop thumbnails visible while scrolling", async () => {
    const user = userEvent.setup();
    const observerInstances: Array<{
      observe: ReturnType<typeof vi.fn>;
      disconnect: ReturnType<typeof vi.fn>;
      trigger: (entries: Array<Partial<IntersectionObserverEntry>>) => void;
    }> = [];
    vi.stubGlobal(
      "IntersectionObserver",
      vi.fn((callback: IntersectionObserverCallback) => {
        const instance = {
          observe: vi.fn(),
          unobserve: vi.fn(),
          disconnect: vi.fn(),
          trigger: (entries: Array<Partial<IntersectionObserverEntry>>) => {
            callback(
              entries as IntersectionObserverEntry[],
              instance as unknown as IntersectionObserver,
            );
          },
        };
        observerInstances.push(instance);
        return instance;
      }),
    );
    pdfDocumentLoaderMocks.loadPdfDocument.mockResolvedValueOnce(
      createPdfDocumentMock(12),
    );
    pdfApiMocks.getPdfBundle.mockResolvedValueOnce({
      id: "sample-pdf",
      source_type: "pdf",
      title: "Sample PDF",
      blocks: Array.from({ length: 12 }, (_, index) => ({
        type: "image",
        page_index: index,
        image_path: `pages/${index}`,
        image_width: 800,
        image_height: 1000,
        alt: `Page ${index + 1}`,
      })),
      metadata: { page_count: 12, document_asset_path: "document" },
    });
    renderReader();

    await screen.findByLabelText("PDF page 1 canvas");
    await chooseReaderMode(user, "Scroll");
    const thumbnailNav = screen.getByRole("navigation", {
      name: "PDF page thumbnails",
    });
    expect(
      thumbnailNav.querySelector('img[alt="Page 1 thumbnail"]'),
    ).toHaveAttribute("src", "/asset/pdf%3Asample-pdf%3A0/pages%2F0");

    const tenthPageSlot = document.querySelector(
      '[data-pdf-scroll-page-index="9"]',
    );
    expect(tenthPageSlot).not.toBeNull();
    const pageObserver = observerInstances.find((instance) =>
      instance.observe.mock.calls.some(([target]) => target === tenthPageSlot),
    );
    expect(pageObserver).toBeDefined();
    pageObserver?.trigger([
      {
        target: tenthPageSlot as Element,
        isIntersecting: true,
        intersectionRatio: 0.9,
      },
    ]);

    await waitFor(() =>
      expect(screen.getByText("Page 10 of 12")).toBeVisible(),
    );
    expect(
      thumbnailNav.querySelector('img[alt="Page 1 thumbnail"]'),
    ).toHaveAttribute("src", "/asset/pdf%3Asample-pdf%3A0/pages%2F0");
  });

  it("shows page thumbnails and jumps from thumbnails in page mode", async () => {
    const user = userEvent.setup();
    renderReader();

    await screen.findByLabelText("PDF page 1 canvas");

    expect(
      screen.getByRole("navigation", { name: "PDF page thumbnails" }),
    ).toBeVisible();
    expect(
      document.querySelector('img[alt="Page 2 thumbnail"]'),
    ).toHaveAttribute("src", "/asset/pdf%3Asample-pdf%3A0/pages%2F1");

    await user.click(screen.getByRole("button", { name: "Page thumbnail 2" }));

    await waitFor(() =>
      expect(pdfApiMocks.putPdfProgress).toHaveBeenCalledWith(
        "pdf:sample-pdf:0",
        1,
      ),
    );
    expect(screen.getByText("Page 2 of 2")).toBeVisible();
  });

  it("keeps the PDF title centered independently from reader mode controls", async () => {
    renderReader();

    await screen.findByLabelText("PDF page 1 canvas");

    const header = screen.getByRole("banner", { name: "PDF reader header" });
    expect(header).toHaveClass("grid");
    expect(screen.getByTestId("pdf-reader-title")).toHaveClass(
      "justify-self-center",
    );
    expect(screen.getByRole("button", { name: "Reader tools" })).toBeVisible();
    expect(
      screen.queryByRole("button", { name: "Reader mode: Page" }),
    ).toBeNull();
  });

  it("does not eagerly load every desktop thumbnail for large PDFs", async () => {
    pdfDocumentLoaderMocks.loadPdfDocument.mockResolvedValue(
      createPdfDocumentMock(370),
    );
    pdfApiMocks.getPdfBundle.mockResolvedValueOnce({
      id: "sample-pdf",
      source_type: "pdf",
      title: "Sample PDF",
      blocks: Array.from({ length: 370 }, (_, index) => ({
        type: "image",
        page_index: index,
        image_path: `pages/${index}`,
        image_width: 800,
        image_height: 1000,
        alt: `Page ${index + 1}`,
      })),
      metadata: { page_count: 370, document_asset_path: "document" },
    });

    renderReader();

    await screen.findByLabelText("PDF page 1 canvas");
    const thumbnailNav = screen.getByRole("navigation", {
      name: "PDF page thumbnails",
    });

    expect(
      within(thumbnailNav).getAllByRole("button", { name: /Page thumbnail/ }),
    ).toHaveLength(370);
    expect(
      thumbnailNav.querySelectorAll("img[src]").length,
    ).toBeLessThanOrEqual(9);
    expect(
      thumbnailNav.querySelector('img[alt="Page 1 thumbnail"]'),
    ).toHaveAttribute("src", "/asset/pdf%3Asample-pdf%3A0/pages%2F0");
    expect(
      thumbnailNav.querySelector('img[alt="Page 50 thumbnail"]'),
    ).toBeNull();
  });

  it("loads thumbnails exposed by dragging the thumbnail scrollbar", async () => {
    const observerInstances: Array<{
      observe: ReturnType<typeof vi.fn>;
      disconnect: ReturnType<typeof vi.fn>;
      trigger: (entries: Array<Partial<IntersectionObserverEntry>>) => void;
    }> = [];
    vi.stubGlobal(
      "IntersectionObserver",
      vi.fn((callback: IntersectionObserverCallback) => {
        const instance = {
          observe: vi.fn(),
          unobserve: vi.fn(),
          disconnect: vi.fn(),
          trigger: (entries: Array<Partial<IntersectionObserverEntry>>) => {
            callback(
              entries as IntersectionObserverEntry[],
              instance as unknown as IntersectionObserver,
            );
          },
        };
        observerInstances.push(instance);
        return instance;
      }),
    );
    pdfDocumentLoaderMocks.loadPdfDocument.mockResolvedValueOnce(
      createPdfDocumentMock(100),
    );
    pdfApiMocks.getPdfBundle.mockResolvedValueOnce({
      id: "sample-pdf",
      source_type: "pdf",
      title: "Sample PDF",
      blocks: Array.from({ length: 100 }, (_, index) => ({
        type: "image",
        page_index: index,
        image_path: `pages/${index}`,
        image_width: 800,
        image_height: 1000,
        alt: `Page ${index + 1}`,
      })),
      metadata: { page_count: 100, document_asset_path: "document" },
    });
    renderReader();

    await screen.findByLabelText("PDF page 1 canvas");
    const thumbnail = screen.getByRole("button", {
      name: "Page thumbnail 50",
    });
    expect(thumbnail.querySelector('img[alt="Page 50 thumbnail"]')).toBeNull();
    const thumbnailObserver = observerInstances.find((instance) =>
      instance.observe.mock.calls.some(([target]) => target === thumbnail),
    );
    expect(thumbnailObserver).toBeDefined();

    thumbnailObserver?.trigger([
      {
        target: thumbnail,
        isIntersecting: true,
        intersectionRatio: 1,
      },
    ]);

    await waitFor(() =>
      expect(
        thumbnail.querySelector('img[alt="Page 50 thumbnail"]'),
      ).toHaveAttribute("src", "/asset/pdf%3Asample-pdf%3A0/pages%2F49"),
    );
  });

  it("scrolls to a page from thumbnails in continuous scroll mode", async () => {
    const user = userEvent.setup();
    const scrollIntoView = vi.fn();
    vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(
      scrollIntoView,
    );
    pdfDocumentLoaderMocks.loadPdfDocument.mockResolvedValueOnce(
      createPdfDocumentMock(8),
    );
    pdfApiMocks.getPdfBundle.mockResolvedValueOnce({
      id: "sample-pdf",
      source_type: "pdf",
      title: "Sample PDF",
      blocks: Array.from({ length: 8 }, (_, index) => ({
        type: "image",
        page_index: index,
        image_path: `pages/${index}`,
        image_width: 800,
        image_height: 1000,
        alt: `Page ${index + 1}`,
      })),
      metadata: { page_count: 8, document_asset_path: "document" },
    });
    renderReader();

    await screen.findByLabelText("PDF page 1 canvas");
    await chooseReaderMode(user, "Scroll");
    await user.click(screen.getByRole("button", { name: "Page thumbnail 3" }));

    expect(scrollIntoView).toHaveBeenCalledWith({
      block: "start",
      behavior: "smooth",
    });
    await waitFor(() =>
      expect(pdfApiMocks.putPdfProgress).toHaveBeenCalledWith(
        "pdf:sample-pdf:0",
        2,
      ),
    );
  });

  it("deletes saved highlights from the PDF highlights panel with two-step confirmation", async () => {
    const user = userEvent.setup();
    contentAnnotationMocks.getContentAnnotations.mockResolvedValueOnce({
      items: [
        {
          id: 7,
          user_id: "u1",
          source_type: "pdf",
          source_id: "pdf:sample-pdf:0",
          annotation_type: "highlight",
          page_index: 1,
          text: "important passage",
          rects: [{ left: 0.125, top: 0.1, width: 0.2, height: 0.02 }],
          color: "yellow",
          created_at: "2026-06-21T00:00:00Z",
          updated_at: "2026-06-21T00:00:00Z",
        },
      ],
    });
    renderReader();

    await screen.findByLabelText("PDF page 1 canvas");
    expect(screen.getByRole("button", { name: "Highlights" })).toHaveAttribute(
      "aria-expanded",
      "false",
    );

    await user.click(screen.getByRole("button", { name: "Highlights" }));

    const highlightsPanel = screen.getByRole("region", {
      name: "PDF highlights",
    });
    expect(highlightsPanel).toBeVisible();
    expect(highlightsPanel).toHaveAttribute(
      "data-pdf-highlights-panel",
      "true",
    );
    expect(highlightsPanel).toHaveClass("mt-3");
    expect(
      within(highlightsPanel).getByTestId("pdf-highlights-panel-header"),
    ).toHaveClass("sticky");
    expect(within(highlightsPanel).getByText("Page 2")).toBeVisible();
    const panelDeleteButton = within(highlightsPanel).getByRole("button", {
      name: "Delete highlight 7",
    });
    expect(panelDeleteButton).not.toHaveTextContent("Delete");
    expect(panelDeleteButton.querySelector(".lucide-x")).not.toBeNull();
    await user.click(panelDeleteButton);
    expect(
      contentAnnotationMocks.deleteContentAnnotation,
    ).not.toHaveBeenCalled();
    const panelConfirmDeleteButton = within(highlightsPanel).getByRole(
      "button",
      { name: "Confirm delete highlight 7" },
    );
    expect(
      panelConfirmDeleteButton.querySelector(".lucide-check"),
    ).not.toBeNull();
    expect(panelConfirmDeleteButton.querySelector("span")).toHaveClass(
      "bg-status-error-fg/10",
    );
    await user.click(panelConfirmDeleteButton);
    await waitFor(() =>
      expect(
        contentAnnotationMocks.deleteContentAnnotation,
      ).toHaveBeenCalledWith(7),
    );
    expect(screen.queryByText("important passage")).toBeNull();
  });

  it("does not restore a failed panel delete into a newly opened PDF", async () => {
    const user = userEvent.setup();
    let rejectDelete: (error: Error) => void = () => {};
    pdfApiMocks.getPdfBundle.mockImplementation(async (sourceId: string) => ({
      id: sourceId.includes("next-pdf") ? "next-pdf" : "sample-pdf",
      source_type: "pdf",
      title: sourceId.includes("next-pdf") ? "Next PDF" : "Sample PDF",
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
      metadata: { page_count: 1, document_asset_path: "document" },
    }));
    const pendingNextAnnotations = new Promise(() => {});
    contentAnnotationMocks.getContentAnnotations
      .mockResolvedValueOnce({
        items: [
          {
            id: 7,
            user_id: "u1",
            source_type: "pdf",
            source_id: "pdf:sample-pdf:0",
            annotation_type: "highlight",
            page_index: 0,
            text: "important passage",
            rects: [{ left: 0.125, top: 0.1, width: 0.2, height: 0.02 }],
            color: "yellow",
            created_at: "2026-06-21T00:00:00Z",
            updated_at: "2026-06-21T00:00:00Z",
          },
        ],
      })
      .mockReturnValueOnce(pendingNextAnnotations);
    contentAnnotationMocks.deleteContentAnnotation.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          rejectDelete = reject;
        }),
    );
    renderReader();

    await screen.findByLabelText("PDF page 1 canvas");
    await user.click(screen.getByRole("button", { name: "Highlights" }));
    await user.click(
      screen.getByRole("button", { name: "Delete highlight 7" }),
    );
    await user.click(
      screen.getByRole("button", { name: "Confirm delete highlight 7" }),
    );
    await waitFor(() =>
      expect(
        contentAnnotationMocks.deleteContentAnnotation,
      ).toHaveBeenCalledWith(7),
    );

    await user.click(screen.getByRole("link", { name: "Open next PDF" }));
    await waitFor(() =>
      expect(pdfApiMocks.getPdfBundle).toHaveBeenCalledWith("pdf:next-pdf:0"),
    );
    await screen.findByRole("heading", { name: "Next PDF" });
    expect(screen.queryByRole("region", { name: "PDF highlights" })).toBeNull();
    expect(screen.queryByText("important passage")).toBeNull();

    rejectDelete(new Error("delete failed"));
    await Promise.resolve();

    expect(screen.queryByText("important passage")).toBeNull();
    expect(contentAnnotationMocks.getContentAnnotations).toHaveBeenCalledWith(
      "pdf",
      "pdf:next-pdf:0",
    );
  });

  it("jumps to saved highlights from the PDF highlights tab", async () => {
    const user = userEvent.setup();
    contentAnnotationMocks.getContentAnnotations.mockResolvedValueOnce({
      items: [
        {
          id: 7,
          user_id: "u1",
          source_type: "pdf",
          source_id: "pdf:sample-pdf:0",
          annotation_type: "highlight",
          page_index: 1,
          text: "important passage",
          rects: [{ left: 0.125, top: 0.1, width: 0.2, height: 0.02 }],
          color: "yellow",
          created_at: "2026-06-21T00:00:00Z",
          updated_at: "2026-06-21T00:00:00Z",
        },
      ],
    });
    renderReader();

    await screen.findByLabelText("PDF page 1 canvas");
    await user.click(screen.getByRole("button", { name: "Highlights" }));

    const highlightsPanel = screen.getByRole("region", {
      name: "PDF highlights",
    });
    expect(within(highlightsPanel).getByText("Page 2")).toBeVisible();
    await user.click(
      screen.getByRole("button", { name: "Highlight 7 on page 2" }),
    );

    await waitFor(() =>
      expect(pdfApiMocks.putPdfProgress).toHaveBeenCalledWith(
        "pdf:sample-pdf:0",
        1,
      ),
    );
    expect(screen.getByText("Page 2 of 2")).toBeVisible();

    const closeHighlightsButton = screen.getByRole("button", {
      name: "Close highlights",
    });
    expect(closeHighlightsButton).not.toHaveTextContent("Hide");
    expect(closeHighlightsButton.querySelector(".lucide-x")).not.toBeNull();
    await user.click(closeHighlightsButton);
    expect(screen.queryByRole("region", { name: "PDF highlights" })).toBeNull();
  });

  it("keeps the highlights rail visible on mobile and away from the reader scrollbar", async () => {
    renderReader();

    await screen.findByLabelText("PDF page 1 canvas");

    const highlightsButton = screen.getByRole("button", { name: "Highlights" });
    const highlightsRail = highlightsButton.closest("aside");

    expect(highlightsRail).toHaveClass("pointer-events-none");
    expect(highlightsRail).toHaveClass("absolute");
    expect(highlightsRail).toHaveClass("top-[57px]");
    expect(highlightsRail).toHaveClass("sm:top-[65px]");
    expect(highlightsRail).toHaveClass(
      "bottom-[calc(var(--app-mobile-bottom-nav-height,3.9rem)+env(safe-area-inset-bottom)+0.5rem)]",
    );
    expect(highlightsRail).toHaveClass("lg:bottom-0");
    expect(highlightsRail).toHaveClass("z-40");
    expect(highlightsRail).not.toHaveClass("hidden");
    expect(highlightsButton).toHaveClass("pointer-events-auto");
    expect(highlightsButton).toHaveAttribute("data-pdf-highlights-tab", "true");
    expect(highlightsButton).toHaveClass("right-0");
    expect(highlightsButton).toHaveClass("top-1/2");
    expect(highlightsButton).toHaveClass("rounded-l-md");
    expect(highlightsButton).not.toHaveTextContent("Highlights");
    expect(
      highlightsButton.querySelector(".lucide-highlighter"),
    ).not.toBeNull();
  });

  it("scrolls to saved highlights from the PDF highlights tab in continuous scroll mode", async () => {
    const user = userEvent.setup();
    const scrollIntoView = vi.fn();
    vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(
      scrollIntoView,
    );
    pdfDocumentLoaderMocks.loadPdfDocument.mockResolvedValueOnce(
      createPdfDocumentMock(8),
    );
    pdfApiMocks.getPdfBundle.mockResolvedValueOnce({
      id: "sample-pdf",
      source_type: "pdf",
      title: "Sample PDF",
      blocks: Array.from({ length: 8 }, (_, index) => ({
        type: "image",
        page_index: index,
        image_path: `pages/${index}`,
        image_width: 800,
        image_height: 1000,
        alt: `Page ${index + 1}`,
      })),
      metadata: { page_count: 8, document_asset_path: "document" },
    });
    contentAnnotationMocks.getContentAnnotations.mockResolvedValueOnce({
      items: [
        {
          id: 9,
          user_id: "u1",
          source_type: "pdf",
          source_id: "pdf:sample-pdf:0",
          annotation_type: "highlight",
          page_index: 4,
          text: "scroll target",
          rects: [{ left: 0.125, top: 0.1, width: 0.2, height: 0.02 }],
          color: "blue",
          created_at: "2026-06-21T00:00:00Z",
          updated_at: "2026-06-21T00:00:00Z",
        },
      ],
    });
    renderReader();

    await screen.findByLabelText("PDF page 1 canvas");
    await chooseReaderMode(user, "Scroll");
    await user.click(screen.getByRole("button", { name: "Highlights" }));
    await user.click(
      screen.getByRole("button", { name: "Highlight 9 on page 5" }),
    );

    expect(scrollIntoView).toHaveBeenCalledWith({
      block: "start",
      behavior: "smooth",
    });
    await waitFor(() =>
      expect(pdfApiMocks.putPdfProgress).toHaveBeenCalledWith(
        "pdf:sample-pdf:0",
        4,
      ),
    );
  });

  it("does not include page or highlight drawer actions in the reader tools menu", async () => {
    const user = userEvent.setup();
    contentAnnotationMocks.getContentAnnotations.mockResolvedValueOnce({
      items: [
        {
          id: 7,
          user_id: "u1",
          source_type: "pdf",
          source_id: "pdf:sample-pdf:0",
          annotation_type: "highlight",
          page_index: 1,
          text: "mobile highlight",
          rects: [{ left: 0.125, top: 0.1, width: 0.2, height: 0.02 }],
          color: "pink",
          created_at: "2026-06-21T00:00:00Z",
          updated_at: "2026-06-21T00:00:00Z",
        },
      ],
    });
    renderReader();

    await screen.findByLabelText("PDF page 1 canvas");
    await user.click(screen.getByRole("button", { name: "Reader tools" }));

    expect(
      screen.getByRole("group", { name: "PDF reader tools" }),
    ).toBeVisible();
    expect(
      screen.queryByRole("button", { name: "Open page thumbnails" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Open highlights" }),
    ).toBeNull();
    expect(
      screen.queryByRole("dialog", { name: "PDF mobile panel" }),
    ).toBeNull();
  });

  it("turns PDF pages with reader keyboard shortcuts", async () => {
    renderReader();

    await screen.findByLabelText("PDF page 1 canvas");
    fireEvent.keyDown(window, { key: "ArrowRight" });

    await waitFor(() =>
      expect(pdfApiMocks.putPdfProgress).toHaveBeenCalledWith(
        "pdf:sample-pdf:0",
        1,
      ),
    );
    expect(screen.getByLabelText("PDF page 2 canvas")).toBeVisible();

    fireEvent.keyDown(window, { key: "ArrowLeft" });

    await waitFor(() =>
      expect(pdfApiMocks.putPdfProgress).toHaveBeenCalledWith(
        "pdf:sample-pdf:0",
        0,
      ),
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

    expect(
      await screen.findByRole("toolbar", { name: "PDF selection actions" }),
    ).toBeVisible();
    fireEvent.keyDown(window, { key: "ArrowRight" });

    expect(screen.getByLabelText("PDF page 1 canvas")).toBeVisible();
    expect(pdfApiMocks.putPdfProgress).not.toHaveBeenCalledWith(
      "pdf:sample-pdf:0",
      1,
    );
  });

  it("uses a floating page navigator and opens jump input from the page indicator", async () => {
    const user = userEvent.setup();
    renderReader();

    await screen.findByLabelText("PDF page 1 canvas");

    expect(
      screen.getByRole("navigation", { name: "PDF page navigation" }),
    ).toBeVisible();
    expect(screen.queryByLabelText("Jump to page")).toBeNull();

    await user.click(screen.getByRole("button", { name: "Open page jump" }));

    expect(screen.getByLabelText("Jump to page")).toBeVisible();
  });

  it("keeps the PDF page navigator as an overlay outside scroll content flow", async () => {
    renderReader();

    await screen.findByLabelText("PDF page 1 canvas");

    const navigator = screen.getByRole("navigation", {
      name: "PDF page navigation",
    });
    expect(navigator).toHaveClass("absolute");
    expect(navigator).toHaveClass(
      "bottom-[calc(var(--app-mobile-bottom-nav-height,3.9rem)+env(safe-area-inset-bottom)+0.5rem)]",
    );
    expect(navigator).not.toHaveClass("sticky");
    expect(navigator.closest("[data-pdf-reader-viewport]")).toBeNull();
  });

  it("uses compact mobile PDF page controls", async () => {
    renderReader();

    await screen.findByLabelText("PDF page 1 canvas");

    expect(screen.getByRole("button", { name: "Previous page" })).toHaveClass(
      "h-9",
      "w-9",
      "sm:h-11",
      "sm:w-11",
    );
    expect(screen.getByRole("button", { name: "Next page" })).toHaveClass(
      "h-9",
      "w-9",
      "sm:h-11",
      "sm:w-11",
    );
    expect(screen.getByRole("button", { name: "Open page jump" })).toHaveClass(
      "min-w-20",
      "text-xs",
      "sm:min-w-24",
      "sm:text-sm",
    );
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
      expect(pdfApiMocks.putPdfProgress).toHaveBeenCalledWith(
        "pdf:sample-pdf:0",
        1,
      ),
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
    expect(pdfApiMocks.putPdfProgress).not.toHaveBeenCalledWith(
      "pdf:sample-pdf:0",
      1,
    );
  });

  it("does not turn PDF pages from gutters while reader tools are open", async () => {
    const user = userEvent.setup();
    renderReader();

    await screen.findByLabelText("PDF page 1 canvas");
    await openReaderTools(user);
    await user.click(screen.getByRole("button", { name: "Next page gutter" }));

    expect(screen.getByLabelText("PDF page 1 canvas")).toBeVisible();
    expect(pdfApiMocks.putPdfProgress).not.toHaveBeenCalledWith(
      "pdf:sample-pdf:0",
      1,
    );
  });

  it("does not turn PDF pages from gutters while text is selected", async () => {
    const user = userEvent.setup();
    mockRangeClientRects();
    renderReader();

    const textLayer = await findPdfTextLayerText("opaque");
    const textNode = textLayer.firstChild?.firstChild;
    selectText(textNode!, 0, "opaque".length);
    fireEvent.mouseUp(textLayer.firstChild as Element);

    expect(
      await screen.findByRole("toolbar", { name: "PDF selection actions" }),
    ).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Next page gutter" }));

    expect(screen.getByLabelText("PDF page 1 canvas")).toBeVisible();
    expect(pdfApiMocks.putPdfProgress).not.toHaveBeenCalledWith(
      "pdf:sample-pdf:0",
      1,
    );
  });

  it("disables side gutters when manual zoom makes the PDF horizontally scrollable", async () => {
    const user = userEvent.setup();
    mockReaderViewportWidth(800);
    renderReader();

    const canvas = await screen.findByLabelText("PDF page 1 canvas");
    await waitFor(() => expect(canvas).toHaveStyle({ width: "800px" }));
    await openReaderTools(user);
    await user.click(screen.getByRole("button", { name: "Zoom in" }));
    await waitFor(() =>
      expect(Number.parseFloat(canvas.style.width)).toBeCloseTo(880),
    );

    await user.click(screen.getByRole("button", { name: "Next page gutter" }));

    expect(screen.getByLabelText("PDF page 1 canvas")).toBeVisible();
    expect(pdfApiMocks.putPdfProgress).not.toHaveBeenCalledWith(
      "pdf:sample-pdf:0",
      1,
    );
  });

  it("jumps to a typed page and resets zoom to fit width", async () => {
    const user = userEvent.setup();
    renderReader();

    await screen.findByLabelText("PDF page 1 canvas");
    await openReaderTools(user);
    await user.click(screen.getByRole("button", { name: "Zoom in" }));
    await user.click(screen.getByRole("button", { name: "Open page jump" }));
    await user.clear(screen.getByLabelText("Jump to page"));
    await user.type(screen.getByLabelText("Jump to page"), "2{Enter}");

    await waitFor(() =>
      expect(pdfApiMocks.putPdfProgress).toHaveBeenCalledWith(
        "pdf:sample-pdf:0",
        1,
      ),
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
    await openReaderTools(userEvent.setup());
    expect(await screen.findByText("108%", { selector: "span" })).toBeVisible();
  });

  it("returns to fit-width zoom after manual PDF zoom", async () => {
    const user = userEvent.setup();
    mockReaderViewportWidth(900);

    renderReader();

    const canvas = await screen.findByLabelText("PDF page 1 canvas");
    await waitFor(() => expect(canvas).toHaveStyle({ width: "860px" }));

    await openReaderTools(user);
    await user.click(screen.getByRole("button", { name: "Zoom in" }));
    await waitFor(() => expect(canvas).toHaveStyle({ width: "940px" }));

    await user.click(screen.getByRole("button", { name: "Fit width" }));

    await waitFor(() => expect(canvas).toHaveStyle({ width: "860px" }));
    expect(await screen.findByText("108%", { selector: "span" })).toBeVisible();
  });

  it("renders PDF.js text layer selection without interactive word overlays", async () => {
    highlightStateMocks.studyWordSet = new Set(["opaque"]);
    pdfDocumentLoaderMocks.loadPdfDocument.mockResolvedValueOnce(
      createPdfDocumentMock(1),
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

    const inspector = screen.getByRole("complementary", {
      name: "Word inspector",
    });
    expect(inspector).toHaveTextContent("pdf");
    expect(inspector).toHaveTextContent("pdf:sample-pdf:0");
  });

  it("does not highlight single tokens from unfamiliar phrases", async () => {
    highlightStateMocks.studyPhraseSet = new Set(["from scratch"]);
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
    expect(
      document.querySelector(
        '[data-pdf-highlight-text="from"][data-study-highlight="true"]',
      ),
    ).toBeNull();
  });

  it("passes global study words into the PDF.js page as automatic highlights", async () => {
    mockRangeClientRects();
    highlightStateMocks.studyWordSet = new Set(["happen"]);
    const pdfDocument = createPdfDocumentMock(1, {
      1: "language learning can happen quickly",
    });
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

    await waitFor(() =>
      expect(
        document.querySelector(
          '[data-pdf-highlight-text="happen"][data-study-highlight="true"]',
        ),
      ).not.toBeNull(),
    );
  });

  it("marks PDF lookup words as known and removes their highlight", async () => {
    const user = userEvent.setup();
    highlightStateMocks.studyWordSet = new Set(["opaque"]);
    pdfDocumentLoaderMocks.loadPdfDocument.mockResolvedValueOnce(
      createPdfDocumentMock(1),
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
      expect(authApiMocks.apiPut).toHaveBeenCalledWith(
        "/api/proficiency/word",
        {
          word: "opaque",
          status: "mastered",
        },
      ),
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
    await openReaderTools(user);
    await user.click(screen.getByRole("button", { name: "Scan page text" }));

    await waitFor(() =>
      expect(pdfApiMocks.scanPdfOcrPage).toHaveBeenCalledWith(
        "pdf:sample-pdf:0",
        0,
      ),
    );
    expect(screen.getByRole("button", { name: "Scanned text" })).toBeVisible();
    expect(screen.getByText("OCR ready")).toBeVisible();
  });
});
