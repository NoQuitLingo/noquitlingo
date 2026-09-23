import { useCallback } from "react";
import type { QueryClient } from "@tanstack/react-query";
import type { ClientReadCache } from "../clientCache/clientReadCache";
import {
  navigationContinueResource,
  navigationSummaryResource,
  type NavigationRequest,
} from "../clientCache/resources/navigation";
import { useClientReadModel } from "./useClientReadModel";

/** Home has two independently admitted sections. Query is their only live
 * snapshot owner; screens do not coordinate onCached/final replies or scopes. */
export function useNavigationReadModel({
  cache,
  request,
  locale,
  includeDeviceLocal = false,
  previewLimit = 12,
  queryClient,
}: {
  cache: ClientReadCache;
  request: NavigationRequest;
  locale: string;
  includeDeviceLocal?: boolean;
  previewLimit?: number;
  queryClient?: QueryClient;
}) {
  const continued = useClientReadModel(
    cache,
    navigationContinueResource(request, { locale, includeDeviceLocal }),
    true,
    queryClient,
  );
  const summary = useClientReadModel(
    cache,
    navigationSummaryResource(request, { locale, previewLimit }),
    true,
    queryClient,
  );
  const refresh = useCallback(
    () => Promise.all([continued.actions.refresh(), summary.actions.refresh()]),
    [continued.actions.refresh, summary.actions.refresh],
  );
  const revalidate = useCallback(
    () =>
      Promise.all([
        continued.actions.revalidate(),
        summary.actions.revalidate(),
      ]),
    [continued.actions.revalidate, summary.actions.revalidate],
  );
  return {
    data: { continued: continued.data, summary: summary.data },
    actions: {
      refresh,
      revalidate,
      refreshContinue: continued.actions.refresh,
      refreshSummary: summary.actions.refresh,
    },
  };
}
