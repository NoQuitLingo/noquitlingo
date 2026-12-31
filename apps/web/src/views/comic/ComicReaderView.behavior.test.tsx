import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { message as describeMessage } from "@noquitlingo/i18n";
import { ApiError, authService } from "@noquitlingo/api";
import {
  ClientReadCache,
  createMemoryCacheStorage,
} from "@noquitlingo/shared/client-cache";
import { setComicOcrProvider } from "../../utils/deviceComicOcr";
import { comicActivity } from "@noquitlingo/shared/current-activity";
import { bindClientPolicyAdmission } from "@noquitlingo/shared/client-policy";

import ComicReaderView, {
  ComicReaderShell,
  type ComicOcrOverlayResult,
} from "./ComicReaderView";

const reader = vi.hoisted(() => ({
  getCache: vi.fn(),
  getModel: vi.fn(),
  scan: vi.fn(),
  explain: vi.fn(() => ({})),
  status: vi.fn(async () => ({ status: "missing" })),
}));
vi.mock("../../lib/webClientCache", () => ({
  getWebClientCache: reader.getCache,
}));
vi.mock("./useWebComicReadModel", () => ({
  useWebComicReadModel: reader.getModel,
}));
vi.mock("../../api/comic", () => ({
  getComicOcrStatus: reader.status,
  scanComicOcrPage: reader.scan,
}));
vi.mock("../../hooks/useHighlightState", () => ({
  useHighlightState: () => ({ studyWordSet: new Set() }),
}));
vi.mock("../../hooks/useWordExplainer", () => ({
  useWordExplainer: reader.explain,
}));
vi.mock("../../components/reading/WordInspector", () => ({
  default: () => null,
}));
vi.mock("../../utils/analyticsTracker", () => ({ trackEvent: vi.fn() }));

const fakeOcr: ComicOcrOverlayResult = {
  sourceId: "comic:comic-id:0",
  pageIndex: 0,
  imageWidth: 1200,
  imageHeight: 1800,
  coordinateSpace: "original_image_pixels",
  coordinateUnit: "pixel",
  geometryBackprojected: true,
  regions: [
    {
      id: "r0",
      text: "Hello from OCR.",
      bbox: { x: 120, y: 160, width: 360, height: 90 },
      confidence: 0.95,
      geometryQuality: "provider",
      geometrySource: "line_detector",
    },
  ],
};

const baseProps = {
  title: "Demo Comic",
  pages: [
    {
      index: 0,
      assetPath: "pages/0",
      width: 1200,
      height: 1800,
      alt: "Page 1",
    },
    {
      index: 1,
      assetPath: "pages/1",
      width: 1200,
      height: 1800,
      alt: "Page 2",
    },
  ],
  sourceId: "comic:comic-id:0",
  currentPage: 0,
  readerMode: "paged" as const,
  fitMode: "page" as const,
  loading: false,
  error: null,
  imageError: false,
  getPageImageUrl: () => "https://example.test/page.jpg",
  onBack: vi.fn(),
  onBackToLibrary: vi.fn(),
  onChangeReaderMode: vi.fn(),
  onChangeFitMode: vi.fn(),
  onGoToPage: vi.fn(),
  onSeekRatio: vi.fn(),
  onRetryImage: vi.fn(),
  onImageError: vi.fn(),
};

