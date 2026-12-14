import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  type FlatList,
  type FlatListProps,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type ScrollView,
  Platform,
} from "react-native";

import { useMobileWindowFrame, useSafePaneWidth } from "../../lib/mobileWindowInsets";

import type { LegendListRef } from "@legendapp/list/react-native";

const TARGET_COVER_WIDTH = 190;

// FlatList cannot change numColumns in place. Regroup its rows instead of
// remounting the scroll view, header and any focused search field.
export function useCoverGridRows<T>(
  items: readonly T[],
  {
    itemKey,
    gap,
    paddingHorizontal,
    paddingTop = 0,
    rowGap = 0,
    aspectRatio = 1,
  }: {
    itemKey: keyof T;
    gap?: number;
    paddingHorizontal?: number;
    paddingTop?: number;
    rowGap?: number;
    aspectRatio?: number;
  },
) {
  const { columnCount, coverWidth, rowWidth, onLayout, setWidth } = useCoverGridLayout(
    gap,
    paddingHorizontal,
  );
  const rows = useMemo(
    () =>
      Array.from({ length: Math.ceil(items.length / columnCount) }, (_, row) =>
        items.slice(row * columnCount, (row + 1) * columnCount),
      ),
    [items, columnCount],
  );
  const list = useRef<FlatList<T[]>>(null);
  const first = useRef<{ key: T[keyof T]; index: number } | null>(null);
  const anchor = useRef<{
    index: number;
    key: T[keyof T];
    end: boolean;
    width: number;
    offset: number;
    clipped: number;
    captionHeight: number;
  } | null>(null);
  const headerHeight = useRef(0);
  const rowHeight = useRef(0);
  const onHeadingLayout = useCallback((event: LayoutChangeEvent) => {
    headerHeight.current = paddingTop + event.nativeEvent.layout.height;
  }, [paddingTop]);
  const onFirstRowLayout = useCallback((event: LayoutChangeEvent) => {
    rowHeight.current = rowGap + event.nativeEvent.layout.height;
  }, [rowGap]);
  const lastY = useRef(0);
  const atEnd = useRef(false);
  const viewportHeight = useRef(0);
  const restoration = useRef<number | null>(null);
  const contentHeight = useRef(0);
  const [contentOffset, setContentOffset] = useState<{ x: number; y: number }>();
  // A resize can deliver several intermediate content sizes. Only act
  // on the latest layout; never scroll a new grouping with the old stride.
  useLayoutEffect(() => {
    return () => {
      if (restoration.current !== null) cancelAnimationFrame(restoration.current);
      restoration.current = null;
    };
  }, [rowWidth]);
  useLayoutEffect(() => {
    const saved = anchor.current;
    if (saved && items[saved.index]?.[itemKey] !== saved.key) {
      anchor.current = null;
      setContentOffset(undefined);
      atEnd.current = false;
    }
  }, [itemKey, items]);
  const prepareWidth = (nextWidth: number) => {
    // Snapshot before the old flex rows stretch to the new pane width.
    // FlatList doesn't republish unchanged visible keys after a refresh.
    const visible = first.current;
    anchor.current ??=
      coverWidth &&
      rowWidth && Math.abs(nextWidth - rowWidth) > 1 &&
      visible && lastY.current > headerHeight.current &&
      items[visible.index]?.[itemKey] === visible.key
        ? {
            ...visible,
            end: atEnd.current,
            width: rowWidth,
            offset: lastY.current,
            captionHeight: rowHeight.current - coverWidth / aspectRatio,
            clipped: rowHeight.current
              ? Math.max(0, Math.min(1,
                  (lastY.current - headerHeight.current) / rowHeight.current -
                  Math.floor(visible.index / columnCount),
                ))
              : 0,
          }
        : null;
    const saved = anchor.current;
    if (saved && !saved.end && rowHeight.current && nextWidth > 0) {
      // Send the offset in the same Fabric update as the new rows, not
      // as an imperative command against the previous pane's scroll range.
      const next = coverGridMetrics(nextWidth, gap);
      const row = Math.floor(saved.index / next.columnCount);
      const stride = next.coverWidth / aspectRatio + saved.captionHeight;
      const y = nextWidth === saved.width
        ? saved.offset
        : headerHeight.current + (row + saved.clipped) * stride;
      setContentOffset({ x: 0, y });
    }
  };
  useCoverGridHint(rowWidth, prepareWidth, setWidth);
  const listProps = useMemo(() => {
    if (!onLayout) return {};
    return {
      ref: list,
      contentOffset,
      onViewableItemsChanged({ viewableItems }) {
        const row = viewableItems[0];
        first.current = row?.index != null && row.item[0]
          ? { key: row.item[0][itemKey], index: row.index * columnCount }
          : null;
      },
      onScroll({ nativeEvent: { contentOffset, contentSize, layoutMeasurement } }) {
        if (anchor.current || layoutMeasurement.height !== viewportHeight.current) return;
        lastY.current = Math.max(0, contentOffset.y);
        atEnd.current = contentOffset.y > 0 &&
          contentSize.height - layoutMeasurement.height - contentOffset.y <= 8;
      },
      onLayout(event) {
        viewportHeight.current = event.nativeEvent.layout.height;
        prepareWidth(event.nativeEvent.layout.width - 2 * (paddingHorizontal ?? 16));
        onLayout(event);
      },
      onScrollBeginDrag() {
        anchor.current = null;
      },
      onScrollToTop() {
        anchor.current = null;
        lastY.current = 0;
        atEnd.current = false;
        first.current = null;
      },
      onContentSizeChange(_, height) {
        const saved = anchor.current;
        if (!saved || !coverWidth) return;
        // Content layout precedes cell measurements in the same native batch.
        contentHeight.current = height;
        if (restoration.current !== null) return;
        restoration.current = requestAnimationFrame(() => {
          restoration.current = null;
          if (anchor.current !== saved) return;
          if (saved.end || saved.width === rowWidth) {
            list.current?.scrollToOffset({
              offset: saved.end ? Math.max(0, contentHeight.current - viewportHeight.current) : saved.offset,
              animated: false,
            });
            return;
          }
          list.current?.scrollToIndex({
            index: Math.floor(saved.index / columnCount),
            viewOffset: -saved.clipped * rowHeight.current,
            animated: false,
          });
        });
      },
      onScrollToIndexFailed({ index, averageItemLength }) {
        // A narrower pane can put the row beyond FlatList's measured window.
        if (averageItemLength > 0) {
          list.current?.scrollToOffset({
            offset: headerHeight.current + (index + (anchor.current?.clipped ?? 0)) *
              (rowHeight.current || averageItemLength),
            animated: false,
          });
        }
      },
    } satisfies Partial<FlatListProps<T[]>> & { ref: typeof list };
  }, [aspectRatio, columnCount, contentOffset, coverWidth, gap, itemKey, items, onLayout, paddingHorizontal, rowWidth]);

  return { columnCount, rowWidth, rows, listProps, onHeadingLayout, onFirstRowLayout };
}

