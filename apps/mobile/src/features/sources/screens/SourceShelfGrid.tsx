import {
  Keyboard,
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
  type Ref,
  useImperativeHandle,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
} from "react";
import type { SourceShelfItem, SourceType } from "@lumoralingo/api";
import { useI18n } from "@lumoralingo/i18n/react";

import { resolveSourceListCoverUrl } from "../sourceCoverUrl";
import { styles } from "./SourcesScreen.styles";
import { useThemedStyles } from "../../../theme/mobileThemeContext";
import { SourceShelfItemCard } from "./SourceShelfItemCard";
import { SourceShelfSkeletonRow } from "./SourceShelfSkeleton";
import {
  getBookCoverIdentity,
  isVisibleCover,
  type BookCoverAnchor,
} from "../components/bookModeLayout";
import {
  measureCoverView,
  type BookCoverRegistry,
  type MountedBookCover,
} from "../components/bookCoverAnchor";

const SOURCE_SHELF_COLUMN_COUNT = 2;
const getShelfCoverKey = (
  item: SourceShelfItem,
  uri = resolveSourceListCoverUrl(item),
) => JSON.stringify([item.item_db_id, uri]);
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
  initialScrollOffset?: number;
  ListHeaderComponent?: ReactElement | null;
  ListFooterComponent?: ReactElement | null;
  onEndReached?: () => void;
  onScrollOffsetChange?: (offsetY: number) => void;
  onSelectItem: (item: SourceShelfItem, anchor?: BookCoverAnchor) => void;
};

export function SourceShelfGrid({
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
  initialScrollOffset = 0,
  ListHeaderComponent,
  ListFooterComponent,
  onEndReached,
  onScrollOffsetChange,
  onSelectItem,
}: SourceShelfGridProps) {
  const themedStyles = useThemedStyles(styles);
  const { t } = useI18n();
  const resolvedEmptyMessage = emptyMessage ?? t("sources:library.empty.shelf");
  const resolvedLoadingMessage =
    loadingMessage ?? t("sources:library.loading.shelfItems");
  const listRef = useRef<LegendListRef>(null);
  const viewportRef = useRef<View>(null);
  const geometryRevision = useRef(0);
  const moving = useRef(false);
  const selecting = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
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
      // Empty-list layout events must not overwrite a pending saved position.
      if (items.length === 0) return;
      onScrollOffsetChange?.(Math.max(event.nativeEvent.contentOffset.y, 0));
    },
    [coverRegistry, items.length, onScrollOffsetChange],
  );

  const handleSelectItem = useCallback(
    async (item: SourceShelfItem) => {
      if (!interactive || selecting.current) return;
      const currentScroll = listRef.current?.getState?.().scroll;
      if (typeof currentScroll === "number") {
        onScrollOffsetChange?.(Math.max(currentScroll, 0));
      }
      if (!coverRegistryRef) {
        onSelectItem(item);
        return;
      }
      const keyboardVisible = Keyboard.isVisible();
      Keyboard.dismiss();
      // Keyboard resizing and native momentum invalidate an exact transfer.
      // Selection still works; never scroll the shelf to manufacture an anchor.
      if (keyboardVisible || moving.current) {
        onSelectItem(item);
        return;
      }
      selecting.current = true;
      try {
        const anchor = await coverRegistry.measure(
          item.item_db_id,
          getBookCoverIdentity(item, activeSourceType),
        );
        if (currentShelf.current === shelfIdentity && mounted.current)
          onSelectItem(item, anchor ?? undefined);
      } finally {
        selecting.current = false;
      }
    },
    [
      activeSourceType,
      coverRegistry,
      coverRegistryRef,
      interactive,
      onScrollOffsetChange,
      onSelectItem,
      shelfIdentity,
    ],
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
      coverRegistry,
      coverRegistryRef,
      hiddenCoverIdentity,
      handleSelectItem,
      imageAuthToken,
      menuItemId,
      onToggleMenu,
      onRequestRemove,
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

  useEffect(restoreScrollOffset, [restoreScrollOffset]);

  return (
    <SelectedShelfContext.Provider value={shelfIdentity}>
      <View
        ref={viewportRef}
        collapsable={false}
        style={{ flex: 1 }}
        onLayout={coverRegistry.invalidate}
      >
        <LegendList
          ref={listRef}
          data={rows}
          testID="source-shelf-grid"
          extraData={`${shelfIdentity}:${menuItemId ?? ""}`}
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
          scrollEnabled={interactive}
          onScrollBeginDrag={() => {
            moving.current = true;
            coverRegistry.invalidate();
          }}
          onScrollEndDrag={() => {
            moving.current = false;
          }}
          onMomentumScrollBegin={() => {
            moving.current = true;
            coverRegistry.invalidate();
          }}
          onMomentumScrollEnd={() => {
            moving.current = false;
          }}
          scrollEventThrottle={16}
          recycleItems
          drawDistance={900}
          estimatedItemSize={250}
        />
      </View>
    </SelectedShelfContext.Provider>
  );
}

type SourceShelfGridRowProps = {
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
    return <SourceShelfSkeletonRow label={loadingMessage} />;
  }

  return (
    <View
      style={themedStyles.libraryGridRow}
      onLayout={coverRegistry?.invalidate}
    >
      {items.map((item) => (
        <SourceShelfItemCard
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
      {items.length < SOURCE_SHELF_COLUMN_COUNT ? (
        <View style={themedStyles.libraryGridSpacer} />
      ) : null}
    </View>
  );
});
