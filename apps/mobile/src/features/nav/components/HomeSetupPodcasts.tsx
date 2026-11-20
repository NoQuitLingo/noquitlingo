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
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
  type ListRenderItemInfo,
} from "react-native";
import { Search, X } from "lucide-react-native";
import { authService, type PodcastDiscoveryEntry } from "@lumoralingo/api";
import { message } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import { usePodcastMutations, usePodcastSearch } from "@lumoralingo/shared";
import { showNativeNotice } from "../../../components/ui/nativeNotice";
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
import { PodcastDiscoverySubscribeAction } from "../../podcast/PodcastCards";
import { PodcastDiscoveryCategories } from "../../podcast/PodcastDiscoveryCategories";
import {
  PodcastSubscriptionImportButton,
  PodcastSubscriptionImportFeedback,
} from "../../podcast/PodcastSubscriptionImportControls";
import { usePodcastSubscriptionFileImport } from "../../podcast/usePodcastSubscriptionFileImport";
import {
  useMobilePodcastCategories,
  useMobileTrendingPodcasts,
} from "../../podcast/libraryQueries";
import {
  PODCAST_DISCOVERY_LIMIT,
  resolvePodcastArtworkImageUrls,
} from "../../podcast/podcastHomeHelpers";
import { getPodcastSubscriptionErrorMessage } from "../../podcast/podcastSubscriptionFeedback";
import { useMobilePodcastSubscriptions } from "../../podcast/subscriptionQueries";

const styles = createThemedStyles(({ colors }) => ({
  searchRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginTop: 14,
    marginBottom: 4,
  },
  searchField: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    minHeight: 48,
    gap: 10,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border.default,
    backgroundColor: colors.surface.raised,
    borderRadius: 14,
    paddingStart: 14,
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
  categories: { marginVertical: 6 },
  list: { flex: 1 },
  listContent: { flexGrow: 1 },
  footer: { gap: 8, paddingTop: 8 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: 69,
    paddingVertical: 7,
    paddingEnd: 6,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border.subtle,
  },
  artwork: { width: 48, height: 48, borderRadius: 8 },
  names: { flex: 1, gap: 2 },
  title: { color: colors.text.primary, fontSize: 14, fontWeight: "600" },
  author: { color: colors.text.secondary, fontSize: 13 },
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
  finish: {
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 16,
    paddingHorizontal: 16,
    paddingVertical: 10,
    backgroundColor: colors.action.primaryBg,
  },
  finishLater: { backgroundColor: colors.surface.raised },
  finishLabel: {
    color: colors.action.primaryFg,
    fontSize: 15,
    fontWeight: "600",
  },
}));

const podcastKey = (item: PodcastDiscoveryEntry) => item.rss_url;

