import type { QueryClient } from "@tanstack/react-query";
import type { ClientReadCache } from "../clientCache/clientReadCache";
import { comicManifestResource } from "../clientCache/resources/comicManifest";
import type { NavigationRequest } from "../clientCache/resources/navigation";
import { useVisualDocumentReadModel } from "./useVisualDocumentReadModel";
import type { PageProgressStore } from "../utils/pageProgress";

export function useComicReadModel(options: {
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
    sourceType: "comic",
    resource: comicManifestResource(
      options.request,
      options.sourceId,
      options.locale,
    ),
  });
}
