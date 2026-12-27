import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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
vi.mock("./useWebPdfReadModel", () => import("./pdfReadModelTestAdapter"));
vi.mock("../../lib/webClientCache", async () => ({
  getWebClientCache: (await import("./pdfReadModelTestAdapter"))
    .getPdfReadModelTestCache,
}));

// Canvas/thumbnail scheduling is the subject; media persistence has its own gates.
vi.mock(
  "../../components/CachedImage",
  () => import("../../test/uncachedImageViewMock"),
);

vi.mock("../../utils/mediaUrl", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../utils/mediaUrl")>()),
  ...mediaUrlMocks,
}));

vi.mock("../../api/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../api/auth")>()),
  ...authApiMocks,
}));

vi.mock("./pdfDocumentLoader", () => pdfDocumentLoaderMocks);

vi.mock("./pdfTextLayer", () => pdfTextLayerMocks);

vi.mock("../../api/contentAnnotations", async () => ({
  ...contentAnnotationMocks,
  ...(
    await import("./pdfAnnotationApiTestAdapter")
  ).createPdfAnnotationApiTestAdapter(contentAnnotationMocks),
  subscribeContentAnnotations: () => () => {},
  newPdfAnnotationClientId: () => crypto.randomUUID(),
}));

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

import {
  renderReader,
  createPdfDocumentMock,
  createPdfBundleMock,
  PDF_DOCUMENT_REVISION,
  findPdfTextLayerText,
  selectText,
  mockRangeClientRects,
  mockReaderViewportWidth,
  chooseReaderMode,
  openReaderTools,
} from "./pdfReaderTestHarness";

describe("PdfReaderView chrome and saved highlights", () => {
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
      value: vi.fn(() => ({
        canvas: document.createElement("canvas"),
        drawImage: vi.fn(),
      })),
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

    pdfApiMocks.getPdfBundle.mockResolvedValue(createPdfBundleMock());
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

  it("keeps a saved highlight after Cancel and deletes it only after confirming in the dialog", async () => {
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
    const dialog = screen.getByRole("dialog", { name: "Delete highlight" });
    expect(dialog).toHaveTextContent("important passage");
    expect(dialog).toHaveAttribute("data-dialog-presentation", "compact");
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(dialog).not.toBeInTheDocument();
    expect(panelDeleteButton).toHaveFocus();
    expect(
      within(highlightsPanel).getByText("important passage"),
    ).toBeVisible();
    await user.click(
      within(highlightsPanel).getByRole("button", { name: "Close highlights" }),
    );
    expect(
      contentAnnotationMocks.deleteContentAnnotation,
    ).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Highlights" }));
    expect(
      screen.queryByRole("dialog", { name: "Delete highlight" }),
    ).toBeNull();
    await user.click(
      screen.getByRole("button", { name: "Delete highlight 7" }),
    );
    await user.click(
      within(
        screen.getByRole("dialog", { name: "Delete highlight" }),
      ).getByRole("button", { name: "Delete" }),
    );
    await waitFor(() =>
      expect(screen.queryByText("important passage")).toBeNull(),
    );
    expect(
      contentAnnotationMocks.deleteContentAnnotation,
    ).toHaveBeenCalledExactlyOnceWith(
      7,
      PDF_DOCUMENT_REVISION,
      "pdf:sample-pdf:0",
    );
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
      metadata: {
        page_count: 1,
        document_revision: PDF_DOCUMENT_REVISION,
        document_asset_path: "document",
      },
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
    const dialog = screen.getByRole("dialog", { name: "Delete highlight" });
    await user.click(within(dialog).getByRole("button", { name: "Delete" }));
    expect(dialog).not.toBeInTheDocument();
    await waitFor(() =>
      expect(
        contentAnnotationMocks.deleteContentAnnotation,
      ).toHaveBeenCalledWith(7, PDF_DOCUMENT_REVISION, "pdf:sample-pdf:0"),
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
      PDF_DOCUMENT_REVISION,
      { signal: expect.any(AbortSignal), localOnly: false },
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
        PDF_DOCUMENT_REVISION,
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
    expect(highlightsRail).toHaveClass("top-[var(--reader-chrome-height,0px)]");
    expect(highlightsRail).toHaveClass(
      "bottom-[calc(var(--app-mobile-bottom-nav-height,3.9rem)+env(safe-area-inset-bottom)+0.5rem)]",
    );
    expect(highlightsRail).toHaveClass("lg:bottom-0");
    expect(highlightsRail).toHaveClass("z-40");
    expect(highlightsRail).not.toHaveClass("hidden");
    expect(highlightsButton).toHaveClass("pointer-events-auto");
    expect(highlightsButton).toHaveAttribute("data-pdf-highlights-tab", "true");
    expect(highlightsButton).toHaveClass("end-0");
    expect(highlightsButton).toHaveClass("top-1/2");
    expect(highlightsButton).toHaveClass("rounded-s-md");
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
    pdfApiMocks.getPdfBundle.mockResolvedValueOnce(createPdfBundleMock(8));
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
        PDF_DOCUMENT_REVISION,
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
        PDF_DOCUMENT_REVISION,
      ),
    );
    expect(await screen.findByLabelText("PDF page 2 canvas")).toBeVisible();

    fireEvent.keyDown(window, { key: "ArrowLeft" });

    await waitFor(() =>
      expect(pdfApiMocks.putPdfProgress).toHaveBeenCalledWith(
        "pdf:sample-pdf:0",
        0,
        PDF_DOCUMENT_REVISION,
      ),
    );
    expect(await screen.findByLabelText("PDF page 1 canvas")).toBeVisible();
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
      PDF_DOCUMENT_REVISION,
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
        PDF_DOCUMENT_REVISION,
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
      PDF_DOCUMENT_REVISION,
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
      PDF_DOCUMENT_REVISION,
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
      PDF_DOCUMENT_REVISION,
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
      PDF_DOCUMENT_REVISION,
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
        PDF_DOCUMENT_REVISION,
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
});
