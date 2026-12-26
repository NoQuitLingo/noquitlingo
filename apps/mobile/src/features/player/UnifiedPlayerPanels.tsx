import {
  memo,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useI18n } from "@noquitlingo/i18n/react";
import {
  LegendList,
  type LegendListRef,
  type LegendListRenderItemProps,
} from "@legendapp/list/react-native";
import { podcastStylesByTheme } from "../../components/podcast/podcastStyles";
import { StateTransition } from "../../components/ui/StateTransition";
import {
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  Platform,
  Pressable,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { Bookmark, Flag, Plus, Scissors, Trash2 } from "lucide-react-native";

import { rgbaToken } from "../../styles/tokens";
import { extractCustomWordbookHighlights } from "../../utils/customWordbook";
import type { MobileTranscriptVisibility } from "./mobileUnifiedPlayerLayout";
import {
  type BookmarkedSentence,
  type LookupItem,
  type SegmentItem,
  type StudyBasketItem,
  type UnclearMark,
} from "./unifiedPlayerTypes";
import { HighlightedText } from "./unifiedPlayerUtils";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../theme/mobileThemeContext";
import { createThemedStyles } from "../../theme/mobileTheme";

const transcriptRowStyles = createThemedStyles(({ colors }) => ({
  base: {
    borderLeftWidth: 4,
  },
  active: {
    backgroundColor: colors.surface.card,
    borderLeftColor: colors.action.primaryBg,
  },
  inactive: {
    backgroundColor: "transparent",
    borderLeftColor: "transparent",
    opacity: 0.72,
  },
  focusInactive: { opacity: 0.8 },
  textWrap: {
    alignItems: "baseline",
    flexDirection: "row",
    flexWrap: "wrap",
  },
  playbackIndicator: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: colors.action.primaryBg,
  },
  hiddenPlaybackIndicator: {
    opacity: 0,
  },
  maskedTextFrame: {
    position: "relative",
  },
  maskedContent: {
    opacity: 0.78,
  },
  maskedContentBlurred: {
    filter: [{ blur: 4 }],
  },
  maskedContentFallback: {
    opacity: 0,
  },
  maskedVeil: {
    bottom: 0,
    left: 0,
    position: "absolute",
    right: 0,
    top: 0,
  },
  maskedVeilActive: {
    backgroundColor: rgbaToken(colors.surface.cardRgb, 0.16),
  },
  maskedVeilInactive: {
    backgroundColor: rgbaToken(colors.surface.canvasRgb, 0.16),
  },
}));

const playerControlStyles = createThemedStyles(({ colors }) => ({
  raised: {
    backgroundColor: colors.surface.raised,
  },
}));

type StudyBasketSection = "lookups" | "saved" | "unclear";
type StudyBasketEntry = LookupItem | BookmarkedSentence | UnclearMark;
type StudyBasketScrollPosition = {
  offset: number;
  anchor?: { key: string; viewOffset: number };
  endKey?: string;
};

// Owned by the player because native sheets can unmount their content on close.
export type StudyBasketDrawerState = {
  selectedSection?: StudyBasketSection;
  selectedItemKey?: string | null;
  scrollPositions?: Partial<
    Record<StudyBasketSection, StudyBasketScrollPosition>
  >;
};

const getBasketItemKey = (item: StudyBasketEntry) =>
  "key" in item ? item.key : item.id;
const BASKET_LIST_PADDING_TOP = 12;

const studyBasketDrawerStyles = createThemedStyles(({ colors, themeId }) => ({
  list: { flex: 1 },
  restoringList: { opacity: 0 },
  listContent: {
    paddingHorizontal: 12,
    paddingTop: BASKET_LIST_PADDING_TOP,
    paddingBottom: 20,
  },
  tabs: {
    flexDirection: "row",
    gap: 4,
    marginBottom: 4,
  },
  tab: {
    flexGrow: 1,
    flexShrink: 1,
    minWidth: 0,
    minHeight: 38,
    paddingHorizontal: 6,
    paddingVertical: 6,
    borderRadius: 10,
    borderCurve: "continuous",
    borderWidth: 1,
    borderColor: colors.border.default,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
  },
  tabSelected: {
    backgroundColor: colors.surface.raised,
    borderColor: colors.text.primary,
  },
  tabLabel: {
    flexShrink: 1,
    minWidth: 0,
    color: colors.text.secondary,
    fontSize: 12,
    fontWeight: "600",
    textAlign: "center",
  },
  tabLabelSelected: {
    color: colors.text.primary,
  },
  tabCount: {
    flexShrink: 0,
    borderRadius: 8,
    borderCurve: "continuous",
    paddingHorizontal: 5,
    paddingVertical: 2,
    backgroundColor: colors.surface.raised,
  },
  tabCountSelected: {
    backgroundColor: colors.action.primaryBg,
  },
  tabCountText: {
    color: colors.text.secondary,
    fontSize: 10,
    fontWeight: "600",
  },
  tabCountTextSelected: {
    color: colors.action.primaryFg,
  },
  emptyState: { padding: 20 },
  actionButton: {
    minHeight: 30,
    justifyContent: "center",
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 6,
    borderCurve: "continuous",
    backgroundColor: colors.surface.card,
    borderColor: colors.border.default,
    borderWidth: 1,
  },
  itemRow: {
    ...podcastStylesByTheme[themeId].STYLE_PODCAST_EPISODE_LIST_ROW,
    paddingHorizontal: 6,
    paddingVertical: 8,
  },
  itemRowSelected:
    podcastStylesByTheme[themeId].STYLE_PODCAST_EPISODE_LIST_ROW_CURRENT,
}));

const supportsNativeTranscriptBlur =
  Platform.OS !== "android" || Number(Platform.Version) >= 31;

