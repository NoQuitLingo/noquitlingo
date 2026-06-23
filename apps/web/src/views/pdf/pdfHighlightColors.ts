import type { ContentAnnotationColor } from "../../api/contentAnnotations";

export type PdfHighlightColor = ContentAnnotationColor;

export const PDF_HIGHLIGHT_COLORS: Array<{ id: PdfHighlightColor; label: string; swatch: string }> = [
  { id: "yellow", label: "Yellow", swatch: "#facc15" },
  { id: "green", label: "Green", swatch: "#34d399" },
  { id: "blue", label: "Blue", swatch: "#60a5fa" },
  { id: "pink", label: "Pink", swatch: "#f472b6" },
  { id: "purple", label: "Purple", swatch: "#a78bfa" },
];

export const getPdfHighlightSwatch = (color: PdfHighlightColor) =>
  PDF_HIGHLIGHT_COLORS.find((item) => item.id === color)?.swatch ?? PDF_HIGHLIGHT_COLORS[0].swatch;
