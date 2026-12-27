import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { createCurrentActivityTestProbe } from "@noquitlingo/shared/current-activity";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearPdfAnnotationApiTestState } from "./pdfAnnotationApiTestAdapter";

const activityProbe = createCurrentActivityTestProbe();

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
  subscribeContentAnnotations: () => vi.fn(),
  newPdfAnnotationClientId: () => "8b6fd4ae-f312-4eba-a116-c06f4813f450",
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
  chooseReaderMode,
} from "./pdfReaderTestHarness";

describe("PdfReaderView selection and annotations", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  beforeEach(() => {
    clearPdfAnnotationApiTestState();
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
    activityProbe.clear();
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
      async (payload, clientId) => ({
        id: `client:${clientId}`,
        client_id: clientId,
        status: "pending",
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
    expect(activityProbe.getContext().recent).toContainEqual(
      expect.objectContaining({
        type: "pdf.lookup_opened.v1",
        domain: "pdf",
        payload: expect.objectContaining({
          pageIndex: 0,
          term: "opaque",
        }),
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
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          source_type: "pdf",
          source_id: "pdf:sample-pdf:0",
          annotation_type: "highlight",
          document_revision: PDF_DOCUMENT_REVISION,
          page_index: 0,
          text: "opaque",
          rects: [{ left: 0.125, top: 0.1, width: 0.075, height: 0.02 }],
          color: "blue",
          coordinate_space: "page_normalized_top_left_v1",
          page_box: "cropBox",
          page_width: 800,
          page_height: 1000,
          page_rotation: 0,
          pdf_quad_points: null,
          selector: expect.objectContaining({
            kind: "pdf-text-range",
            exact: "opaque",
            prefix: null,
            suffix: null,
          }),
        }),
        "8b6fd4ae-f312-4eba-a116-c06f4813f450",
      ),
    );
    expect(
      await waitFor(() =>
        document.querySelector(
          '[data-saved-highlight-id="client:8b6fd4ae-f312-4eba-a116-c06f4813f450"]',
        ),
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
        "8b6fd4ae-f312-4eba-a116-c06f4813f450",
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

  const savedHighlight = {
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
  };

  it("confirms all overlapping PDF highlights together before removing them from a text selection", async () => {
    const user = userEvent.setup();
    mockRangeClientRects();
    contentAnnotationMocks.getContentAnnotations.mockResolvedValueOnce({
      items: [
        savedHighlight,
        {
          ...savedHighlight,
          id: 8,
          text: "opaque rule",
          rects: [{ left: 0.125, top: 0.1, width: 0.15, height: 0.02 }],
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

    const dialog = screen.getByRole("dialog", { name: "Confirm delete" });
    expect(within(dialog).getByText("opaque")).toBeVisible();
    expect(within(dialog).getByText("opaque rule")).toBeVisible();
    expect(
      contentAnnotationMocks.deleteContentAnnotation,
    ).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole("button", { name: "Delete" }));

    await waitFor(() =>
      expect(document.querySelector("[data-saved-highlight-id]")).toBeNull(),
    );
    expect(
      contentAnnotationMocks.deleteContentAnnotation,
    ).toHaveBeenCalledTimes(2);
    for (const id of [7, 8]) {
      expect(
        contentAnnotationMocks.deleteContentAnnotation,
      ).toHaveBeenCalledWith(id, PDF_DOCUMENT_REVISION, "pdf:sample-pdf:0");
    }
  });

  it("preserves the clicked highlight selection when Escape dismisses its delete dialog", async () => {
    const user = userEvent.setup();
    contentAnnotationMocks.getContentAnnotations.mockResolvedValueOnce({
      items: [savedHighlight],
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
    const dialog = screen.getByRole("dialog", { name: "Delete highlight" });
    expect(dialog).toHaveTextContent("opaque");
    await user.keyboard("{Escape}");

    expect(dialog).not.toBeInTheDocument();
    expect(
      contentAnnotationMocks.deleteContentAnnotation,
    ).not.toHaveBeenCalled();
    const toolbar = screen.getByRole("toolbar", {
      name: "PDF selection actions",
    });
    await user.click(
      within(toolbar).getByRole("button", { name: "Remove highlight" }),
    );
    await user.click(
      within(
        screen.getByRole("dialog", { name: "Delete highlight" }),
      ).getByRole("button", { name: "Delete" }),
    );
    await waitFor(() =>
      expect(
        contentAnnotationMocks.deleteContentAnnotation,
      ).toHaveBeenCalledWith(7, PDF_DOCUMENT_REVISION, "pdf:sample-pdf:0"),
    );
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
});
