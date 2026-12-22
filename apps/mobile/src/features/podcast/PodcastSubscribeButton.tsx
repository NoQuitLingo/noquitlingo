import { playMobileHaptic } from "../../lib/mobileHaptics";
import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, StyleSheet } from "react-native";
import { authService, type PodcastFeed } from "@noquitlingo/api";
import { usePodcastMutations } from "@noquitlingo/shared";
import { message } from "@noquitlingo/i18n";
import { useI18n } from "@noquitlingo/i18n/react";
import { Plus, RefreshCw } from "lucide-react-native";

import { IconButton } from "../../components/ui/IconButton";
import { showNativeNotice } from "../../components/ui/nativeNotice";
import { useActiveMobilePersistenceScopeKey } from "../../lib/useActiveMobilePersistenceScopeKey";
import { useMobileTheme } from "../../theme/mobileThemeContext";
import { reportMobileActionFailure } from "../../utils/mobileActionFailure";
import { getPodcastSubscriptionErrorMessage } from "./podcastSubscriptionFeedback";

interface Props {
  feed: Pick<PodcastFeed, "title" | "rss_url">;
  isSubscribed: boolean | null | undefined;
  onSubscribed?: (feed: PodcastFeed) => void;
  refreshAction?: { onPress: () => void; busy: boolean; disabled: boolean };
}

const styles = StyleSheet.create({
  button: {
    borderRadius: 999,
    borderCurve: "continuous",
  },
});

export function PodcastSubscribeButton({
  feed,
  isSubscribed,
  onSubscribed,
  refreshAction,
}: Props) {
  const { t } = useI18n();
  const { colors } = useMobileTheme();
  const scopeKey = useActiveMobilePersistenceScopeKey();
  const { subscribe, isSubscribing } = usePodcastMutations({
    scopeKey,
    enabled: Boolean(scopeKey),
  });
  const rssUrl = feed.rss_url?.trim();
  const identity = JSON.stringify([scopeKey, rssUrl]);
  const activeIdentity = useRef(identity);
  activeIdentity.current = identity;
  const mounted = useRef(true);
  const inFlight = useRef(false);
  const [subscribedIdentity, setSubscribedIdentity] = useState<string | null>(
    null,
  );

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const confirmed = isSubscribed === true || subscribedIdentity === identity;
  if (!scopeKey || (!confirmed && (isSubscribed !== false || !rssUrl))) {
    return null;
  }

  if (confirmed) {
    if (!refreshAction) return null;
    return (
      <IconButton
        accessibilityLabel={t(
          refreshAction.busy
            ? "podcast:feed.refreshing"
            : "podcast:feed.refresh",
        )}
        busy={refreshAction.busy}
        disabled={refreshAction.disabled || refreshAction.busy}
        onPress={refreshAction.onPress}
        style={styles.button}
        icon={
          refreshAction.busy ? (
            <ActivityIndicator size="small" color={colors.text.secondary} />
          ) : (
            <RefreshCw size={15} color={colors.text.secondary} />
          )
        }
      />
    );
  }

  const handleSubscribe = async () => {
    if (!rssUrl || inFlight.current || isSubscribing) return;
    const runtimeCurrent = authService.captureRuntimeGuard();
    const isCurrent = () =>
      mounted.current &&
      activeIdentity.current === identity &&
      runtimeCurrent();
    if (!isCurrent()) return;

    inFlight.current = true;
    try {
      const savedFeed = await subscribe(rssUrl, feed.title);
      if (!isCurrent()) return;
      playMobileHaptic("selection", isCurrent);
      setSubscribedIdentity(identity);
      onSubscribed?.(savedFeed);
      showNativeNotice({
        message: message("podcast:feed.subscribed"),
        tone: "success",
      });
    } catch (error) {
      if (!isCurrent()) return;
      playMobileHaptic("error", isCurrent);
      reportMobileActionFailure(error, {
        operation: "podcast.subscription.subscribe",
      });
      showNativeNotice({
        title: message("podcast:subscription.notAddedTitle"),
        message: getPodcastSubscriptionErrorMessage(error, "subscribe", t),
        tone: "warning",
      });
    } finally {
      inFlight.current = false;
    }
  };

  return (
    <IconButton
      accessibilityLabel={t("podcast:actions.subscribeTo", {
        title: feed.title,
      })}
      busy={isSubscribing}
      disabled={isSubscribing}
      onPress={() => void handleSubscribe()}
      style={styles.button}
      icon={
        isSubscribing ? (
          <ActivityIndicator size="small" color={colors.text.secondary} />
        ) : (
          <Plus size={14} color={colors.text.secondary} />
        )
      }
    />
  );
}
