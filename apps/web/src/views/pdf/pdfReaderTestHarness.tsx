import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Link, MemoryRouter, Route, Routes } from "react-router-dom";
import { expect, vi } from "vitest";
import { useI18n } from "@lumoralingo/i18n/react";

import PdfReaderView from "./PdfReaderView";

export const PDF_DOCUMENT_REVISION = `sha256:${"a".repeat(64)}`;

function PdfReaderTestRoutes() {
  const { t } = useI18n();
  return (
    <>
      <Link to="/pdf/next-pdf">{t("content:pdf.openNext")}</Link>
      <Routes>
        <Route path="/pdf/:itemId" element={<PdfReaderView />} />
      </Routes>
    </>
  );
}

export const renderReader = () =>
  render(
    <MemoryRouter initialEntries={["/pdf/sample-pdf"]}>
      <PdfReaderTestRoutes />
    </MemoryRouter>,
  );

export const createPdfDocumentMock = (
  pageCount: number,
  textByPage?: Record<number, string>,
) => ({
  numPages: pageCount,
  destroy: vi.fn(async () => undefined),
  getPage: vi.fn(async (pageNumber: number) => {
    const text = textByPage?.[pageNumber] ?? "opaque";
    return {
      getViewport: vi.fn(({ scale }: { scale: number }) => ({
        width: 800 * scale,
        height: 1000 * scale,
      })),
      render: vi.fn(() => ({ promise: Promise.resolve() })),
      getTextContent: vi.fn().mockResolvedValue({
        items: [
          {
            str: text,
            width: 80,
            height: 18,
            transform: [1, 0, 0, 1, 120, 850],
          },
        ],
      }),
    };
  }),
});

export const createPdfBundleMock = (pageCount = 2) => ({
  id: "sample-pdf",
  source_type: "pdf",
  // Source metadata is fixture content, not product copy.
  title: ["Sample", "PDF"].join(" "),
  blocks: Array.from({ length: pageCount }, (_, index) => ({
    type: "image",
    page_index: index,
    image_path: `pages/${index}`,
    image_width: 800,
    image_height: 1000,
    // Page metadata is fixture content and must not follow the UI locale.
    alt: ["Page", String(index + 1)].join(" "),
  })),
  metadata: {
    page_count: pageCount,
    document_revision: PDF_DOCUMENT_REVISION,
    document_asset_path: "document",
    page_refs: Array.from({ length: pageCount }, (_, index) => ({
      index,
      asset_path: `pages/${index}`,
      thumbnail_asset_path: `page-thumbnails/v1/${index}`,
      width: 800,
      height: 1000,
    })),
  },
});

export const findPdfTextLayerText = async (text: string) =>
  waitFor(() => {
    const textLayer = document.querySelector(".textLayer");
    expect(textLayer).not.toBeNull();
    expect(textLayer).toHaveTextContent(text);
    return textLayer as HTMLElement;
  });

export const getPdfOverlay = () => {
  const canvas = screen.getByLabelText(/^PDF page \d+ canvas$/);
  return canvas.parentElement?.querySelector(
    "svg[aria-hidden='true']",
  ) as SVGElement | null;
};

export const selectText = (textNode: ChildNode, start: number, end: number) => {
  const range = document.createRange();
  range.setStart(textNode, start);
  range.setEnd(textNode, end);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
};

export const mockRangeClientRects = () => {
  const rect = {
    left: 100,
    top: 100,
    right: 160,
    bottom: 120,
    width: 60,
    height: 20,
    x: 100,
    y: 100,
    toJSON: () => ({}),
  } as DOMRect;
  Object.defineProperty(Range.prototype, "getClientRects", {
    configurable: true,
    value: vi.fn(() => [rect]),
  });
};

export const mockReaderViewportWidth = (width: number) => {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function getMockRect(this: HTMLElement) {
      const element = this;
      const rectWidth =
        element.dataset.pdfReaderViewport === "true" ? width : 0;
      return {
        left: 0,
        top: 0,
        right: rectWidth,
        bottom: 800,
        width: rectWidth,
        height: 800,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      } as DOMRect;
    },
  );
};

export const openReaderTools = async (
  user: ReturnType<typeof userEvent.setup>,
) => {
  await user.click(screen.getByRole("button", { name: "Reader tools" }));
  return screen.getByRole("group", { name: "PDF reader tools" });
};

export const chooseReaderMode = async (
  user: ReturnType<typeof userEvent.setup>,
  mode: "Page" | "Scroll",
) => {
  await openReaderTools(user);
  await user.click(screen.getByRole("button", { name: `${mode} mode` }));
};
