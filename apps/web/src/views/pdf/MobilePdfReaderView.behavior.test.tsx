import {
  act,
  fireEvent,
  render as renderWithTestingLibrary,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { createCurrentActivityTestProbe } from "@noquitlingo/shared/current-activity";
import {
  pageProgressKey,
  type PageBookmark,
} from "@noquitlingo/shared/page-progress";
import {
  wrapPdfReaderMessage,
  type PdfReaderSession,
} from "@noquitlingo/shared";
import { MemoryRouter, Route, Routes, useNavigate } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "../../components/ui/Toast";
import { clearPdfAnnotationApiTestState } from "./pdfAnnotationApiTestAdapter";

const render = (ui: React.ReactElement) =>
  renderWithTestingLibrary(ui, { wrapper: ToastProvider });
const activityProbe = createCurrentActivityTestProbe();
const PDF_DOCUMENT_REVISION = `sha256:${"a".repeat(64)}`;
const nativeSession: PdfReaderSession = {
  version: 1,
  id: "native-fixture-session-0001",
  scope: '["https://native.test","account"]',
  sourceId: "pdf:book-one:0",
  baseUrl: "https://native.test",
  displayUntil: 2_000_000_000_000,
};
const nativeMessage = (message: string) =>
  new MessageEvent("message", {
    data: wrapPdfReaderMessage(nativeSession, message),
  });
const nativeHost = vi.hoisted(() => ({ active: true, selectionHeader: false }));
vi.mock("../../lib/nativePdfSession", () => ({
  getNativePdfSession: () => nativeSession,
  hasNativePdfSelectionHeader: () =>
    nativeHost.active && nativeHost.selectionHeader,
  isNativePdfSessionActive: () => nativeHost.active,
}));
vi.mock("./useWebPdfReadModel", () => import("./pdfReadModelTestAdapter"));
vi.mock("../../lib/webClientCache", async () => ({
  getWebClientCache: (await import("./pdfReadModelTestAdapter"))
    .getPdfReadModelTestCache,
}));

const pdfApiMocks = vi.hoisted(() => ({
  getPdfBundle: vi.fn(),
  getPdfProgress: vi.fn(),
  putPdfProgress: vi.fn(),
  getPdfOcrStatus: vi.fn(),
  scanPdfOcrPage: vi.fn(),
}));

const annotationMocks = vi.hoisted(() => ({
  createContentAnnotation: vi.fn(),
  deleteContentAnnotation: vi.fn(),
  getContentAnnotations: vi.fn(),
  subscribeContentAnnotations: () => vi.fn(),
  newPdfAnnotationClientId: () => "8b6fd4ae-f312-4eba-a116-c06f4813f450",
}));

const loaderMocks = vi.hoisted(() => ({
  loadPdfDocument: vi.fn(),
  destroyPdfDocument: vi.fn(),
  installPdfJsCompatibilityPolyfills: vi.fn(),
  documentGetPage: vi.fn(),
}));

const bridgeMocks = vi.hoisted(() => ({
  parseNativeToPdfReaderMessage: vi.fn<(value: unknown) => unknown>(() => null),
  postPdfReaderMessage: vi.fn(),
}));

const authMocks = vi.hoisted(() => ({
  applyNativePdfAuthToken: vi.fn(),
}));

const runtimeMocks = vi.hoisted(() => ({
  detectPdfRuntimeCapabilities: vi.fn<() => unknown>(() => ({
    userAgent: "test-agent",
    pdfjsVersion: "test-pdfjs",
    workerConfigured: true,
    hasPromiseWithResolvers: true,
    hasPromiseTry: true,
    hasUrlParse: true,
    hasReadableStreamAsyncIterator: true,
    hasArrayBufferTransferToFixedLength: true,
    hasTextSelectionApi: true,
    hasRangeClientRects: true,
    hasIntersectionObserver: true,
    hasResizeObserver: true,
    backendTextLayerFallbackAvailable: true,
    learningModeSupported: true,
  })),
  isMobilePdfDiagnosticsEnabled: vi.fn(() => false),
}));

vi.mock("../../api/pdf", () => pdfApiMocks);
vi.mock("../../api/contentAnnotations", async () => ({
  ...annotationMocks,
  ...(
    await import("./pdfAnnotationApiTestAdapter")
  ).createPdfAnnotationApiTestAdapter(annotationMocks),
}));
vi.mock("./pdfDocumentLoader", () => loaderMocks);
vi.mock("./mobilePdfBridge", () => bridgeMocks);
vi.mock("./pdfRuntimeCapabilities", () => runtimeMocks);
vi.mock("../../lib/nativePdfRuntime", () => ({
  ...authMocks,
}));
vi.mock("./PdfJsPage", () => ({
  PdfJsPage: ({
    onTextSelection,
    pdfDocument,
    pageNumber,
    savedHighlights = [],
    activeSelection,
    onSavedHighlightClick,
    onRenderSuccess,
    onCanvasRenderSuccess,
  }: {
    onTextSelection: (selection: unknown) => void;
    pdfDocument?: { marker?: string };
    pageNumber: number;
    onCanvasRenderSuccess?: () => void;
    savedHighlights?: Array<{ id: number; pageIndex: number }>;
    activeSelection?: unknown | null;
    onSavedHighlightClick?: (event: unknown) => void;
    onRenderSuccess?: (hasSelectableText: boolean) => void;
  }) => (
    <div>
      <button
        type="button"
        data-page-number={pageNumber}
        data-pdf-document-marker={pdfDocument?.marker || ""}
        data-saved-highlight-count={savedHighlights.length}
        data-active-selection={activeSelection ? "true" : "false"}
        onClick={() =>
          onTextSelection({
            text: "opaque",
            context: "opaque context",
            pageIndex: 0,
            pageNumber: 1,
            menuAnchor: { left: 80, top: 40 },
            rects: [{ left: 79.65, top: 99.9, width: 159.3, height: 49.95 }],
          })
        }
      >
        mock page
      </button>
      <button
        type="button"
        aria-label="mock saved highlight"
        onClick={() =>
          onSavedHighlightClick?.({
            highlightId: savedHighlights[0]?.id ?? 1,
            pageIndex: savedHighlights[0]?.pageIndex ?? 0,
            menuAnchor: { left: 350, top: 44 },
          })
        }
      >
        mock saved highlight
      </button>
      <button
        type="button"
        aria-label="mock canvas rendered"
        onClick={() => onCanvasRenderSuccess?.()}
      >
        mock canvas rendered
      </button>
      <button
        type="button"
        aria-label="mock page rendered"
        onClick={() => onRenderSuccess?.(true)}
      >
        mock page rendered
      </button>
      <button type="button" onClick={() => onRenderSuccess?.(false)}>
        mock text-free page rendered
      </button>
    </div>
  ),
}));

import MobilePdfReaderView from "./MobilePdfReaderView";
import {
  getPdfProgressStoreForTest,
  getPdfReadModelTestCache,
  restartPdfReadModelTestRuntime,
} from "./pdfReadModelTestAdapter";

const expectReaderPage = (pageIndex: number) =>
  expect(
    bridgeMocks.postPdfReaderMessage.mock.calls.findLast(
      ([message]) => message.type === "PAGE_CHANGED",
    )?.[0],
  ).toMatchObject({ pageIndex });

const waitForReaderPage = (pageIndex: number) =>
  waitFor(() => expectReaderPage(pageIndex));

const waitForNativeBook = (sourceId: string, title: string) =>
  waitFor(() =>
    expect(bridgeMocks.postPdfReaderMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: "PDF_READY", sourceId, title }),
    ),
  );

function NavigateToBookTwoButton() {
  const navigate = useNavigate();
  return (
    <>
      <button type="button" onClick={() => navigate("/mobile-pdf/book-one")}>
        Open book one
      </button>
      <button type="button" onClick={() => navigate("/mobile-pdf/book-two")}>
        Open book two
      </button>
    </>
  );
}

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((nextResolve, nextReject) => {
    resolve = nextResolve;
    reject = nextReject;
  });
  return { promise, resolve, reject };
}

function confirmHighlightDeletion(excerpt: string) {
  const dialog = screen.getByRole("dialog", { name: "Delete highlight" });
  expect(dialog).toHaveTextContent(excerpt);
  fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
  expect(dialog).not.toBeInTheDocument();
}

