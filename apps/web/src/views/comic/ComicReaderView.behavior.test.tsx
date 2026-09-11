import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { message as describeMessage } from "@lumoralingo/i18n";

import {
  ComicReaderShell,
  type ComicOcrOverlayResult,
} from "./ComicReaderView";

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
        readerNotice={{
          message: describeMessage("content:comic.resumePendingPreview"),
          retryable: false,
        }}
      />,
    );
    expect(screen.getByRole("status")).toHaveTextContent(
      /Page progress is not saved/,
    );
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    view.rerender(
      <ComicReaderShell
        {...baseProps}
        onRetryLoad={onRetryLoad}
        readerNotice={{
          message: describeMessage("content:comic.refreshFailed"),
          retryable: true,
        }}
      />,
    );
    expect(screen.getByRole("alert")).toHaveTextContent(/You can keep reading/);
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
    expect(within(header as HTMLElement).getByText("Demo Comic")).toBeVisible();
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

  it("starts an OCR scan when no overlay result is available", async () => {
    const user = userEvent.setup();
    const onRequestOcrScan = vi.fn();

    render(
      <ComicReaderShell
        {...baseProps}
        ocrResult={null}
        onRequestOcrScan={onRequestOcrScan}
      />,
    );

    await user.click(screen.getByRole("button", { name: /ocr scan/i }));

    expect(onRequestOcrScan).toHaveBeenCalledTimes(1);
  });

  it("shows OCR scan progress without allowing duplicate requests", async () => {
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

    const button = screen.getByRole("button", {
      name: /scanning current page with ocr/i,
    });
    expect(button).toBeDisabled();
    expect(screen.getByRole("status")).toHaveTextContent(
      "Scanning current page with OCR…",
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

  it("does not render stale OCR regions from a different page", () => {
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
