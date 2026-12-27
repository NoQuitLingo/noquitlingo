import {
  Keyboard,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type StyleProp,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
  type ViewStyle,
} from "react-native";
import { LegendList } from "@legendapp/list/react-native";
import {
  createContext,
  memo,
  type ReactElement,
  type Ref,
  useImperativeHandle,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
} from "react";
import type { SourceShelfItem, SourceType } from "@noquitlingo/api";
import { useI18n } from "@noquitlingo/i18n/react";

import { resolveSourceListCoverUrl } from "../sourceCoverUrl";
import { styles } from "./SourcesScreen.styles";
import { useThemedStyles } from "../../../theme/mobileThemeContext";
import { SourceShelfItemCard } from "./SourceShelfItemCard";
import { SourceShelfSkeletonRow } from "./SourceShelfSkeleton";
import { BookCoverAnimationProvider } from "../../../components/library/BookCoverAnimation";
import {
  canRestoreOffset,
  ReadingAnchor,
  ReflowBoundary,
} from "../../../../modules/reading-end-anchor";
import { useLegendCoverGrid } from "../../../components/library/useCoverGridLayout";
import {
  getBookCoverIdentity,
  isVisibleCover,
} from "../components/bookModeLayout";
import {
  measureCoverView,
  type BookCoverRegistry,
  type MountedBookCover,
} from "../components/bookCoverAnchor";

const getShelfCoverKey = (
  item: SourceShelfItem,
  uri = resolveSourceListCoverUrl(item),
) => JSON.stringify([item.item_db_id, uri]);
type SourceShelfRow = {
  items: SourceShelfItem[];
  key: number | string;
  shelfIdentity: string;
  hasStatus?: boolean;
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
  fullPane?: boolean;
  coverRegistryRef?: Ref<BookCoverRegistry>;
  hiddenCoverIdentity?: string | null;
  interactive?: boolean;
  activeSourceType?: SourceType;
  contentContainerStyle?: StyleProp<ViewStyle>;
  emptyMessage?: string;
  emptyContent?: ReactElement;
  imageAuthToken: string | null;
  isLoading: boolean;
  items: SourceShelfItem[];
  menuItemId?: number | null;
  onToggleMenu?: (itemId: number | null) => void;
  onRequestRemove?: (item: SourceShelfItem) => void;
  loadingMessage?: string;
  shelfIdentity: string;
  searchQuery?: string;
  initialScrollOffset?: number;
  ListHeaderComponent?: ReactElement | null;
  ListFooterComponent?: ReactElement | null;
  onEndReached?: () => void;
  onScrollOffsetChange?: (offsetY: number) => void;
  onSelectItem: (item: SourceShelfItem) => void;
};

export function SourceShelfGrid(props: SourceShelfGridProps) {
  return (
    <BookCoverAnimationProvider>
      <SourceShelfGridContent {...props} />
    </BookCoverAnimationProvider>
  );
}