function formatStudyBasketTime(seconds: number | undefined): string {
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds < 0) {
    return "0:00";
  }

  const totalSeconds = Math.floor(seconds);
  const minutes = Math.floor(totalSeconds / 60);
  const remainingSeconds = totalSeconds % 60;
  return `${minutes}:${String(remainingSeconds).padStart(2, "0")}`;
}

// Match Desktop's latest-first display without reordering persisted marks.
function sortStudyBasketUnclearMarks(marks: UnclearMark[]): UnclearMark[] {
  const toSafeNumber = (value: number | undefined) =>
    typeof value === "number" && Number.isFinite(value) ? value : 0;

  return [...marks].sort((a, b) => {
    const startA = toSafeNumber(a.startTime ?? a.markTime);
    const startB = toSafeNumber(b.startTime ?? b.markTime);
    if (startA !== startB) return startB - startA;

    const endA = toSafeNumber(a.endTime);
    const endB = toSafeNumber(b.endTime);
    if (endA !== endB) return endB - endA;

    const indexA = toSafeNumber(a.sentenceIndex);
    const indexB = toSafeNumber(b.sentenceIndex);
    if (indexA !== indexB) return indexB - indexA;

    if (a.id === b.id) return 0;
    return b.id < a.id ? -1 : 1;
  });
}

function EmptyBasketSection({ children }: { children: string }) {
  const styles = useThemedStyles(studyBasketDrawerStyles);
  return (
    <View style={styles.emptyState}>
      <Text className="text-text-secondary text-sm leading-5 text-center">
        {children}
      </Text>
    </View>
  );
}

