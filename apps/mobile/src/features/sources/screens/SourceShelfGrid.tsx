import {
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type StyleProp,
  Text,
  View,
  type ViewStyle,
} from "react-native";
import { LegendList, type LegendListRef } from "@legendapp/list/react-native";
import {
  createContext,
  memo,
  type ReactElement,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
} from "react";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import { scheduleOnRN } from "react-native-worklets";
import type { SourceShelfItem, SourceType } from "@lumoralingo/api";
import { useI18n } from "@lumoralingo/i18n/react";

import { resolveSourceListCoverUrl } from "../sourceCoverUrl";
import { styles } from "./SourcesScreen.styles";
import { useThemedStyles } from "../../../theme/mobileThemeContext";
import { SourceShelfItemCard } from "./SourceShelfItemCard";
import { SourceShelfSkeletonRow } from "./SourceShelfSkeleton";

const SOURCE_SHELF_COLUMN_COUNT = 2;
const getShelfCoverKey = (
  item: SourceShelfItem,
  uri = resolveSourceListCoverUrl(item),
) => JSON.stringify([item.item_db_id, uri]);
const SOURCE_SWIPE_DISTANCE = 28;
const SOURCE_SWIPE_VELOCITY = 420;
const SOURCE_SWIPE_X_ACTIVATION = 7;
const SOURCE_SWIPE_Y_FAILURE = 28;

type SourceShelfRow = {
  items: SourceShelfItem[];
  key: number | string;
  shelfIdentity: string;
};

// LegendList publishes recycled data after committing its header. Context
// reaches retained rows in the selection commit, before that later publication.
const SelectedShelfContext = createContext<string | null>(null);
const getShelfRowKey = (row: SourceShelfRow) =>
  `${row.shelfIdentity}:${String(row.key)}`;

const LOADING_SHELF_ROWS: Omit<SourceShelfRow, "shelfIdentity">[] = [
  { key: "loading-0", items: [] },
  { key: "loading-1", items: [] },
];

type SourceShelfGridProps = {
  activeSourceType?: SourceType;
  contentContainerStyle?: StyleProp<ViewStyle>;
  emptyMessage?: string;
  emptyContent?: ReactElement;
  imageAuthToken: string | null;
  isLoading: boolean;
  items: SourceShelfItem[];
  loadingMessage?: string;
  shelfIdentity: string;
  initialScrollOffset?: number;
  ListHeaderComponent?: ReactElement | null;
  ListFooterComponent?: ReactElement | null;
  onEndReached?: () => void;
  onHorizontalSourceSwipe?: (releaseX: number) => void;
  onScrollOffsetChange?: (offsetY: number) => void;
  onSelectItem: (item: SourceShelfItem) => void;
};

