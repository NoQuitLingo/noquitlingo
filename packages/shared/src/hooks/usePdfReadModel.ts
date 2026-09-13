import type { QueryClient } from "@tanstack/react-query";
import type { ClientReadCache } from "../clientCache/clientReadCache";
import { pdfManifestResource } from "../clientCache/resources/pdfManifest";
import type { NavigationRequest } from "../clientCache/resources/navigation";
import { useVisualDocumentReadModel } from "./useVisualDocumentReadModel";
import type { PageProgressStore } from "../utils/pageProgress";

export function usePdfReadModel(options: {
  cache: ClientReadCache;
  request: NavigationRequest;
  progressStore: PageProgressStore;
  sourceId: string;
  locale: string;
  queryClient?: QueryClient;
  enabled?: boolean;
}) {
  return useVisualDocumentReadModel({
    ...options,
    sourceType: "pdf",
    resource: pdfManifestResource(
      options.request,
      options.sourceId,
      options.locale,
    ),
  });
}