export const StudyBasketDrawerContent = memo(function StudyBasketDrawerContent({
  retainedState,
  transcriptVisibility = "show",
  header,
  lookupItems,
  bookmarkedSentences,
  unclearMarks,
  onFocusLookup,
  onRemoveLookup,
  onFocusBookmark,
  onRemoveBookmark,
  onPlayUnclearMark,
  onRemoveUnclearMark,
}: {
  retainedState?: StudyBasketDrawerState;
  transcriptVisibility?: MobileTranscriptVisibility;
  header?: ReactNode;
  lookupItems: LookupItem[];
  bookmarkedSentences: BookmarkedSentence[];
  unclearMarks: UnclearMark[];
  onFocusLookup: (item: LookupItem) => void;
  onRemoveLookup: (key: string) => void;
  onFocusBookmark: (item: BookmarkedSentence) => void;
  onRemoveBookmark: (id: string) => void;
  onPlayUnclearMark: (mark: UnclearMark, playbackRate?: number) => void;
  onRemoveUnclearMark: (id: string) => void;
}) {
  const { formatter, t } = useI18n();
  const { colors } = useMobileTheme();
  const themedStudyBasketDrawerStyles = useThemedStyles(
    studyBasketDrawerStyles,
  );
  const localStateRef = useRef<StudyBasketDrawerState>({});
  const drawerState = retainedState ?? localStateRef.current;
  const [selectedSection, setSelectedSectionState] =
    useState<StudyBasketSection | null>(drawerState.selectedSection ?? null);
  const setSelectedSection = useCallback(
    (section: StudyBasketSection) => {
      drawerState.selectedSection = section;
      setSelectedSectionState(section);
    },
    [drawerState],
  );
  // Prefer collected content on entry, including when persisted data arrives late.
  // Once the learner chooses a tab, keep that choice even if it becomes empty.
  const activeSection =
    selectedSection ??
    (lookupItems.length > 0
      ? "lookups"
      : bookmarkedSentences.length > 0
        ? "saved"
        : unclearMarks.length > 0
          ? "unclear"
          : "lookups");
  const sortedUnclearMarks = useMemo(
    () => sortStudyBasketUnclearMarks(unclearMarks),
    [unclearMarks],
  );
  const sections: {
    key: StudyBasketSection;
    label: string;
    accessibleLabel: string;
    count: number;
  }[] = [
    {
      key: "lookups",
      label: t("player:basket.lookups"),
      accessibleLabel: t("player:basket.lookupsCount", {
        count: formatter.formatNumber(lookupItems.length),
      }),
      count: lookupItems.length,
    },
    {
      key: "saved",
      label: t("player:basket.saved"),
      accessibleLabel: t("player:basket.savedSentencesCount", {
        count: formatter.formatNumber(bookmarkedSentences.length),
      }),
      count: bookmarkedSentences.length,
    },
    {
      key: "unclear",
      label: t("player:basket.unclearMarks"),
      accessibleLabel: t("player:basket.unclearMarksCount", {
        count: formatter.formatNumber(unclearMarks.length),
      }),
      count: unclearMarks.length,
    },
  ];
  const [selectedItemKey, setSelectedItemKeyState] = useState<string | null>(
    drawerState.selectedItemKey ?? null,
  );
  const setSelectedItemKey = useCallback(
    (key: string | null) => {
      drawerState.selectedItemKey = key;
      setSelectedItemKeyState(key);
      setSelectedSection(activeSection);
    },
    [activeSection, drawerState, setSelectedSection],
  );
  const activeItems =
    activeSection === "lookups"
      ? lookupItems
      : activeSection === "saved"
        ? bookmarkedSentences
        : sortedUnclearMarks;
  const listRef = useRef<LegendListRef>(null);
  const listHeaderSizeRef = useRef(0);
  const savedPosition = drawerState.scrollPositions?.[activeSection];
  const lastItem = activeItems.at(-1);
  const lastItemKey = lastItem && getBasketItemKey(lastItem);
  const sameListEnd = Boolean(
    lastItemKey && savedPosition?.endKey === lastItemKey,
  );
  const getSavedAnchor = useCallback(() => {
    const anchor = savedPosition?.anchor;
    if (!anchor) return undefined;
    const index = activeItems.findIndex(
      (item) => getBasketItemKey(item) === anchor.key,
    );
    if (index >= 0)
      return { index, viewOffset: anchor.viewOffset, viewPosition: 0 };
  }, [activeItems, savedPosition]);
  // LegendList measures the destination window directly. The anchor keeps
  // the same row in view even when preceding row heights are estimated.
  const [initialScroll] = useState(() => {
    if (!savedPosition?.offset || activeItems.length === 0) return;
    if (sameListEnd) return { initialScrollAtEnd: true };
    const anchor = getSavedAnchor();
    return anchor
      ? { initialScrollIndex: anchor }
      : { initialScrollOffset: savedPosition.offset };
  });
  const [restoringOnOpen, setRestoringOnOpen] = useState(
    Boolean(initialScroll),
  );
  const onListLoad = useCallback(() => setRestoringOnOpen(false), []);
  const onListMetricsChange = useCallback(
    ({ headerSize }: { headerSize: number }) => {
      listHeaderSizeRef.current = headerSize;
    },
    [],
  );
  const previousSectionRef = useRef(activeSection);
  useLayoutEffect(() => {
    if (previousSectionRef.current === activeSection) return;
    previousSectionRef.current = activeSection;
    const list = listRef.current;
    if (!list) return;
    const anchor = getSavedAnchor();
    if (sameListEnd) {
      void list.scrollToEnd({ animated: false });
    } else if (anchor) {
      void list.scrollToIndex({ ...anchor, animated: false });
    } else {
      void list.scrollToOffset({
        offset: savedPosition?.offset ?? 0,
        animated: false,
      });
    }
  }, [activeSection, getSavedAnchor, sameListEnd, savedPosition]);
  const onListScroll = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      if (restoringOnOpen) return;
      const { contentOffset, contentSize, layoutMeasurement } =
        event.nativeEvent;
      const offset = Math.max(0, contentOffset.y);
      const list = listRef.current?.getState();
      const index = list?.start ?? -1;
      const entry = activeItems[index];
      const position = entry ? list?.positionAtIndex(index) : undefined;
      const anchor =
        offset > 0 && entry && position !== undefined
          ? {
              key: getBasketItemKey(entry),
              viewOffset:
                BASKET_LIST_PADDING_TOP +
                listHeaderSizeRef.current +
                position -
                offset,
            }
          : undefined;
      const endKey =
        offset > 0 &&
        contentSize.height - layoutMeasurement.height - offset <= 1
          ? lastItemKey
          : undefined;
      drawerState.selectedSection = activeSection;
      drawerState.scrollPositions ??= {};
      drawerState.scrollPositions[activeSection] = { offset, anchor, endKey };
    },
    [activeItems, activeSection, drawerState, lastItemKey, restoringOnOpen],
  );
  const [revealedUnclearMarkIds, setRevealedUnclearMarkIds] = useState(
    () => new Set<string>(),
  );

  useEffect(() => {
    if (transcriptVisibility === "mask") {
      setRevealedUnclearMarkIds(new Set());
    }
  }, [transcriptVisibility]);

  const toggleUnclearTranscript = useCallback((id: string) => {
    setRevealedUnclearMarkIds((previous) => {
      const next = new Set(previous);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  }, []);

  const renderLookup = useCallback(
    ({ item }: LegendListRenderItemProps<LookupItem>) => {
      const selectionKey = `lookup:${item.key}`;
      const selected = selectedItemKey === selectionKey;
      return (
        <TouchableOpacity
          key={item.key}
          accessibilityLabel={t("player:basket.openLookupA11y", {
            text: item.text,
          })}
          accessibilityRole="button"
          accessibilityState={{ selected }}
          activeOpacity={0.82}
          style={[
            themedStudyBasketDrawerStyles.itemRow,
            selected ? themedStudyBasketDrawerStyles.itemRowSelected : null,
          ]}
          testID={`study-basket-lookup-${item.key}`}
          onPress={() => {
            setSelectedItemKey(selectionKey);
            onFocusLookup(item);
          }}
        >
          <View className="flex-row items-start justify-between gap-2">
            <View className="flex-1 min-w-0">
              <Text
                className="text-text-primary text-sm font-medium"
                numberOfLines={1}
              >
                {item.text}
              </Text>
              <Text
                className="text-text-muted text-[10px] mt-1"
                numberOfLines={2}
              >
                {item.sentence || t("player:basket.noContextSentence")}
              </Text>
            </View>
            <TouchableOpacity
              accessibilityLabel={t("player:basket.removeLookupA11y", {
                text: item.text,
              })}
              accessibilityRole="button"
              className="h-8 w-8 items-center justify-center"
              hitSlop={6}
              onPress={(event) => {
                event?.stopPropagation();
                if (selected) setSelectedItemKey(null);
                onRemoveLookup(item.key);
              }}
            >
              <Trash2 size={14} color={colors.text.muted} />
            </TouchableOpacity>
          </View>
        </TouchableOpacity>
      );
    },
    [
      selectedItemKey,
      setSelectedItemKey,
      onFocusLookup,
      onRemoveLookup,
      themedStudyBasketDrawerStyles,
      colors,
      t,
    ],
  );

  const renderSaved = useCallback(
    ({ item }: LegendListRenderItemProps<BookmarkedSentence>) => {
      const selectionKey = `sentence:${item.id}`;
      const selected = selectedItemKey === selectionKey;
      return (
        <TouchableOpacity
          key={item.id}
          accessibilityLabel={t("player:basket.openSentenceA11y", {
            text: item.text,
          })}
          accessibilityRole="button"
          accessibilityState={{ selected }}
          activeOpacity={0.82}
          style={[
            themedStudyBasketDrawerStyles.itemRow,
            selected ? themedStudyBasketDrawerStyles.itemRowSelected : null,
          ]}
          testID={`study-basket-saved-${item.id}`}
          onPress={() => {
            setSelectedItemKey(selectionKey);
            onFocusBookmark(item);
          }}
        >
          <View className="flex-row items-start justify-between gap-2">
            <Text className="flex-1 text-text-primary text-sm leading-5">
              {item.text}
            </Text>
            <TouchableOpacity
              accessibilityLabel={t("player:basket.removeSentenceA11y", {
                text: item.text,
              })}
              accessibilityRole="button"
              className="h-8 w-8 items-center justify-center"
              hitSlop={6}
              onPress={(event) => {
                event?.stopPropagation();
                if (selected) setSelectedItemKey(null);
                onRemoveBookmark(item.id);
              }}
            >
              <Trash2 size={14} color={colors.text.muted} />
            </TouchableOpacity>
          </View>
        </TouchableOpacity>
      );
    },
    [
      selectedItemKey,
      setSelectedItemKey,
      onFocusBookmark,
      onRemoveBookmark,
      themedStudyBasketDrawerStyles,
      colors,
      t,
    ],
  );

  const renderUnclear = useCallback(
    ({ item: mark }: LegendListRenderItemProps<UnclearMark>) => {
      const selectionKey = `unclear:${mark.id}`;
      const selected = selectedItemKey === selectionKey;
      const showTranscript =
        transcriptVisibility === "show" || revealedUnclearMarkIds.has(mark.id);
      const timeLabel = formatStudyBasketTime(mark.markTime);
      const play = (playbackRate = 1) => {
        setSelectedItemKey(selectionKey);
        onPlayUnclearMark(mark, playbackRate);
      };

      return (
        <TouchableOpacity
          key={mark.id}
          accessibilityLabel={t("player:basket.playMarkA11y", {
            time: timeLabel,
          })}
          accessibilityRole="button"
          accessibilityState={{ selected }}
          activeOpacity={0.9}
          style={[
            themedStudyBasketDrawerStyles.itemRow,
            selected ? themedStudyBasketDrawerStyles.itemRowSelected : null,
          ]}
          testID={`study-basket-unclear-${mark.id}`}
          onPress={() => play()}
        >
          <View className="flex-row items-center justify-between gap-2">
            <View className="flex-1 flex-row flex-wrap items-center gap-2">
              <Text className="text-text-primary text-xs font-mono font-semibold">
                {timeLabel}
              </Text>
              {(mark.markCount ?? 1) > 1 ? (
                <Text className="text-text-muted text-[11px]">
                  {t("player:basket.markCount", {
                    count: formatter.formatNumber(mark.markCount ?? 1),
                  })}
                </Text>
              ) : null}
              {(mark.jumpCount ?? 0) > 0 ? (
                <Text className="text-text-muted text-[11px]">
                  {t("player:basket.jumpCount", {
                    count: formatter.formatNumber(mark.jumpCount ?? 0),
                  })}
                </Text>
              ) : null}
            </View>
            <TouchableOpacity
              accessibilityLabel={t("player:basket.removeMarkA11y", {
                time: timeLabel,
              })}
              accessibilityRole="button"
              className="h-8 w-8 items-center justify-center"
              hitSlop={6}
              onPress={(event) => {
                event?.stopPropagation();
                if (selected) setSelectedItemKey(null);
                onRemoveUnclearMark(mark.id);
              }}
            >
              <Trash2 size={14} color={colors.text.muted} />
            </TouchableOpacity>
          </View>

          {showTranscript ? (
            <Text className="mt-1 text-text-primary text-sm leading-5">
              {mark.text || t("player:basket.noTranscriptText")}
            </Text>
          ) : (
            <Text className="mt-1 text-text-muted text-xs">
              {t("player:transcript.showWhenNeeded")}
            </Text>
          )}

          <View className="mt-2 flex-row flex-wrap items-center gap-1.5">
            <TouchableOpacity
              accessibilityLabel={t("player:basket.replayMarkA11y", {
                time: timeLabel,
              })}
              accessibilityRole="button"
              className="rounded border border-border-default px-2 py-1"
              hitSlop={7}
              style={themedStudyBasketDrawerStyles.actionButton}
              testID={`study-basket-unclear-play-${mark.id}`}
              onPress={(event) => {
                event?.stopPropagation();
                play();
              }}
            >
              <Text className="text-text-secondary text-[11px]">
                {t("player:actions.play")}
              </Text>
            </TouchableOpacity>
            {[0.8, 0.6].map((playbackRate) => (
              <TouchableOpacity
                key={playbackRate}
                accessibilityLabel={t("player:basket.replayMarkRateA11y", {
                  time: timeLabel,
                  rate: t("player:basket.rate", {
                    rate: formatter.formatNumber(playbackRate),
                  }),
                })}
                accessibilityRole="button"
                className="rounded border border-border-default px-2 py-1"
                hitSlop={7}
                style={themedStudyBasketDrawerStyles.actionButton}
                onPress={(event) => {
                  event?.stopPropagation();
                  play(playbackRate);
                }}
              >
                <Text className="text-text-secondary text-[11px]">
                  {t("player:basket.rate", {
                    rate: formatter.formatNumber(playbackRate),
                  })}
                </Text>
              </TouchableOpacity>
            ))}
            {transcriptVisibility === "mask" ? (
              <TouchableOpacity
                accessibilityLabel={t(
                  showTranscript
                    ? "player:transcript.hideUnclear"
                    : "player:transcript.showUnclear",
                )}
                accessibilityRole="button"
                className="rounded border border-border-default px-2 py-1"
                hitSlop={7}
                style={themedStudyBasketDrawerStyles.actionButton}
                onPress={(event) => {
                  event?.stopPropagation();
                  toggleUnclearTranscript(mark.id);
                }}
              >
                <Text className="text-text-secondary text-[11px]">
                  {showTranscript
                    ? t("player:transcript.mask")
                    : t("player:transcript.show")}
                </Text>
              </TouchableOpacity>
            ) : null}
          </View>
        </TouchableOpacity>
      );
    },
    [
      selectedItemKey,
      setSelectedItemKey,
      transcriptVisibility,
      revealedUnclearMarkIds,
      onPlayUnclearMark,
      onRemoveUnclearMark,
      toggleUnclearTranscript,
      themedStudyBasketDrawerStyles,
      colors,
      formatter,
      t,
    ],
  );

  const listProps = {
    ref: listRef,
    testID: "study-basket-list",
    style: [
      themedStudyBasketDrawerStyles.list,
      restoringOnOpen && themedStudyBasketDrawerStyles.restoringList,
    ],
    contentContainerStyle: themedStudyBasketDrawerStyles.listContent,
    pointerEvents: restoringOnOpen ? ("none" as const) : undefined,
    accessibilityElementsHidden: restoringOnOpen,
    importantForAccessibility: restoringOnOpen
      ? ("no-hide-descendants" as const)
      : undefined,
    ...initialScroll,
    onLoad: onListLoad,
    onMetricsChange: onListMetricsChange,
    onScroll: onListScroll,
    scrollEventThrottle: 16,
    drawDistance: 160,
    keyExtractor: getBasketItemKey,
    ListHeaderComponent: (
      <>
        {header}
        <View
          accessibilityRole="tablist"
          style={themedStudyBasketDrawerStyles.tabs}
        >
          {sections.map((section) => {
            const selected = activeSection === section.key;
            return (
              <TouchableOpacity
                key={section.key}
                accessibilityRole="tab"
                accessibilityLabel={section.accessibleLabel}
                accessibilityState={{ selected }}
                onPress={() => setSelectedSection(section.key)}
                hitSlop={3}
                style={[
                  themedStudyBasketDrawerStyles.tab,
                  selected && themedStudyBasketDrawerStyles.tabSelected,
                ]}
              >
                <Text
                  style={[
                    themedStudyBasketDrawerStyles.tabLabel,
                    selected && themedStudyBasketDrawerStyles.tabLabelSelected,
                  ]}
                  numberOfLines={1}
                >
                  {section.label}
                </Text>
                <View
                  style={[
                    themedStudyBasketDrawerStyles.tabCount,
                    selected && themedStudyBasketDrawerStyles.tabCountSelected,
                  ]}
                >
                  <Text
                    style={[
                      themedStudyBasketDrawerStyles.tabCountText,
                      selected &&
                        themedStudyBasketDrawerStyles.tabCountTextSelected,
                    ]}
                  >
                    {formatter.formatNumber(section.count)}
                  </Text>
                </View>
              </TouchableOpacity>
            );
          })}
        </View>
      </>
    ),
  };

  if (activeSection === "lookups") {
    return (
      <LegendList<LookupItem>
        {...listProps}
        data={lookupItems}
        estimatedItemSize={56}
        extraData={renderLookup}
        renderItem={renderLookup}
        ListEmptyComponent={
          <EmptyBasketSection>
            {t("player:transcript.clickWordsHint")}
          </EmptyBasketSection>
        }
      />
    );
  }
  if (activeSection === "saved") {
    return (
      <LegendList<BookmarkedSentence>
        {...listProps}
        data={bookmarkedSentences}
        estimatedItemSize={56}
        extraData={renderSaved}
        renderItem={renderSaved}
        ListEmptyComponent={
          <EmptyBasketSection>
            {t("player:basket.bookmarkHint")}
          </EmptyBasketSection>
        }
      />
    );
  }
  return (
    <LegendList<UnclearMark>
      {...listProps}
      data={sortedUnclearMarks}
      estimatedItemSize={120}
      extraData={renderUnclear}
      renderItem={renderUnclear}
      ListEmptyComponent={
        <EmptyBasketSection>{t("player:basket.markHint")}</EmptyBasketSection>
      }
    />
  );
});