function SourceShelfGridContent({
  fullPane,
  coverRegistryRef,
  hiddenCoverIdentity,
  interactive = true,
  activeSourceType,
  contentContainerStyle,
  emptyMessage,
  emptyContent,
  imageAuthToken,
  isLoading,
  items,
  menuItemId = null,
  onToggleMenu,
  onRequestRemove,
  loadingMessage,
  shelfIdentity,
  searchQuery,
  initialScrollOffset = 0,
  ListHeaderComponent,
  ListFooterComponent,
  onEndReached,
  onScrollOffsetChange,
  onSelectItem,
}: SourceShelfGridProps) {
  const themedStyles = useThemedStyles(styles);
  const { width, fontScale } = useWindowDimensions();
  const paddingTop = StyleSheet.flatten(contentContainerStyle)?.paddingTop;
  const {
    listRef,
    columnCount,
    coverWidth,
    rowWidth,
    onLayout,
    scrollProps,
    pinEnd,
    endGap,
    returning,
    endGesture,
    cells,
  } = useLegendCoverGrid(items, {
    itemKey: "item_db_id",
    fullPane,
    grouped: true,
    nativeEnd: Boolean(ReadingAnchor),
    nativeReturn: Boolean(canRestoreOffset),
    scrollScope: JSON.stringify([shelfIdentity, searchQuery]),
    paddingTop: typeof paddingTop === "number" ? paddingTop : 0,
  });
  // Estimate one row of 2:3 covers plus metadata and spacing. Keep the
  // two-column estimate until the pane reports its width.
  const estimatedRowHeight =
    (coverWidth ?? (width - 44) / 2) * 1.5 +
    28 +
    40 * Math.min(1.8, Math.max(1, fontScale)) +
    16 * Math.min(1.45, Math.max(1, fontScale));
  const { t } = useI18n();
  const resolvedEmptyMessage = emptyMessage ?? t("sources:library.empty.shelf");
  const resolvedLoadingMessage =
    loadingMessage ?? t("sources:library.loading.shelfItems");
  const viewportRef = useRef<View>(null);
  const geometryRevision = useRef(0);
  const moving = useRef(false);
  const currentShelf = useRef(shelfIdentity);
  currentShelf.current = shelfIdentity;
  const mountedCovers = useMemo(
    () => new Map<number, MountedBookCover>(),
    [shelfIdentity],
  );
  useEffect(
    () => () => {
      mountedCovers.clear();
    },
    [mountedCovers],
  );
  const coverRegistry = useMemo<BookCoverRegistry>(() => {
    const observers = new Set<() => void>();
    const notify = () => observers.forEach((observer) => observer());
    const invalidate = () => {
      geometryRevision.current += 1;
      notify();
    };
    const measure: BookCoverRegistry["measure"] = async (itemId, identity) => {
      const cover = mountedCovers.get(itemId);
      const artwork = cover?.artwork();
      if (!cover || !artwork || cover.identity !== identity || moving.current)
        return null;
      const revision = geometryRevision.current;
      const isCurrent = () =>
        currentShelf.current === shelfIdentity &&
        mountedCovers.get(itemId) === cover &&
        cover.identity === identity &&
        cover.artwork() === artwork &&
        geometryRevision.current === revision &&
        !moving.current;
      const [rect, viewport] = await Promise.all([
        measureCoverView(cover.view),
        measureCoverView(viewportRef.current),
      ]);
      if (!rect || !viewport || !isCurrent() || !isVisibleCover(rect, viewport))
        return null;
      return {
        coordinateSpace: "window",
        itemId,
        identity,
        artwork,
        rect,
        isCurrent,
        watch(onInvalidated) {
          const check = () => {
            if (!isCurrent()) {
              observers.delete(check);
              onInvalidated();
            }
          };
          observers.add(check);
          check();
          return () => {
            observers.delete(check);
          };
        },
      };
    };
    return {
      invalidate,
      register(cover) {
        mountedCovers.set(cover.itemId, cover);
        notify();
        return () => {
          if (mountedCovers.get(cover.itemId) === cover) {
            mountedCovers.delete(cover.itemId);
            notify();
          }
        };
      },
      measure,
      async restoreFocus(itemId, identity, isCurrent) {
        if (!(await measure(itemId, identity)) || !isCurrent()) return false;
        mountedCovers.get(itemId)?.focus();
        return true;
      },
    };
  }, [mountedCovers, shelfIdentity]);
  useImperativeHandle(coverRegistryRef, () => coverRegistry, [coverRegistry]);
  const scrollSessionRef = useRef({
    shelfIdentity,
    offset: initialScrollOffset,
    restored: false,
  });
  // Never start an initial-scroll session against the empty/loading list: a
  // saved offset may lie beyond its skeleton. Restore it once real rows arrive.
  const legendListInitialScrollOffset = useRef(
    items.length > 0 && initialScrollOffset > 0
      ? initialScrollOffset
      : undefined,
  ).current;

  const restoreScrollOffset = useCallback(() => {
    const session = scrollSessionRef.current;
    if (session.shelfIdentity !== shelfIdentity) {
      // A collection selection is a navigation command; a page append or
      // background refresh is not. Keep the list mounted and reset only here.
      scrollSessionRef.current = { shelfIdentity, offset: 0, restored: true };
      void listRef.current?.scrollToOffset({ animated: false, offset: 0 });
      return;
    }
    if (session.restored || items.length === 0) return;
    // Consume even a zero offset. Live scroll reports must never become new
    // restoration commands on a later data commit and cancel native momentum.
    session.restored = true;
    if (session.offset > 0) {
      void listRef.current?.scrollToOffset({
        animated: false,
        offset: session.offset,
      });
    }
  }, [items.length, shelfIdentity]);

  const handleScroll = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      coverRegistry.invalidate();
      scrollProps?.onScroll(event);
      // Empty-list layout events must not overwrite a pending saved position.
      if (items.length === 0) return;
      onScrollOffsetChange?.(Math.max(event.nativeEvent.contentOffset.y, 0));
    },
    [coverRegistry, items.length, onScrollOffsetChange, scrollProps],
  );

  const handleSelectItem = useCallback(
    (item: SourceShelfItem) => {
      if (!interactive) return;
      const currentScroll = listRef.current?.getState?.().scroll;
      if (typeof currentScroll === "number") {
        onScrollOffsetChange?.(Math.max(currentScroll, 0));
      }
      Keyboard.dismiss();
      // The panel does not fly from a cell; native geometry must not delay a tap.
      onSelectItem(item);
    },
    [interactive, onScrollOffsetChange, onSelectItem],
  );

  // Legend clears its measurement cache when numColumns changes. On iOS
  // give it the actual books, not changing arrays of row siblings: the
  // same native covers then move across rows without a fresh image lease.
  const rowType = rowWidth
    ? `${columnCount}:${Math.round(rowWidth)}:${fontScale}`
    : "default";
  const rows = useMemo(() => {
    if (isLoading && items.length === 0) {
      return LOADING_SHELF_ROWS.map((row) => ({ ...row, shelfIdentity }));
    }
    const nextRows: SourceShelfRow[] = [];
    const stride = cells ? 1 : columnCount;
    for (let index = 0; index < items.length; index += stride) {
      const firstItem = items[index];
      if (!firstItem) continue;
      const entries = items.slice(index, index + stride);
      const hasStatus = entries.some((item) => {
        const status = item.index_status?.trim();
        return status && status !== "indexed";
      });
      nextRows.push({
        items: entries,
        hasStatus,
        key: cells
          ? firstItem.item_db_id
          : `${rowType}:${hasStatus}:${firstItem.item_db_id}`,
        shelfIdentity,
      });
    }
    return nextRows;
  }, [cells, columnCount, isLoading, items, rowType, shelfIdentity]);

  const renderItem = useCallback(
    ({ item: row, index }: { item: SourceShelfRow; index: number }) =>
      row.items.length === 0 ? (
        <SourceShelfSkeletonRow
          columnCount={columnCount}
          label={resolvedLoadingMessage}
        />
      ) : (
        <SourceShelfGridRow
          columnCount={cells ? 1 : columnCount}
          rowWidth={cells ? coverWidth : rowWidth}
          cellInset={
            cells ? ((index % columnCount) * 12) / columnCount : undefined
          }
          retainArtwork={pinEnd || Boolean(returning)}
          returnOffset={
            returning && returning.index === index
              ? returning.offset
              : undefined
          }
          coverRegistry={coverRegistryRef ? coverRegistry : undefined}
          hiddenCoverIdentity={hiddenCoverIdentity}
          activeSourceType={activeSourceType}
          imageAuthToken={imageAuthToken}
          items={row.items}
          shelfIdentity={row.shelfIdentity}
          loadingMessage={resolvedLoadingMessage}
          menuItemId={menuItemId}
          onToggleMenu={onToggleMenu}
          onRequestRemove={onRequestRemove}
          onSelectItem={handleSelectItem}
        />
      ),
    [
      activeSourceType,
      cells,
      columnCount,
      coverWidth,
      coverRegistry,
      coverRegistryRef,
      hiddenCoverIdentity,
      handleSelectItem,
      imageAuthToken,
      menuItemId,
      onToggleMenu,
      onRequestRemove,
      resolvedLoadingMessage,
      pinEnd,
      returning?.index,
      returning?.offset,
      rowWidth,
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

  useEffect(restoreScrollOffset, [restoreScrollOffset]);

  return (
    <SelectedShelfContext.Provider value={shelfIdentity}>
      <View
        ref={viewportRef}
        collapsable={false}
        style={[
          { flex: 1 },
          fullPane && rowWidth
            ? { width: rowWidth + 32, alignSelf: "center" }
            : undefined,
        ]}
        onLayout={coverRegistry.invalidate}
      >
        <LegendList
          ref={listRef}
          data={rows}
          numColumns={cells && items.length > 0 ? columnCount : 1}
          testID="source-shelf-grid"
          // Recycled rows retain renderItem results until extraData changes.
          // Refresh their press handlers when a modal releases the shelf.
          extraData={`${shelfIdentity}:${menuItemId ?? ""}:${interactive}:${columnCount}:${rowWidth}:${Boolean(pinEnd)}:${returning?.index}:${returning?.offset}`}
          keyExtractor={getShelfRowKey}
          // Don't let the old panel's average row height override the
          // new cover estimate while its cells are still being measured.
          getItemType={
            onLayout
              ? (row) => (row.hasStatus ? `${rowType}:status` : rowType)
              : undefined
          }
          renderItem={renderItem}
          ListEmptyComponent={renderEmpty}
          ListHeaderComponent={ListHeaderComponent}
          ListFooterComponent={
            ReadingAnchor ? (
              <>
                {ListFooterComponent}
                <ReflowBoundary />
                {pinEnd && (
                  <ReadingAnchor
                    key={`end:${endGesture}`}
                    endGap={endGap}
                    pointerEvents="none"
                    accessible={false}
                    style={{ position: "absolute", width: 1, height: 1 }}
                  />
                )}
              </>
            ) : (
              ListFooterComponent
            )
          }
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
          onLayout={onLayout}
          onLoad={restoreScrollOffset}
          onScroll={handleScroll}
          onMetricsChange={scrollProps?.onMetricsChange}
          alwaysRender={scrollProps?.alwaysRender}
          onContentSizeChange={
            ReadingAnchor ? undefined : scrollProps?.onContentSizeChange
          }
          onScrollToTop={scrollProps?.onScrollToTop}
          scrollEnabled={interactive}
          onScrollBeginDrag={() => {
            scrollProps?.onScrollBeginDrag();
            moving.current = true;
            coverRegistry.invalidate();
          }}
          onScrollEndDrag={(event) => {
            scrollProps?.onScrollEndDrag(event);
            moving.current = false;
          }}
          onMomentumScrollBegin={() => {
            scrollProps?.onMomentumScrollBegin();
            moving.current = true;
            coverRegistry.invalidate();
          }}
          onMomentumScrollEnd={(event) => {
            scrollProps?.onScrollEndDrag(event);
            moving.current = false;
          }}
          // Legend throttles with a trailing JS timer, independently of
          // momentum-end. Use the native sample order for anchored shelves.
          scrollEventThrottle={ReadingAnchor ? 0 : 16}
          recycleItems
          drawDistance={estimatedRowHeight}
          estimatedItemSize={estimatedRowHeight}
        />
      </View>
    </SelectedShelfContext.Provider>
  );
}

type SourceShelfGridRowProps = {
  columnCount: number;
  rowWidth?: number;
  cellInset?: number;
  retainArtwork?: boolean;
  returnOffset?: number;
  coverRegistry?: BookCoverRegistry;
  hiddenCoverIdentity?: string | null;
  activeSourceType?: SourceType;
  imageAuthToken: string | null;
  items: SourceShelfItem[];
  shelfIdentity: string;
  loadingMessage: string;
  menuItemId: number | null;
  onToggleMenu?: (itemId: number | null) => void;
  onRequestRemove?: (item: SourceShelfItem) => void;
  onSelectItem: (item: SourceShelfItem) => void;
};

const SourceShelfGridRow = memo(function SourceShelfGridRow({
  columnCount,
  rowWidth,
  cellInset,
  retainArtwork,
  returnOffset,
  coverRegistry,
  hiddenCoverIdentity,
  activeSourceType,
  imageAuthToken,
  items,
  shelfIdentity,
  loadingMessage,
  menuItemId,
  onToggleMenu,
  onRequestRemove,
  onSelectItem,
}: SourceShelfGridRowProps) {
  const selectedShelfIdentity = useContext(SelectedShelfContext);
  const themedStyles = useThemedStyles(styles);

  if (shelfIdentity !== selectedShelfIdentity) {
    return (
      <SourceShelfSkeletonRow
        columnCount={columnCount}
        label={loadingMessage}
      />
    );
  }

  return (
    <View
      // A new panel can resize the list before its rows regroup. Keep each
      // committed column set at its own width until the replacement arrives.
      style={[
        themedStyles.libraryGridRow,
        rowWidth && { width: rowWidth, marginStart: cellInset },
      ]}
      onLayout={coverRegistry?.invalidate}
    >
      {ReadingAnchor && returnOffset !== undefined && (
        <ReadingAnchor
          key={`return:${returnOffset}`}
          returnOffset={returnOffset}
          pointerEvents="none"
          accessible={false}
          style={{ position: "absolute", width: 1, height: 1 }}
        />
      )}
      {items.map((item) => (
        <SourceShelfItemCard
          retainArtwork={retainArtwork}
          coverRegistry={coverRegistry}
          artworkHidden={
            hiddenCoverIdentity === getBookCoverIdentity(item, activeSourceType)
          }
          activeSourceType={activeSourceType}
          imageAuthToken={imageAuthToken}
          item={item}
          key={getShelfCoverKey(item)}
          isMenuOpen={menuItemId === item.item_db_id}
          onToggleMenu={onToggleMenu}
          onRequestRemove={onRequestRemove}
          onSelectItem={onSelectItem}
        />
      ))}
      {Array.from({ length: columnCount - items.length }, (_, index) => (
        <View key={index} style={themedStyles.libraryGridSpacer} />
      ))}
    </View>
  );
});
