import { useCallback } from "react";
import { useLocalSearchParams, useRouter } from "expo-router";

import { WebViewPdfReaderScreen } from "../../src/features/pdf-webview/WebViewPdfReaderScreen";
import { mobileRoutes } from "../../src/navigation/routes";

export default function PdfReaderRoute() {
  const router = useRouter();
  const { itemId } = useLocalSearchParams<{ itemId?: string | string[] }>();
  const resolvedItemId = Array.isArray(itemId) ? itemId[0] : itemId;
  const openVisualFallback = useCallback(() => {
    if (!resolvedItemId) return;
    router.replace(mobileRoutes.visualPdfReader(resolvedItemId) as never);
  }, [resolvedItemId, router]);

  return (
    <WebViewPdfReaderScreen
      itemId={resolvedItemId || ""}
      onReaderUnavailable={openVisualFallback}
    />
  );
}