function CollectedSentenceCard({
  item,
  activeWordbookSet,
  addToReviewPending,
  onAddToReview,
  onFocus,
  onRemove,
}: {
  item: StudyBasketItem | BookmarkedSentence;
  activeWordbookSet: Set<string>;
  addToReviewPending: boolean;
  onAddToReview: () => void;
  onFocus?: () => void;
  onRemove: () => void;
}) {
  const { formatter, t } = useI18n();
  const { nativeWindFallbacks, colors } = useMobileTheme();
  return (
    <View
      className="mb-2 bg-surface-raised border border-border-default rounded-lg p-2.5"
      style={nativeWindFallbacks.borderDefault}
    >
      <Text className="text-text-muted text-[10px] mb-1">
        {t("player:basket.timeRange", {
          start: formatter.formatNumber(Math.floor(item.startTime)),
          end: formatter.formatNumber(Math.floor(item.endTime)),
        })}
      </Text>
      <Text className="text-text-secondary text-xs mb-2" numberOfLines={2}>
        <HighlightedText
          highlights={extractCustomWordbookHighlights(
            item.text,
            activeWordbookSet,
          )}
          text={item.text}
        />
      </Text>
      <View className="flex-row flex-wrap gap-2">
        <TouchableOpacity
          className="px-2.5 py-1.5 rounded border"
          style={nativeWindFallbacks.infoSoft}
          disabled={addToReviewPending}
          onPress={onAddToReview}
          testID={`player-add-item-to-review-${item.id}`}
        >
          <Text className="text-action-info-bg text-[10px] font-bold uppercase">
            {t("player:actions.addToReview")}
          </Text>
        </TouchableOpacity>
        {onFocus ? (
          <TouchableOpacity
            className="px-2.5 py-1.5 rounded border"
            style={nativeWindFallbacks.primarySoft}
            onPress={onFocus}
            testID={`player-focus-item-${item.id}`}
          >
            <Text className="text-action-primary-bg text-[10px] font-bold uppercase">
              {t("player:actions.focus")}
            </Text>
          </TouchableOpacity>
        ) : null}
        <TouchableOpacity
          className="px-2.5 py-1.5 rounded bg-surface-canvas border border-border-default"
          style={nativeWindFallbacks.borderDefault}
          onPress={onRemove}
        >
          <View className="flex-row items-center">
            <Trash2 size={11} color={colors.text.muted} />
            <Text className="text-text-secondary text-[10px] font-bold uppercase ml-1">
              {t("player:actions.remove")}
            </Text>
          </View>
        </TouchableOpacity>
      </View>
    </View>
  );
}

