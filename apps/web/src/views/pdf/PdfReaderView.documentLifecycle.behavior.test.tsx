import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import {
  getPdfReadModelTestCache,
  restartPdfReadModelTestRuntime,
} from "./pdfReadModelTestAdapter";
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
  getPdfOverlay,
} from "./pdfReaderTestHarness";

describe("PdfReaderView document lifecycle and progress", () => {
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

  it.each(["page", "scroll"] as const)(
    "keeps the loading status until the current canvas paints in %s mode",
    async (mode) => {
      window.localStorage.setItem("noquitlingo.pdf.readerMode", mode);
      let complete!: () => void;
      const pending = new Promise<void>((resolve) => {
        complete = resolve;
      });
      const pdfDocument = createPdfDocumentMock(2);
      const loadPage = pdfDocument.getPage.getMockImplementation()!;
      pdfDocument.getPage.mockImplementation(async (number) => {
        const page = await loadPage(number);
        if (number === 1) page.render.mockReturnValue({ promise: pending });
        return page;
      });
      pdfDocumentLoaderMocks.loadPdfDocument.mockResolvedValueOnce(pdfDocument);
      renderReader();

      const canvas = await screen.findByLabelText("PDF page 1 canvas");
      expect(screen.getByText("Loading PDF document…")).toBeVisible();
      await act(async () => complete());
      expect(screen.queryByText("Loading PDF document…")).toBeNull();
      expect(screen.getByLabelText("PDF page 1 canvas")).toBe(canvas);
    },
  );

  it("releases a failed canvas to the revision-bound raster instead of spinning indefinitely", async () => {
    let fail!: (error: Error) => void;
    const pending = new Promise<void>((_resolve, reject) => {
      fail = reject;
    });
    const pdfDocument = createPdfDocumentMock(2);
    const loadPage = pdfDocument.getPage.getMockImplementation()!;
    pdfDocument.getPage.mockImplementation(async (number) => {
      const page = await loadPage(number);
      page.render.mockReturnValue({ promise: pending });
      return page;
    });
    pdfDocumentLoaderMocks.loadPdfDocument.mockResolvedValueOnce(pdfDocument);
    renderReader();

    await screen.findByLabelText("PDF page 1 canvas");
    expect(screen.getByText("Loading PDF document…")).toBeVisible();
    await act(async () => fail(new Error("Canvas failed")));
    expect(await screen.findByAltText("Page 1")).toHaveAttribute(
      "src",
      "/asset/pdf%3Asample-pdf%3A0/pages%2F0",
    );
    expect(screen.queryByText("Loading PDF document…")).toBeNull();
    expect(screen.queryByLabelText("PDF page 1 canvas")).toBeNull();

    fireEvent.error(screen.getByAltText("Page 1"));
    const retry = screen.getByRole("button", { name: "Reload page 1" });
    expect(retry).toHaveTextContent(/^$/);
    fireEvent.click(retry);
    expect(screen.getByAltText("Page 1")).toBeVisible();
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

  it("retains the revision-bound raster while PDF.js is pending and replaces it with the matching canvas", async () => {
    let finishDocument!: (
      document: ReturnType<typeof createPdfDocumentMock>,
    ) => void;
    pdfDocumentLoaderMocks.loadPdfDocument.mockReturnValueOnce(
      new Promise((resolve) => {
        finishDocument = resolve;
      }),
    );

    renderReader();

    expect(
      await screen.findByRole("heading", { name: "Sample PDF" }),
    ).toBeVisible();
    await waitFor(() =>
      expect(pdfDocumentLoaderMocks.loadPdfDocument).toHaveBeenCalled(),
    );

    expect(await screen.findByAltText("Page 1")).toHaveAttribute(
      "src",
      "/asset/pdf%3Asample-pdf%3A0/pages%2F0",
    );
    expect(screen.queryByLabelText("PDF page 1 canvas")).toBeNull();
    await act(async () => {
      finishDocument(createPdfDocumentMock(2));
    });
    expect(await screen.findByLabelText("PDF page 1 canvas")).toBeVisible();
    expect(
      document.querySelector('[data-pdf-page-frame] img[src*="pages%2F0"]'),
    ).toBeNull();
  });

  it.each([0, 3_600_001])(
    "keeps a %i ms old cached PDF silent when resume is ready",
    async (age) => {
      const first = renderReader();
      await screen.findByLabelText("PDF page 1 canvas");
      await waitFor(async () =>
        expect((await getPdfReadModelTestCache().usage()).entries).toBe(1),
      );
      first.unmount();
      vi.spyOn(Date, "now").mockReturnValue(Date.now() + age);
      restartPdfReadModelTestRuntime();
      let release!: (value: unknown) => void;
      pdfApiMocks.getPdfBundle.mockClear().mockReturnValue(
        new Promise((resolve) => {
          release = resolve;
        }),
      );
      pdfApiMocks.getPdfProgress.mockClear();
      try {
        renderReader();
        await screen.findByLabelText("PDF page 1 canvas");
        await waitFor(() =>
          expect(pdfApiMocks.getPdfProgress).toHaveBeenCalledOnce(),
        );
        await waitFor(() =>
          expect(screen.queryByText(/Page progress is not saved/)).toBeNull(),
        );
        expect(pdfApiMocks.getPdfBundle).toHaveBeenCalledTimes(
          age === 0 ? 0 : 1,
        );
        expect(screen.queryByRole("status")).toBeNull();
        expect(screen.queryByRole("alert")).toBeNull();
        expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
        await userEvent.click(
          screen.getByRole("button", { name: "Next page" }),
        );
        await waitFor(() =>
          expect(pdfApiMocks.putPdfProgress).toHaveBeenCalledWith(
            "pdf:sample-pdf:0",
            1,
            PDF_DOCUMENT_REVISION,
          ),
        );
      } finally {
        release(createPdfBundleMock());
      }
    },
  );

  it("retains readable pages silently when only the manifest refresh fails", async () => {
    const first = renderReader();
    await screen.findByLabelText("PDF page 1 canvas");
    await waitFor(async () =>
      expect((await getPdfReadModelTestCache().usage()).entries).toBe(1),
    );
    first.unmount();
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 3_600_001);
    restartPdfReadModelTestRuntime();
    pdfApiMocks.getPdfBundle.mockRejectedValueOnce(
      new Error("private refresh detail"),
    );
    renderReader();
    await screen.findByLabelText("PDF page 1 canvas");
    await waitFor(() =>
      expect(screen.queryByText(/Page progress is not saved/)).toBeNull(),
    );
    expect(
      screen.queryByText(
        "We couldn't refresh this PDF. You can keep reading. Try again.",
      ),
    ).toBeNull();
    expect(screen.queryByText("private refresh detail")).toBeNull();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Next page" }));
    await waitFor(() =>
      expect(pdfApiMocks.putPdfProgress).toHaveBeenCalledWith(
        "pdf:sample-pdf:0",
        1,
        PDF_DOCUMENT_REVISION,
      ),
    );
    expect(screen.getByLabelText("PDF page 2 canvas")).toBeVisible();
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
        PDF_DOCUMENT_REVISION,
      ),
    );
    expect(screen.getByLabelText("PDF page 2 canvas")).toBeVisible();
    expect(screen.getByText("Page 2 of 2")).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Previous page" }));

    await waitFor(() =>
      expect(pdfApiMocks.putPdfProgress).toHaveBeenCalledWith(
        "pdf:sample-pdf:0",
        0,
        PDF_DOCUMENT_REVISION,
      ),
    );
    expect(screen.getByLabelText("PDF page 1 canvas")).toBeVisible();
  });

  it("displays and browses a PDF while resume is held without saving a default cursor or jumping back on its late response", async () => {
    const user = userEvent.setup();
    let release!: (value: unknown) => void;
    pdfApiMocks.getPdfProgress.mockReturnValueOnce(
      new Promise((resolve) => {
        release = resolve;
      }),
    );
    renderReader();
    expect(await screen.findByLabelText("PDF page 1 canvas")).toBeVisible();
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Next page" }));
    expect(screen.getByLabelText("PDF page 2 canvas")).toBeVisible();
    expect(pdfApiMocks.putPdfProgress).not.toHaveBeenCalled();
    release({ anchor: { kind: "page", index: 0 } });
    await waitFor(() =>
      expect(
        screen.queryByText(
          "You can browse this PDF. Page progress is not saved until your reading position is confirmed.",
        ),
      ).toBeNull(),
    );
    expect(screen.getByLabelText("PDF page 2 canvas")).toBeVisible();
    expect(pdfApiMocks.putPdfProgress).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Previous page" }));
    await waitFor(() =>
      expect(pdfApiMocks.putPdfProgress).toHaveBeenCalledWith(
        "pdf:sample-pdf:0",
        0,
        PDF_DOCUMENT_REVISION,
      ),
    );
  });

  it("withdraws the offline directory when the document bytes reject its revision", async () => {
    pdfDocumentLoaderMocks.loadPdfDocument.mockRejectedValueOnce({
      status: 409,
    });
    renderReader();
    const retry = await screen.findByRole("button", {
      name: "Reload PDF reader",
    });
    expect(retry).toHaveTextContent(/^$/);
    expect(screen.queryByText(/Loading PDF/)).toBeNull();
    await waitFor(async () =>
      expect(
        (await getPdfReadModelTestCache().usage(undefined, ["visual-content"]))
          .entries,
      ).toBe(0),
    );
    expect(screen.queryByText("Sample PDF")).toBeNull();
    expect(pdfApiMocks.putPdfProgress).not.toHaveBeenCalled();
  });

  it("withdraws a rendered preview when its live resume read reports forbidden access", async () => {
    let reject!: (reason: unknown) => void;
    pdfApiMocks.getPdfProgress.mockReturnValueOnce(
      new Promise((_, fail) => {
        reject = fail;
      }),
    );
    renderReader();
    expect(await screen.findByLabelText("PDF page 1 canvas")).toBeVisible();
    reject(
      Object.assign(new Error("private backend details"), { status: 403 }),
    );
    await waitFor(() =>
      expect(screen.queryByLabelText("PDF page 1 canvas")).toBeNull(),
    );
    expect(screen.queryByText("Sample PDF")).toBeNull();
    expect(screen.queryByText("private backend details")).toBeNull();
    expect(pdfApiMocks.putPdfProgress).not.toHaveBeenCalled();
  });

  it("restores saved PDF page progress when opening reading mode directly", async () => {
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
  });
});
