import { useClientReadQuery, podcastQueryKeys } from "@lumoralingo/shared";
import { podcastSubscriptionsResource } from "@lumoralingo/shared/client-cache";
import { authFetch } from "@lumoralingo/api";
import { useI18n } from "@lumoralingo/i18n/react";
import { getMobileClientCache } from "../../lib/mobileClientCache";

export function useMobilePodcastSubscriptions(
  options: { scopeKey?: string | null; enabled?: boolean } = {},
) {
  const { locale } = useI18n();
  const query = useClientReadQuery({
    cache: getMobileClientCache(),
    resource: podcastSubscriptionsResource(authFetch, locale),
    queryKey: podcastQueryKeys.subscriptions(options.scopeKey),
    enabled: options.enabled !== false,
  });
  return {
    feeds: query.data ?? [],
    isLoading: query.isLoading,
    hasLoaded: options.enabled !== false && query.data !== undefined,
    hasError: query.isError,
    failure: query.error,
    refetch: query.refetch,
  };
}
