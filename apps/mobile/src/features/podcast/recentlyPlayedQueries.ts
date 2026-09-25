import { authFetch } from "@lumoralingo/api";
import { useClientReadQuery } from "@lumoralingo/shared";
import { podcastRecentResource } from "@lumoralingo/shared/client-cache";
import { useI18n } from "@lumoralingo/i18n/react";
import { getMobileClientCache } from "../../lib/mobileClientCache";

export function useMobilePodcastRecentlyPlayed(
  scopeKey: string | null,
  enabled = true,
) {
  const { locale } = useI18n();
  return useClientReadQuery({
    cache: getMobileClientCache(),
    resource: podcastRecentResource(authFetch, locale),
    queryKey: ["podcast", scopeKey, "recently-played"],
    enabled: Boolean(scopeKey) && enabled,
  });
}