export function StudyBasketPanel({
  studyBasket,
  bookmarkedSentencesCount,
  selectedSegmentBookmarked,
  activeWordbookSet,
  addToReviewPending,
  addCollectedToReviewPending,
  onAddSelectionToBasket,
  onToggleSelectedBookmark,
  onAddCollectedToReview,
  onAddItemToReview,
  onFocusItem,
  onClearStudyBasket,
  onRemoveStudyBasketItem,
}: {
  studyBasket: StudyBasketItem[];
  bookmarkedSentencesCount: number;
  selectedSegmentBookmarked: boolean;
  activeWordbookSet: Set<string>;
  addToReviewPending: boolean;
  addCollectedToReviewPending: boolean;
  onAddSelectionToBasket: () => void;
  onToggleSelectedBookmark: () => void;
  onAddCollectedToReview: () => void;
  onAddItemToReview: (item: StudyBasketItem) => void;
  onFocusItem?: (item: StudyBasketItem) => void;
  onClearStudyBasket: () => void;
  onRemoveStudyBasketItem: (id: string) => void;
}) {
  const { formatter, t } = useI18n();
  const { nativeWindFallbacks, colors } = useMobileTheme();
  const themedPlayerControlStyles = useThemedStyles(playerControlStyles);
  return (
    <View
      className="bg-surface-card border border-border-default rounded-xl p-4 mb-4"
      style={nativeWindFallbacks.borderDefault}
    >
      <View className="flex-row items-center justify-between mb-2">
        <Text className="text-text-primary font-semibold">
          {t("player:basket.shortTitle")}
        </Text>
        <Text className="text-text-muted text-xs">
          {t("player:basket.itemCount", {
            count: studyBasket.length,
            formattedCount: formatter.formatNumber(studyBasket.length),
          })}
        </Text>
      </View>
      <View className="flex-row flex-wrap gap-2 mb-3">
        <TouchableOpacity
          className="px-3 py-2 rounded-lg border"
          style={nativeWindFallbacks.primarySoft}
          onPress={onAddSelectionToBasket}
          testID="player-add-selection"
        >
          <View className="flex-row items-center">
            <Plus size={12} color={colors.text.primary} />
            <Text className="text-action-primary-bg text-xs font-bold uppercase ml-1">
              {t("player:actions.addSelection")}
            </Text>
          </View>
        </TouchableOpacity>
        <TouchableOpacity
          className="px-3 py-2 rounded-lg border bg-surface-raised border-border-default"
          style={
            selectedSegmentBookmarked
              ? nativeWindFallbacks.infoSoft
              : [
                  themedPlayerControlStyles.raised,
                  nativeWindFallbacks.borderDefault,
                ]
          }
          onPress={onToggleSelectedBookmark}
          testID="player-toggle-bookmark"
        >
          <View className="flex-row items-center">
            <StateTransition stateKey={selectedSegmentBookmarked}>
              <Bookmark
                size={12}
                color={
                  selectedSegmentBookmarked
                    ? colors.status.info
                    : colors.text.secondary
                }
              />
            </StateTransition>
            <Text
              className={`text-xs font-bold uppercase ml-1 ${
                selectedSegmentBookmarked
                  ? "text-action-info-bg"
                  : "text-text-secondary"
              }`}
            >
              {t(
                selectedSegmentBookmarked
                  ? "player:basket.saved"
                  : "player:basket.saveSentence",
              )}
            </Text>
          </View>
        </TouchableOpacity>
        {studyBasket.length > 0 || bookmarkedSentencesCount > 0 ? (
          <TouchableOpacity
            className="px-3 py-2 rounded-lg border"
            style={nativeWindFallbacks.infoSoft}
            disabled={addCollectedToReviewPending}
            onPress={onAddCollectedToReview}
            testID="player-add-all-to-review"
          >
            <Text className="text-action-info-bg text-xs font-bold uppercase">
              {t("player:actions.addAllToReview")}
            </Text>
          </TouchableOpacity>
        ) : null}
        {studyBasket.length > 0 ? (
          <TouchableOpacity
            className="px-3 py-2 rounded-lg bg-surface-raised border border-border-default"
            style={nativeWindFallbacks.borderDefault}
            onPress={onClearStudyBasket}
          >
            <Text className="text-text-secondary text-xs font-bold uppercase">
              {t("player:actions.clearBasket")}
            </Text>
          </TouchableOpacity>
        ) : null}
      </View>
      {studyBasket.map((item) => (
        <CollectedSentenceCard
          key={item.id}
          item={item}
          activeWordbookSet={activeWordbookSet}
          addToReviewPending={addToReviewPending}
          onAddToReview={() => onAddItemToReview(item)}
          onFocus={onFocusItem ? () => onFocusItem(item) : undefined}
          onRemove={() => onRemoveStudyBasketItem(item.id)}
        />
      ))}
    </View>
  );
}

