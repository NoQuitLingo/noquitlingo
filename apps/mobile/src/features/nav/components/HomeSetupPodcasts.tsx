import {
  type ReactNode,
  type Ref,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  useSyncExternalStore,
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
import { onlineManager } from "@tanstack/react-query";
import {
  authService,
  type PodcastCategory,
  type PodcastDiscoveryEntry,
} from "@lumoralingo/api";
import { message } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import { usePodcastSearch } from "@lumoralingo/shared";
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
import { usePodcastSubscribeRequests } from "../../podcast/usePodcastSubscribeRequests";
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

type CatalogPodcast = Pick<
  PodcastDiscoveryEntry,
  "title" | "rss_url" | "author" | "artwork_url"
>;
type SetupPodcast = CatalogPodcast &
  Partial<Pick<PodcastDiscoveryEntry, "artwork" | "is_subscribed">>;

type SetupCatalog = {
  categories: readonly (Pick<PodcastCategory, "slug" | "name"> & {
    show_indices: readonly number[];
  })[];
  all_show_indices: readonly number[];
  shows: readonly CatalogPodcast[];
};

function readCatalog(): SetupCatalog {
  // Keep the require static for Metro but don't load the catalog on Home entry.
  const catalog: typeof import("../data/onboardingPodcasts.json") = require("../data/onboardingPodcasts.json");
  return catalog;
}

const podcastKey = (item: SetupPodcast) => item.rss_url;
const artworkViewability = {
  itemVisiblePercentThreshold: 50,
  minimumViewTime: 100,
};
const subscribeOnline = (listener: () => void) =>
  onlineManager.subscribe(listener);
const isOnlineSnapshot = () => onlineManager.isOnline();

export function HomeSetupPodcasts({
  active,
  keyboardVisible,
  canFinish,
  controlsRef,
  onImportPendingChange,
  uploadFeedback,
  onFinish,
}: {
  active: boolean;
  keyboardVisible: boolean;
  canFinish: boolean;
  controlsRef?: Ref<View>;
  onImportPendingChange?: (pending: boolean) => void;
  uploadFeedback: ReactNode;
  onFinish: () => void;
}) {
  const { t } = useI18n();
  const { colors } = useMobileTheme();
  const style = useThemedStyles(styles);
  const [searchInput, setSearchInput] = useState("");
  const [query, setQuery] = useState("");
  const [selectedCategory, setSelectedCategory] = useState<string | null>(null);
  const [hasImported, setHasImported] = useState(false);
  const [admittedArtworkFeeds, setAdmittedArtworkFeeds] = useState<
    ReadonlySet<string>
  >(() => new Set());
  const isOnline = useSyncExternalStore(subscribeOnline, isOnlineSnapshot);
  const scopeKey = useActiveMobilePersistenceScopeKey();
  const options = { scopeKey, enabled: active && !!scopeKey };
  const catalog = readCatalog();
  const search = usePodcastSearch(query, {
    ...options,
    category: selectedCategory,
    limit: PODCAST_DISCOVERY_LIMIT,
  });
  const subscriptions = useMobilePodcastSubscriptions({
    ...options,
    synchronize: false,
  });
  const importer = usePodcastSubscriptionFileImport({
    enabled: options.enabled,
    refreshLibrary: subscriptions.refetch,
    presentation: "onboarding",
    onImported: () => setHasImported(true),
  });
  const { requests, submit } = usePodcastSubscribeRequests(options);
  const searchResults = query ? search.results : null;
  const items = useMemo(() => {
    if (!searchResults) {
      const indices =
        catalog.categories.find(({ slug }) => slug === selectedCategory)
          ?.show_indices ?? catalog.all_show_indices;
      return indices.map((index) => catalog.shows[index]);
    }
    const seen = new Set<string>();
    return searchResults.filter(({ rss_url }) => {
      const url = rss_url?.trim();
      if (!url || seen.has(url)) return false;
      seen.add(url);
      return true;
    });
  }, [catalog, searchResults, selectedCategory]);
  const subscribed = useMemo(
    () => new Set(subscriptions.feeds.map((feed) => feed.rss_url?.trim())),
    [subscriptions.feeds],
  );
  const subscriptionStateKnown =
    subscriptions.hasLoaded && !subscriptions.hasError;
  const { failure } = search;

  useEffect(() => {
    if (active && query && failure) {
      reportMobileActionFailure(failure, {
        operation: "podcast.discovery.search",
      });
    }
  }, [active, failure, query]);

  const onViewableItemsChanged = useCallback(
    ({ viewableItems }: { viewableItems: { item: SetupPodcast }[] }) => {
      // Admit artwork on first view without resetting it when a row leaves the viewport.
      setAdmittedArtworkFeeds((previous) => {
        let next: Set<string> | undefined;
        for (const { item } of viewableItems) {
          const key = podcastKey(item);
          if (!previous.has(key)) (next ??= new Set(previous)).add(key);
        }
        return next ?? previous;
      });
    },
    [],
  );

  const changeQuery = (next: string) => {
    if (next === query) return;
    setQuery(next);
    setAdmittedArtworkFeeds(new Set());
  };
  const selectCategory = (slug: string | null) => {
    if (slug === selectedCategory) return;
    setSelectedCategory(slug);
    // Browse the new category locally; keep the text for an explicit search.
    setQuery("");
    setAdmittedArtworkFeeds(new Set());
  };

  const subscribeTo = useCallback(
    async (rssUrl: string, title: string) => {
      const isCurrent = authService.captureRuntimeGuard();
      try {
        if (await submit(rssUrl, title))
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
      }
    },
    [submit, t],
  );

  const renderItem = useCallback(
    ({ item }: ListRenderItemInfo<SetupPodcast>) => {
      const rssUrl = item.rss_url.trim();
      const request = requests.get(rssUrl);
      const completed =
        Boolean(request) ||
        subscribed.has(rssUrl) ||
        (!subscriptionStateKnown && item.is_subscribed);
      return (
        <View style={style.row}>
          <PodcastArtworkImage
            uris={
              admittedArtworkFeeds.has(podcastKey(item))
                ? resolvePodcastArtworkImageUrls(item, resolveAssetUrl)
                : undefined
            }
            cacheOnly={!active || !isOnline}
            showFallbackUntilDisplay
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
            pending={request === null}
            disabled={!options.enabled}
            onPress={() => void subscribeTo(rssUrl, item.title)}
          />
        </View>
      );
    },
    [
      active,
      admittedArtworkFeeds,
      isOnline,
      options.enabled,
      requests,
      style,
      subscribeTo,
      subscribed,
      subscriptionStateKnown,
    ],
  );
  const unavailable = !!query && (search.hasError || search.isPaused);
  const mayFinish =
    canFinish ||
    hasImported ||
    Array.from(requests.values()).some((receipt) => receipt !== null) ||
    subscriptions.feeds.length > 0;
  const importPending = importer.pending || importer.result !== null;
  useLayoutEffect(() => {
    onImportPendingChange?.(importPending);
  }, [importPending, onImportPendingChange]);

  return (
    <View style={style.list}>
      <View ref={controlsRef} collapsable={false}>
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
              accessibilityLabel={t(
                "navigation:dashboard.setup.searchPodcasts",
              )}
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
            disabled={!options.enabled || importPending}
            onPress={importer.start}
          />
        </View>
        <PodcastDiscoveryCategories
          categories={catalog.categories}
          selectedSlug={selectedCategory}
          onSelect={selectCategory}
          style={style.categories}
        />
      </View>
      <FlatList
        key={`${selectedCategory ?? ""}:${query}`}
        style={style.list}
        contentContainerStyle={style.listContent}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        data={items}
        renderItem={renderItem}
        keyExtractor={podcastKey}
        initialNumToRender={8}
        windowSize={7}
        onViewableItemsChanged={onViewableItemsChanged}
        viewabilityConfig={artworkViewability}
        testID="mobile-home-setup-podcast-list"
        ListEmptyComponent={
          <View style={style.status}>
            {query && (!scopeKey || search.isLoading) ? (
              <ActivityIndicator
                accessibilityLabel={t("common:status.loading")}
                color={colors.text.secondary}
              />
            ) : unavailable ? (
              <>
                <Text style={style.statusText}>
                  {t(
                    search.errorCode === "discovery_rate_limited"
                      ? "podcast:discovery.rateLimited"
                      : "podcast:discovery.unavailableMessage",
                  )}
                </Text>
                <TouchableOpacity
                  accessibilityRole="button"
                  style={style.smallAction}
                  onPress={() => void search.refetch()}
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
            accessibilityState={{ disabled: importPending }}
            disabled={importPending}
            style={[
              style.finish,
              !mayFinish && style.finishLater,
              importPending && style.muted,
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
