import { useLocalSearchParams } from "expo-router";

import { WebViewPdfReaderScreen } from "../../src/features/pdf-webview/WebViewPdfReaderScreen";

export default function WebViewPdfReaderRoute() {
  const { itemId } = useLocalSearchParams<{ itemId?: string | string[] }>();
  const resolvedItemId = Array.isArray(itemId) ? itemId[0] : itemId;

  return <WebViewPdfReaderScreen itemId={resolvedItemId || ""} />;
}
