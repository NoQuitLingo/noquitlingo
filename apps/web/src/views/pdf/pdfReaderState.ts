import {
  normalizeVisualPages,
  type NormalizedVisualPage,
  type VisualPageBundleLike,
} from "@lumoralingo/shared/pdf-reader";

export type PdfPage = NormalizedVisualPage;

export const normalizePdfPages = <T extends VisualPageBundleLike>(
  bundle: T,
): PdfPage[] => normalizeVisualPages(bundle);
