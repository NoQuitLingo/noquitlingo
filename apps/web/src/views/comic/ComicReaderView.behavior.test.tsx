import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { ComicReaderShell, type ComicOcrOverlayResult } from "./ComicReaderView";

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
        ocrStatusMessage="Scanning current page with OCR..."
        onRequestOcrScan={onRequestOcrScan}
      />,
    );

    const button = screen.getByRole("button", { name: /ocr scanning/i });
    expect(button).toBeDisabled();
    expect(screen.getByRole("status")).toHaveTextContent(
      "Scanning current page with OCR...",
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

    await user.click(screen.getByRole("button", { name: /ocr region hello from ocr/i }));
    await user.click(screen.getByRole("button", { name: /^hello$/i }));

    expect(onOcrTokenLookup).toHaveBeenCalledWith({
      word: "Hello",
      contextSentence: "Hello from OCR.",
      regionId: "r0",
      sourceMeta: { sourceType: "comic", sourceId: "comic:comic-id:0" },
    });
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
    expect(screen.queryByRole("button", { name: /ocr on/i })).not.toBeInTheDocument();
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

    await user.click(screen.getByRole("button", { name: /ocr region hello from ocr/i }));

    expect(onGoToPage).not.toHaveBeenCalled();
    expect(onOcrTokenLookup).not.toHaveBeenCalled();
    expect(screen.getByText("Hello from OCR.")).toBeVisible();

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

    const region = screen.getByRole("button", { name: /ocr region hello from ocr/i });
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
    await user.click(screen.getByRole("button", { name: /ocr region hello from ocr/i }));
    await user.click(screen.getByRole("button", { name: /^hello$/i }));

    expect(onOcrTokenLookup).toHaveBeenCalledWith({
      word: "Hello",
      contextSentence: "Hello from OCR.",
      regionId: "r0",
      sourceMeta: { sourceType: "comic", sourceId: "comic:comic-id:0" },
    });
  });
});
