import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  Text,
  View,
} from "react-native";
import type { PanGesture } from "react-native-gesture-handler";
import { message } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import { RotateCw } from "lucide-react-native";
import type {
  InspectorSourceData,
  StandaloneLookupState,
} from "@lumoralingo/shared";
import { DeviceDictionaryBody } from "../../components/DeviceDictionaryBody";
import DictionaryResults from "../../components/DictionaryResults";
import { useDictionaryTabs } from "../../components/useDictionaryTabs";
import { StyledPressable } from "../../components/ui/StyledPressable";
import {
  MobileTopTabPager,
  type MobileTopTabLayout,
} from "../../components/ui/MobileTopTabPager";
import { showNativeNotice } from "../../components/ui/nativeNotice";
import { createThemedStyles } from "../../theme/mobileTheme";
import { radiusTokens } from "../../styles/tokens";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../theme/mobileThemeContext";

export type StandaloneDictionarySelection = {
  id: string | null;
  native: boolean;
};

type Props = {
  state: StandaloneLookupState;
  onLookup: (word: string) => void;
  onRetry: () => void;
  onRetire: () => void;
  availableHeight?: number;
  onActiveSourceChange?: (source: StandaloneDictionarySelection) => void;
  onNativeScroll?: (sourceId: string, offset: number) => void;
  onInteractionStart?: () => void;
  showDictionary?: boolean;
  renderLayout?: (parts: MobileTopTabLayout) => React.ReactNode;
};

const EMPTY_SOURCES: InspectorSourceData[] = [];
const FALLBACK_TABS = ["dictionary"];
const isLocalSource = (source: InspectorSourceData | undefined) =>
  Boolean(
    source?.found &&
    source.body?.kind === "html" &&
    source.source?.origin === "device" &&
    source.revision,
  );

/** Keep one local publisher alive in its pager slot. Native pages own their
 * scrolling; structured results never wrap a native viewer in a ScrollView. */
