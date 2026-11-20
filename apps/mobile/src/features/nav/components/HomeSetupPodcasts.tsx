import {
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  ActivityIndicator,
  FlatList,
  Keyboard,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
  type ListRenderItemInfo,
} from "react-native";
import { Check, Search } from "lucide-react-native";
import { authService, type PodcastDiscoveryEntry } from "@lumoralingo/api";
import { message } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import {
  usePodcastMutations,
  usePodcastSearch,
  useTrendingPodcasts,
} from "@lumoralingo/shared";
import { BackArrowIcon } from "../../../components/ui/DirectionalIcons";
import {
  showNativeNotice,
  showRefreshNotice,
} from "../../../components/ui/nativeNotice";
import { playMobileHaptic } from "../../../lib/mobileHaptics";
import { useActiveMobilePersistenceScopeKey } from "../../../lib/useActiveMobilePersistenceScopeKey";
import { createThemedStyles } from "../../../theme/mobileTheme";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../../theme/mobileThemeContext";
import { reportMobileActionFailure } from "../../../utils/mobileActionFailure";
import { resolveAssetUrl } from "../../../utils/navHelpers";
import { PodcastArtworkImage } from "../../podcast/PodcastArtworkImage";
import {
  PODCAST_DISCOVERY_LIMIT,
  resolvePodcastArtworkImageUrls,
} from "../../podcast/podcastHomeHelpers";
import { getPodcastSubscriptionErrorMessage } from "../../podcast/podcastSubscriptionFeedback";
import { useMobilePodcastSubscriptions } from "../../podcast/subscriptionQueries";

const styles = createThemedStyles(({ colors }) => ({
  searchField: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 48,
    gap: 10,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border.default,
    backgroundColor: colors.surface.raised,
    borderRadius: 14,
    paddingStart: 14,
    marginTop: 14,
    marginBottom: 4,
  },
  searchInput: {
    flex: 1,
    minHeight: 46,
    color: colors.text.primary,
    fontSize: 15,
    paddingVertical: 8,
  },
  smallAction: {
    minWidth: 48,
    minHeight: 48,
    paddingHorizontal: 10,
    justifyContent: "center",
    alignItems: "center",
  },
  list: { flex: 1 },
  listContent: { flexGrow: 1 },
  uploadClearance: { paddingBottom: 88 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: 69,
    paddingVertical: 7,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border.subtle,
  },
  artwork: { width: 48, height: 48, borderRadius: 8 },
  names: { flex: 1, gap: 2 },
  title: { color: colors.text.primary, fontSize: 14, fontWeight: "600" },
  author: { color: colors.text.secondary, fontSize: 13 },
  subscribe: {
    minHeight: 44,
    minWidth: 44,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 8,
    paddingVertical: 7,
  },
  actionLabel: {
    color: colors.text.primary,
    fontSize: 14,
    fontWeight: "600",
    textAlign: "center",
  },
  muted: { opacity: 0.55 },
  status: {
    minHeight: 130,
    justifyContent: "center",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 12,
  },
  statusText: {
    color: colors.text.secondary,
    fontSize: 14,
    textAlign: "center",
  },
  headingActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  finish: {
    minHeight: 44,
    justifyContent: "center",
    alignItems: "center",
    borderRadius: 16,
    paddingHorizontal: 16,
    paddingVertical: 10,
    backgroundColor: colors.action.primaryBg,
  },
  finishLabel: {
    color: colors.action.primaryFg,
    fontSize: 15,
    fontWeight: "600",
  },
}));

const podcastKey = (item: PodcastDiscoveryEntry) => item.rss_url;

