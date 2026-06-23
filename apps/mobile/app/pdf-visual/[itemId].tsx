import { useLocalSearchParams } from "expo-router";

import { PdfReaderScreen } from "../../src/features/visual-reading/ComicReaderScreen";

export default function VisualPdfReaderRoute() {
  const { itemId } = useLocalSearchParams<{ itemId?: string | string[] }>();
  const resolvedItemId = Array.isArray(itemId) ? itemId[0] : itemId;

  return <PdfReaderScreen itemId={resolvedItemId || ""} />;
}