export function StandaloneDictionaryResults({
  state,
  onLookup,
  onRetry,
  onRetire,
  availableHeight,
  onActiveSourceChange,
  onNativeScroll,
  onInteractionStart,
  showDictionary = true,
  renderLayout,
}: Props) {
  const { t } = useI18n();
  const { colors } = useMobileTheme();
  const styles = useThemedStyles(themedStyles);
  const [scrollOffsets] = useState(() => new Map<string, number>());
  const allSources = state.dictionary.data?.sources ?? EMPTY_SOURCES;
  // Do not advertise a source before it finds a match: provisional titles
  // otherwise flash and disappear on a miss. The shared loading state covers
  // pending reads; supplied results and actionable failures remain visible.
  const sources = useMemo(
    () =>
      allSources.filter(
        (source) =>
          source.found ||
          source.status === "error" ||
          source.status === "unavailable",
      ),
    [allSources],
  );
  const tabs = useMemo(
    () =>
      sources.map((source) => ({
        key: source.sourceId,
        label: source.displayName,
        busy: source.status === "pending",
      })),
    [sources],
  );
  const tabIds = useMemo(
    () =>
      sources.length ? sources.map((source) => source.sourceId) : FALLBACK_TABS,
    [sources],
  );
  const { activeTab, retainedTabs, selectTab } = useDictionaryTabs(tabIds);
  const source = sources.find((item) => item.sourceId === activeTab);
  const activeSourceId = source?.sourceId ?? null;
  const activeSourceIsNative = isLocalSource(source);
  useLayoutEffect(() => {
    onActiveSourceChange?.({
      id: activeSourceId,
      native: activeSourceIsNative,
    });
  }, [activeSourceId, activeSourceIsNative, onActiveSourceChange]);
  const [retainedLocalId, setRetainedLocalId] = useState<string | null>(() =>
    isLocalSource(source) ? source!.sourceId : null,
  );
  useLayoutEffect(() => {
    // Visiting a remote/structured page must not destroy the last local DOM.
    // A different local source replaces it: never keep multiple native viewers.
    const next = isLocalSource(source)
      ? source!.sourceId
      : sources.some(
            (item) => item.sourceId === retainedLocalId && isLocalSource(item),
          )
        ? retainedLocalId
        : null;
    if (next !== retainedLocalId) setRetainedLocalId(next);
  }, [retainedLocalId, source, sources]);
  const failed = Boolean(state.dictionary.data?.refreshFailed);
  const catalogFailed =
    !source &&
    (failed || state.dictionary.data?.dictionaryState === "unavailable");
  const failureKey =
    failed && state.dictionary.data?.found
      ? "dictionary:lookup.sourceFailed"
      : source?.status === "error" || catalogFailed
        ? "dictionary:cache.readFailed"
        : source?.status === "unavailable"
          ? "dictionary:linked.sourceUnavailable"
          : null;
  const noticedFailure = useRef({ epoch: state.epoch, key: "" });
  useEffect(() => {
    if (noticedFailure.current.epoch !== state.epoch)
      noticedFailure.current = { epoch: state.epoch, key: "" };
    if (state.dictionary.pending) {
      // A retry is a new explicit attempt; don't announce retained failure
      // state while that attempt is still running.
      noticedFailure.current.key = "";
      return;
    }
    if (!failureKey || noticedFailure.current.key === failureKey) return;
    noticedFailure.current.key = failureKey;
    showNativeNotice({
      message: message(failureKey),
      tone: "warning",
      dedupeKey: `standalone:dictionary:${state.epoch}:${failureKey}`,
    });
  }, [failureKey, state.dictionary.pending, state.epoch]);
  const renderSource = useCallback(
    (
      source: InspectorSourceData | undefined,
      minimumHeight?: number,
      swipeGesture?: PanGesture,
    ) => {
      const sourceFailed =
        source?.status === "error" || source?.status === "unavailable";
      const catalogFailed =
        !source &&
        (failed || state.dictionary.data?.dictionaryState === "unavailable");
      const definitions =
        source?.found && source.entries.length ? (
          <DictionaryResults
            variant="card"
            compact
            word={state.text}
            source={source.displayName}
            entries={source.entries}
            onLookupTerm={onLookup}
          />
        ) : null;
      return source?.found &&
        source.body?.kind === "html" &&
        source.source?.origin === "device" &&
        source.revision ? (
        <View
          style={[
            styles.localInset,
            minimumHeight !== undefined && { flex: 0, height: minimumHeight },
          ]}
        >
          <View style={styles.localCard}>
            <DeviceDictionaryBody
              key={`${source.sourceId}:${source.revision}`}
              installationId={source.source.installationId}
              revision={source.revision}
              body={source.body}
              query={state.text}
              onLookupTerm={onLookup}
              onClose={onRetire}
              scrollOffsets={scrollOffsets}
              onInteractionStart={onInteractionStart}
              horizontalGesture={
                minimumHeight === undefined ? undefined : swipeGesture
              }
              onScrollOffset={(offset) =>
                onNativeScroll?.(source.sourceId, offset)
              }
            />
          </View>
        </View>
      ) : definitions ? (
        minimumHeight === undefined ? (
          <ScrollView
            key={source?.sourceId}
            style={styles.root}
            contentContainerStyle={styles.definitions}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
          >
            {definitions}
          </ScrollView>
        ) : (
          <View style={[styles.definitions, { minHeight: minimumHeight }]}>
            {definitions}
          </View>
        )
      ) : (
        <View
          style={[
            styles.empty,
            minimumHeight !== undefined && {
              flex: 0,
              minHeight: minimumHeight,
            },
          ]}
          accessibilityLiveRegion="polite"
        >
          {source?.status === "pending" ||
          (!source && state.dictionary.pending) ? (
            <>
              <ActivityIndicator color={colors.text.primary} />
              <Text className="font-sans" style={styles.secondary}>
                {t("dictionary:status.lookingUp")}
              </Text>
            </>
          ) : (
            <>
              {!sourceFailed && !catalogFailed && (
                <Text className="font-sans" style={styles.emptyText}>
                  {t(
                    allSources.length > 0
                      ? "dictionary:lookup.noMatch"
                      : state.access !== "online"
                        ? "dictionary:lookup.noLocal"
                        : "dictionary:unavailable.description",
                  )}
                </Text>
              )}
              {(sourceFailed || catalogFailed || failed) && (
                <Pressable
                  accessibilityRole="button"
                  onPress={onRetry}
                  style={styles.retry}
                >
                  <Text className="font-sans" style={styles.action}>
                    {t("common:actions.retry")}
                  </Text>
                </Pressable>
              )}
            </>
          )}
        </View>
      );
    },
    [
      allSources.length,
      colors,
      failed,
      onLookup,
      onNativeScroll,
      onInteractionStart,
      onRetire,
      onRetry,
      scrollOffsets,
      state.access,
      state.dictionary.data?.dictionaryState,
      state.dictionary.pending,
      state.text,
      styles,
      t,
    ],
  );
  const renderPage = useCallback(
    (tab: string, minimumHeight?: number, swipeGesture?: PanGesture) => {
      const index = sources.findIndex((item) => item.sourceId === tab);
      const item = sources[index];
      if (!item) return null;
      if (isLocalSource(item) && tab !== retainedLocalId)
        return (
          <View
            style={[
              styles.localInset,
              minimumHeight !== undefined && { flex: 0, height: minimumHeight },
            ]}
          >
            <View style={styles.localCard} />
          </View>
        );
      const activeIndex = sources.findIndex(
        (candidate) => candidate.sourceId === activeTab,
      );
      if (
        !isLocalSource(item) &&
        !retainedTabs.includes(tab) &&
        Math.abs(index - activeIndex) > 1
      )
        return null;
      return renderSource(item, minimumHeight, swipeGesture);
    },
    [activeTab, renderSource, retainedLocalId, retainedTabs, sources, styles],
  );
  return (
    <View
      style={
        renderLayout || availableHeight === undefined
          ? styles.root
          : styles.flowRoot
      }
      testID="standalone-dictionary-results"
      collapsable={false}
    >
      <MobileTopTabPager
        tabs={tabs}
        activeTab={activeTab}
        onTabChange={selectTab}
        renderPage={renderPage}
        testIDPrefix="standalone-dictionary"
        mountAllPages
        availableHeight={availableHeight}
        renderLayout={(parts) => {
          const content = {
            ...parts,
            tabBar: showDictionary && sources.length ? parts.tabBar : null,
            viewport: !showDictionary
              ? null
              : sources.length
                ? parts.viewport
                : renderSource(undefined, availableHeight),
          };
          return renderLayout ? (
            renderLayout(content)
          ) : (
            <>
              {content.tabBar}
              {content.viewport}
            </>
          );
        }}
        tabBarAccessory={
          failed && source?.found ? (
            <StyledPressable
              accessibilityRole="button"
              accessibilityLabel={t("common:actions.retry")}
              accessibilityState={{
                disabled: state.dictionary.pending,
                busy: state.dictionary.pending,
              }}
              disabled={state.dictionary.pending}
              onPress={onRetry}
              style={[
                styles.sourceRetry,
                state.dictionary.pending && styles.disabled,
              ]}
            >
              <RotateCw size={18} color={colors.text.primary} />
            </StyledPressable>
          ) : undefined
        }
      />
    </View>
  );
}
const themedStyles = createThemedStyles(({ colors }) => ({
  root: { flex: 1, minHeight: 0 },
  flowRoot: { flex: 0, flexShrink: 0, minHeight: 0 },
  sourceRetry: {
    width: 44,
    height: 44,
    flexShrink: 0,
    alignItems: "center",
    justifyContent: "center",
  },
  disabled: { opacity: 0.4 },
  definitions: { paddingHorizontal: 12, paddingTop: 8, paddingBottom: 16 },
  localInset: {
    flex: 1,
    minHeight: 0,
    paddingHorizontal: 12,
    paddingTop: 8,
    paddingBottom: 16,
  },
  localCard: {
    flex: 1,
    minHeight: 0,
    backgroundColor: colors.surface.card,
    borderColor: colors.border.default,
    borderWidth: 1,
    borderRadius: radiusTokens.md,
    overflow: "hidden",
  },
  secondary: {
    flexShrink: 1,
    color: colors.text.secondary,
    fontSize: 14,
    lineHeight: 21,
  },
  empty: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    padding: 24,
    gap: 12,
  },
  emptyText: {
    color: colors.text.secondary,
    textAlign: "center",
    fontSize: 15,
    lineHeight: 23,
  },
  retry: { minHeight: 44, paddingHorizontal: 12, justifyContent: "center" },
  action: { color: colors.text.primary, fontSize: 14, fontWeight: "500" },
}));
