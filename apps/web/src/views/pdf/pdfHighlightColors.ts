import type { ContentAnnotationColor } from "../../api/contentAnnotations";

export type PdfHighlightColor = ContentAnnotationColor;

export const PDF_HIGHLIGHT_COLORS: Array<{ id: PdfHighlightColor; label: string; swatch: string }> = [
  { id: "yellow", label: "Yellow", swatch: "var(--component-reader-pdfHighlight-yellow-swatch)" },
  { id: "green", label: "Green", swatch: "var(--component-reader-pdfHighlight-green-swatch)" },
  { id: "blue", label: "Blue", swatch: "var(--component-reader-pdfHighlight-blue-swatch)" },
  { id: "pink", label: "Pink", swatch: "var(--component-reader-pdfHighlight-pink-swatch)" },
  { id: "purple", label: "Purple", swatch: "var(--component-reader-pdfHighlight-purple-swatch)" },
];

export const getPdfHighlightSwatch = (color: PdfHighlightColor) =>
  PDF_HIGHLIGHT_COLORS.find((item) => item.id === color)?.swatch ?? PDF_HIGHLIGHT_COLORS[0].swatch;