export function SavedSentencesPanel({
  bookmarkedSentences,
  activeWordbookSet,
  addToReviewPending,
  onAddItemToReview,
  onFocusItem,
  onRemoveBookmark,
}: {
  bookmarkedSentences: BookmarkedSentence[];
  activeWordbookSet: Set<string>;
  addToReviewPending: boolean;
  onAddItemToReview: (item: BookmarkedSentence) => void;
  onFocusItem?: (item: BookmarkedSentence) => void;
  onRemoveBookmark: (id: string) => void;
}) {
  const { formatter, t } = useI18n();
  const { nativeWindFallbacks } = useMobileTheme();
  return (
    <View
      className="bg-surface-card border border-border-default rounded-xl p-4 mb-4"
      style={nativeWindFallbacks.borderDefault}
    >
      <View className="flex-row items-center justify-between mb-2">
        <Text className="text-text-primary font-semibold">
          {t("player:basket.savedSentences")}
        </Text>
        <Text className="text-text-muted text-xs">
          {t("player:basket.itemCount", {
            count: bookmarkedSentences.length,
            formattedCount: formatter.formatNumber(bookmarkedSentences.length),
          })}
        </Text>
      </View>
      <Text className="text-text-muted text-xs mb-3">
        {t("player:basket.keepHint")}
      </Text>
      {bookmarkedSentences.length === 0 ? (
        <Text className="text-text-muted text-sm">
          {t("player:basket.saveHint")}
        </Text>
      ) : null}
      {bookmarkedSentences.map((item) => (
        <CollectedSentenceCard
          key={item.id}
          item={item}
          activeWordbookSet={activeWordbookSet}
          addToReviewPending={addToReviewPending}
          onAddToReview={() => onAddItemToReview(item)}
          onFocus={onFocusItem ? () => onFocusItem(item) : undefined}
          onRemove={() => onRemoveBookmark(item.id)}
        />
      ))}
    </View>
  );
}