export function HomeSetupPodcasts({
  active,
  bottomInset,
  canFinish,
  hasUploadFeedback,
  renderHeading,
  onBack,
  onFinish,
}: {
  active: boolean;
  bottomInset: number;
  canFinish: boolean;
  hasUploadFeedback: boolean;
  renderHeading: (actions: ReactNode) => ReactNode;
  onBack?: () => void;
  onFinish: () => void;
}) {
  const { t } = useI18n();
  const { colors } = useMobileTheme();
  const style = useThemedStyles(styles);
  const [searchInput, setSearchInput] = useState("");
  const [query, setQuery] = useState("");
  const [keyboardVisible, setKeyboardVisible] = useState(() =>
    Keyboard.isVisible(),
  );
  const list = useRef<FlatList<PodcastDiscoveryEntry>>(null);
  const [pendingUrl, setPendingUrl] = useState<string | null>(null);
  const inFlight = useRef(false);
  const mounted = useRef(false);
  const [confirmedUrls, setConfirmedUrls] = useState<string[]>([]);
  const scopeKey = useActiveMobilePersistenceScopeKey();
  const options = { scopeKey, enabled: active && !!scopeKey };
  const trending = useTrendingPodcasts(PODCAST_DISCOVERY_LIMIT, {
    ...options,
    enabled: options.enabled && !query,
  });
  const search = usePodcastSearch(query, {
    ...options,
    limit: PODCAST_DISCOVERY_LIMIT,
  });
  const subscriptions = useMobilePodcastSubscriptions(options);
  const { subscribe } = usePodcastMutations(options);
  const discovery = query ? search : trending;
  const entries = query ? search.results : trending.trending;
  const items = useMemo(() => {
    const seen = new Set<string>();
    return entries.filter(({ rss_url }) => {
      const url = rss_url?.trim();
      if (!url || seen.has(url)) return false;
      seen.add(url);
      return true;
    });
  }, [entries]);
  const subscribed = useMemo(
    () =>
      new Set([
        ...subscriptions.feeds.map((feed) => feed.rss_url?.trim()),
        ...confirmedUrls,
      ]),
    [confirmedUrls, subscriptions.feeds],
  );
  const subscriptionStateKnown =
    subscriptions.hasLoaded && !subscriptions.hasError;
  const { failure } = discovery;
  const hasEntries = items.length > 0;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    const show = Keyboard.addListener("keyboardDidShow", () =>
      setKeyboardVisible(true),
    );
    const hide = Keyboard.addListener("keyboardDidHide", () =>
      setKeyboardVisible(false),
    );
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);

  useEffect(() => {
    if (active && failure) {
      reportMobileActionFailure(failure, {
        operation: query
          ? "podcast.discovery.search"
          : "podcast.discovery.trending",
      });
      if (hasEntries) {
        showRefreshNotice(message("podcast:discovery.unavailableMessage"));
      }
    }
  }, [active, failure, hasEntries, query]);

  const changeQuery = (next: string) => {
    setQuery(next);
    list.current?.scrollToOffset({ offset: 0, animated: false });
  };

  const subscribeTo = useCallback(
    async (rssUrl: string) => {
      if (!active || inFlight.current) return;
      const runtimeCurrent = authService.captureRuntimeGuard();
      const isCurrent = () => mounted.current && runtimeCurrent();
      inFlight.current = true;
      setPendingUrl(rssUrl);
      try {
        await subscribe(rssUrl);
        if (!isCurrent()) return;
        setConfirmedUrls((urls) => [...urls, rssUrl]);
        playMobileHaptic("selection", isCurrent);
      } catch (error) {
        if (!isCurrent()) return;
        reportMobileActionFailure(error, {
          operation: "podcast.subscription.subscribe",
        });
        playMobileHaptic("error", isCurrent);
        showNativeNotice({
          title: message("podcast:subscription.notAddedTitle"),
          message: getPodcastSubscriptionErrorMessage(error, "subscribe", t),
          tone: "warning",
        });
      } finally {
        inFlight.current = false;
        if (isCurrent()) setPendingUrl(null);
      }
    },
    [active, subscribe, t],
  );

  const renderItem = useCallback(
    ({ item }: ListRenderItemInfo<PodcastDiscoveryEntry>) => {
      const rssUrl = item.rss_url.trim();
      const completed =
        subscribed.has(rssUrl) ||
        (!subscriptionStateKnown && item.is_subscribed);
      const pending = pendingUrl === rssUrl;
      return (
        <View style={style.row}>
          <PodcastArtworkImage
            uris={resolvePodcastArtworkImageUrls(item, resolveAssetUrl)}
            style={style.artwork}
            fallbackIconSize={20}
          />
          <View style={style.names}>
            <Text numberOfLines={2} style={style.title}>
              {item.title}
            </Text>
            {item.author ? (
              <Text numberOfLines={1} style={style.author}>
                {item.author}
              </Text>
            ) : null}
          </View>
          {completed ? (
            <View
              accessible
              accessibilityLabel={t("podcast:actions.subscribedTo", {
                title: item.title,
              })}
              style={style.subscribe}
            >
              <Check size={19} color={colors.text.secondary} />
            </View>
          ) : (
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel={t("podcast:actions.subscribeTo", {
                title: item.title,
              })}
              accessibilityState={{
                busy: pending,
                disabled: pendingUrl !== null,
              }}
              disabled={pendingUrl !== null}
              onPress={() => void subscribeTo(rssUrl)}
              style={[
                style.subscribe,
                pendingUrl && !pending ? style.muted : null,
              ]}
            >
              {pending ? (
                <ActivityIndicator color={colors.text.primary} />
              ) : (
                <Text style={style.actionLabel}>
                  {t("podcast:feed.subscribe")}
                </Text>
              )}
            </TouchableOpacity>
          )}
        </View>
      );
    },
    [
      colors.text.primary,
      colors.text.secondary,
      pendingUrl,
      style,
      subscribeTo,
      subscribed,
      subscriptionStateKnown,
      t,
    ],
  );
  const unavailable = discovery.hasError || discovery.isPaused;
  const mayFinish =
    canFinish || confirmedUrls.length > 0 || subscriptions.feeds.length > 0;

  return (
    <View
      style={[style.list, { paddingBottom: keyboardVisible ? 0 : bottomInset }]}
    >
      {renderHeading(
        onBack || mayFinish ? (
          <View style={style.headingActions}>
            {onBack ? (
              <TouchableOpacity
                accessibilityLabel={t("common:actions.back")}
                accessibilityRole="button"
                style={style.smallAction}
                testID="mobile-home-setup-back-to-book"
                onPress={() => {
                  Keyboard.dismiss();
                  onBack();
                }}
              >
                <BackArrowIcon size={20} color={colors.text.primary} />
              </TouchableOpacity>
            ) : null}
            {mayFinish ? (
              <TouchableOpacity
                accessibilityRole="button"
                disabled={pendingUrl !== null}
                style={[style.finish, pendingUrl ? style.muted : null]}
                testID="mobile-home-setup-finish"
                onPress={() => {
                  Keyboard.dismiss();
                  onFinish();
                }}
              >
                <Text style={style.finishLabel}>
                  {t("navigation:dashboard.setup.done")}
                </Text>
              </TouchableOpacity>
            ) : null}
          </View>
        ) : null,
      )}
      <View style={style.searchField}>
        <Search size={18} color={colors.text.secondary} />
        <TextInput
          value={searchInput}
          onChangeText={(value) => {
            setSearchInput(value);
            if (query && !value.trim()) changeQuery("");
          }}
          onSubmitEditing={() => changeQuery(searchInput.trim())}
          accessibilityLabel={t("navigation:dashboard.setup.searchPodcasts")}
          placeholder={t("navigation:dashboard.setup.searchPodcasts")}
          placeholderTextColor={colors.text.secondary}
          autoCapitalize="none"
          autoCorrect={false}
          returnKeyType="search"
          testID="mobile-home-setup-podcast-search"
          style={style.searchInput}
        />
        {searchInput ? (
          <TouchableOpacity
            accessibilityRole="button"
            style={style.smallAction}
            onPress={() => {
              setSearchInput("");
              changeQuery("");
            }}
          >
            <Text style={style.actionLabel}>{t("common:actions.clear")}</Text>
          </TouchableOpacity>
        ) : null}
      </View>
      <FlatList
        ref={list}
        style={style.list}
        contentContainerStyle={[
          style.listContent,
          hasUploadFeedback && !keyboardVisible && style.uploadClearance,
        ]}
        automaticallyAdjustKeyboardInsets
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        data={items}
        renderItem={renderItem}
        keyExtractor={podcastKey}
        initialNumToRender={8}
        windowSize={7}
        testID="mobile-home-setup-podcast-list"
        ListEmptyComponent={
          <View style={style.status}>
            {!scopeKey || discovery.isLoading ? (
              <ActivityIndicator
                accessibilityLabel={t("common:status.loading")}
                color={colors.text.secondary}
              />
            ) : unavailable ? (
              <>
                <Text style={style.statusText}>
                  {t(
                    discovery.errorCode === "discovery_rate_limited"
                      ? "podcast:discovery.rateLimited"
                      : "podcast:discovery.unavailableMessage",
                  )}
                </Text>
                <TouchableOpacity
                  accessibilityRole="button"
                  style={style.smallAction}
                  onPress={() => void discovery.refetch()}
                >
                  <Text style={style.actionLabel}>
                    {t("common:actions.retry")}
                  </Text>
                </TouchableOpacity>
              </>
            ) : (
              <Text style={style.statusText}>
                {query
                  ? t("podcast:discovery.noResultsFor", { query })
                  : t("podcast:discovery.noResults")}
              </Text>
            )}
          </View>
        }
      />
    </View>
  );
}
