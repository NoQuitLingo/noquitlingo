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
vi.mock("./useWebPdfReadModel", () => import("./pdfReadModelTestAdapter"));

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

import {
  renderReader,
  createPdfDocumentMock,
  createPdfBundleMock,
  PDF_DOCUMENT_REVISION,
  chooseReaderMode,
} from "./pdfReaderTestHarness";

describe("PdfReaderView continuous navigation and thumbnails", () => {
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

  it("scrolls restored continuous PDF reading progress into view", async () => {
    window.localStorage.setItem("lumoralingo.pdf.readerMode", "scroll");
    const scrollIntoView = vi.fn();
    vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(
      scrollIntoView,
    );
    pdfDocumentLoaderMocks.loadPdfDocument.mockResolvedValueOnce(
      createPdfDocumentMock(60),
    );
    pdfApiMocks.getPdfBundle.mockResolvedValueOnce(createPdfBundleMock(60));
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
    pdfApiMocks.getPdfBundle.mockResolvedValueOnce(createPdfBundleMock(8));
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

  it("syncs the active PDF page from the most visible continuous scroll page", async () => {
    const user = userEvent.setup();
    const observerInstances: Array<{
      observe: ReturnType<typeof vi.fn>;
      disconnect: ReturnType<typeof vi.fn>;
      trigger: (entries: Array<Partial<IntersectionObserverEntry>>) => void;
    }> = [];
    vi.stubGlobal(
      "IntersectionObserver",
      vi.fn(function (callback: IntersectionObserverCallback) {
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
    pdfApiMocks.getPdfBundle.mockResolvedValueOnce(createPdfBundleMock(8));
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
        PDF_DOCUMENT_REVISION,
      ),
    );
  });

  it("loads a far PDF page when the native scrollbar jumps before IntersectionObserver reports", async () => {
    const user = userEvent.setup();
    vi.stubGlobal(
      "IntersectionObserver",
      vi.fn(function () {
        return {
          observe: vi.fn(),
          unobserve: vi.fn(),
          disconnect: vi.fn(),
        };
      }),
    );
    pdfDocumentLoaderMocks.loadPdfDocument.mockResolvedValueOnce(
      createPdfDocumentMock(20),
    );
    pdfApiMocks.getPdfBundle.mockResolvedValueOnce(createPdfBundleMock(20));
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
      PDF_DOCUMENT_REVISION,
    );
  });

  it("keeps mounting continuous scroll PDF pages when IntersectionObserver is unavailable", async () => {
    const user = userEvent.setup();
    vi.stubGlobal("IntersectionObserver", undefined);
    pdfDocumentLoaderMocks.loadPdfDocument.mockResolvedValueOnce(
      createPdfDocumentMock(8),
    );
    pdfApiMocks.getPdfBundle.mockResolvedValueOnce(createPdfBundleMock(8));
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
      vi.fn(function (callback: IntersectionObserverCallback) {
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
    pdfApiMocks.getPdfBundle.mockResolvedValueOnce(createPdfBundleMock(12));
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
      vi.fn(function (callback: IntersectionObserverCallback) {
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
    pdfApiMocks.getPdfBundle.mockResolvedValueOnce(createPdfBundleMock(12));
    renderReader();

    await screen.findByLabelText("PDF page 1 canvas");
    await chooseReaderMode(user, "Scroll");
    const thumbnailNav = screen.getByRole("navigation", {
      name: "PDF page thumbnails",
    });
    expect(
      thumbnailNav.querySelector('img[alt="Page 1 thumbnail"]'),
    ).toHaveAttribute(
      "src",
      "/asset/pdf%3Asample-pdf%3A0/page-thumbnails%2Fv1%2F0",
    );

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
    ).toHaveAttribute(
      "src",
      "/asset/pdf%3Asample-pdf%3A0/page-thumbnails%2Fv1%2F0",
    );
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
    ).toHaveAttribute(
      "src",
      "/asset/pdf%3Asample-pdf%3A0/page-thumbnails%2Fv1%2F1",
    );

    await user.click(screen.getByRole("button", { name: "Page thumbnail 2" }));

    await waitFor(() =>
      expect(pdfApiMocks.putPdfProgress).toHaveBeenCalledWith(
        "pdf:sample-pdf:0",
        1,
        PDF_DOCUMENT_REVISION,
      ),
    );
    expect(screen.getByText("Page 2 of 2")).toBeVisible();
  });

  it("falls back to full page assets for bundles without thumbnails", async () => {
    const bundle = createPdfBundleMock();
    pdfApiMocks.getPdfBundle.mockResolvedValueOnce({
      ...bundle,
      metadata: {
        ...bundle.metadata,
        page_refs: bundle.metadata.page_refs.map(
          ({ thumbnail_asset_path: _thumbnailAssetPath, ...page }) => page,
        ),
      },
    });
    renderReader();

    await screen.findByLabelText("PDF page 1 canvas");

    expect(
      document.querySelector('img[alt="Page 1 thumbnail"]'),
    ).toHaveAttribute("src", "/asset/pdf%3Asample-pdf%3A0/pages%2F0");
  });

  it("does not eagerly load every desktop thumbnail for large PDFs", async () => {
    pdfDocumentLoaderMocks.loadPdfDocument.mockResolvedValue(
      createPdfDocumentMock(370),
    );
    pdfApiMocks.getPdfBundle.mockResolvedValueOnce(createPdfBundleMock(370));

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
    ).toHaveAttribute(
      "src",
      "/asset/pdf%3Asample-pdf%3A0/page-thumbnails%2Fv1%2F0",
    );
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
      vi.fn(function (callback: IntersectionObserverCallback) {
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
    pdfApiMocks.getPdfBundle.mockResolvedValueOnce(createPdfBundleMock(100));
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
      ).toHaveAttribute(
        "src",
        "/asset/pdf%3Asample-pdf%3A0/page-thumbnails%2Fv1%2F49",
      ),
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
    pdfApiMocks.getPdfBundle.mockResolvedValueOnce(createPdfBundleMock(8));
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
        PDF_DOCUMENT_REVISION,
      ),
    );
  });
});