type UnifiedPlayerSegmentRowProps = {
  segment: SegmentItem;
  selected: boolean;
  playbackActive?: boolean;
  wordFocusEnabled?: boolean;
  collocationPreviewActive?: boolean;
  isBookmarked?: boolean;
  isClipped?: boolean;
  wordbookHighlights: Set<string>;
  transcriptVisibility: MobileTranscriptVisibility;
  transcriptRevealed?: boolean;
  onPress: (segment: SegmentItem) => void;
  onToggleBookmark?: (segment: SegmentItem) => void;
  onToggleClip?: (segment: SegmentItem) => void;
  renderText?: (
    segment: SegmentItem,
    selected: boolean,
    index: number,
    state: {
      playbackActive: boolean;
      focusReading: boolean;
      collocationPreviewActive: boolean;
      transcriptTextHidden: boolean;
      transcriptRevealed: boolean;
    },
  ) => ReactNode;
};

export const UnifiedPlayerSegmentRow = memo(function UnifiedPlayerSegmentRow({
  segment,
  selected,
  playbackActive,
  wordFocusEnabled = false,
  collocationPreviewActive,
  isBookmarked,
  isClipped,
  wordbookHighlights,
  transcriptVisibility,
  transcriptRevealed = false,
  onPress,
  onToggleBookmark,
  onToggleClip,
  renderText,
}: UnifiedPlayerSegmentRowProps) {
  const { formatter, t } = useI18n();
  const { nativeWindFallbacks, colors } = useMobileTheme();
  const themedTranscriptRowStyles = useThemedStyles(transcriptRowStyles);
  const transcriptMasked = transcriptVisibility === "mask";
  const transcriptVisible = !transcriptMasked || transcriptRevealed;
  const focusReading =
    wordFocusEnabled &&
    transcriptVisible &&
    Boolean(segment.timedSpans?.length);
  const renderedTranscriptText = renderText ? (
    renderText(segment, selected, segment.segmentIndex, {
      playbackActive: Boolean(playbackActive),
      focusReading,
      collocationPreviewActive: Boolean(
        collocationPreviewActive || transcriptRevealed,
      ),
      transcriptTextHidden: !transcriptVisible,
      transcriptRevealed: transcriptMasked && transcriptRevealed,
    })
  ) : (
    <Text
      testID={transcriptVisible ? undefined : "masked-transcript-text"}
      accessible={transcriptVisible ? undefined : false}
      selectable={transcriptVisible}
      className={`text-base leading-6 ${
        selected ? "text-text-primary" : "text-text-secondary"
      }`}
    >
      <HighlightedText highlights={wordbookHighlights} text={segment.text} />
    </Text>
  );

  return (
    <Pressable
      accessible={!transcriptVisible}
      accessibilityRole={!transcriptVisible ? "button" : undefined}
      accessibilityLabel={
        transcriptMasked && !transcriptVisible
          ? t("player:transcript.maskedSentence")
          : ""
      }
      accessibilityHint={
        transcriptMasked && !transcriptVisible
          ? t("player:transcript.revealSentence")
          : undefined
      }
      className="mb-1.5 px-3 py-2.5 rounded-lg"
      style={[
        themedTranscriptRowStyles.base,
        selected
          ? themedTranscriptRowStyles.active
          : themedTranscriptRowStyles.inactive,
        !selected && focusReading && themedTranscriptRowStyles.focusInactive,
      ]}
      onPress={() => onPress(segment)}
    >
      <View testID="transcript-timeline-slot" className="mb-0.5">
        <View
          testID="transcript-timeline-content"
          className="flex-row items-center justify-between gap-2"
        >
          <View className="flex-row items-center gap-2">
            <View
              testID="transcript-start-time"
              accessibilityElementsHidden={!transcriptVisible}
              importantForAccessibility={
                !transcriptVisible ? "no-hide-descendants" : "auto"
              }
              style={
                !transcriptVisible
                  ? supportsNativeTranscriptBlur
                    ? themedTranscriptRowStyles.maskedContentBlurred
                    : themedTranscriptRowStyles.maskedContentFallback
                  : undefined
              }
            >
              <Text
                className={`text-xs font-mono ${
                  selected
                    ? "text-action-primary-bg font-bold"
                    : "text-text-muted"
                }`}
              >
                {t("player:basket.timePoint", {
                  time: formatter.formatNumber(Math.floor(segment.startTime)),
                })}
              </Text>
            </View>
            {selected ? (
              <View
                testID="transcript-playback-indicator"
                accessible={false}
                style={[
                  themedTranscriptRowStyles.playbackIndicator,
                  transcriptMasked &&
                    themedTranscriptRowStyles.hiddenPlaybackIndicator,
                ]}
              />
            ) : null}
          </View>
          <View className="flex-row items-center gap-2">
            {selected ? (
              <View
                testID="transcript-end-time"
                accessibilityElementsHidden={!transcriptVisible}
                importantForAccessibility={
                  !transcriptVisible ? "no-hide-descendants" : "auto"
                }
                style={
                  !transcriptVisible
                    ? supportsNativeTranscriptBlur
                      ? themedTranscriptRowStyles.maskedContentBlurred
                      : themedTranscriptRowStyles.maskedContentFallback
                    : undefined
                }
              >
                <Text className="text-text-muted text-[10px] font-mono">
                  {t("player:basket.timePoint", {
                    time: formatter.formatNumber(Math.floor(segment.endTime)),
                  })}
                </Text>
              </View>
            ) : null}
            {selected && onToggleClip ? (
              <TouchableOpacity
                accessibilityRole="button"
                accessibilityLabel={t(
                  isClipped
                    ? "player:actions.removeClip"
                    : "player:actions.clipMoment",
                )}
                accessibilityState={{ selected: isClipped }}
                className="h-7 w-7 rounded-md border bg-surface-card border-border-default items-center justify-center"
                style={
                  isClipped
                    ? nativeWindFallbacks.primarySoft
                    : nativeWindFallbacks.borderDefault
                }
                onPress={(event) => {
                  event.stopPropagation();
                  onToggleClip(segment);
                }}
              >
                <Scissors
                  size={13}
                  color={
                    isClipped ? colors.action.primaryBg : colors.text.muted
                  }
                />
              </TouchableOpacity>
            ) : null}
            {onToggleBookmark ? (
              <TouchableOpacity
                accessibilityRole="button"
                accessibilityLabel={t(
                  isBookmarked
                    ? "player:actions.removeSavedSentence"
                    : "player:basket.saveSentence",
                )}
                className="h-7 w-7 rounded-md border border-border-default items-center justify-center"
                style={nativeWindFallbacks.borderDefault}
                onPress={(event) => {
                  event.stopPropagation();
                  onToggleBookmark(segment);
                }}
              >
                <StateTransition stateKey={isBookmarked}>
                  <Bookmark
                    size={13}
                    color={
                      isBookmarked ? colors.text.primary : colors.text.muted
                    }
                    fill={isBookmarked ? colors.text.primary : "none"}
                  />
                </StateTransition>
              </TouchableOpacity>
            ) : transcriptVisible && isBookmarked ? (
              <View
                accessible
                accessibilityRole="image"
                accessibilityLabel={t("player:basket.saved")}
              >
                <Bookmark
                  size={13}
                  color={colors.text.primary}
                  fill={colors.text.primary}
                />
              </View>
            ) : null}
          </View>
        </View>
      </View>

      <View
        testID="transcript-text-frame"
        accessibilityElementsHidden={!transcriptVisible}
        importantForAccessibility={
          transcriptVisible ? "auto" : "no-hide-descendants"
        }
        style={themedTranscriptRowStyles.maskedTextFrame}
      >
        <View
          testID="transcript-text-content"
          pointerEvents={transcriptVisible ? "auto" : "none"}
          style={[
            themedTranscriptRowStyles.textWrap,
            !transcriptVisible && themedTranscriptRowStyles.maskedContent,
            !transcriptVisible &&
              (supportsNativeTranscriptBlur
                ? themedTranscriptRowStyles.maskedContentBlurred
                : themedTranscriptRowStyles.maskedContentFallback),
          ]}
        >
          {renderedTranscriptText}
        </View>
        {!transcriptVisible ? (
          <View
            testID="masked-transcript-veil"
            pointerEvents="none"
            style={[
              themedTranscriptRowStyles.maskedVeil,
              selected
                ? themedTranscriptRowStyles.maskedVeilActive
                : themedTranscriptRowStyles.maskedVeilInactive,
            ]}
          />
        ) : null}
      </View>
    </Pressable>
  );
}, areUnifiedPlayerSegmentRowPropsEqual);

function areUnifiedPlayerSegmentRowPropsEqual(
  prev: UnifiedPlayerSegmentRowProps,
  next: UnifiedPlayerSegmentRowProps,
) {
  return (
    prev.segment === next.segment &&
    prev.selected === next.selected &&
    prev.playbackActive === next.playbackActive &&
    prev.wordFocusEnabled === next.wordFocusEnabled &&
    prev.collocationPreviewActive === next.collocationPreviewActive &&
    prev.isBookmarked === next.isBookmarked &&
    prev.isClipped === next.isClipped &&
    prev.wordbookHighlights === next.wordbookHighlights &&
    prev.transcriptVisibility === next.transcriptVisibility &&
    prev.transcriptRevealed === next.transcriptRevealed &&
    prev.onPress === next.onPress &&
    prev.onToggleBookmark === next.onToggleBookmark &&
    prev.onToggleClip === next.onToggleClip &&
    prev.renderText === next.renderText
  );
}
