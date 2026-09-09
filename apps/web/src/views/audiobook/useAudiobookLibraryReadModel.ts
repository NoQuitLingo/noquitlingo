import { useCallback, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { useI18n } from "@lumoralingo/i18n/react";
import { clientReadQueryMeta, useClientReadQuery } from "@lumoralingo/shared";
import { CacheReadError } from "@lumoralingo/shared/client-cache";
import { authFetch } from "../../api/auth";
import { authService } from "@lumoralingo/api";
import {
  listDesktopLocalAudiobooks,
  mergeAudiobookCatalogs,
} from "../../api/audiobook";
import { desktopLocalAudiobookSharesActiveBackend } from "../../api/audiobookLocalContent";
import { getDesktopLocalAuthRuntime } from "../../utils/desktopLocalAuthRuntime";
import {
  getWebClientCache,
  getWebClientReadQueryClient,
} from "../../lib/webClientCache";
import { webAudiobookLibraryResource } from "./audiobookLibraryResource";

export function useAudiobookLibraryReadModel() {
  const { locale } = useI18n();
  const cache = getWebClientCache();
  const client = getWebClientReadQueryClient();
  const core = useClientReadQuery({
    cache,
    queryClient: client,
    queryKey: ["web-audiobook-library", "backend"],
    resource: webAudiobookLibraryResource(authFetch, locale),
  });
  const scope = cache.getScope();
  const local = useQuery(
    {
      queryKey: ["web-audiobook-library", "device", scope],
      meta: clientReadQueryMeta(scope, "navigation"),
      enabled: Boolean(scope),
      gcTime: 0,
      staleTime: 0,
      retry: false,
      // This is loopback discovery, not public Internet access. No durable Query
      // persistence is installed; every mounted library checks the live plane.
      networkMode: "always",
      refetchOnWindowFocus: false,
      queryFn: async ({ signal }) => {
        const isCurrent = authService.captureRuntimeGuard();
        const sharesActiveBackend =
          await desktopLocalAudiobookSharesActiveBackend();
        if (signal.aborted || !isCurrent() || cache.getScope() !== scope)
          throw new CacheReadError("obsolete");
        const catalog = await listDesktopLocalAudiobooks({ signal });
        if (signal.aborted || !isCurrent() || cache.getScope() !== scope)
          throw new CacheReadError("obsolete");
        return { catalog, sharesActiveBackend, isCurrent };
      },
    },
    client,
  );
  const localData = local.data?.isCurrent() ? local.data : undefined;
  const sharesBackend =
    Boolean(getDesktopLocalAuthRuntime()) ||
    localData?.sharesActiveBackend ||
    localData?.catalog?.sharesActiveBackend;
  const denied =
    core.error instanceof CacheReadError &&
    ["unauthorized", "forbidden", "not-found"].includes(core.error.code);
  const books = useMemo(() => {
    if (sharesBackend) {
      if (denied) return [];
      const payload = localData?.catalog?.items ?? core.data;
      return mergeAudiobookCatalogs(payload, []).map((book) => ({
        ...book,
        origin: "auto" as const,
      }));
    }
    return mergeAudiobookCatalogs(localData?.catalog?.items, core.data);
  }, [core.data, denied, localData, sharesBackend]);
  const { refetch: refetchCore } = core;
  const { refetch: refetchLocal } = local;
  const refresh = useCallback(
    () => Promise.all([refetchCore(), refetchLocal()]),
    [refetchCore, refetchLocal],
  );
  const hasContent = Boolean(
    core.data || (localData?.catalog && (!sharesBackend || !denied)),
  );
  return {
    data: {
      books,
      hasContent,
      isLoading: !denied && !hasContent && (core.isLoading || local.isPending),
      failure: core.error ?? local.error,
      scope,
    },
    actions: { refresh },
  };
}
