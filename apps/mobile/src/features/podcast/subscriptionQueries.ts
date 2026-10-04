import { usePodcastSubscriptionsReadModel } from "@lumoralingo/shared";
import { authFetch } from "@lumoralingo/api";
import { getMobileClientCache } from "../../lib/mobileClientCache";

export function useMobilePodcastSubscriptions(
  options: { scopeKey?: string | null; enabled?: boolean } = {},
) {
  const model = usePodcastSubscriptionsReadModel({
    cache: getMobileClientCache(), request: authFetch, enabled: options.enabled !== false,
  });
  return {
    feeds: model.data.value ?? [],
    isLoading: model.data.isLoading,
    hasLoaded: options.enabled !== false && model.data.value !== undefined,
    hasError: !!model.data.error,
    failure: model.data.error,
    refetch: model.actions.refresh,
  };
}
