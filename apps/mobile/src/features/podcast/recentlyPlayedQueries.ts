import { authFetch } from "@lumoralingo/api";
import { useLocalSnapshotQuery } from "@lumoralingo/shared";
import { podcastRecentResource } from "@lumoralingo/shared/client-cache";
import { useI18n } from "@lumoralingo/i18n/react";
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