describe("MobilePdfReaderView", () => {
  beforeEach(() => {
    nativeHost.active = true;
    nativeHost.selectionHeader = false;
    clearPdfAnnotationApiTestState();
    vi.restoreAllMocks();
    // Vitest 4 restores spies separately from module mock implementations/queues.
    vi.resetAllMocks();
    pdfApiMocks.getPdfOcrStatus.mockReset();
    pdfApiMocks.scanPdfOcrPage.mockReset();
    pdfApiMocks.getPdfBundle.mockResolvedValue({
      id: "pdf:book-one:0",
      source_type: "pdf",
      title: "Book One",
      blocks: [
        {
          type: "image",
          page_index: 0,
          image_path: "pages/0",
          image_width: 531,
          image_height: 666,
        },
      ],
      metadata: {
        page_count: 1,
        document_revision: PDF_DOCUMENT_REVISION,
        document_asset_path: "document",
        pdf_load_policy: {
          version: 1,
          mode: "verified_flat_direct",
          page_count: 1,
        },
      },
    });
    pdfApiMocks.getPdfProgress.mockResolvedValue({
      anchor: { kind: "page", index: 0 },
    });
    pdfApiMocks.putPdfProgress.mockResolvedValue({});
    pdfApiMocks.getPdfOcrStatus.mockResolvedValue({
      status: "missing",
      source_id: "pdf:book-one:0",
    });
    pdfApiMocks.scanPdfOcrPage.mockResolvedValue({
      status: "ready",
      source_id: "pdf:book-one:0",
      result: {
        source_id: "pdf:book-one:0",
        document_revision: PDF_DOCUMENT_REVISION,
        target: { kind: "page", id: "0", index: 0 },
        status: "ready",
        image_width: 531,
        image_height: 666,
        coordinate_space: "original_image_pixels",
        coordinate_unit: "pixel",
        geometry_backprojected: true,
        regions: [
          {
            id: "region-1",
            text: "scanned word",
            reading_order: 0,
            bbox: { x: 53.1, y: 66.6, width: 106.2, height: 33.3 },
            geometry_quality: "provider",
            geometry_source: "word_detector",
          },
        ],
      },
    });
    annotationMocks.getContentAnnotations.mockResolvedValue({ items: [] });
    annotationMocks.createContentAnnotation.mockImplementation(
      async (payload, clientId) => ({
        id: `client:${clientId}`,
        client_id: clientId,
        status: "pending",
        ...payload,
      }),
    );
    annotationMocks.deleteContentAnnotation.mockResolvedValue({});
    loaderMocks.documentGetPage.mockReset();
    loaderMocks.installPdfJsCompatibilityPolyfills.mockClear();
    loaderMocks.destroyPdfDocument.mockReset();
    loaderMocks.destroyPdfDocument.mockImplementation(
      async (
        documentProxy: { destroy?: () => void | Promise<void> } | null,
      ) => {
        await documentProxy?.destroy?.();
      },
    );
    loaderMocks.documentGetPage.mockImplementation(
      () => new Promise(() => undefined),
    );
    loaderMocks.loadPdfDocument.mockResolvedValue({
      numPages: 1,
      getPage: loaderMocks.documentGetPage,
    });
    bridgeMocks.parseNativeToPdfReaderMessage.mockReturnValue(null);
    bridgeMocks.postPdfReaderMessage.mockClear();
    activityProbe.clear();
    authMocks.applyNativePdfAuthToken.mockResolvedValue("");
    runtimeMocks.detectPdfRuntimeCapabilities.mockReturnValue({
      userAgent: "test-agent",
      pdfjsVersion: "test-pdfjs",
      workerConfigured: true,
      hasPromiseWithResolvers: true,
      hasPromiseTry: true,
      hasUrlParse: true,
      hasReadableStreamAsyncIterator: true,
      hasArrayBufferTransferToFixedLength: true,
      hasTextSelectionApi: true,
      hasRangeClientRects: true,
      hasIntersectionObserver: true,
      hasResizeObserver: true,
      backendTextLayerFallbackAvailable: true,
      learningModeSupported: true,
    });
    runtimeMocks.isMobilePdfDiagnosticsEnabled.mockReturnValue(false);
  });

  it.each([true, false])(
    "shows the browser header and page label only without a native host (native: %s)",
    async (hasNativeHost) => {
      nativeHost.active = hasNativeHost;
      render(
        <MemoryRouter initialEntries={["/mobile-pdf/book-one"]}>
          <Routes>
            <Route
              path="/mobile-pdf/:itemId"
              element={<MobilePdfReaderView />}
            />
          </Routes>
        </MemoryRouter>,
      );
      await screen.findByRole("button", { name: /^mock page$/ });
      const heading = screen.queryByRole("heading", { name: "Book One" });
      if (hasNativeHost) {
        expect(heading).toBeNull();
        expect(screen.queryByTestId("mobile-pdf-page-label")).toBeNull();
      } else {
        expect(heading).toBeInTheDocument();
        expect(await screen.findByText("Page 1 of 1")).toBeVisible();
      }
    },
  );

  it("prioritizes the resumed canvas before rendering adjacent pages", async () => {
    const bundle = await pdfApiMocks.getPdfBundle();
    pdfApiMocks.getPdfBundle.mockResolvedValue({
      ...bundle,
      blocks: Array.from({ length: 3 }, (_, index) => ({
        ...bundle.blocks[0],
        page_index: index,
        image_path: `pages/${index}`,
      })),
      metadata: {
        ...bundle.metadata,
        page_count: 3,
        pdf_load_policy: {
          version: 1,
          mode: "verified_flat_direct",
          page_count: 3,
        },
      },
    });
    pdfApiMocks.getPdfProgress.mockResolvedValue({
      anchor: { kind: "page", index: 1 },
    });
    loaderMocks.loadPdfDocument.mockResolvedValue({
      numPages: 3,
      getPage: loaderMocks.documentGetPage,
    });
    render(
      <MemoryRouter initialEntries={["/mobile-pdf/book-one"]}>
        <Routes>
          <Route path="/mobile-pdf/:itemId" element={<MobilePdfReaderView />} />
        </Routes>
      </MemoryRouter>,
    );
    await waitForReaderPage(1);
    await waitFor(() => {
      const pages = screen.getAllByRole("button", {
        name: "mock page",
      });
      expect(pages).toHaveLength(1);
      expect(pages[0]).toHaveAttribute("data-page-number", "2");
    });
    fireEvent.click(
      screen.getByRole("button", { name: "mock canvas rendered" }),
    );
    await waitFor(() =>
      expect(screen.getAllByRole("button", { name: "mock page" })).toHaveLength(
        3,
      ),
    );
    expect(bridgeMocks.postPdfReaderMessage).toHaveBeenCalledWith({
      type: "PDF_PAGE_RENDERED",
      sourceId: "pdf:book-one:0",
      documentRevision: `sha256:${"a".repeat(64)}`,
      pageIndex: 1,
    });
    expect(pdfApiMocks.putPdfProgress).not.toHaveBeenCalled();
  });

  it("defers backend text until the restored canvas, without a speculative page-zero window", async () => {
    const bundle = await pdfApiMocks.getPdfBundle();
    pdfApiMocks.getPdfBundle.mockResolvedValue({
      ...bundle,
      blocks: Array.from({ length: 20 }, (_, index) => ({
        ...bundle.blocks[0],
        page_index: index,
        image_path: `pages/${index}`,
      })),
      metadata: {
        ...bundle.metadata,
        page_count: 20,
        pdf_load_policy: undefined,
        text_layer: { pages: [] },
      },
    });
    pdfApiMocks.getPdfProgress.mockResolvedValue({
      anchor: { kind: "page", index: 17 },
    });
    loaderMocks.loadPdfDocument.mockResolvedValue({
      numPages: 20,
      getPage: loaderMocks.documentGetPage,
    });
    render(
      <MemoryRouter initialEntries={["/mobile-pdf/book-one"]}>
        <Routes>
          <Route path="/mobile-pdf/:itemId" element={<MobilePdfReaderView />} />
        </Routes>
      </MemoryRouter>,
    );
    await waitForReaderPage(17);
    const textCalls = () =>
      pdfApiMocks.getPdfBundle.mock.calls.filter(
        ([, options]) => options?.includeTextLayer,
      );
    expect(textCalls()).toHaveLength(0);
    fireEvent.click(
      screen.getByRole("button", { name: "mock canvas rendered" }),
    );
    await waitFor(() => expect(textCalls()).toHaveLength(1));
    expect(textCalls()[0][1]).toEqual(
      expect.objectContaining({ textLayerMinPage: 16, textLayerMaxPage: 18 }),
    );
    expect(loaderMocks.loadPdfDocument).toHaveBeenCalledOnce();
  });

  it.each(["interaction", "lookup failure"])(
    "releases a painted canvas after %s without guessing a pending resume or saving page zero",
    async (outcome) => {
      const progress = createDeferred();
      pdfApiMocks.getPdfProgress.mockReturnValue(progress.promise);
      render(
        <MemoryRouter initialEntries={["/mobile-pdf/book-one"]}>
          <Routes>
            <Route
              path="/mobile-pdf/:itemId"
              element={<MobilePdfReaderView />}
            />
          </Routes>
        </MemoryRouter>,
      );
      fireEvent.click(
        await screen.findByRole("button", { name: "mock canvas rendered" }),
      );
      const textCalls = () =>
        pdfApiMocks.getPdfBundle.mock.calls.filter(
          ([, options]) => options?.includeTextLayer,
        );
      const painted = () =>
        bridgeMocks.postPdfReaderMessage.mock.calls.some(
          ([message]) =>
            message.type === "PDF_PAGE_RENDERED" && message.pageIndex === 0,
        );
      expect(textCalls()).toHaveLength(0);
      expect(painted()).toBe(false);
      if (outcome === "lookup failure")
        progress.reject(new TypeError("offline"));
      else fireEvent.pointerDown(screen.getByTestId("mobile-pdf-scroll-root"));
      await waitFor(() => expect(textCalls()).toHaveLength(1));
      expect(painted()).toBe(true);
      expect(pdfApiMocks.putPdfProgress).not.toHaveBeenCalled();
    },
  );

  it.each(["fresh", "refresh-pending", "refresh-failed"])(
    "keeps embedded cached content quiet unless recovery is needed (%s)",
    async (phase) => {
      // Supply the independently loaded text page so this scenario isolates
      // manifest/resume feedback rather than a text-window recovery notice.
      const bundle = await pdfApiMocks.getPdfBundle();
      pdfApiMocks.getPdfBundle.mockResolvedValue({
        ...bundle,
        metadata: {
          ...bundle.metadata,
          text_layer: { pages: [{ page_index: 0, spans: [] }] },
        },
      });
      const renderReader = () =>
        render(
          <MemoryRouter initialEntries={["/mobile-pdf/book-one"]}>
            <Routes>
              <Route
                path="/mobile-pdf/:itemId"
                element={<MobilePdfReaderView />}
              />
            </Routes>
          </MemoryRouter>,
        );
      const first = renderReader();
      await screen.findByRole("button", { name: "mock page" });
      await waitFor(async () =>
        expect((await getPdfReadModelTestCache().usage()).entries).toBe(1),
      );
      first.unmount();
      if (phase !== "fresh")
        vi.spyOn(Date, "now").mockReturnValue(Date.now() + 3_600_001);
      restartPdfReadModelTestRuntime();
      const original = pdfApiMocks.getPdfBundle.getMockImplementation()!;
      let release: (() => void) | undefined;
      pdfApiMocks.getPdfBundle.mockClear();
      pdfApiMocks.getPdfProgress.mockClear();
      if (phase === "refresh-pending")
        pdfApiMocks.getPdfBundle.mockReturnValue(
          new Promise((resolve) => {
            release = () => resolve(original());
          }),
        );
      if (phase === "refresh-failed")
        pdfApiMocks.getPdfBundle.mockRejectedValueOnce(
          new Error("private refresh detail"),
        );
      try {
        renderReader();
        await screen.findByRole("button", { name: "mock page" });
        await waitFor(() =>
          expect(pdfApiMocks.getPdfProgress).toHaveBeenCalledOnce(),
        );
        await waitFor(() =>
          expect(screen.queryByText(/Page progress is not saved/)).toBeNull(),
        );
        expect(pdfApiMocks.getPdfBundle).toHaveBeenCalledTimes(
          phase === "fresh" ? 0 : 1,
        );
        expect(screen.queryByText("private refresh detail")).toBeNull();
        expect(screen.queryByRole("status")).toBeNull();
        expect(screen.queryByRole("alert")).toBeNull();
        expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
        expect(screen.getByRole("button", { name: "mock page" })).toBeVisible();
      } finally {
        release?.();
      }
    },
  );

  it.each([1, 2])(
    "passes verified page-tree policy v%s to the mobile PDF loader",
    async (version) => {
      const loadPolicy = {
        version,
        mode: version === 1 ? "verified_flat_direct" : "verified_tree_direct",
        page_count: 1,
        ...(version === 2
          ? {
              root: {
                ref: [2, 0],
                count: 1,
                kids: [
                  { ref: [3, 0], count: 1, kids: [{ ref: [4, 0], count: 1 }] },
                ],
              },
            }
          : {}),
      };
      const bundle = await pdfApiMocks.getPdfBundle();
      pdfApiMocks.getPdfBundle.mockResolvedValue({
        ...bundle,
        metadata: { ...bundle.metadata, pdf_load_policy: loadPolicy },
      });
      render(
        <MemoryRouter initialEntries={["/mobile-pdf/book-one"]}>
          <Routes>
            <Route
              path="/mobile-pdf/:itemId"
              element={<MobilePdfReaderView />}
            />
          </Routes>
        </MemoryRouter>,
      );

      await waitFor(() =>
        expect(loaderMocks.loadPdfDocument).toHaveBeenCalledWith(
          "pdf:book-one:0",
          "document",
          expect.objectContaining({
            documentRevision: PDF_DOCUMENT_REVISION,
            loadPolicy,
            mobileWebView: true,
            signal: expect.any(AbortSignal),
          }),
        ),
      );
    },
  );

  it("keeps a loading state while the bundle is ready but pdf.js is still loading", async () => {
    loaderMocks.loadPdfDocument.mockReturnValue(new Promise(() => undefined));

    render(
      <MemoryRouter initialEntries={["/mobile-pdf/book-one"]}>
        <Routes>
          <Route path="/mobile-pdf/:itemId" element={<MobilePdfReaderView />} />
        </Routes>
      </MemoryRouter>,
    );

    await waitFor(() => expect(pdfApiMocks.getPdfBundle).toHaveBeenCalled());

    expect(screen.queryByText("No PDF pages available.")).toBeNull();
    expect(screen.getByText("Loading PDF…")).toBeVisible();
    expect(screen.queryByText(/^Loading$/)).toBeNull();
  });

  it("replaces a failed document load with one recovery action and can reopen the retained book", async () => {
    nativeHost.active = false;
    loaderMocks.loadPdfDocument.mockRejectedValueOnce({ status: 422 });

    render(
      <MemoryRouter initialEntries={["/mobile-pdf/book-one"]}>
        <Routes>
          <Route path="/mobile-pdf/:itemId" element={<MobilePdfReaderView />} />
        </Routes>
      </MemoryRouter>,
    );

    const notice = await screen.findByRole("alert");
    expect(notice).toHaveTextContent("PDF could not be opened");
    expect(screen.queryByText("Loading PDF…")).toBeNull();
    const retry = within(notice).getByRole("button", {
      name: "Reload PDF reader",
    });
    expect(retry).toHaveTextContent(/^$/);
    fireEvent.click(retry);
    expect(
      await screen.findByRole("button", { name: "mock page" }),
    ).toBeVisible();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("bridges authentication failures as structured fatal errors", async () => {
    nativeHost.active = false;
    pdfApiMocks.getPdfBundle.mockRejectedValue({
      status: 401,
      message: "raw bearer response must not cross the bridge",
    });

    render(
      <MemoryRouter initialEntries={["/mobile-pdf/book-one"]}>
        <Routes>
          <Route path="/mobile-pdf/:itemId" element={<MobilePdfReaderView />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(await screen.findByText("Authentication required.")).toBeVisible();
    expect(screen.queryByText("Loading PDF…")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Reload PDF reader" }),
    ).toHaveTextContent(/^$/);
    expect(bridgeMocks.postPdfReaderMessage).toHaveBeenCalledWith({
      type: "PDF_ERROR",
      sourceId: "pdf:book-one:0",
      code: "auth_required",
      operation: "bundle",
      status: 401,
      retryable: true,
      fatal: true,
    });
  });

  it("installs pdf.js compatibility polyfills before probing runtime capabilities", async () => {
    render(
      <MemoryRouter initialEntries={["/mobile-pdf/book-one"]}>
        <Routes>
          <Route path="/mobile-pdf/:itemId" element={<MobilePdfReaderView />} />
        </Routes>
      </MemoryRouter>,
    );

    await screen.findByRole("button", { name: "mock page" });

    expect(
      loaderMocks.installPdfJsCompatibilityPolyfills,
    ).toHaveBeenCalledBefore(runtimeMocks.detectPdfRuntimeCapabilities);
  });

  it.each(["untouched", "touch", "native highlights"])(
    "reconciles the cached page with a live backward resume (%s)",
    async (scenario) => {
      const bundle = await pdfApiMocks.getPdfBundle();
      pdfApiMocks.getPdfBundle.mockResolvedValue({
        ...bundle,
        blocks: [
          bundle.blocks[0],
          { ...bundle.blocks[0], page_index: 1, image_path: "pages/1" },
        ],
        metadata: {
          ...bundle.metadata,
          page_count: 2,
          pdf_load_policy: undefined,
        },
      });
      loaderMocks.loadPdfDocument.mockResolvedValue({
        numPages: 2,
        getPage: loaderMocks.documentGetPage,
      });
      const saved: PageBookmark = {
        schema: 1,
        scope: getPdfReadModelTestCache().getScope()!,
        sourceType: "pdf",
        sourceId: "pdf:book-one:0",
        revision: PDF_DOCUMENT_REVISION,
        pageCount: 2,
        pageIndex: 1,
        completed: false,
        pending: false,
        writeId: "existing-page-two",
        baseVersion: "a".repeat(64),
      };
      const store = getPdfProgressStoreForTest();
      const key = pageProgressKey(saved);
      await store.compareAndSet(key, null, JSON.stringify(saved));
      const live = createDeferred<Record<string, unknown>>();
      pdfApiMocks.getPdfProgress.mockReturnValueOnce(live.promise);
      const aligned: string[] = [];
      vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(
        function (this: HTMLElement) {
          const index = this.dataset.pageIndex;
          if (index !== undefined) aligned.push(index);
        },
      );
      render(
        <MemoryRouter initialEntries={["/mobile-pdf/book-one"]}>
          <Routes>
            <Route
              path="/mobile-pdf/:itemId"
              element={<MobilePdfReaderView />}
            />
          </Routes>
        </MemoryRouter>,
      );
      await waitForReaderPage(1);
      await waitFor(() => expect(aligned).toContain("1"));
      if (scenario === "touch")
        fireEvent.touchStart(screen.getByTestId("mobile-pdf-scroll-root"), {
          touches: [{ clientX: 10, clientY: 20 }],
        });
      if (scenario === "native highlights") {
        bridgeMocks.parseNativeToPdfReaderMessage.mockReturnValueOnce({
          type: "PDF_HIGHLIGHTS",
          action: "toggle",
        });
        await act(async () => {
          window.dispatchEvent(nativeMessage("highlights"));
        });
      }
      await act(async () => {
        live.resolve({ anchor: { kind: "page", index: 0 } });
      });
      await waitFor(async () =>
        expect(JSON.parse((await store.read(key))!).pageIndex).toBe(0),
      );
      const expected = scenario === "untouched" ? 0 : 1;
      await waitForReaderPage(expected);
      await waitFor(() => expect(aligned.at(-1)).toBe(String(expected)));
      expect(screen.getByRole("button", { name: "mock page" })).toHaveAttribute(
        "data-page-number",
        String(expected + 1),
      );
      expect(pdfApiMocks.putPdfProgress).not.toHaveBeenCalled();
      expect(pdfApiMocks.getPdfProgress).toHaveBeenCalledOnce();
    },
  );

  it("scrolls restored reading progress into view after the document loads", async () => {
    const scrollIntoView = vi.fn();
    vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(
      scrollIntoView,
    );
    pdfApiMocks.getPdfBundle.mockResolvedValue({
      id: "pdf:book-one:0",
      source_type: "pdf",
      title: "Book One",
      blocks: Array.from({ length: 20 }, (_, pageIndex) => ({
        type: "image",
        page_index: pageIndex,
        image_path: `pages/${pageIndex}`,
        image_width: 531,
        image_height: 666,
      })),
      metadata: {
        page_count: 20,
        document_revision: PDF_DOCUMENT_REVISION,
        document_asset_path: "document",
      },
    });
    pdfApiMocks.getPdfProgress.mockResolvedValue({
      anchor: { kind: "page", index: 16 },
    });
    loaderMocks.loadPdfDocument.mockResolvedValue({
      numPages: 20,
      getPage: loaderMocks.documentGetPage,
    });

    render(
      <MemoryRouter initialEntries={["/mobile-pdf/book-one"]}>
        <Routes>
          <Route path="/mobile-pdf/:itemId" element={<MobilePdfReaderView />} />
        </Routes>
      </MemoryRouter>,
    );

    await waitForReaderPage(16);
    await waitFor(() =>
      expect(scrollIntoView).toHaveBeenCalledWith({ block: "start" }),
    );
  });

  it("sizes unmounted page placeholders from page metadata instead of a fixed fallback", async () => {
    pdfApiMocks.getPdfBundle.mockResolvedValue({
      id: "pdf:book-one:0",
      source_type: "pdf",
      title: "Book One",
      blocks: Array.from({ length: 8 }, (_, pageIndex) => ({
        type: "image",
        page_index: pageIndex,
        image_path: `pages/${pageIndex}`,
        image_width: 500,
        image_height: 700,
      })),
      metadata: {
        page_count: 8,
        document_revision: PDF_DOCUMENT_REVISION,
        document_asset_path: "document",
      },
    });
    loaderMocks.loadPdfDocument.mockResolvedValue({
      numPages: 8,
      getPage: loaderMocks.documentGetPage,
    });

    render(
      <MemoryRouter initialEntries={["/mobile-pdf/book-one"]}>
        <Routes>
          <Route path="/mobile-pdf/:itemId" element={<MobilePdfReaderView />} />
        </Routes>
      </MemoryRouter>,
    );

    await waitFor(() =>
      expect(document.querySelector('[data-page-index="7"]')).not.toBeNull(),
    );
    const placeholder = document.querySelector('[data-page-index="7"]');

    expect(placeholder).toHaveAttribute(
      "style",
      expect.stringContaining("min-height: 700px"),
    );
  });

  it("does not pass saved highlights to a PDF page before that page renders", async () => {
    annotationMocks.getContentAnnotations.mockResolvedValue({
      items: [
        {
          id: 41,
          source_type: "pdf",
          source_id: "pdf:book-one:0",
          annotation_type: "highlight",
          page_index: 0,
          text: "existing highlight",
          rects: [{ left: 0.1, top: 0.2, width: 0.2, height: 0.04 }],
          color: "yellow",
        },
      ],
    });

    render(
      <MemoryRouter initialEntries={["/mobile-pdf/book-one"]}>
        <Routes>
          <Route path="/mobile-pdf/:itemId" element={<MobilePdfReaderView />} />
        </Routes>
      </MemoryRouter>,
    );

    const page = await screen.findByRole("button", { name: "mock page" });
    expect(page).toHaveAttribute("data-saved-highlight-count", "0");

    fireEvent.click(screen.getByRole("button", { name: "mock page rendered" }));

    await waitFor(() =>
      expect(page).toHaveAttribute("data-saved-highlight-count", "1"),
    );
  });

  it("dismisses mobile PDF selection actions with outside taps and Escape", async () => {
    render(
      <MemoryRouter initialEntries={["/mobile-pdf/book-one"]}>
        <Routes>
          <Route path="/mobile-pdf/:itemId" element={<MobilePdfReaderView />} />
        </Routes>
      </MemoryRouter>,
    );

    fireEvent.click(await screen.findByRole("button", { name: "mock page" }));
    await waitFor(() =>
      expect(
        document.querySelector("[data-pdf-selection-menu]"),
      ).not.toBeNull(),
    );

    fireEvent.mouseDown(document.body);
    await waitFor(() =>
      expect(document.querySelector("[data-pdf-selection-menu]")).toBeNull(),
    );

    fireEvent.click(await screen.findByRole("button", { name: "mock page" }));
    await waitFor(() =>
      expect(
        document.querySelector("[data-pdf-selection-menu]"),
      ).not.toBeNull(),
    );

    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() =>
      expect(document.querySelector("[data-pdf-selection-menu]")).toBeNull(),
    );
  });

  it("does not discard a live native PDF range when a handle touch reaches the page", async () => {
    render(
      <MemoryRouter initialEntries={["/mobile-pdf/book-one"]}>
        <Routes>
          <Route path="/mobile-pdf/:itemId" element={<MobilePdfReaderView />} />
        </Routes>
      </MemoryRouter>,
    );
    const page = await screen.findByRole("button", { name: "mock page" });
    fireEvent.click(page);
    const range = document.createRange();
    range.selectNodeContents(page);
    const selection = window.getSelection()!;
    selection.addRange(range);

    fireEvent.touchStart(page);
    expect(selection.toString()).toBe("mock page");
    expect(document.querySelector("[data-pdf-selection-menu]")).not.toBeNull();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(selection.isCollapsed).toBe(true);
  });

  it("looks up selected PDF text only when the custom Lookup action is tapped", async () => {
    render(
      <MemoryRouter initialEntries={["/mobile-pdf/book-one"]}>
        <Routes>
          <Route path="/mobile-pdf/:itemId" element={<MobilePdfReaderView />} />
        </Routes>
      </MemoryRouter>,
    );

    fireEvent.click(await screen.findByRole("button", { name: "mock page" }));
    await waitFor(() =>
      expect(
        document.querySelector("[data-pdf-selection-menu]"),
      ).not.toBeNull(),
    );

    expect(bridgeMocks.postPdfReaderMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: "TEXT_SELECTED", text: "opaque" }),
    );
    expect(bridgeMocks.postPdfReaderMessage).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "WORD_TAPPED" }),
    );

    fireEvent.click(
      await screen.findByRole("button", { name: "Lookup selection" }),
    );

    expect(bridgeMocks.postPdfReaderMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "WORD_TAPPED",
        sourceId: "pdf:book-one:0",
        pageIndex: 0,
        text: "opaque",
        context: "opaque context",
      }),
    );
    expect(activityProbe.getContext().recent).toContainEqual(
      expect.objectContaining({
        type: "pdf.lookup_opened.v1",
        domain: "pdf",
        payload: expect.objectContaining({
          pageIndex: 0,
          term: "opaque",
          sentence: "opaque context",
        }),
      }),
    );
    expect(document.querySelector("[data-pdf-selection-menu]")).not.toBeNull();
    expect(screen.getByRole("button", { name: "mock page" })).toHaveAttribute(
      "data-active-selection",
      "true",
    );
  });

  it("routes native header actions to the exact selection and clears after Lookup or saving", async () => {
    nativeHost.selectionHeader = true;
    const { parseNativeToPdfReaderMessage } =
      await vi.importActual<typeof import("./mobilePdfBridge")>(
        "./mobilePdfBridge",
      );
    bridgeMocks.parseNativeToPdfReaderMessage.mockImplementation(
      parseNativeToPdfReaderMessage,
    );
    render(
      <MemoryRouter initialEntries={["/mobile-pdf/book-one"]}>
        <Routes>
          <Route path="/mobile-pdf/:itemId" element={<MobilePdfReaderView />} />
        </Routes>
      </MemoryRouter>,
    );
    const page = await screen.findByRole("button", { name: "mock page" });
    const select = () => {
      fireEvent.click(page);
      const header = bridgeMocks.postPdfReaderMessage.mock.calls
        .map(([message]) => message)
        .findLast((message) => message.type === "PDF_SELECTION_HEADER");
      expect(header?.selection).toMatchObject({
        canLookup: true,
        canHighlight: true,
      });
      return header.selection.id as number;
    };
    const actOnSelection = (
      selectionId: number,
      action: string,
      color?: string,
    ) =>
      act(() =>
        window.dispatchEvent(
          nativeMessage(
            JSON.stringify({
              type: "PDF_SELECTION_ACTION",
              selectionId,
              action,
              color,
            }),
          ),
        ),
      );

    const firstId = select();
    expect(
      screen.queryByRole("button", { name: "Lookup selection" }),
    ).toBeNull();
    expect(bridgeMocks.postPdfReaderMessage).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "WORD_TAPPED" }),
    );
    actOnSelection(firstId, "lookup");
    expect(bridgeMocks.postPdfReaderMessage).toHaveBeenCalledWith({
      type: "WORD_TAPPED",
      sourceId: "pdf:book-one:0",
      pageIndex: 0,
      text: "opaque",
      context: "opaque context",
    });
    expect(page).toHaveAttribute("data-active-selection", "false");

    const currentId = select();
    actOnSelection(firstId, "highlight", "pink");
    actOnSelection(currentId, "highlight", "invalid");
    expect(annotationMocks.createContentAnnotation).not.toHaveBeenCalled();
    actOnSelection(currentId, "highlight", "green");
    await waitFor(() =>
      expect(page).toHaveAttribute("data-active-selection", "false"),
    );
    expect(annotationMocks.createContentAnnotation).toHaveBeenCalledWith(
      expect.objectContaining({ text: "opaque", color: "green" }),
      expect.any(String),
    );
    expect(bridgeMocks.postPdfReaderMessage).toHaveBeenLastCalledWith({
      type: "PDF_SELECTION_HEADER",
      sourceId: "pdf:book-one:0",
      selection: null,
    });
  });

  it("keeps experimental OCR and auto-fit scale out of reader chrome", async () => {
    render(
      <MemoryRouter initialEntries={["/mobile-pdf/book-one"]}>
        <Routes>
          <Route path="/mobile-pdf/:itemId" element={<MobilePdfReaderView />} />
        </Routes>
      </MemoryRouter>,
    );

    await waitForNativeBook("pdf:book-one:0", "Book One");
    expect(
      screen.queryByRole("button", { name: "Scan current page with OCR" }),
    ).toBeNull();
    expect(screen.queryByText(/^\d+%$/)).toBeNull();
    expect(pdfApiMocks.getPdfOcrStatus).not.toHaveBeenCalled();
    expect(pdfApiMocks.scanPdfOcrPage).not.toHaveBeenCalled();
  });

  it("offers the default Highlight action alongside color highlight choices", async () => {
    render(
      <MemoryRouter initialEntries={["/mobile-pdf/book-one"]}>
        <Routes>
          <Route path="/mobile-pdf/:itemId" element={<MobilePdfReaderView />} />
        </Routes>
      </MemoryRouter>,
    );

    fireEvent.click(await screen.findByRole("button", { name: "mock page" }));
    await waitFor(() =>
      expect(
        document.querySelector("[data-pdf-selection-menu]"),
      ).not.toBeNull(),
    );
    const menu = document.querySelector("[data-pdf-selection-menu]");

    expect(menu).toHaveClass("flex-nowrap");
    expect(menu).toHaveClass("w-max");
    expect(menu).toHaveStyle({ maxWidth: "calc(100vw - 1rem)" });
    expect(menu).not.toHaveClass("-translate-x-1/2");
    expect(menu).not.toHaveClass("-translate-y-full");
    expect(screen.getByRole("button", { name: "Highlight" })).toBeVisible();
    expect(
      screen.getByRole("button", { name: "Highlight Yellow" }),
    ).toBeVisible();
    expect(
      screen.getByRole("button", { name: "Highlight Green" }),
    ).toBeVisible();
    expect(
      screen.getByRole("button", { name: "Highlight Blue" }),
    ).toBeVisible();
    expect(
      screen.getByRole("button", { name: "Highlight Pink" }),
    ).toBeVisible();
    expect(
      screen.getByRole("button", { name: "Highlight Purple" }),
    ).toBeVisible();
  });

  it("retries a failed highlight in an overlay with the original client ID", async () => {
    annotationMocks.createContentAnnotation.mockRejectedValueOnce(
      Object.assign(new Error("manifest unavailable"), {
        code: "storage-unavailable",
      }),
    );
    render(
      <MemoryRouter initialEntries={["/mobile-pdf/book-one"]}>
        <Routes>
          <Route path="/mobile-pdf/:itemId" element={<MobilePdfReaderView />} />
        </Routes>
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "mock page" }));
    const scroll = screen.getByTestId("mobile-pdf-scroll-root");
    scroll.scrollTop = 80;
    fireEvent.click(screen.getByRole("button", { name: "Highlight" }));
    const notice = await screen.findByRole("alert");
    expect(notice).toHaveTextContent("Highlight not saved.");
    expect(notice.closest('[data-toast-placement="top"]')).not.toBeNull();
    expect(scroll.scrollTop).toBe(80);

    const retry = within(notice).getByRole("button", { name: "Try again" });
    fireEvent.mouseDown(retry);
    fireEvent.click(retry);
    await waitFor(() =>
      expect(annotationMocks.createContentAnnotation).toHaveBeenCalledTimes(2),
    );
    expect(annotationMocks.createContentAnnotation.mock.calls[1]).toEqual(
      annotationMocks.createContentAnnotation.mock.calls[0],
    );
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(scroll.scrollTop).toBe(80);
    expect(loaderMocks.loadPdfDocument).toHaveBeenCalledTimes(1);
  });

  it("retries an unavailable bookmark without replacing page two with the opening page", async () => {
    const bundle = await pdfApiMocks.getPdfBundle();
    pdfApiMocks.getPdfBundle.mockClear().mockResolvedValue({
      ...bundle,
      blocks: [
        bundle.blocks[0],
        { ...bundle.blocks[0], page_index: 1, image_path: "pages/1" },
      ],
      metadata: {
        ...bundle.metadata,
        page_count: 2,
        pdf_load_policy: undefined,
      },
    });
    pdfApiMocks.getPdfProgress.mockResolvedValue({
      anchor: { kind: "page", index: 1 },
    });
    const store = getPdfProgressStoreForTest();
    const saved: PageBookmark = {
      schema: 1,
      scope: getPdfReadModelTestCache().getScope()!,
      sourceType: "pdf",
      sourceId: "pdf:book-one:0",
      revision: PDF_DOCUMENT_REVISION,
      pageCount: 2,
      pageIndex: 1,
      completed: false,
      pending: false,
      writeId: "existing-page-two",
      baseVersion: "1".repeat(64),
    };
    const key = pageProgressKey(saved);
    await store.compareAndSet(key, null, JSON.stringify(saved));
    const read = store.read.bind(store);
    const error = vi
      .spyOn(store, "read")
      .mockRejectedValue(new Error("native bookmark unavailable"));
    const timers = vi.spyOn(window, "setTimeout");
    render(
      <MemoryRouter initialEntries={["/mobile-pdf/book-one"]}>
        <Routes>
          <Route path="/mobile-pdf/:itemId" element={<MobilePdfReaderView />} />
        </Routes>
      </MemoryRouter>,
    );
    const notice = await screen.findByRole("alert");
    expect(notice).toHaveTextContent("Couldn't restore your place.");
    expect(notice.closest('[data-toast-placement="top"]')).not.toBeNull();
    expect(within(notice).getAllByRole("button")).toEqual([
      within(notice).getByRole("button", { name: "Dismiss notification" }),
    ]);
    const retry = screen.getByRole("button", { name: "Try again" });
    expect(pdfApiMocks.getPdfProgress).not.toHaveBeenCalled();
    await screen.findAllByRole("button", { name: "mock page" });
    const scroll = screen.getByTestId("mobile-pdf-scroll-root");
    scroll.scrollTop = 100;
    fireEvent.wheel(scroll);

    const [dismiss] = timers.mock.calls.find(([, delay]) => delay === 6_000)!;
    act(() => (dismiss as () => void)());
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(scroll.scrollTop).toBe(100);

    error.mockImplementation(read);
    fireEvent.click(retry);
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Try again" })).toBeNull(),
    );
    expect(scroll.scrollTop).toBe(100);
    expect(await read(key)).toEqual(expect.stringContaining('"pageIndex":1'));
    expect(pdfApiMocks.putPdfProgress).not.toHaveBeenCalled();
    expect(pdfApiMocks.getPdfBundle).toHaveBeenCalledTimes(1);
    expect(loaderMocks.loadPdfDocument).toHaveBeenCalledTimes(1);
    error.mockRestore();
  });

  it("keeps the saved highlight menu available after dismissing the delete dialog", async () => {
    annotationMocks.getContentAnnotations.mockResolvedValue({
      items: [
        {
          id: 41,
          source_type: "pdf",
          source_id: "pdf:book-one:0",
          annotation_type: "highlight",
          page_index: 0,
          text: "existing highlight",
          rects: [{ left: 0.1, top: 0.2, width: 0.2, height: 0.04 }],
          color: "yellow",
        },
      ],
    });
    render(
      <MemoryRouter initialEntries={["/mobile-pdf/book-one"]}>
        <Routes>
          <Route path="/mobile-pdf/:itemId" element={<MobilePdfReaderView />} />
        </Routes>
      </MemoryRouter>,
    );

    await screen.findByRole("button", { name: "mock page" });
    fireEvent.click(screen.getByRole("button", { name: "mock page rendered" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "mock page" })).toHaveAttribute(
        "data-saved-highlight-count",
        "1",
      ),
    );

    fireEvent.click(
      screen.getByRole("button", { name: "mock saved highlight" }),
    );
    await waitFor(() =>
      expect(
        document.querySelector("[data-pdf-selection-menu]"),
      ).not.toBeNull(),
    );
    const menu = document.querySelector("[data-pdf-selection-menu]");

    expect(menu).toHaveClass("w-max");
    expect(menu).not.toHaveClass("inset-x-3");
    fireEvent.click(screen.getByRole("button", { name: "Lookup highlight" }));

    expect(bridgeMocks.postPdfReaderMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "WORD_TAPPED",
        sourceId: "pdf:book-one:0",
        pageIndex: 0,
        text: "existing highlight",
        context: "existing highlight",
      }),
    );
    expect(
      screen.getByRole("button", { name: "Lookup highlight" }),
    ).toHaveClass("w-9");
    const remove = screen.getByRole("button", { name: "Delete highlight" });
    expect(remove).toHaveClass("w-9");
    expect(remove).not.toHaveTextContent("Delete");
    fireEvent.click(remove);
    const dialog = screen.getByRole("dialog", { name: "Delete highlight" });
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(dialog).not.toBeInTheDocument();
    expect(annotationMocks.deleteContentAnnotation).not.toHaveBeenCalled();
    expect(remove).toBeVisible();

    fireEvent.click(remove);
    confirmHighlightDeletion("existing highlight");
    await waitFor(() =>
      expect(bridgeMocks.postPdfReaderMessage).toHaveBeenCalledWith({
        type: "HIGHLIGHT_DELETED",
        annotationId: 41,
      }),
    );
  });

  it("opens a mobile highlights sidebar for jump and confirmed deletion", async () => {
    const scrollIntoView = vi.fn();
    vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(
      scrollIntoView,
    );
    annotationMocks.getContentAnnotations.mockResolvedValue({
      items: [
        {
          id: 41,
          source_type: "pdf",
          source_id: "pdf:book-one:0",
          annotation_type: "highlight",
          page_index: 0,
          text: "existing highlight",
          rects: [{ left: 0.1, top: 0.2, width: 0.2, height: 0.04 }],
          color: "yellow",
        },
      ],
    });

    render(
      <MemoryRouter initialEntries={["/mobile-pdf/book-one"]}>
        <Routes>
          <Route path="/mobile-pdf/:itemId" element={<MobilePdfReaderView />} />
        </Routes>
      </MemoryRouter>,
    );

    await screen.findByRole("button", { name: "mock page" });
    const highlightsTab = screen.getByRole("button", { name: "Highlights" });
    expect(highlightsTab).toHaveAttribute("data-pdf-highlights-tab", "true");
    expect(highlightsTab).toHaveClass("end-0");
    expect(highlightsTab).toHaveClass("top-1/2");
    expect(highlightsTab).not.toHaveTextContent("Highlights");
    expect(highlightsTab.querySelector(".lucide-highlighter")).not.toBeNull();
    fireEvent.click(highlightsTab);

    const highlightsSidebar = screen.getByRole("region", {
      name: "PDF highlights",
    });
    expect(highlightsSidebar).toBeVisible();
    expect(highlightsSidebar).toHaveClass(
      "top-[var(--reader-chrome-height,0px)]",
    );
    const panel = within(highlightsSidebar);
    expect(panel.getByRole("heading", { name: "Highlights" })).toBeVisible();
    expect(panel.getByText("1 saved")).toBeVisible();
    expect(panel.getByRole("heading", { name: "Page 1" })).toBeVisible();
    expect(screen.getByText("existing highlight")).toBeVisible();

    fireEvent.click(
      screen.getByRole("button", { name: "Highlight 41 on page 1" }),
    );
    expect(scrollIntoView).toHaveBeenCalledWith({
      block: "start",
      behavior: "smooth",
    });
    expect(
      screen.getByRole("region", { name: "PDF highlights" }),
    ).toBeVisible();
    expect(
      screen.queryByRole("button", { name: "Lookup highlight 41" }),
    ).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "mock page rendered" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "mock page" })).toHaveAttribute(
        "data-saved-highlight-count",
        "1",
      ),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "mock saved highlight" }),
    );
    expect(document.querySelector("[data-pdf-selection-menu]")).not.toBeNull();

    const deleteButton = screen.getByRole("button", {
      name: "Delete highlight 41",
    });
    expect(deleteButton.querySelector(".lucide-trash-2")).not.toBeNull();
    fireEvent.click(deleteButton);
    expect(annotationMocks.deleteContentAnnotation).not.toHaveBeenCalled();
    confirmHighlightDeletion("existing highlight");
    await waitFor(() =>
      expect(annotationMocks.deleteContentAnnotation).toHaveBeenCalledWith(
        41,
        PDF_DOCUMENT_REVISION,
        "pdf:book-one:0",
      ),
    );
    await waitFor(() =>
      expect(document.querySelector("[data-pdf-selection-menu]")).toBeNull(),
    );
    expect(await panel.findByText("0 saved")).toBeVisible();
    fireEvent.click(panel.getByRole("button", { name: "Close highlights" }));
    expect(highlightsSidebar).not.toBeInTheDocument();
  });

  it("retains the failed highlight and removes only the committed highlight when drawer deletes overlap", async () => {
    const firstDelete = createDeferred<void>();
    const secondDelete = createDeferred<void>();
    annotationMocks.getContentAnnotations.mockResolvedValue({
      items: [
        {
          id: 41,
          source_type: "pdf",
          source_id: "pdf:book-one:0",
          annotation_type: "highlight",
          page_index: 0,
          text: "first highlight",
          rects: [{ left: 0.1, top: 0.2, width: 0.2, height: 0.04 }],
          color: "yellow",
        },
        {
          id: 42,
          source_type: "pdf",
          source_id: "pdf:book-one:0",
          annotation_type: "highlight",
          page_index: 0,
          text: "second highlight",
          rects: [{ left: 0.2, top: 0.3, width: 0.2, height: 0.04 }],
          color: "blue",
        },
      ],
    });
    annotationMocks.deleteContentAnnotation.mockImplementation((id: number) => {
      if (id === 41) return firstDelete.promise;
      if (id === 42) return secondDelete.promise;
      return Promise.resolve();
    });

    render(
      <MemoryRouter initialEntries={["/mobile-pdf/book-one"]}>
        <Routes>
          <Route path="/mobile-pdf/:itemId" element={<MobilePdfReaderView />} />
        </Routes>
      </MemoryRouter>,
    );

    await screen.findByRole("button", { name: "mock page" });
    fireEvent.click(screen.getByRole("button", { name: "Highlights" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Delete highlight 41" }),
    );
    confirmHighlightDeletion("first highlight");
    fireEvent.click(
      screen.getByRole("button", { name: "Delete highlight 42" }),
    );
    confirmHighlightDeletion("second highlight");
    expect(annotationMocks.deleteContentAnnotation).toHaveBeenCalledTimes(2);

    expect(screen.getByText("first highlight")).toBeVisible();
    expect(screen.getByText("second highlight")).toBeVisible();

    secondDelete.resolve();
    await waitFor(() =>
      expect(bridgeMocks.postPdfReaderMessage).toHaveBeenCalledWith({
        type: "HIGHLIGHT_DELETED",
        annotationId: 42,
      }),
    );
    expect(screen.getByText("first highlight")).toBeVisible();
    expect(screen.queryByText("second highlight")).not.toBeInTheDocument();
    expect(annotationMocks.getContentAnnotations).toHaveBeenLastCalledWith(
      "pdf",
      "pdf:book-one:0",
      PDF_DOCUMENT_REVISION,
      { signal: expect.any(AbortSignal), localOnly: true },
    );

    firstDelete.reject(new Error("delete failed"));
    expect(await screen.findByText("Highlight not removed.")).toBeVisible();
    expect(screen.getByText("first highlight")).toBeVisible();
    expect(screen.queryByText("second highlight")).not.toBeInTheDocument();

    annotationMocks.deleteContentAnnotation.mockResolvedValueOnce({});
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() =>
      expect(screen.queryByText("first highlight")).not.toBeInTheDocument(),
    );
    expect(annotationMocks.deleteContentAnnotation).toHaveBeenLastCalledWith(
      41,
      PDF_DOCUMENT_REVISION,
      "pdf:book-one:0",
    );
  });

  it("does not render a stale PDF document after navigating to another mobile PDF", async () => {
    pdfApiMocks.getPdfBundle.mockImplementation(async (sourceId: string) => ({
      id: sourceId,
      source_type: "pdf",
      title: sourceId.includes("book-two") ? "Book Two" : "Book One",
      blocks: [
        {
          type: "image",
          page_index: 0,
          image_path: "pages/0",
          image_width: 531,
          image_height: 666,
        },
      ],
      metadata: {
        page_count: 1,
        document_revision: PDF_DOCUMENT_REVISION,
        document_asset_path: "document",
      },
    }));
    loaderMocks.loadPdfDocument.mockImplementation(async (sourceId: string) => {
      if (sourceId === "pdf:book-two:0") return new Promise(() => undefined);
      return {
        numPages: 1,
        marker: "book-one-doc",
        getPage: loaderMocks.documentGetPage,
      };
    });

    render(
      <MemoryRouter initialEntries={["/mobile-pdf/book-one"]}>
        <NavigateToBookTwoButton />
        <Routes>
          <Route path="/mobile-pdf/:itemId" element={<MobilePdfReaderView />} />
        </Routes>
      </MemoryRouter>,
    );

    const firstPage = await screen.findByRole("button", { name: "mock page" });
    expect(firstPage).toHaveAttribute(
      "data-pdf-document-marker",
      "book-one-doc",
    );

    fireEvent.click(screen.getByRole("button", { name: "Open book two" }));

    await waitForNativeBook("pdf:book-two:0", "Book Two");
    expect(screen.queryByRole("button", { name: "mock page" })).toBeNull();
    expect(screen.getByText("Loading PDF…")).toBeVisible();
  });

  it("does not save stale progress for a new source during route transitions", async () => {
    pdfApiMocks.getPdfBundle.mockImplementation(async (sourceId: string) => ({
      id: sourceId,
      source_type: "pdf",
      title: sourceId.includes("book-two") ? "Book Two" : "Book One",
      blocks: Array.from({ length: 20 }, (_, pageIndex) => ({
        type: "image",
        page_index: pageIndex,
        image_path: `pages/${pageIndex}`,
        image_width: 531,
        image_height: 666,
      })),
      metadata: {
        page_count: 20,
        document_revision: PDF_DOCUMENT_REVISION,
        document_asset_path: "document",
      },
    }));
    pdfApiMocks.getPdfProgress.mockImplementation(async (sourceId: string) => ({
      anchor: { kind: "page", index: sourceId.includes("book-two") ? 0 : 16 },
    }));
    loaderMocks.loadPdfDocument.mockImplementation(async (sourceId: string) => {
      if (sourceId === "pdf:book-two:0") return new Promise(() => undefined);
      return {
        numPages: 20,
        marker: "book-one-doc",
        getPage: loaderMocks.documentGetPage,
      };
    });

    render(
      <MemoryRouter initialEntries={["/mobile-pdf/book-one"]}>
        <NavigateToBookTwoButton />
        <Routes>
          <Route path="/mobile-pdf/:itemId" element={<MobilePdfReaderView />} />
        </Routes>
      </MemoryRouter>,
    );

    await waitForReaderPage(16);
    pdfApiMocks.putPdfProgress.mockClear();

    fireEvent.click(screen.getByRole("button", { name: "Open book two" }));
    await new Promise((resolve) => window.setTimeout(resolve, 650));

    expect(pdfApiMocks.putPdfProgress).not.toHaveBeenCalledWith(
      "pdf:book-two:0",
      16,
      PDF_DOCUMENT_REVISION,
    );
  });

  it("clears an open selection menu when navigating to another mobile PDF", async () => {
    pdfApiMocks.getPdfBundle.mockImplementation(async (sourceId: string) => ({
      id: sourceId,
      source_type: "pdf",
      title: sourceId.includes("book-two") ? "Book Two" : "Book One",
      blocks: [
        {
          type: "image",
          page_index: 0,
          image_path: "pages/0",
          image_width: 531,
          image_height: 666,
        },
      ],
      metadata: {
        page_count: 1,
        document_revision: PDF_DOCUMENT_REVISION,
        document_asset_path: "document",
      },
    }));
    loaderMocks.loadPdfDocument.mockResolvedValue({
      numPages: 1,
      getPage: loaderMocks.documentGetPage,
    });

    render(
      <MemoryRouter initialEntries={["/mobile-pdf/book-one"]}>
        <NavigateToBookTwoButton />
        <Routes>
          <Route path="/mobile-pdf/:itemId" element={<MobilePdfReaderView />} />
        </Routes>
      </MemoryRouter>,
    );

    fireEvent.click(await screen.findByRole("button", { name: "mock page" }));
    await waitFor(() =>
      expect(
        document.querySelector("[data-pdf-selection-menu]"),
      ).not.toBeNull(),
    );

    fireEvent.click(screen.getByRole("button", { name: "Open book two" }));

    await waitForNativeBook("pdf:book-two:0", "Book Two");
    await screen.findByRole("button", { name: "mock page" });
    expect(document.querySelector("[data-pdf-selection-menu]")).toBeNull();
  });

  it("ignores stale annotation refresh results after navigating to another mobile PDF", async () => {
    const staleRefresh = createDeferred<{ items: unknown[] }>();
    let bookOneAnnotationCalls = 0;
    pdfApiMocks.getPdfBundle.mockImplementation(async (sourceId: string) => ({
      id: sourceId,
      source_type: "pdf",
      title: sourceId.includes("book-two") ? "Book Two" : "Book One",
      blocks: [
        {
          type: "image",
          page_index: 0,
          image_path: "pages/0",
          image_width: 531,
          image_height: 666,
        },
      ],
      metadata: {
        page_count: 1,
        document_revision: PDF_DOCUMENT_REVISION,
        document_asset_path: "document",
      },
    }));
    annotationMocks.getContentAnnotations.mockImplementation(
      async (_sourceType: string, sourceId: string) => {
        if (sourceId.includes("book-one")) {
          bookOneAnnotationCalls += 1;
          if (bookOneAnnotationCalls > 1) return staleRefresh.promise;
        }
        return { items: [] };
      },
    );
    loaderMocks.loadPdfDocument.mockResolvedValue({
      numPages: 1,
      getPage: loaderMocks.documentGetPage,
    });
    bridgeMocks.parseNativeToPdfReaderMessage.mockReturnValue({
      type: "REFRESH_ANNOTATIONS",
    } as never);

    render(
      <MemoryRouter initialEntries={["/mobile-pdf/book-one"]}>
        <NavigateToBookTwoButton />
        <Routes>
          <Route path="/mobile-pdf/:itemId" element={<MobilePdfReaderView />} />
        </Routes>
      </MemoryRouter>,
    );

    await waitForNativeBook("pdf:book-one:0", "Book One");
    window.dispatchEvent(nativeMessage("refresh"));
    await waitFor(() => expect(bookOneAnnotationCalls).toBe(2));

    fireEvent.click(screen.getByRole("button", { name: "Open book two" }));
    await waitForNativeBook("pdf:book-two:0", "Book Two");

    staleRefresh.resolve({
      items: [
        {
          id: 77,
          annotation_type: "highlight",
          text: "stale",
          color: "yellow",
          page_index: 0,
          rects: [{ left: 0.1, top: 0.1, width: 0.2, height: 0.03 }],
        },
      ],
    });

    await new Promise((resolve) => window.setTimeout(resolve, 0));
    const page = await screen.findByRole("button", { name: "mock page" });
    expect(page).toHaveAttribute("data-saved-highlight-count", "0");
  });

  it("ignores ABA stale annotation refreshes after navigating away and back", async () => {
    const staleRefresh = createDeferred<{ items: unknown[] }>();
    let bookOneAnnotationCalls = 0;
    pdfApiMocks.getPdfBundle.mockImplementation(async (sourceId: string) => ({
      id: sourceId,
      source_type: "pdf",
      title: sourceId.includes("book-two") ? "Book Two" : "Book One",
      blocks: [
        {
          type: "image",
          page_index: 0,
          image_path: "pages/0",
          image_width: 531,
          image_height: 666,
        },
      ],
      metadata: {
        page_count: 1,
        document_revision: PDF_DOCUMENT_REVISION,
        document_asset_path: "document",
      },
    }));
    annotationMocks.getContentAnnotations.mockImplementation(
      async (_sourceType: string, sourceId: string) => {
        if (sourceId.includes("book-one")) {
          bookOneAnnotationCalls += 1;
          if (bookOneAnnotationCalls === 2) return staleRefresh.promise;
        }
        return { items: [] };
      },
    );
    loaderMocks.loadPdfDocument.mockResolvedValue({
      numPages: 1,
      getPage: loaderMocks.documentGetPage,
    });
    bridgeMocks.parseNativeToPdfReaderMessage.mockReturnValue({
      type: "REFRESH_ANNOTATIONS",
    } as never);

    render(
      <MemoryRouter initialEntries={["/mobile-pdf/book-one"]}>
        <NavigateToBookTwoButton />
        <Routes>
          <Route path="/mobile-pdf/:itemId" element={<MobilePdfReaderView />} />
        </Routes>
      </MemoryRouter>,
    );

    await waitForNativeBook("pdf:book-one:0", "Book One");
    window.dispatchEvent(nativeMessage("refresh"));
    await waitFor(() => expect(bookOneAnnotationCalls).toBe(2));

    fireEvent.click(screen.getByRole("button", { name: "Open book two" }));
    await waitForNativeBook("pdf:book-two:0", "Book Two");
    fireEvent.click(screen.getByRole("button", { name: "Open book one" }));
    await waitFor(() => expect(bookOneAnnotationCalls).toBe(3));

    staleRefresh.resolve({
      items: [
        {
          id: 88,
          annotation_type: "highlight",
          text: "stale aba",
          color: "yellow",
          page_index: 0,
          rects: [{ left: 0.1, top: 0.1, width: 0.2, height: 0.03 }],
        },
      ],
    });

    await new Promise((resolve) => window.setTimeout(resolve, 0));
    const page = await screen.findByRole("button", { name: "mock page" });
    expect(page).toHaveAttribute("data-saved-highlight-count", "0");
  });

  it("normalizes new highlight rects with bundle page dimensions before measured page sizes load", async () => {
    render(
      <MemoryRouter initialEntries={["/mobile-pdf/book-one"]}>
        <Routes>
          <Route path="/mobile-pdf/:itemId" element={<MobilePdfReaderView />} />
        </Routes>
      </MemoryRouter>,
    );

    fireEvent.click(
      await screen.findByRole("button", { name: "mock canvas rendered" }),
    );
    fireEvent.click(await screen.findByRole("button", { name: "mock page" }));
    await waitFor(() =>
      expect(pdfApiMocks.getPdfBundle).toHaveBeenCalledWith("pdf:book-one:0", {
        includeTextLayer: true,
        textLayerMinPage: 0,
        textLayerMaxPage: 0,
        documentRevision: PDF_DOCUMENT_REVISION,
        signal: expect.any(AbortSignal),
      }),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Highlight Yellow" }),
    );

    await waitFor(() =>
      expect(annotationMocks.createContentAnnotation).toHaveBeenCalled(),
    );
    expect(pdfApiMocks.getPdfBundle).toHaveBeenNthCalledWith(
      1,
      "pdf:book-one:0",
    );
    expect(annotationMocks.createContentAnnotation).toHaveBeenCalledWith(
      expect.objectContaining({
        page_index: 0,
        text: "opaque",
        page_width: 531,
        page_height: 666,
        rects: [
          expect.objectContaining({
            left: expect.closeTo(0.15, 5),
            top: expect.closeTo(0.15, 5),
            width: expect.closeTo(0.3, 5),
            height: expect.closeTo(0.075, 5),
          }),
        ],
      }),
      "8b6fd4ae-f312-4eba-a116-c06f4813f450",
    );
    expect(loaderMocks.documentGetPage).not.toHaveBeenCalled();
  });

  it("keeps PDF.js text usable when the optional text window is offline", async () => {
    render(
      <MemoryRouter initialEntries={["/mobile-pdf/book-one"]}>
        <Routes>
          <Route path="/mobile-pdf/:itemId" element={<MobilePdfReaderView />} />
        </Routes>
      </MemoryRouter>,
    );
    const page = await screen.findByRole("button", {
      name: "mock page rendered",
    });
    pdfApiMocks.getPdfBundle.mockRejectedValueOnce(new TypeError("offline"));
    fireEvent.click(page);
    await waitFor(() =>
      expect(bridgeMocks.postPdfReaderMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "PDF_ERROR",
          fatal: false,
          code: "network_error",
        }),
      ),
    );
    expectReaderPage(0);
    expect(
      screen.queryByRole("button", { name: "Reload selectable text" }),
    ).toBeNull();
  });

  it("keeps an invalid text window retryable without publishing it or automatically looping", async () => {
    const original = pdfApiMocks.getPdfBundle.getMockImplementation()!;
    let windows = 0;
    pdfApiMocks.getPdfBundle.mockImplementation(
      async (sourceId: string, options?: { includeTextLayer?: boolean }) => {
        if (!options?.includeTextLayer) return original(sourceId);
        windows++;
        return {
          id: sourceId,
          source_type: "pdf",
          metadata: {
            document_revision: PDF_DOCUMENT_REVISION,
            page_count: 1,
            text_layer: {
              pages: windows === 1 ? [{ page_index: 9, spans: [] }] : [],
            },
          },
        };
      },
    );
    render(
      <MemoryRouter initialEntries={["/mobile-pdf/book-one"]}>
        <Routes>
          <Route path="/mobile-pdf/:itemId" element={<MobilePdfReaderView />} />
        </Routes>
      </MemoryRouter>,
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "mock canvas rendered" }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "mock text-free page rendered" }),
    );
    const retry = await screen.findByRole("button", {
      name: "Reload selectable text",
    });
    expect(retry).toHaveTextContent(/^$/);
    expectReaderPage(0);
    expect(windows).toBe(1);
    fireEvent.pointerDown(retry);
    fireEvent.touchStart(retry);
    fireEvent.click(retry);
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "Reload selectable text" }),
      ).toBeNull(),
    );
    expect(windows).toBe(2);
    await new Promise((resolve) => window.setTimeout(resolve, 650));
    expect(pdfApiMocks.putPdfProgress).not.toHaveBeenCalled();
  });

  it("does not re-request a successfully checked text-free window", async () => {
    pdfApiMocks.getPdfBundle.mockImplementation(async (sourceId: string) => ({
      id: sourceId,
      source_type: "pdf",
      title: "Book One",
      blocks: Array.from({ length: 6 }, (_, pageIndex) => ({
        type: "image",
        page_index: pageIndex,
        image_path: `pages/${pageIndex}`,
        image_width: 531,
        image_height: 666,
      })),
      metadata: {
        page_count: 6,
        document_revision: PDF_DOCUMENT_REVISION,
        document_asset_path: "document",
      },
    }));
    pdfApiMocks.getPdfProgress.mockResolvedValue({
      anchor: { kind: "page", index: 2 },
    });
    loaderMocks.loadPdfDocument.mockResolvedValue({
      numPages: 6,
      getPage: loaderMocks.documentGetPage,
    });
    bridgeMocks.parseNativeToPdfReaderMessage.mockImplementation((data) => {
      if (data === "go-4") return { type: "GO_TO_PAGE", pageIndex: 4 } as never;
      if (data === "go-2") return { type: "GO_TO_PAGE", pageIndex: 2 } as never;
      return null;
    });

    render(
      <MemoryRouter initialEntries={["/mobile-pdf/book-one"]}>
        <Routes>
          <Route path="/mobile-pdf/:itemId" element={<MobilePdfReaderView />} />
        </Routes>
      </MemoryRouter>,
    );

    await waitForReaderPage(2);
    fireEvent.click(
      screen.getByRole("button", { name: "mock canvas rendered" }),
    );
    await waitFor(() =>
      expect(pdfApiMocks.getPdfBundle).toHaveBeenCalledWith(
        "pdf:book-one:0",
        expect.objectContaining({
          includeTextLayer: true,
          textLayerMinPage: 1,
          textLayerMaxPage: 3,
        }),
      ),
    );
    await new Promise((resolve) => window.setTimeout(resolve, 0));
    window.dispatchEvent(nativeMessage("go-4"));
    await waitFor(() =>
      expect(pdfApiMocks.getPdfBundle).toHaveBeenCalledWith(
        "pdf:book-one:0",
        expect.objectContaining({
          includeTextLayer: true,
          textLayerMinPage: 3,
          textLayerMaxPage: 5,
        }),
      ),
    );
    window.dispatchEvent(nativeMessage("go-2"));

    await waitFor(() => {
      const originalWindowCalls = pdfApiMocks.getPdfBundle.mock.calls.filter(
        ([, options]) =>
          options?.includeTextLayer === true &&
          options.textLayerMinPage === 1 &&
          options.textLayerMaxPage === 3,
      );
      expect(originalWindowCalls).toHaveLength(1);
    });
  });

  it("does not re-request an in-flight text layer window when returning to the same page", async () => {
    const rangedBundles = new Map<
      string,
      ReturnType<typeof createDeferred<unknown>>
    >();
    pdfApiMocks.getPdfBundle.mockImplementation(
      (
        sourceId: string,
        options?: { textLayerMinPage?: number; textLayerMaxPage?: number },
      ) => {
        if (options) {
          const key = `${options.textLayerMinPage}-${options.textLayerMaxPage}`;
          if (!rangedBundles.has(key)) rangedBundles.set(key, createDeferred());
          return rangedBundles.get(key)!.promise;
        }
        return Promise.resolve({
          id: sourceId,
          source_type: "pdf",
          title: "Book One",
          blocks: Array.from({ length: 30 }, (_, pageIndex) => ({
            type: "image",
            page_index: pageIndex,
            image_path: `pages/${pageIndex}`,
            image_width: 531,
            image_height: 666,
          })),
          metadata: {
            page_count: 30,
            document_revision: PDF_DOCUMENT_REVISION,
            document_asset_path: "document",
          },
        });
      },
    );
    pdfApiMocks.getPdfProgress.mockResolvedValue({
      anchor: { kind: "page", index: 18 },
    });
    loaderMocks.loadPdfDocument.mockResolvedValue({
      numPages: 30,
      getPage: loaderMocks.documentGetPage,
    });
    bridgeMocks.parseNativeToPdfReaderMessage.mockImplementation((data) => {
      if (data === "go-20")
        return { type: "GO_TO_PAGE", pageIndex: 20 } as never;
      if (data === "go-18")
        return { type: "GO_TO_PAGE", pageIndex: 18 } as never;
      return null;
    });

    // This tests native navigation/request deduplication, not scroll geometry.
    // JSDOM's zero rectangles otherwise make the fallback select page 0 after
    // initial restoration's animation frame. Dedicated fallback tests below
    // supply their own geometry and continue to exercise that production path.
    const originalIntersectionObserver = window.IntersectionObserver;
    Object.defineProperty(window, "IntersectionObserver", {
      configurable: true,
      value: class {
        observe() {}
        disconnect() {}
      },
    });
    try {
      render(
        <MemoryRouter initialEntries={["/mobile-pdf/book-one"]}>
          <Routes>
            <Route
              path="/mobile-pdf/:itemId"
              element={<MobilePdfReaderView />}
            />
          </Routes>
        </MemoryRouter>,
      );

      await waitForReaderPage(18);
      fireEvent.click(
        screen.getByRole("button", { name: "mock canvas rendered" }),
      );
      await waitFor(() =>
        expect(pdfApiMocks.getPdfBundle).toHaveBeenCalledWith(
          "pdf:book-one:0",
          {
            includeTextLayer: true,
            textLayerMinPage: 17,
            textLayerMaxPage: 19,
            documentRevision: PDF_DOCUMENT_REVISION,
            signal: expect.any(AbortSignal),
          },
        ),
      );

      await act(async () => {
        window.dispatchEvent(nativeMessage("go-20"));
      });
      await waitFor(() =>
        expect(pdfApiMocks.getPdfBundle).toHaveBeenCalledWith(
          "pdf:book-one:0",
          {
            includeTextLayer: true,
            textLayerMinPage: 19,
            textLayerMaxPage: 21,
            documentRevision: PDF_DOCUMENT_REVISION,
            signal: expect.any(AbortSignal),
          },
        ),
      );

      await waitForReaderPage(20);
      await act(async () => {
        window.dispatchEvent(nativeMessage("go-18"));
      });
      await waitForReaderPage(18);

      const duplicateWindowCalls = pdfApiMocks.getPdfBundle.mock.calls.filter(
        ([, options]) =>
          options?.includeTextLayer === true &&
          options.textLayerMinPage === 17 &&
          options.textLayerMaxPage === 19,
      );
      expect(duplicateWindowCalls).toHaveLength(1);
    } finally {
      Object.defineProperty(window, "IntersectionObserver", {
        configurable: true,
        value: originalIntersectionObserver,
      });
    }
  });

  it("does not let stale text-layer cleanup clear a newer in-flight request after ABA navigation", async () => {
    const originalIntersectionObserver = window.IntersectionObserver;
    class TestIntersectionObserver {
      observe() {}
      disconnect() {}
    }
    Object.defineProperty(window, "IntersectionObserver", {
      configurable: true,
      value: TestIntersectionObserver,
    });
    const firstBookOneWindow = createDeferred<unknown>();
    const pendingWindows = new Map<
      string,
      ReturnType<typeof createDeferred<unknown>>
    >();
    let bookOneWindowCalls = 0;
    pdfApiMocks.getPdfBundle.mockImplementation(
      (
        sourceId: string,
        options?: { textLayerMinPage?: number; textLayerMaxPage?: number },
      ) => {
        if (options) {
          const key = `${sourceId}:${options.textLayerMinPage}-${options.textLayerMaxPage}`;
          if (
            sourceId === "pdf:book-one:0" &&
            options.textLayerMinPage === 17 &&
            options.textLayerMaxPage === 19
          ) {
            bookOneWindowCalls += 1;
            if (bookOneWindowCalls === 1) return firstBookOneWindow.promise;
          }
          if (!pendingWindows.has(key))
            pendingWindows.set(key, createDeferred());
          return pendingWindows.get(key)!.promise;
        }
        return Promise.resolve({
          id: sourceId,
          source_type: "pdf",
          title: sourceId.includes("book-two") ? "Book Two" : "Book One",
          blocks: Array.from({ length: 30 }, (_, pageIndex) => ({
            type: "image",
            page_index: pageIndex,
            image_path: `pages/${pageIndex}`,
            image_width: 531,
            image_height: 666,
          })),
          metadata: {
            page_count: 30,
            document_revision: PDF_DOCUMENT_REVISION,
            document_asset_path: "document",
          },
        });
      },
    );
    pdfApiMocks.getPdfProgress.mockImplementation(async (sourceId: string) => ({
      anchor: { kind: "page", index: sourceId.includes("book-one") ? 18 : 0 },
    }));
    loaderMocks.loadPdfDocument.mockResolvedValue({
      numPages: 30,
      getPage: loaderMocks.documentGetPage,
    });
    bridgeMocks.parseNativeToPdfReaderMessage.mockImplementation((data) => {
      if (data === "go-20")
        return { type: "GO_TO_PAGE", pageIndex: 20 } as never;
      if (data === "go-18")
        return { type: "GO_TO_PAGE", pageIndex: 18 } as never;
      return null;
    });

    try {
      render(
        <MemoryRouter initialEntries={["/mobile-pdf/book-one"]}>
          <NavigateToBookTwoButton />
          <Routes>
            <Route
              path="/mobile-pdf/:itemId"
              element={<MobilePdfReaderView />}
            />
          </Routes>
        </MemoryRouter>,
      );

      await waitForReaderPage(18);
      fireEvent.click(
        screen.getByRole("button", { name: "mock canvas rendered" }),
      );
      await waitFor(() => expect(bookOneWindowCalls).toBe(1));
      fireEvent.click(screen.getByRole("button", { name: "Open book two" }));
      await waitForNativeBook("pdf:book-two:0", "Book Two");
      fireEvent.click(screen.getByRole("button", { name: "Open book one" }));
      await waitForReaderPage(18);
      fireEvent.click(
        await screen.findByRole("button", { name: "mock canvas rendered" }),
      );
      await waitFor(() => expect(bookOneWindowCalls).toBe(2));

      firstBookOneWindow.resolve({ metadata: { text_layer: { pages: [] } } });
      await new Promise((resolve) => window.setTimeout(resolve, 0));

      window.dispatchEvent(nativeMessage("go-20"));
      await waitForReaderPage(20);
      window.dispatchEvent(nativeMessage("go-18"));
      await waitForReaderPage(18);

      expect(bookOneWindowCalls).toBe(2);
    } finally {
      Object.defineProperty(window, "IntersectionObserver", {
        configurable: true,
        value: originalIntersectionObserver,
      });
    }
  });

  it("applies native credentials without restarting the document or annotation reads", async () => {
    bridgeMocks.parseNativeToPdfReaderMessage.mockReturnValue({
      type: "SET_AUTH",
      accessToken: "fresh-token",
    } as never);

    render(
      <MemoryRouter initialEntries={["/mobile-pdf/book-one"]}>
        <Routes>
          <Route path="/mobile-pdf/:itemId" element={<MobilePdfReaderView />} />
        </Routes>
      </MemoryRouter>,
    );

    await screen.findByRole("button", { name: "mock page" });
    window.dispatchEvent(nativeMessage("set-auth"));

    await waitFor(() =>
      expect(authMocks.applyNativePdfAuthToken).toHaveBeenCalledWith(
        "fresh-token",
      ),
    );
    expect(annotationMocks.getContentAnnotations).toHaveBeenCalledTimes(1);
    expect(
      pdfApiMocks.getPdfBundle.mock.calls.filter(([, options]) => !options),
    ).toHaveLength(1);
    expect(loaderMocks.loadPdfDocument).toHaveBeenCalledTimes(1);
  });

  it("reloads the revision-bound reader after an explicit native retry", async () => {
    bridgeMocks.parseNativeToPdfReaderMessage.mockReturnValue({
      type: "SET_AUTH",
      accessToken: "refreshed-token",
      retry: true,
    } as never);

    render(
      <MemoryRouter initialEntries={["/mobile-pdf/book-one"]}>
        <Routes>
          <Route path="/mobile-pdf/:itemId" element={<MobilePdfReaderView />} />
        </Routes>
      </MemoryRouter>,
    );

    await screen.findByRole("button", { name: "mock page" });
    expect(
      pdfApiMocks.getPdfBundle.mock.calls.filter(([, options]) => !options),
    ).toHaveLength(1);

    window.dispatchEvent(nativeMessage("retry-auth"));

    await waitFor(() =>
      expect(authMocks.applyNativePdfAuthToken).toHaveBeenCalledWith(
        "refreshed-token",
      ),
    );
    await waitFor(() =>
      expect(
        pdfApiMocks.getPdfBundle.mock.calls.filter(([, options]) => !options),
      ).toHaveLength(2),
    );
  });

  it("enters read-only mode when runtime capabilities do not support learning interactions", async () => {
    annotationMocks.getContentAnnotations.mockResolvedValue({
      items: [
        {
          id: 41,
          source_type: "pdf",
          source_id: "pdf:book-one:0",
          annotation_type: "highlight",
          page_index: 0,
          text: "read-only highlight",
          rects: [{ left: 0.1, top: 0.2, width: 0.2, height: 0.04 }],
          color: "yellow",
        },
      ],
    });
    runtimeMocks.detectPdfRuntimeCapabilities.mockReturnValue({
      userAgent: "old-webview",
      workerConfigured: true,
      hasPromiseWithResolvers: true,
      hasPromiseTry: true,
      hasUrlParse: true,
      hasReadableStreamAsyncIterator: true,
      hasArrayBufferTransferToFixedLength: true,
      hasTextSelectionApi: false,
      hasRangeClientRects: true,
      hasIntersectionObserver: true,
      hasResizeObserver: true,
      backendTextLayerFallbackAvailable: true,
      learningModeSupported: false,
      readOnlyReason: "runtime_missing_selection_api",
    });

    render(
      <MemoryRouter initialEntries={["/mobile-pdf/book-one"]}>
        <Routes>
          <Route path="/mobile-pdf/:itemId" element={<MobilePdfReaderView />} />
        </Routes>
      </MemoryRouter>,
    );

    fireEvent.click(await screen.findByRole("button", { name: "mock page" }));

    expect(screen.getByText("Read-only PDF mode")).toBeVisible();
    expect(document.querySelector("[data-pdf-selection-menu]")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Highlights" }));
    expect(screen.getByText("read-only highlight")).toBeVisible();
    expect(
      screen.queryByRole("button", { name: "Delete highlight 41" }),
    ).toBeNull();
    expect(bridgeMocks.postPdfReaderMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "PDF_READY",
        mode: "read-only",
        readOnlyReason: "runtime_missing_selection_api",
      }),
    );
    expect(bridgeMocks.postPdfReaderMessage).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "TEXT_SELECTED" }),
    );
  });

  it("does not crash read-only mode when the runtime has no window selection API", async () => {
    const originalGetSelection = window.getSelection;
    Object.defineProperty(window, "getSelection", {
      configurable: true,
      value: undefined,
    });
    runtimeMocks.detectPdfRuntimeCapabilities.mockReturnValue({
      userAgent: "old-webview",
      workerConfigured: true,
      hasPromiseWithResolvers: true,
      hasPromiseTry: true,
      hasUrlParse: true,
      hasReadableStreamAsyncIterator: true,
      hasArrayBufferTransferToFixedLength: true,
      hasTextSelectionApi: false,
      hasRangeClientRects: true,
      hasIntersectionObserver: true,
      hasResizeObserver: true,
      backendTextLayerFallbackAvailable: true,
      learningModeSupported: false,
      readOnlyReason: "runtime_missing_selection_api",
    });

    try {
      render(
        <MemoryRouter initialEntries={["/mobile-pdf/book-one"]}>
          <Routes>
            <Route
              path="/mobile-pdf/:itemId"
              element={<MobilePdfReaderView />}
            />
          </Routes>
        </MemoryRouter>,
      );

      expect(await screen.findByText("Read-only PDF mode")).toBeVisible();
    } finally {
      Object.defineProperty(window, "getSelection", {
        configurable: true,
        value: originalGetSelection,
      });
    }
  });

  it("mounts all pages after first paint when IntersectionObserver is unavailable", async () => {
    const originalIntersectionObserver = window.IntersectionObserver;
    Object.defineProperty(window, "IntersectionObserver", {
      configurable: true,
      value: undefined,
    });
    pdfApiMocks.getPdfBundle.mockResolvedValue({
      id: "pdf:book-one:0",
      source_type: "pdf",
      title: "Book One",
      blocks: Array.from({ length: 4 }, (_, pageIndex) => ({
        type: "image",
        page_index: pageIndex,
        image_path: `pages/${pageIndex}`,
        image_width: 500,
        image_height: 700,
      })),
      metadata: {
        page_count: 4,
        document_revision: PDF_DOCUMENT_REVISION,
        document_asset_path: "document",
      },
    });
    loaderMocks.loadPdfDocument.mockResolvedValue({
      numPages: 4,
      getPage: loaderMocks.documentGetPage,
    });

    try {
      render(
        <MemoryRouter initialEntries={["/mobile-pdf/book-one"]}>
          <Routes>
            <Route
              path="/mobile-pdf/:itemId"
              element={<MobilePdfReaderView />}
            />
          </Routes>
        </MemoryRouter>,
      );

      await screen.findByRole("button", { name: "mock page" });
      fireEvent.click(
        screen.getByRole("button", { name: "mock canvas rendered" }),
      );
      await waitFor(() =>
        expect(
          screen.getAllByRole("button", { name: "mock page" }),
        ).toHaveLength(4),
      );
    } finally {
      Object.defineProperty(window, "IntersectionObserver", {
        configurable: true,
        value: originalIntersectionObserver,
      });
    }
  });

  it("keeps one observer and the most-visible page when only a neighboring page changes", async () => {
    nativeHost.active = false;
    const original = window.IntersectionObserver;
    const observers: Array<{
      callback: IntersectionObserverCallback;
      targets: Element[];
    }> = [];
    class Observer {
      targets: Element[] = [];
      constructor(public callback: IntersectionObserverCallback) {
        observers.push(this);
      }
      observe(target: Element) {
        this.targets.push(target);
      }
      disconnect() {
        this.targets = [];
      }
    }
    Object.defineProperty(window, "IntersectionObserver", {
      configurable: true,
      value: Observer,
    });
    pdfApiMocks.getPdfBundle.mockResolvedValue({
      id: "pdf:book-one:0",
      source_type: "pdf",
      title: "Book One",
      blocks: [0, 1].map((index) => ({
        type: "image",
        page_index: index,
        image_path: `pages/${index}`,
        image_width: 500,
        image_height: 700,
      })),
      metadata: {
        page_count: 2,
        document_revision: PDF_DOCUMENT_REVISION,
        document_asset_path: "document",
      },
    });
    try {
      render(
        <MemoryRouter initialEntries={["/mobile-pdf/book-one"]}>
          <Routes>
            <Route
              path="/mobile-pdf/:itemId"
              element={<MobilePdfReaderView />}
            />
          </Routes>
        </MemoryRouter>,
      );
      await screen.findByText("Page 1 of 2");
      await screen.findByRole("button", { name: /^mock page$/ });
      fireEvent.pointerDown(screen.getByTestId("mobile-pdf-scroll-root"));
      const observer = observers.findLast((item) => item.targets.length === 2)!;
      const [first, second] = observer.targets;
      const emit = (entries: Array<[Element, number]>) =>
        act(() =>
          observer.callback(
            entries.map(
              ([target, ratio]) =>
                ({
                  target,
                  intersectionRatio: ratio,
                  isIntersecting: ratio > 0,
                }) as IntersectionObserverEntry,
            ),
            observer as unknown as IntersectionObserver,
          ),
        );
      const count = observers.length;
      emit([
        [first, 0.9],
        [second, 0.6],
      ]);
      emit([[first, 0]]);
      expect(screen.getByTestId("mobile-pdf-page-label")).toHaveTextContent(
        "Page 2 of 2",
      );
      emit([[first, 0.5]]);
      expect(screen.getByTestId("mobile-pdf-page-label")).toHaveTextContent(
        "Page 2 of 2",
      );
      expect(observers).toHaveLength(count);
    } finally {
      Object.defineProperty(window, "IntersectionObserver", {
        configurable: true,
        value: original,
      });
    }
  });

  it("tracks the current page from scroll position when IntersectionObserver is unavailable", async () => {
    const originalIntersectionObserver = window.IntersectionObserver;
    Object.defineProperty(window, "IntersectionObserver", {
      configurable: true,
      value: undefined,
    });
    pdfApiMocks.getPdfBundle.mockResolvedValue({
      id: "pdf:book-one:0",
      source_type: "pdf",
      title: "Book One",
      blocks: Array.from({ length: 4 }, (_, pageIndex) => ({
        type: "image",
        page_index: pageIndex,
        image_path: `pages/${pageIndex}`,
        image_width: 500,
        image_height: 700,
      })),
      metadata: {
        page_count: 4,
        document_revision: PDF_DOCUMENT_REVISION,
        document_asset_path: "document",
      },
    });
    loaderMocks.loadPdfDocument.mockResolvedValue({
      numPages: 4,
      getPage: loaderMocks.documentGetPage,
    });
    const getBoundingClientRect = vi.spyOn(
      HTMLElement.prototype,
      "getBoundingClientRect",
    );
    getBoundingClientRect.mockImplementation(function getMockRect(
      this: HTMLElement,
    ) {
      if (this.dataset.pdfScrollRoot === "true") {
        return {
          top: 0,
          left: 0,
          right: 500,
          bottom: 700,
          width: 500,
          height: 700,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        };
      }
      const pageIndexValue = this.dataset.pageIndex;
      if (pageIndexValue !== undefined) {
        const pageIndex = Number(pageIndexValue);
        const top = pageIndex === 2 ? 48 : 700 + pageIndex * 700;
        return {
          top,
          left: 0,
          right: 500,
          bottom: top + 700,
          width: 500,
          height: 700,
          x: 0,
          y: top,
          toJSON: () => ({}),
        };
      }
      return {
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        width: 0,
        height: 0,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      };
    });

    try {
      render(
        <MemoryRouter initialEntries={["/mobile-pdf/book-one"]}>
          <Routes>
            <Route
              path="/mobile-pdf/:itemId"
              element={<MobilePdfReaderView />}
            />
          </Routes>
        </MemoryRouter>,
      );

      await waitForReaderPage(0);
      await screen.findByRole("button", { name: /^mock page$/ });
      // Revision admission replaces the loading lifetime; target its live root.
      const scrollRoot = screen.getByTestId("mobile-pdf-scroll-root");
      fireEvent.pointerDown(scrollRoot);
      fireEvent.scroll(scrollRoot);

      await waitFor(() =>
        expect(bridgeMocks.postPdfReaderMessage).toHaveBeenCalledWith(
          expect.objectContaining({ type: "PAGE_CHANGED", pageIndex: 2 }),
        ),
      );
    } finally {
      getBoundingClientRect.mockRestore();
      Object.defineProperty(window, "IntersectionObserver", {
        configurable: true,
        value: originalIntersectionObserver,
      });
    }
  });

  it("preserves restored progress before fallback scroll tracking runs without IntersectionObserver", async () => {
    const originalIntersectionObserver = window.IntersectionObserver;
    Object.defineProperty(window, "IntersectionObserver", {
      configurable: true,
      value: undefined,
    });
    pdfApiMocks.getPdfBundle.mockResolvedValue({
      id: "pdf:book-one:0",
      source_type: "pdf",
      title: "Book One",
      blocks: Array.from({ length: 4 }, (_, pageIndex) => ({
        type: "image",
        page_index: pageIndex,
        image_path: `pages/${pageIndex}`,
        image_width: 500,
        image_height: 700,
      })),
      metadata: {
        page_count: 4,
        document_revision: PDF_DOCUMENT_REVISION,
        document_asset_path: "document",
      },
    });
    pdfApiMocks.getPdfProgress.mockResolvedValue({
      anchor: { kind: "page", index: 2 },
    });
    loaderMocks.loadPdfDocument.mockResolvedValue({
      numPages: 4,
      getPage: loaderMocks.documentGetPage,
    });

    try {
      render(
        <MemoryRouter initialEntries={["/mobile-pdf/book-one"]}>
          <Routes>
            <Route
              path="/mobile-pdf/:itemId"
              element={<MobilePdfReaderView />}
            />
          </Routes>
        </MemoryRouter>,
      );

      await waitForReaderPage(2);
      await new Promise((resolve) => window.setTimeout(resolve, 0));

      expect(bridgeMocks.postPdfReaderMessage).toHaveBeenCalledWith(
        expect.objectContaining({ type: "PAGE_CHANGED", pageIndex: 2 }),
      );
      expect(bridgeMocks.postPdfReaderMessage).not.toHaveBeenCalledWith(
        expect.objectContaining({ type: "PAGE_CHANGED", pageIndex: 0 }),
      );
    } finally {
      Object.defineProperty(window, "IntersectionObserver", {
        configurable: true,
        value: originalIntersectionObserver,
      });
    }
  });

  it("posts diagnostics only when the diagnostics switch is enabled", async () => {
    runtimeMocks.isMobilePdfDiagnosticsEnabled.mockReturnValue(true);

    render(
      <MemoryRouter initialEntries={["/mobile-pdf/book-one"]}>
        <Routes>
          <Route path="/mobile-pdf/:itemId" element={<MobilePdfReaderView />} />
        </Routes>
      </MemoryRouter>,
    );

    await screen.findByRole("button", { name: "mock page" });

    expect(bridgeMocks.postPdfReaderMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "PDF_DIAGNOSTICS",
        sourceId: "pdf:book-one:0",
        mode: "learning",
        capabilities: expect.objectContaining({ userAgent: "test-agent" }),
      }),
    );
    expect(bridgeMocks.postPdfReaderMessage).not.toHaveBeenCalledWith(
      expect.objectContaining({ text: "opaque" }),
    );
  });
});