export function SourceShelfGrid({
  activeSourceType,
  contentContainerStyle,
  emptyMessage,
  emptyContent,
  imageAuthToken,
  isLoading,
  items,
  loadingMessage,
  shelfIdentity,
  initialScrollOffset = 0,
  ListHeaderComponent,
  ListFooterComponent,
  onEndReached,
  onHorizontalSourceSwipe,
  onScrollOffsetChange,
  onSelectItem,
}: SourceShelfGridProps) {
  const themedStyles = useThemedStyles(styles);
  const { t } = useI18n();
  const resolvedEmptyMessage = emptyMessage ?? t("sources:library.empty.shelf");
  const resolvedLoadingMessage =
    loadingMessage ?? t("sources:library.loading.shelfItems");
  const listRef = useRef<LegendListRef>(null);
  const restoredOffsetRef = useRef<number | null>(null);
  // Never start an initial-scroll session against the empty/loading list: a
  // saved offset may lie beyond its skeleton. Restore it once real rows arrive.
  const legendListInitialScrollOffset = useRef(
    items.length > 0 && initialScrollOffset > 0
      ? initialScrollOffset
      : undefined,
  ).current;

  const restoreScrollOffset = useCallback(() => {
    if (initialScrollOffset <= 0 || items.length === 0) return;
    void listRef.current?.scrollToOffset({
      animated: false,
      offset: initialScrollOffset,
    });
  }, [items.length, initialScrollOffset]);

  const handleScroll = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      // Empty-list layout events must not overwrite a pending saved position.
      if (items.length === 0) return;
      onScrollOffsetChange?.(Math.max(event.nativeEvent.contentOffset.y, 0));
    },
    [items.length, onScrollOffsetChange],
  );

  const handleSelectItem = useCallback(
    (item: SourceShelfItem) => {
      const currentScroll = listRef.current?.getState?.().scroll;
      if (typeof currentScroll === "number") {
        onScrollOffsetChange?.(Math.max(currentScroll, 0));
      }
      onSelectItem(item);
    },
    [onScrollOffsetChange, onSelectItem],
  );

  const rows = useMemo(() => {
    if (isLoading && items.length === 0) {
      return LOADING_SHELF_ROWS.map((row) => ({ ...row, shelfIdentity }));
    }
    const nextRows: SourceShelfRow[] = [];
    for (
      let index = 0;
      index < items.length;
      index += SOURCE_SHELF_COLUMN_COUNT
    ) {
      const firstItem = items[index];
      if (!firstItem) continue;
      nextRows.push({
        items: items.slice(index, index + SOURCE_SHELF_COLUMN_COUNT),
        key: firstItem.item_db_id,
        shelfIdentity,
      });
    }
    return nextRows;
  }, [isLoading, items, shelfIdentity]);

  const renderItem = useCallback(
    ({ item: row }: { item: SourceShelfRow }) =>
      row.items.length === 0 ? (
        <SourceShelfSkeletonRow label={resolvedLoadingMessage} />
      ) : (
        <SourceShelfGridRow
          activeSourceType={activeSourceType}
          imageAuthToken={imageAuthToken}
          items={row.items}
          shelfIdentity={row.shelfIdentity}
          loadingMessage={resolvedLoadingMessage}
          onHorizontalSourceSwipe={onHorizontalSourceSwipe}
          onSelectItem={handleSelectItem}
        />
      ),
    [
      activeSourceType,
      handleSelectItem,
      imageAuthToken,
      onHorizontalSourceSwipe,
      resolvedLoadingMessage,
    ],
  );

  const renderEmpty = useCallback(
    () =>
      emptyContent ?? (
        <View style={themedStyles.emptyCard} className="px-4 py-5">
          <Text className="text-sm text-text-muted">
            {resolvedEmptyMessage}
          </Text>
        </View>
      ),
    [emptyContent, resolvedEmptyMessage, themedStyles],
  );

  useEffect(() => {
    if (initialScrollOffset <= 0 || items.length === 0) return;
    if (restoredOffsetRef.current === initialScrollOffset) return;
    restoredOffsetRef.current = initialScrollOffset;
    restoreScrollOffset();
  }, [items.length, initialScrollOffset, restoreScrollOffset]);

  return (
    <SelectedShelfContext.Provider value={shelfIdentity}>
      <LegendList
        ref={listRef}
        data={rows}
        testID="source-shelf-grid"
        extraData={shelfIdentity}
        keyExtractor={getShelfRowKey}
        renderItem={renderItem}
        ListEmptyComponent={renderEmpty}
        ListHeaderComponent={ListHeaderComponent}
        ListFooterComponent={ListFooterComponent}
        contentContainerStyle={[
          themedStyles.libraryListContent,
          contentContainerStyle,
        ]}
        // LegendList v3 treats even zero as an initial-scroll session. After a
        // paged shelf transitions through empty data, that session can leave its
        // recycled item layer at opacity 0 while the rows remain pressable.
        initialScrollOffset={legendListInitialScrollOffset}
        keyboardShouldPersistTaps="handled"
        // Search filtering reinserts rows; anchoring them makes the list header jump.
        maintainVisibleContentPosition={false}
        onEndReached={onEndReached}
        onEndReachedThreshold={0.6}
        onLoad={restoreScrollOffset}
        onScroll={handleScroll}
        scrollEventThrottle={16}
        recycleItems
        drawDistance={900}
        estimatedItemSize={250}
      />
    </SelectedShelfContext.Provider>
  );
}

type SourceShelfGridRowProps = {
  activeSourceType?: SourceType;
  imageAuthToken: string | null;
  items: SourceShelfItem[];
  shelfIdentity: string;
  loadingMessage: string;
  onHorizontalSourceSwipe?: (releaseX: number) => void;
  onSelectItem: (item: SourceShelfItem) => void;
};

const SourceShelfGridRow = memo(function SourceShelfGridRow({
  activeSourceType,
  imageAuthToken,
  items,
  shelfIdentity,
  loadingMessage,
  onHorizontalSourceSwipe,
  onSelectItem,
}: SourceShelfGridRowProps) {
  const selectedShelfIdentity = useContext(SelectedShelfContext);
  const themedStyles = useThemedStyles(styles);
  const horizontalSourceSwipeGesture = useMemo(
    () =>
      Gesture.Pan()
        .enabled(Boolean(onHorizontalSourceSwipe))
        .shouldCancelWhenOutside(false)
        .activeOffsetX([-SOURCE_SWIPE_X_ACTIVATION, SOURCE_SWIPE_X_ACTIVATION])
        .failOffsetY([-SOURCE_SWIPE_Y_FAILURE, SOURCE_SWIPE_Y_FAILURE])
        .onEnd(({ translationX, translationY, velocityX }) => {
          const horizontalDistance = Math.abs(translationX);
          if (horizontalDistance <= Math.abs(translationY)) return;
          if (
            horizontalDistance < SOURCE_SWIPE_DISTANCE &&
            Math.abs(velocityX) < SOURCE_SWIPE_VELOCITY
          ) {
            return;
          }
          const releaseX =
            horizontalDistance >= SOURCE_SWIPE_DISTANCE
              ? translationX
              : velocityX;
          if (onHorizontalSourceSwipe) {
            scheduleOnRN(onHorizontalSourceSwipe, releaseX);
          }
        }),
    [onHorizontalSourceSwipe],
  );

  if (shelfIdentity !== selectedShelfIdentity) {
    return <SourceShelfSkeletonRow label={loadingMessage} />;
  }

  return (
    <GestureDetector gesture={horizontalSourceSwipeGesture}>
      <View style={themedStyles.libraryGridRow}>
        {items.map((item) => (
          <SourceShelfItemCard
            activeSourceType={activeSourceType}
            imageAuthToken={imageAuthToken}
            item={item}
            key={getShelfCoverKey(item)}
            onSelectItem={onSelectItem}
          />
        ))}
        {items.length < SOURCE_SHELF_COLUMN_COUNT ? (
          <View style={themedStyles.libraryGridSpacer} />
        ) : null}
      </View>
    </GestureDetector>
  );
});