describe("ComicReaderView OCR behavior", () => {
  it("offers a retry only for actionable reader notices", async () => {
    const onRetryLoad = vi.fn();
    const view = render(
      <ComicReaderShell
        {...baseProps}
        onRetryLoad={onRetryLoad}
        readerNotice={null}
      />,
    );
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    view.rerender(
      <ComicReaderShell
        {...baseProps}
        onRetryLoad={onRetryLoad}
        readerNotice={{
          message: describeMessage("content:pageProgress.localSaveFailed"),
          retryable: true,
        }}
      />,
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Reading position not saved.",
    );
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(onRetryLoad).toHaveBeenCalledOnce();
    view.rerender(
      <ComicReaderShell {...baseProps} onRetryLoad={onRetryLoad} />,
    );
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("uses the icon-only header action for normal back navigation", async () => {
    const user = userEvent.setup();
    const onBack = vi.fn();
    const onBackToLibrary = vi.fn();

    render(
      <ComicReaderShell
        {...baseProps}
        onBack={onBack}
        onBackToLibrary={onBackToLibrary}
      />,
    );

    const backButton = screen.getByRole("button", { name: "Back" });
    const header = backButton.closest("header");

    expect(header).not.toBeNull();
    expect(
      within(header as HTMLElement).getByRole("heading", {
        name: "Demo Comic",
      }),
    ).toBeVisible();
    expect(screen.queryByText(/^Back$/)).not.toBeInTheDocument();

    await user.click(backButton);

    expect(onBack).toHaveBeenCalledTimes(1);
    expect(onBackToLibrary).not.toHaveBeenCalled();
  });

  it("keeps one header action for terminal error recovery", async () => {
    const user = userEvent.setup();
    const onBack = vi.fn();
    const onBackToLibrary = vi.fn();

    render(
      <ComicReaderShell
        {...baseProps}
        error={describeMessage("content:comic.openFailed")}
        onBack={onBack}
        onBackToLibrary={onBackToLibrary}
      />,
    );

    const backButton = screen.getByRole("button", {
      name: "Back to Visual Reading",
    });
    const header = backButton.closest("header");

    expect(header).not.toBeNull();
    expect(within(header as HTMLElement).getByText("Demo Comic")).toBeVisible();
    expect(
      screen.queryByText("Back to Visual Reading"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /^Back$/ }),
    ).not.toBeInTheDocument();
    expect(screen.getByText("Comic unavailable")).toBeVisible();
    expect(
      screen.getByText("We couldn't open this comic. Try again."),
    ).toBeVisible();

    await user.click(backButton);

    expect(onBackToLibrary).toHaveBeenCalledTimes(1);
    expect(onBack).not.toHaveBeenCalled();
  });

  it("keeps mode and fit controls in the reader settings disclosure", async () => {
    const user = userEvent.setup();
    const onChangeReaderMode = vi.fn();
    const onChangeFitMode = vi.fn();
    const props = { ...baseProps, onChangeReaderMode, onChangeFitMode };
    const view = render(<ComicReaderShell {...props} />);

    const trigger = screen.getByRole("button", { name: "Reader tools" });
    expect(
      screen.queryByRole("button", { name: "Paged" }),
    ).not.toBeInTheDocument();
    await user.click(trigger);
    const settings = within(
      screen.getByRole("group", { name: "Reader tools" }),
    );
    expect(
      settings.getByRole("button", { name: "Paged", pressed: true }),
    ).toBeVisible();
    expect(
      settings.getByRole("button", { name: "Fit page", pressed: true }),
    ).toBeVisible();

    await user.click(settings.getByRole("button", { name: "Fit width" }));
    expect(onChangeFitMode).toHaveBeenCalledWith("width");
    await user.click(settings.getByRole("button", { name: "Scroll" }));
    expect(onChangeReaderMode).toHaveBeenCalledWith("scroll");
    view.rerender(
      <ComicReaderShell {...props} readerMode="scroll" fitMode="width" />,
    );
    expect(
      settings.getByRole("button", { name: "Scroll", pressed: true }),
    ).toBeVisible();
    expect(
      settings.queryByRole("button", { name: /^Fit/ }),
    ).not.toBeInTheDocument();

    await user.keyboard("{Escape}");
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(trigger).toHaveFocus();
    await user.click(trigger);
    await user.click(screen.getByRole("heading", { name: "Demo Comic" }));
    expect(trigger).toHaveAttribute("aria-expanded", "false");
  });

  it("uses only private results and local lookups with no server fallback on a failed rescan", async ({
    onTestFinished,
  }) => {
    const scope = "private-reader";
    const cache = new ClientReadCache(createMemoryCacheStorage());
    cache.setScope(scope);
    authService.setSessionScope(scope);
    const unbind = bindClientPolicyAdmission(cache);
    const sourceId = fakeOcr.sourceId;
    const revision = `sha256:${"a".repeat(64)}`;
    const target = { kind: "page", id: "0", index: 0 };
    const read = vi.fn().mockResolvedValue({
      source_id: sourceId,
      target,
      status: "ready",
      result: {
        source_id: sourceId,
        target,
        status: "ready",
        source_type: "comic",
        document_revision: revision,
        engine_signature: "paddleocr-vl-1.8:test",
        normalization_signature: "content-ocr-normalizer:v1",
        schema_version: "content-ocr-v1",
        generated_at: "2026-09-08T00:00:00Z",
        coordinate_space: "original_image_pixels",
        coordinate_unit: "pixel",
        coordinate_origin: "top_left",
        image_width: 1200,
        image_height: 1800,
        geometry_backprojected: true,
        regions: [
          {
            ...fakeOcr.regions[0],
            reading_order: 0,
            geometry_quality: "provider",
            geometry_source: "layout_block",
          },
        ],
      },
    });
    const scan = vi.fn();
    const status = vi.fn().mockResolvedValue({ installed: false });
    vi.stubGlobal("noQuitLingoDesktop", { comicOcr: { read, scan, status } });
    setComicOcrProvider(scope, "device");
    vi.spyOn(authService, "getVerifiedLocalSubject").mockResolvedValue("owner");
    vi.spyOn(authService, "authFetch").mockResolvedValue(
      Response.json({
        schema_version: 1,
        backend_version: null,
        features: { ocr: { state: "unavailable", comic_item_jobs: false } },
      }),
    );
    const activity = vi.spyOn(comicActivity, "lookupOpened");
    const openLookup = vi.fn();
    reader.explain.mockReturnValue({ openLookup });
    reader.scan.mockClear();
    reader.status.mockClear();
    reader.getCache.mockReturnValue(cache);
    reader.getModel.mockReturnValue({
      data: {
        identity: sourceId,
        manifest: {
          id: sourceId,
          title: baseProps.title,
          metadata: {
            document_revision: revision,
            page_refs: [
              { index: 0, width: 1200, height: 1800, asset_path: "pages/0" },
            ],
          },
        },
      },
      actions: { canWrite: () => false },
    });
    onTestFinished(() => {
      unbind();
      cache.dispose();
      authService.setSessionScope(null);
      reader.explain.mockReturnValue({});
      localStorage.clear();
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    });
    render(
      <MemoryRouter initialEntries={["/comic/comic-id"]}>
        <Routes>
          <Route path="/comic/:itemId" element={<ComicReaderView />} />
        </Routes>
      </MemoryRouter>,
    );
    const region = await screen.findByRole("button", {
      name: /ocr region hello from ocr/i,
    });
    expect(read).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ scope, sourceId, pageIndex: 0 }),
    );
    expect(status).not.toHaveBeenCalled();
    expect(reader.explain).toHaveBeenCalledWith(
      expect.objectContaining({
        lookupPolicy: "local-only",
        logLookups: false,
      }),
    );
    fireEvent.click(region);
    expect(openLookup).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Hello" }));
    expect(openLookup).toHaveBeenCalledWith(
      expect.objectContaining({ text: "Hello", sentence: "Hello from OCR." }),
    );
    expect(activity).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Reader tools" }));
    fireEvent.click(screen.getByRole("button", { name: "Scan again" }));
    expect(
      await screen.findByText(
        "Download the comic OCR model in Settings first.",
      ),
    ).toBeVisible();
    expect(region).toBeInTheDocument();
    expect(reader.status).not.toHaveBeenCalled();
    expect(reader.scan).not.toHaveBeenCalled();
    expect(scan).not.toHaveBeenCalled();
  });

  it("withdraws scan and its shortcut after a feature denial without revoking the comic", async ({
    onTestFinished,
  }) => {
    const cache = new ClientReadCache(createMemoryCacheStorage());
    cache.setScope("comic-reader");
    authService.setSessionScope("comic-reader");
    const unbind = bindClientPolicyAdmission(cache);
    onTestFinished(() => {
      unbind();
      cache.dispose();
      authService.setSessionScope(null);
      vi.restoreAllMocks();
    });
    const denyAccess = vi.fn();
    reader.getCache.mockReturnValue(cache);
    reader.getModel.mockReturnValue({
      data: {
        identity: fakeOcr.sourceId,
        manifest: {
          title: baseProps.title,
          metadata: {
            document_revision: `sha256:${"a".repeat(64)}`,
            page_refs: [{ index: 0, asset_path: "pages/0" }],
          },
        },
      },
      actions: { canWrite: () => false, denyAccess },
    });
    reader.scan.mockRejectedValue(
      new ApiError(403, "Unavailable", undefined, {
        code: "feature.unavailable",
        params: {},
        retryable: false,
      }),
    );
    const discovery = vi
      .spyOn(authService, "authFetch")
      .mockImplementation(async (path) => {
        if (path !== "/api/client-capabilities")
          throw new Error(`Unexpected ${path}`);
        return Response.json({
          schema_version: 1,
          backend_version: null,
          features: {
            ocr: {
              state: reader.scan.mock.calls.length ? "locked" : "available",
              comic_item_jobs: false,
            },
          },
        });
      });
    render(
      <MemoryRouter initialEntries={["/comic/comic-id"]}>
        <Routes>
          <Route path="/comic/:itemId" element={<ComicReaderView />} />
        </Routes>
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Reader tools" }));
    const scan = await screen.findByRole("button", { name: "OCR Scan" });
    await waitFor(() => expect(scan).toBeEnabled());
    fireEvent.keyDown(window, { key: "o" });
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: /ocr/i })).toBeNull(),
    );
    fireEvent.keyDown(window, { key: "o" });
    expect(reader.scan).toHaveBeenCalledTimes(1);
    expect(discovery).toHaveBeenCalledTimes(2);
    expect(denyAccess).not.toHaveBeenCalled();
    expect(
      screen.getByRole("heading", { name: baseProps.title }),
    ).toBeVisible();
  });

  it("starts an OCR scan from reader settings when no overlay result is available", async () => {
    const user = userEvent.setup();
    const onRequestOcrScan = vi.fn();

    render(
      <ComicReaderShell
        {...baseProps}
        ocrResult={null}
        onRequestOcrScan={onRequestOcrScan}
      />,
    );

    expect(
      screen.queryByRole("button", { name: "OCR Scan" }),
    ).not.toBeInTheDocument();
    const trigger = screen.getByRole("button", { name: "Reader tools" });
    await user.click(trigger);
    await user.click(screen.getByRole("button", { name: "OCR Scan" }));

    expect(onRequestOcrScan).toHaveBeenCalledTimes(1);
    expect(trigger).toHaveAttribute("aria-expanded", "false");
  });

  it("reports scan progress only in the notice and disables the OCR action", async () => {
    const user = userEvent.setup();
    const onRequestOcrScan = vi.fn();

    render(
      <ComicReaderShell
        {...baseProps}
        ocrStatus="scanning"
        ocrStatusMessage={describeMessage("content:comic.ocrScanningCurrent")}
        onRequestOcrScan={onRequestOcrScan}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Reader tools" }));
    const button = screen.getByRole("button", { name: "OCR Scan" });
    expect(button).toBeDisabled();
    expect(screen.getByText("Scanning current page with OCR…")).toBe(
      screen.getByRole("status"),
    );

    await user.click(button);

    expect(onRequestOcrScan).not.toHaveBeenCalled();
  });

  it("shows the OCR overlay after the user toggles it on in paged mode", async () => {
    const user = userEvent.setup();
    const onOcrTokenLookup = vi.fn();

    render(
      <ComicReaderShell
        {...baseProps}
        ocrResult={fakeOcr}
        onOcrTokenLookup={onOcrTokenLookup}
      />,
    );

    expect(
      screen.queryByRole("button", { name: /ocr region hello from ocr/i }),
    ).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Reader tools" }));
    await user.click(screen.getByRole("button", { name: /ocr off/i }));

    await user.click(
      screen.getByRole("button", { name: /ocr region hello from ocr/i }),
    );
    await user.click(screen.getByRole("button", { name: /^hello$/i }));

    expect(onOcrTokenLookup).toHaveBeenCalledWith({
      word: "Hello",
      contextSentence: "Hello from OCR.",
      regionId: "r0",
      sourceMeta: { sourceType: "comic", sourceId: "comic:comic-id:0" },
    });
    expect(screen.queryByTestId("comic-ocr-text-panel")).toBeInTheDocument();
  });

  it("does not render stale OCR regions from a different page", async () => {
    const user = userEvent.setup();
    render(
      <ComicReaderShell
        {...baseProps}
        currentPage={1}
        ocrResult={fakeOcr}
        ocrOverlayDefaultVisible
      />,
    );

    expect(
      screen.queryByRole("button", { name: /ocr region hello from ocr/i }),
    ).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Reader tools" }));
    expect(
      screen.queryByRole("button", { name: /ocr on/i }),
    ).not.toBeInTheDocument();
  });

  it("opens token chooser from OCR overlay without turning the page", async () => {
    const user = userEvent.setup();
    const onGoToPage = vi.fn();
    const onOcrTokenLookup = vi.fn();

    render(
      <ComicReaderShell
        {...baseProps}
        onGoToPage={onGoToPage}
        ocrResult={fakeOcr}
        ocrOverlayDefaultVisible
        onOcrTokenLookup={onOcrTokenLookup}
      />,
    );

    await user.click(
      screen.getByRole("button", { name: /ocr region hello from ocr/i }),
    );

    expect(onGoToPage).not.toHaveBeenCalled();
    expect(onOcrTokenLookup).not.toHaveBeenCalled();
    expect(screen.getByTestId("comic-ocr-text-panel")).toHaveTextContent(
      "Hello from OCR.",
    );

    await user.click(screen.getByRole("button", { name: /^hello$/i }));

    expect(onOcrTokenLookup).toHaveBeenCalledWith({
      word: "Hello",
      contextSentence: "Hello from OCR.",
      regionId: "r0",
      sourceMeta: { sourceType: "comic", sourceId: "comic:comic-id:0" },
    });
  });

  it("closes the OCR text panel on outside click while keeping the overlay active", async () => {
    const user = userEvent.setup();

    render(
      <ComicReaderShell
        {...baseProps}
        ocrResult={fakeOcr}
        ocrOverlayDefaultVisible
      />,
    );

    await user.click(
      screen.getByRole("button", { name: /ocr region hello from ocr/i }),
    );

    expect(screen.getByTestId("comic-ocr-text-panel")).toHaveTextContent(
      "Hello from OCR.",
    );

    await user.click(screen.getByTestId("comic-ocr-text-panel-click-away"));

    expect(screen.queryByText("Hello from OCR.")).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /ocr region hello from ocr/i }),
    ).toBeInTheDocument();
  });

  it("renders OCR words inline inside the recognized sentence", async () => {
    const user = userEvent.setup();
    const onOcrTokenLookup = vi.fn();

    render(
      <ComicReaderShell
        {...baseProps}
        ocrResult={fakeOcr}
        ocrOverlayDefaultVisible
        onOcrTokenLookup={onOcrTokenLookup}
      />,
    );

    await user.click(
      screen.getByRole("button", { name: /ocr region hello from ocr/i }),
    );

    expect(screen.queryByText(/recognized text/i)).not.toBeInTheDocument();

    const panel = screen.getByTestId("comic-ocr-text-panel");
    const hello = screen.getByRole("button", { name: /^hello$/i });

    expect(panel).toHaveTextContent("Hello from OCR.");
    expect(hello.closest("p")).toBe(panel.querySelector("p"));

    await user.click(hello);

    expect(onOcrTokenLookup).toHaveBeenCalledWith({
      word: "Hello",
      contextSentence: "Hello from OCR.",
      regionId: "r0",
      sourceMeta: { sourceType: "comic", sourceId: "comic:comic-id:0" },
    });
  });

  it("highlights OCR words that are in the user's unfamiliar word set", async () => {
    const user = userEvent.setup();

    render(
      <ComicReaderShell
        {...baseProps}
        ocrResult={fakeOcr}
        ocrOverlayDefaultVisible
        studyWordSet={new Set(["hello"])}
      />,
    );

    await user.click(
      screen.getByRole("button", { name: /ocr region hello from ocr/i }),
    );

    const hello = screen.getByRole("button", { name: /^hello$/i });
    expect(hello).toHaveClass("study-highlight");
    expect(hello).toHaveClass("study-highlight-warm");
    expect(hello).not.toHaveClass("underline");
  });

  it("hides trailing hash noise from OCR text and lookup context", async () => {
    const user = userEvent.setup();
    const onOcrTokenLookup = vi.fn();

    render(
      <ComicReaderShell
        {...baseProps}
        ocrResult={{
          ...fakeOcr,
          regions: [
            {
              ...fakeOcr.regions[0],
              text: "Hello from OCR. #################",
            },
          ],
        }}
        ocrOverlayDefaultVisible
        onOcrTokenLookup={onOcrTokenLookup}
      />,
    );

    await user.click(
      screen.getByRole("button", { name: /ocr region hello from ocr/i }),
    );

    const panel = screen.getByTestId("comic-ocr-text-panel");
    expect(panel).toHaveTextContent("Hello from OCR.");
    expect(panel).not.toHaveTextContent("#");

    await user.click(screen.getByRole("button", { name: /^hello$/i }));

    expect(onOcrTokenLookup).toHaveBeenCalledWith({
      word: "Hello",
      contextSentence: "Hello from OCR.",
      regionId: "r0",
      sourceMeta: { sourceType: "comic", sourceId: "comic:comic-id:0" },
    });
  });

  it("draws OCR overlay borders outside the recognized text box", () => {
    render(
      <ComicReaderShell
        {...baseProps}
        ocrResult={fakeOcr}
        ocrOverlayDefaultVisible
      />,
    );

    const region = screen.getByRole("button", {
      name: /ocr region hello from ocr/i,
    });
    expect(region.className).toContain("outline-offset-[1px]");
    expect(region.className).not.toContain(" border ");
  });

  it("does not make untrusted OCR regions interactive", () => {
    render(
      <ComicReaderShell
        {...baseProps}
        ocrResult={{
          ...fakeOcr,
          regions: [
            {
              ...fakeOcr.regions[0],
              geometryQuality: "untrusted",
              geometrySource: "none",
            },
          ],
        }}
        ocrOverlayDefaultVisible
      />,
    );

    expect(
      screen.queryByRole("button", { name: /ocr region hello from ocr/i }),
    ).not.toBeInTheDocument();
  });

  it("supports the OCR toggle and token chooser in scroll mode", async () => {
    const user = userEvent.setup();
    const onOcrTokenLookup = vi.fn();

    render(
      <ComicReaderShell
        {...baseProps}
        readerMode="scroll"
        scrollLoadedPageIndexes={new Set([0, 1])}
        ocrResult={fakeOcr}
        onOcrTokenLookup={onOcrTokenLookup}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Reader tools" }));
    await user.click(screen.getByRole("button", { name: /ocr off/i }));
    await user.click(
      screen.getByRole("button", { name: /ocr region hello from ocr/i }),
    );
    await user.click(screen.getByRole("button", { name: /^hello$/i }));

    expect(onOcrTokenLookup).toHaveBeenCalledWith({
      word: "Hello",
      contextSentence: "Hello from OCR.",
      regionId: "r0",
      sourceMeta: { sourceType: "comic", sourceId: "comic:comic-id:0" },
    });
  });
});