// Capture the old visible item before regrouping. Retaining the raw scroll
// offset (or a row key that disappears) can jump several books on a fold.
export function useLegendCoverGrid<T>(
  items: readonly T[],
  { itemKey, gap, paddingHorizontal, paddingTop = 0, grouped = false, nativeEnd = false, nativeReturn = false, scrollScope, fullPane = false }: {
    fullPane?: boolean;
    nativeEnd?: boolean;
    nativeReturn?: boolean;
    scrollScope?: string;
    itemKey: keyof T;
    gap?: number;
    paddingTop?: number;
    paddingHorizontal?: number;
    grouped?: boolean;
  },
) {
  const { height, fontScale } = useMobileWindowFrame();
  // On a short panel leave room for the cover menu, both title lines and
  // the player together. Don't narrow the text column at accessibility sizes.
  const shortBooks = Platform.OS === "ios" && grouped && fullPane &&
    height < 500 && fontScale <= 1.2;
  const { columnCount, coverWidth, rowWidth, onLayout } = useCoverGridLayout(
    gap,
    paddingHorizontal,
    fullPane,
    shortBooks ? 140 : TARGET_COVER_WIDTH,
  );
  // A cell-based grid keeps the same artwork host across a column change.
  // Grouped lists still expose one list index per row.
  const cells = grouped && nativeReturn;
  const listRef = useRef<LegendListRef>(null);
  const header = useRef(0);
  const viewport = useRef({ width: 0, height: 0 });
  const dragging = useRef(false);
  const settled = useRef(false);
  type Anchor = {
    scope?: string;
    key: T[keyof T];
    width: number;
    offset: number;
    index: number;
    clipped: number;
    columns: number;
    count: number;
    end: boolean;
    endGap: number;
  };
  const lastScroll = useRef<Anchor | null>(null);
  const pending = useRef<Anchor | null>(null);
  // Arm the end marker while the old viewport is still at rest. On a turn
  // UIKit can reduce its height before JS has received any resize event.
  // Native markers release their observations as soon as a new pan begins.
  // Even batched drag/end events must arm a new marker, not reuse a detached one.
  const gesture = useRef(0);
  const [endGesture, setEndGesture] = useState<{ id: number; gap: number } | null>(null);
  const onMetricsChange = useCallback((metrics: { headerSize: number }) => {
    header.current = metrics.headerSize;
  }, []);
  // Legend updates scrollLength before it delivers the resize. Retain the
  // offset against the last matching viewport, not the new scroll limits.
  const onScroll = useCallback(
    ({ nativeEvent }: NativeSyntheticEvent<NativeScrollEvent>) => {
      if (pending.current || dragging.current || settled.current) return;
      const { layoutMeasurement: frame, contentOffset, contentSize } = nativeEvent;
      if (!frame || !contentSize || Math.abs(frame.width - viewport.current.width) > 1 ||
          Math.abs(frame.height - viewport.current.height) > 1) return;
      const state = listRef.current?.getState();
      const y = contentOffset.y;
      let row = state?.start ?? -1;
      if (!state || y <= 0 || row < 0 || !items.length) {
        lastScroll.current = null;
        if (grouped) setEndGesture(null);
        return;
      }
      // Legend may keep the same render range while scrolling within its
      // buffer. Resolve the actual first row at the native offset before
      // computing the clipped fraction, including after reversing direction.
      const top = y - paddingTop - header.current;
      if (grouped) {
        const step = cells ? columnCount : 1;
        if (cells) row -= row % step;
        while (row > 0 && state.positionAtIndex(row) > top) row -= step;
        while ((cells ? row + step : (row + 1) * columnCount) < items.length &&
            state.positionAtIndex(row + step) <= top) row += step;
      }
      const size = state.sizeAtIndex(row);
      const offset = top - state.positionAtIndex(row);
      const index = grouped && !cells ? row * columnCount : row;
      const item = items[index];
      if (!item) return;
      // When the last row is nearly fully visible, the footer is a
      // better reference than the first clipped row. Keep the exact
      // trailing distance, not a guessed 100% or a forced bottom snap.
      const endGap = Math.max(0, contentSize.height - frame.height - y);
      const end = endGap <= (nativeEnd ? Math.min(frame.height / 5, (size || 0) / 3 + 1) : 8);
      lastScroll.current = {
        scope: scrollScope,
        key: item[itemKey],
        width: frame.width,
        offset: y,
        index,
        clipped: size > 0 ? Math.min(1, offset / size) : 0,
        columns: columnCount,
        count: items.length,
        end,
        endGap,
      };
      if (grouped && !nativeEnd) setEndGesture((current) =>
        end ? current ?? { id: gesture.current, gap: 0 } : null,
      );
    },
    [cells, columnCount, grouped, itemKey, items, nativeEnd, paddingTop, scrollScope],
  );
  const reset = useCallback(() => {
    pending.current = null;
    lastScroll.current = null;
    dragging.current = false;
    settled.current = false;
    gesture.current++;
    setEndGesture(null);
  }, []);
  const onScrollBeginDrag = useCallback(() => {
    reset();
    dragging.current = true;
  }, [reset]);
  // During a gesture the finger owns the list. A panel switch must not
  // freeze a previous direction or push the user back to an abandoned end.
  const onScrollEndDrag = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      dragging.current = false;
      onScroll(event);
      // Releasing without momentum is a complete gesture. A later native
      // clamp or delayed onScroll must not replace the user's final sample.
      const saved = lastScroll.current;
      settled.current = nativeEnd && saved !== null;
      // The first sample inside the footer band is rarely the final gap.
      // Publish the release and the momentum-end sample, not each frame.
      if (nativeEnd && !pending.current) {
        setEndGesture(saved?.end ? { id: gesture.current, gap: saved.endGap } : null);
      }
    },
    [nativeEnd, onScroll],
  );
  const onMomentumScrollBegin = useCallback(() => {
    settled.current = false;
  }, []);
  // The last row can grow again after the original width returns.
  // Scroll to the live native extent, not a pre-rotation offset or a
  // guessed index. Reconcile only for the same page and before a drag.
  const restoreEnd = useCallback(() => {
    const saved = pending.current;
    if (!saved?.end || !grouped || items.length !== saved.count ||
        saved.scope !== scrollScope || items[saved.index]?.[itemKey] !== saved.key) return;
    // Legend types this as the base ScrollViewComponent; its default
    // scroller is the RN ScrollView, which exposes the imperative API.
    const scroll = listRef.current?.getNativeScrollRef() as ScrollView | undefined;
    scroll?.scrollToEnd({ animated: false });
  }, [grouped, itemKey, items, scrollScope]);
  // The pane hint can regroup rows before the next native onLayout.
  // Capture the last matching scroll before issuing a new list command.
  useLayoutEffect(() => {
    const last = lastScroll.current;
    if (last && rowWidth &&
        (last.columns !== columnCount ||
         Math.abs(last.width - rowWidth - 2 * (paddingHorizontal ?? 16)) > 1)) {
      pending.current ??= last;
    }
  }, [columnCount, paddingHorizontal, rowWidth]);
  const measure = useCallback(
    (event: LayoutChangeEvent) => {
      const frame = event.nativeEvent.layout;
      if (frame.width > 0 && frame.width !== viewport.current.width) {
        pending.current ??= lastScroll.current;
      }
      viewport.current = frame;
      onLayout?.(event);
    },
    [onLayout],
  );
  useLayoutEffect(() => {
    const saved = lastScroll.current;
    if (saved && (
      saved.scope !== scrollScope ||
      (saved.end && saved.count !== items.length) ||
      items[saved.index]?.[itemKey] !== saved.key
    )) reset();
  }, [itemKey, items, reset, scrollScope]);
  useLayoutEffect(() => {
    const saved = pending.current;
    const list = listRef.current;
    if (!saved || !list) return;
    // clearCaches() first publishes a zero list height. On a live iOS
    // scroll view that resets the visible row to the header. Grouped rows
    // have their own new keys and estimates; let native layout refine them.
    if (!grouped) list.clearCaches({ mode: "sizes" });
    if (grouped && saved.end) {
      // Legend has already estimated the new height while the native
      // scroller still contains the old rows. Sending that shorter offset
      // now exposes the preceding row. The footer follows the committed
      // extent; alwaysRender below keeps its neighbors mounted.
      if (nativeEnd) return;
      // Keep Legend's render range in step with the native end marker. A
      // direct scroll command alone can expose a window of empty spacers.
      const state = list.getState();
      void list.scrollToOffset({
        offset: Math.max(0, state.contentLength - state.scrollLength),
        animated: false,
      });
      return;
    }
    // When narrowing, prefer the next visible row over a sliver of the
    // previous one. Never advance on expansion: both can share a new row.
    const advance = grouped && columnCount < saved.columns && saved.clipped > 0.5 &&
      saved.index + saved.columns < items.length;
    const item = advance ? saved.index + saved.columns : saved.index;
    const index = !grouped ? item : cells
      ? item - item % columnCount : Math.floor(item / columnCount);
    const sameWidth = columnCount === saved.columns && rowWidth !== undefined &&
      Math.abs(rowWidth + 2 * (paddingHorizontal ?? 16) - saved.width) <= 1;
    if (sameWidth) {
      // The original offset belongs to the original grouping. A reflowed
      // row marker can apply it atomically; a command here would briefly
      // scroll the previous, still-mounted narrow shelf.
      if (!nativeReturn) void list.scrollToOffset({ offset: saved.offset, animated: false });
      return;
    }
    // Issue the intent in the regroup commit. Legend itself waits for
    // item readiness and reconciles later native measurements.
    if (saved.end) {
      void list.scrollToEnd({ animated: false });
    } else {
      const state = list.getState();
      const size = state.sizeAtIndex(index);
      void list.scrollToIndex({
        animated: false,
        index,
        viewPosition: 0,
        viewOffset: (Number(advance) - saved.clipped) * (size || 0),
      });
    }
  }, [cells, columnCount, grouped, items.length, nativeEnd, nativeReturn, paddingHorizontal, rowWidth]);

  const saved = pending.current ?? (endGesture !== null ? lastScroll.current : null);
  const samePage = grouped && saved && saved.scope === scrollScope &&
    saved.count === items.length && items[saved.index]?.[itemKey] === saved.key;
  const pinEnd = samePage && saved.end;
  const returning = nativeReturn && samePage && !saved.end && saved.columns === columnCount && rowWidth &&
    Math.abs(rowWidth + 2 * (paddingHorizontal ?? 16) - saved.width) <= 1
    ? { index: saved.index, offset: saved.offset }
    : undefined;
  const scrollProps = onLayout
    ? {
        onScroll, onMetricsChange, onScrollBeginDrag, onScrollEndDrag, onMomentumScrollBegin, onScrollToTop: reset,
        // A native end correction can precede Legend's scroll callback.
        // Mount the new tail with the regroup rather than exposing spacers.
        alwaysRender: pinEnd ? { bottom: cells ? 3 * columnCount : 3 } : returning ? { indices: [returning.index] } : undefined,
        onContentSizeChange: grouped ? restoreEnd : undefined,
      }
    : undefined;
  return {
    listRef, columnCount, coverWidth, rowWidth, onLayout: onLayout && measure,
    scrollProps, pinEnd, endGap: endGesture?.gap ?? 0, returning, endGesture: endGesture?.id, cells,
  };
}

