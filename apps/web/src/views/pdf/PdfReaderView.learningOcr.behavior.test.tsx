import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as clientPolicy from "@lumoralingo/shared/client-policy";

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
  recordLookupInteraction: vi.fn(),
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
  setLexicalMastery: vi.fn(),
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

vi.mock("../../api/client", () => apiClientMocks);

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
    learningLanguage: "en",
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
    recordLookupInteraction: sharedMocks.recordLookupInteraction,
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
  PDF_DOCUMENT_REVISION,
  renderReader,
  createPdfDocumentMock,
  createPdfBundleMock,
  findPdfTextLayerText,
  getPdfOverlay,
  mockRangeClientRects,
  openReaderTools,
} from "./pdfReaderTestHarness";

function mockOcrCapability(state: "available" | "locked") {
  vi.spyOn(clientPolicy, "useClientCapabilities").mockReturnValue({
    schema_version: 1,
    backend_version: null,
    features: { ocr: { state, comic_item_jobs: false } },
  });
}

describe("PdfReaderView learning highlights and OCR", () => {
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
    sharedMocks.recordLookupInteraction.mockClear();
    apiClientMocks.setLexicalMastery.mockReset();
    apiClientMocks.setLexicalMastery.mockResolvedValue({
      canonical_text: "opaque",
      item_type: "word",
      mastered: true,
    });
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
    mockRangeClientRects();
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
    const highlightedWord = () =>
      document.querySelector(
        '[data-pdf-highlight-text="opaque"][data-study-highlight="true"]',
      );
    await waitFor(() => expect(highlightedWord()).not.toBeNull());
    sharedMocks.closeInspector.mockClear();
    await user.click(screen.getByRole("button", { name: "Mark known" }));

    await waitFor(() =>
      expect(apiClientMocks.setLexicalMastery).toHaveBeenCalledWith({
        learning_language: "en",
        item_type: "word",
        text: "opaque",
        mastered: true,
      }),
    );
    await waitFor(() => expect(highlightedWord()).toBeNull());
    expect(sharedMocks.closeInspector).not.toHaveBeenCalled();
  });

  it("hides locked scans but shows cached OCR and applies the later no_text status", async () => {
    mockOcrCapability("locked");
    const cached = {
      status: "ready",
      source_id: "pdf:sample-pdf:0",
      result: {
        source_id: "pdf:sample-pdf:0",
        document_revision: PDF_DOCUMENT_REVISION,
        target: { kind: "page", id: "0", index: 0 },
        status: "ready",
        image_width: 800,
        image_height: 1000,
        coordinate_space: "original_image_pixels",
        coordinate_unit: "pixel",
        geometry_backprojected: true,
        regions: [
          {
            id: "cached-0",
            text: "Cached OCR text",
            reading_order: 0,
            bbox: { x: 100, y: 160, width: 220, height: 40 },
            geometry_quality: "provider",
            geometry_source: "word_detector",
          },
        ],
      },
    };
    let finish!: (response: unknown) => void;
    pdfApiMocks.getPdfOcrStatus.mockImplementationOnce(
      (_source, _page, _revision, options) => {
        options.onCached(cached);
        return new Promise((resolve) => {
          finish = resolve;
        });
      },
    );
    renderReader();
    expect(
      await screen.findByRole("button", { name: "Cached OCR text" }),
    ).toBeVisible();
    await openReaderTools(userEvent.setup());
    expect(screen.queryByRole("button", { name: "Scan page text" })).toBeNull();
    await act(async () => {
      finish({
        ...cached,
        status: "no_text",
        result: { ...cached.result, status: "no_text", regions: [] },
      });
    });
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "Cached OCR text" }),
      ).toBeNull(),
    );
  });

  it("runs manual OCR for the current PDF page and renders ready regions", async () => {
    mockOcrCapability("available");
    const user = userEvent.setup();
    pdfApiMocks.scanPdfOcrPage.mockResolvedValue({
      status: "ready",
      source_id: "pdf:sample-pdf:0",
      result: {
        source_id: "pdf:sample-pdf:0",
        document_revision: PDF_DOCUMENT_REVISION,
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
        PDF_DOCUMENT_REVISION,
        expect.objectContaining({ signal: expect.anything() }),
      ),
    );
    expect(screen.getByRole("button", { name: "Scanned text" })).toBeVisible();
    expect(screen.getByText("OCR ready")).toBeVisible();

    pdfApiMocks.scanPdfOcrPage.mockRejectedValueOnce({
      code: "usage.quota_exhausted",
      status: 429,
    });
    await user.click(screen.getByRole("button", { name: "Scan page text" }));
    expect(
      await screen.findByText(/enough allowance to complete this action/i),
    ).toBeVisible();
    expect(screen.getByRole("button", { name: "Scanned text" })).toBeVisible();
    expect(screen.queryByText("OCR failed")).toBeNull();
  });
});
