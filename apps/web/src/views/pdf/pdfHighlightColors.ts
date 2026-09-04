import type { ContentAnnotationColor } from "../../api/contentAnnotations";

export type PdfHighlightColor = ContentAnnotationColor;

export const PDF_HIGHLIGHT_COLORS: Array<{
  id: PdfHighlightColor;
  swatch: string;
}> = [
  {
    id: "yellow",
    swatch: "var(--component-reader-pdfHighlight-yellow-swatch)",
  },
  {
    id: "green",
    swatch: "var(--component-reader-pdfHighlight-green-swatch)",
  },
  {
    id: "blue",
    swatch: "var(--component-reader-pdfHighlight-blue-swatch)",
  },
  {
    id: "pink",
    swatch: "var(--component-reader-pdfHighlight-pink-swatch)",
  },
  {
    id: "purple",
    swatch: "var(--component-reader-pdfHighlight-purple-swatch)",
  },
];

export const getPdfHighlightSwatch = (color: PdfHighlightColor) =>
  PDF_HIGHLIGHT_COLORS.find((item) => item.id === color)?.swatch ??
  PDF_HIGHLIGHT_COLORS[0].swatch;