function coverGridMetrics(width: number, gap = 12, target = TARGET_COVER_WIDTH) {
  const columnCount = Math.max(
    2,
    Math.round((width + gap) / (target + gap)),
  );
  return { columnCount, coverWidth: (width - (columnCount - 1) * gap) / columnCount };
}

// These panes share a 16pt outer gutter (either inside the list or in
// its parent). A provider resize can arrive well before a virtual list's
// next onLayout. Regroup early only when the last measured pane matched;
// standalone and nested layouts keep using their own measurements.
function useCoverGridHint(
  measured: number | undefined,
  prepare: (width: number) => void,
  setWidth: (width: number) => void,
) {
  const next = useSafePaneWidth() - 32;
  const previous = useRef(next);
  useLayoutEffect(() => {
    const last = previous.current;
    previous.current = next;
    if (Platform.OS !== "ios" || !measured || next <= 0 ||
        Math.abs(last - measured) > 1 || Math.abs(next - measured) <= 1) return;
    prepare(next);
    setWidth(next);
  }, [measured, next, prepare, setWidth]);
}

export function useCoverGridLayout(
  gap = 12,
  paddingHorizontal = 16,
  fullPane = false,
  target = TARGET_COVER_WIDTH,
) {
  // The pane already excludes both safe-area edges. Only subtract padding
  // inside the measured list, not gutters supplied by its parent.
  const paneWidth = useSafePaneWidth();
  const hint = Platform.OS === "ios" ? Math.max(0, paneWidth - 32) : 0;
  const [measured, setWidth] = useState(hint);
  // A retained page may still deliver a layout from the previous display.
  // Its viewport is useful for anchors but must not undo the new grouping.
  // Full-pane shelves have 16pt gutters either here or on their parent.
  const paneOwnsRows = fullPane && hint > 0;
  const width = paneOwnsRows ? hint : measured;
  const onLayout = useCallback(
    (event: LayoutChangeEvent) => {
      const available = event.nativeEvent.layout.width - 2 * paddingHorizontal;
      if (!paneOwnsRows && available > 0) setWidth(available);
    },
    [paddingHorizontal, paneOwnsRows],
  );
  const { columnCount, coverWidth } = coverGridMetrics(width, gap, target);
  return {
    columnCount,
    setWidth,
    rowWidth: width || undefined,
    coverWidth: width ? coverWidth : undefined,
    onLayout: Platform.OS === "ios" ? onLayout : undefined,
  };
}