export function HomeSetupPodcasts({
  active,
  keyboardVisible,
  canFinish,
  uploadFeedback,
  onFinish,
}: {
  active: boolean;
  keyboardVisible: boolean;
  canFinish: boolean;
  uploadFeedback: ReactNode;
  onFinish: () => void;
}) {
  const { t } = useI18n();
  const { colors } = useMobileTheme();
  const style = useThemedStyles(styles);
  const [searchInput, setSearchInput] = useState("");
  const [query, setQuery] = useState("");
  const [selectedCategory, setSelectedCategory] = useState<string | null>(null);
  const list = useRef<FlatList<PodcastDiscoveryEntry>>(null);
  const [pendingUrl, setPendingUrl] = useState<string | null>(null);
  const inFlight = useRef(false);
  const mounted = useRef(false);
  const [confirmedUrls, setConfirmedUrls] = useState<string[]>([]);
  const [hasImported, setHasImported] = useState(false);
  const scopeKey = useActiveMobilePersistenceScopeKey();
  const options = { scopeKey, enabled: active && !!scopeKey };
  const {
    categories,
    failure: categoriesFailure,
    refetch: refetchCategories,
  } = useMobilePodcastCategories(options);
  const discoveryOptions = { ...options, category: selectedCategory };
  const trending = useMobileTrendingPodcasts(PODCAST_DISCOVERY_LIMIT, {
    ...discoveryOptions,
    enabled: options.enabled && !query,
  });
  const search = usePodcastSearch(query, {
    ...discoveryOptions,
    limit: PODCAST_DISCOVERY_LIMIT,
  });
  const subscriptions = useMobilePodcastSubscriptions(options);
  const importer = usePodcastSubscriptionFileImport({
    enabled: options.enabled && pendingUrl === null,
    refreshLibrary: subscriptions.refetch,
    presentation: "onboarding",
    onImported: () => setHasImported(true),
  });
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

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    if (active && failure) {
      reportMobileActionFailure(failure, {
        operation: query
          ? "podcast.discovery.search"
          : "podcast.discovery.trending",
      });
    }
  }, [active, failure, query]);

  useEffect(() => {
    if (active && categoriesFailure) {
      reportMobileActionFailure(categoriesFailure, {
        operation: "podcast.discovery.categories.load",
        severity: "warning",
      });
    }
  }, [active, categoriesFailure]);

  const scrollToResultsStart = () => {
    list.current?.scrollToOffset({ offset: 0, animated: false });
  };
  const changeQuery = (next: string) => {
    setQuery(next);
    scrollToResultsStart();
  };
  const selectCategory = (slug: string | null) => {
    setSelectedCategory(slug);
    scrollToResultsStart();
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
          <PodcastDiscoverySubscribeAction
            title={item.title}
            subscribed={!!completed}
            pending={pendingUrl === rssUrl}
            disabled={pendingUrl !== null}
            onPress={() => void subscribeTo(rssUrl)}
          />
        </View>
      );
    },
    [pendingUrl, style, subscribeTo, subscribed, subscriptionStateKnown],
  );
  const unavailable = discovery.hasError || discovery.isPaused;
  const mayFinish =
    canFinish ||
    hasImported ||
    confirmedUrls.length > 0 ||
    subscriptions.feeds.length > 0;
  const importPending = importer.pending || importer.result !== null;
  const finishDisabled = pendingUrl !== null || importPending;

  return (
    <View style={style.list}>
      <View style={style.searchRow}>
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
              accessibilityLabel={t("common:actions.clear")}
              accessibilityRole="button"
              style={style.smallAction}
              onPress={() => {
                setSearchInput("");
                changeQuery("");
              }}
            >
              <X size={18} color={colors.text.secondary} />
            </TouchableOpacity>
          ) : null}
        </View>
        <PodcastSubscriptionImportButton
          busy={importer.pending}
          disabled={!options.enabled || pendingUrl !== null || importPending}
          onPress={importer.start}
        />
      </View>
      {categoriesFailure && categories.length === 0 ? (
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel={t(
            "podcast:discovery.categoriesUnavailableMessage",
          )}
          style={style.smallAction}
          onPress={() => void refetchCategories()}
        >
          <Text style={style.actionLabel}>
            {t("podcast:discovery.categoriesUnavailableTitle")} ·{" "}
            {t("common:actions.retry")}
          </Text>
        </TouchableOpacity>
      ) : (
        <PodcastDiscoveryCategories
          categories={categories}
          selectedSlug={selectedCategory}
          onSelect={selectCategory}
          style={style.categories}
        />
      )}
      <FlatList
        ref={list}
        style={style.list}
        contentContainerStyle={style.listContent}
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
      {!keyboardVisible ? (
        <View style={style.footer}>
          {uploadFeedback}
          <TouchableOpacity
            accessibilityRole="button"
            accessibilityState={{ disabled: finishDisabled }}
            disabled={finishDisabled}
            style={[
              style.finish,
              !mayFinish && style.finishLater,
              finishDisabled && style.muted,
            ]}
            testID="mobile-home-setup-finish"
            onPress={onFinish}
          >
            <Text style={mayFinish ? style.finishLabel : style.actionLabel}>
              {t(
                mayFinish
                  ? "navigation:dashboard.setup.done"
                  : "common:actions.notNow",
              )}
            </Text>
          </TouchableOpacity>
        </View>
      ) : null}
      <PodcastSubscriptionImportFeedback
        importing={importer.importing}
        result={importer.result}
        closeResult={importer.closeResult}
      />
    </View>
  );
}
