import { authFetch } from "@noquitlingo/api";
import { useLocalSnapshotQuery } from "@noquitlingo/shared";
import { podcastRecentResource } from "@noquitlingo/shared/client-cache";
import { useI18n } from "@noquitlingo/i18n/react";
import { getMobileClientCache } from "../../lib/mobileClientCache";

export function useMobilePodcastRecentlyPlayed(
  scopeKey: string | null,
  enabled = true,
) {
  const { locale } = useI18n();
  return useLocalSnapshotQuery({
    feature: "podcast",
    cache: getMobileClientCache(),
    resource: podcastRecentResource(authFetch, locale),
    enabled: Boolean(scopeKey) && enabled,
  });
}
