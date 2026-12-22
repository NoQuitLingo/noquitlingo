import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  pageProgressKey,
  type PageBookmark,
} from "@noquitlingo/shared/page-progress";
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
  getPdfProgressStoreForTest,
  getPdfReadModelTestCache,
} from "./pdfReadModelTestAdapter";
import {
  renderReader,
  createPdfDocumentMock,
  createPdfBundleMock,
  PDF_DOCUMENT_REVISION,
  chooseReaderMode,
} from "./pdfReaderTestHarness";

const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
};

const controlThumbnailObserver = () => {
  const observers: Array<{
    observe: ReturnType<typeof vi.fn>;
    trigger: (targets: Element[]) => void;
  }> = [];
  vi.stubGlobal(
    "IntersectionObserver",
    vi.fn(function (callback: IntersectionObserverCallback) {
      const observer = {
        observe: vi.fn(),
        unobserve: vi.fn(),
        disconnect: vi.fn(),
        trigger: (targets: Element[]) => {
          callback(
            targets.map((target) => ({
              target,
              isIntersecting: true,
              intersectionRatio: 1,
            })) as IntersectionObserverEntry[],
            observer as unknown as IntersectionObserver,
          );
        },
      };
      observers.push(observer);
      return observer;
    }),
  );
  return observers;
};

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

  it.each(["document", "resume"])(
    "admits no thumbnails until document and resume are ready (%s first)",
    async (first) => {
      const documentLoad = deferred<ReturnType<typeof createPdfDocumentMock>>();
      const progressRead = deferred<{
        source_type: string;
        source_id: string;
        anchor: { kind: string; index: number };
        updated_at: null;
      }>();
      pdfApiMocks.getPdfBundle.mockResolvedValueOnce(createPdfBundleMock(302));
      pdfApiMocks.getPdfProgress.mockReturnValueOnce(progressRead.promise);
      pdfDocumentLoaderMocks.loadPdfDocument.mockReturnValueOnce(
        documentLoad.promise,
      );
      renderReader();
      const thumbnailNav = await screen.findByRole("navigation", {
        name: "PDF page thumbnails",
      });
      await waitFor(() => {
        expect(pdfDocumentLoaderMocks.loadPdfDocument).toHaveBeenCalledTimes(1);
        expect(pdfApiMocks.getPdfProgress).toHaveBeenCalledTimes(1);
      });
      expect(thumbnailNav.querySelectorAll("img[src]")).toHaveLength(0);

      const readyDocument = () =>
        documentLoad.resolve(createPdfDocumentMock(302));
      const readyResume = () =>
        progressRead.resolve({
          source_type: "pdf",
          source_id: "pdf:sample-pdf:0",
          anchor: { kind: "page", index: 138 },
          updated_at: null,
        });
      await act(async () => {
        if (first === "document") readyDocument();
        else readyResume();
      });
      expect(thumbnailNav.querySelectorAll("img[src]")).toHaveLength(0);

      await act(async () => {
        if (first === "document") readyResume();
        else readyDocument();
      });
      expect(await screen.findByLabelText("PDF page 139 canvas")).toBeVisible();
      await waitFor(() =>
        expect(thumbnailNav.querySelectorAll("img[src]")).toHaveLength(2),
      );
      expect(
        within(thumbnailNav).getByAltText("Page 139 thumbnail"),
      ).toHaveAttribute(
        "src",
        "/asset/pdf%3Asample-pdf%3A0/page-thumbnails%2Fv1%2F138",
      );
      expect(
        within(thumbnailNav).queryByAltText("Page 1 thumbnail"),
      ).toBeNull();
    },
  );

  it("allows thumbnail navigation while document and resume are pending", async () => {
    const user = userEvent.setup();
    const documentLoad = deferred<ReturnType<typeof createPdfDocumentMock>>();
    const progressRead = deferred<Record<string, unknown>>();
    pdfApiMocks.getPdfBundle.mockResolvedValueOnce(createPdfBundleMock(12));
    pdfApiMocks.getPdfProgress.mockReturnValueOnce(progressRead.promise);
    pdfDocumentLoaderMocks.loadPdfDocument.mockReturnValueOnce(
      documentLoad.promise,
    );
    renderReader();
    const thumbnailNav = await screen.findByRole("navigation", {
      name: "PDF page thumbnails",
    });
    await user.click(screen.getByRole("button", { name: "Page thumbnail 10" }));
    expect(screen.getByText("Page 10 of 12")).toBeVisible();
    expect(thumbnailNav.querySelectorAll("img[src]")).toHaveLength(0);

    await act(async () => documentLoad.resolve(createPdfDocumentMock(12)));
    expect(await screen.findByLabelText("PDF page 10 canvas")).toBeVisible();
    expect(thumbnailNav.querySelectorAll("img[src]")).toHaveLength(2);

    await act(async () => {
      progressRead.resolve({
        source_type: "pdf",
        source_id: "pdf:sample-pdf:0",
        anchor: { kind: "page", index: 5 },
        updated_at: null,
      });
    });
    expect(screen.getByText("Page 10 of 12")).toBeVisible();
  });

  it("keeps only two thumbnail loads unresolved after a large observer batch", async () => {
    const observers = controlThumbnailObserver();
    pdfApiMocks.getPdfBundle.mockResolvedValueOnce(createPdfBundleMock(100));
    pdfDocumentLoaderMocks.loadPdfDocument.mockResolvedValueOnce(
      createPdfDocumentMock(100),
    );
    renderReader();
    await screen.findByLabelText("PDF page 1 canvas");
    const thumbnailNav = screen.getByRole("navigation", {
      name: "PDF page thumbnails",
    });
    const buttons = within(thumbnailNav).getAllByRole("button");
    const observer = observers.find((candidate) =>
      candidate.observe.mock.calls.some(([target]) => target === buttons[0]),
    );
    expect(observer).toBeDefined();
    act(() => observer?.trigger(buttons));
    const initialImages = Array.from(thumbnailNav.querySelectorAll("img[src]"));
    expect(initialImages).toHaveLength(2);

    fireEvent.load(initialImages[0]);
    expect(thumbnailNav.querySelectorAll("img[src]")).toHaveLength(3);
    fireEvent.error(initialImages[1]);
    expect(initialImages[1]).not.toBeInTheDocument();
    expect(thumbnailNav.querySelectorAll("img[src]")).toHaveLength(3);
    fireEvent.load(initialImages[0]);
    act(() => observer?.trigger(buttons));
    expect(thumbnailNav.querySelectorAll("img[src]")).toHaveLength(3);
    expect(initialImages[0]).toBeVisible();
    expect(buttons[1]).toBeEnabled();
    expect(buttons[1].querySelector("img")).toBeNull();
    const user = userEvent.setup();
    await user.click(buttons[99]);
    expect(await screen.findByLabelText("PDF page 100 canvas")).toBeVisible();
    expect(thumbnailNav.querySelectorAll("img[src]")).toHaveLength(3);
  });

  it.each(["page", "scroll", "wheel", "conflict"])(
    "reconciles an opening bookmark only while the reader is untouched (%s)",
    async (scenario) => {
      const observers = controlThumbnailObserver();
      const aligned: string[] = [];
      vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(
        function (this: HTMLElement) {
          const index = this.dataset.pdfScrollPageIndex;
          if (index !== undefined) aligned.push(index);
        },
      );
      if (scenario === "scroll")
        window.localStorage.setItem("lumoralingo.pdf.readerMode", "scroll");
      const saved: PageBookmark = {
        schema: 1,
        scope: getPdfReadModelTestCache().getScope()!,
        sourceType: "pdf",
        sourceId: "pdf:sample-pdf:0",
        revision: PDF_DOCUMENT_REVISION,
        pageCount: 6,
        pageIndex: 3,
        completed: false,
        pending: scenario === "conflict",
        writeId: "existing-page-four",
        baseVersion: "a".repeat(64),
      };
      const store = getPdfProgressStoreForTest();
      const key = pageProgressKey(saved);
      await store.compareAndSet(key, null, JSON.stringify(saved));
      const live = deferred<Record<string, unknown>>();
      pdfApiMocks.getPdfBundle.mockResolvedValue(createPdfBundleMock(6));
      pdfDocumentLoaderMocks.loadPdfDocument.mockResolvedValue(
        createPdfDocumentMock(6),
      );
      pdfApiMocks.getPdfProgress.mockReturnValueOnce(live.promise);
      renderReader();
      expect(await screen.findByText("Page 4 of 6")).toBeVisible();
      expect(await screen.findByLabelText("PDF page 4 canvas")).toBeVisible();
      if (scenario === "wheel")
        fireEvent.wheel(screen.getByLabelText("PDF page 4 canvas"));
      if (scenario === "scroll") {
        await waitFor(() => expect(aligned).toContain("3"));
        const first = document.querySelector(
          '[data-pdf-scroll-page-index="0"]',
        )!;
        const observer = observers.findLast((item) =>
          item.observe.mock.calls.some(([element]) => element === first),
        );
        // The viewport can still report its old position during alignment.
        await act(async () => observer!.trigger([first]));
        expect(screen.getByText("Page 4 of 6")).toBeVisible();
      }
      await act(async () => {
        live.resolve({ anchor: { kind: "page", index: 5 } });
      });
      if (scenario === "conflict") {
        expect(
          await screen.findByRole("region", { name: /continue/i }),
        ).toBeVisible();
      } else {
        await waitFor(async () =>
          expect(JSON.parse((await store.read(key))!).pageIndex).toBe(5),
        );
      }
      const expected = scenario === "wheel" || scenario === "conflict" ? 4 : 6;
      expect(await screen.findByText(`Page ${expected} of 6`)).toBeVisible();
      expect(
        await screen.findByLabelText(`PDF page ${expected} canvas`),
      ).toBeVisible();
      if (scenario === "scroll")
        await waitFor(() => expect(aligned.at(-1)).toBe("5"));
      expect(pdfApiMocks.putPdfProgress).not.toHaveBeenCalled();
      expect(pdfApiMocks.getPdfProgress).toHaveBeenCalledOnce();
    },
  );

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
    fireEvent.wheel(thirdPageSlot as Element);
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

    fireEvent.pointerDown(viewport);
    fireEvent.scroll(viewport);

    await waitFor(() =>
      expect(screen.getByText("Page 11 of 20")).toBeVisible(),
    );
    expect(await screen.findByLabelText("PDF page 11 canvas")).toBeVisible();
    await waitFor(() =>
      expect(pdfApiMocks.putPdfProgress).toHaveBeenCalledWith(
        "pdf:sample-pdf:0",
        10,
        PDF_DOCUMENT_REVISION,
      ),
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

    fireEvent.wheel(viewport);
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
    fireEvent.wheel(tenthPageSlot as Element);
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

    const firstThumbnailImage =
      within(thumbnailNav).getByAltText("Page 1 thumbnail");
    fireEvent.load(firstThumbnailImage);
    fireEvent.wheel(document.querySelector("[data-pdf-reader-viewport]")!);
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
    expect(within(thumbnailNav).getByAltText("Page 1 thumbnail")).toBe(
      firstThumbnailImage,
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
    // Thumbnail admission follows document/resume effects; a mounted canvas
    // does not mean the thumbnail queue has committed its image yet.
    await waitFor(() =>
      expect(screen.getByAltText("Page 2 thumbnail")).toHaveAttribute(
        "src",
        "/asset/pdf%3Asample-pdf%3A0/page-thumbnails%2Fv1%2F1",
      ),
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

    // The fallback image has the same asynchronous admission as thumbnails.
    await waitFor(() =>
      expect(screen.getByAltText("Page 1 thumbnail")).toHaveAttribute(
        "src",
        "/asset/pdf%3Asample-pdf%3A0/pages%2F0",
      ),
    );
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
    // Canvas readiness precedes admission of the bounded thumbnail queue.
    await waitFor(() =>
      expect(thumbnailNav.querySelectorAll("img[src]")).toHaveLength(2),
    );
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
    const thumbnailNav = screen.getByRole("navigation", {
      name: "PDF page thumbnails",
    });
    const completed = new Set<HTMLImageElement>();
    const completeAdmittedLoads = () => {
      for (let batch = 0; batch < 100; batch += 1) {
        const loading = Array.from(
          thumbnailNav.querySelectorAll<HTMLImageElement>("img[src]"),
        ).filter((image) => !completed.has(image));
        if (loading.length === 0) return;
        expect(loading.length).toBeLessThanOrEqual(2);
        loading.forEach((image) => {
          completed.add(image);
          fireEvent.load(image);
        });
      }
    };
    // jsdom does not load images: drain the initial window before dragging.
    completeAdmittedLoads();
    const thumbnail = screen.getByRole("button", {
      name: "Page thumbnail 50",
    });
    expect(thumbnail.querySelector('img[alt="Page 50 thumbnail"]')).toBeNull();
    // Old admission callbacks are deliberately fenced. Drive the live
    // observer, not the first observer that once saw this retained DOM node.
    const thumbnailObserver = observerInstances.find(
      (instance) =>
        instance.disconnect.mock.calls.length === 0 &&
        instance.observe.mock.calls.some(([target]) => target === thumbnail),
    );
    expect(thumbnailObserver).toBeDefined();

    act(() => {
      thumbnailObserver?.trigger([
        {
          target: thumbnail,
          isIntersecting: true,
          intersectionRatio: 1,
        },
      ]);
    });
    // Slot release/React publication can settle after the load event. Drain
    // each admitted batch during the bounded observation, not just one turn.
    await waitFor(() => {
      completeAdmittedLoads();
      expect(
        thumbnail.querySelector('img[alt="Page 50 thumbnail"]'),
      ).toHaveAttribute(
        "src",
        "/asset/pdf%3Asample-pdf%3A0/page-thumbnails%2Fv1%2F49",
      );
    });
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
