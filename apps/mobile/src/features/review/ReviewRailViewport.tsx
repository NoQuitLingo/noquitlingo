/** @jsxImportSource react */
import {
  memo,
  useDeferredValue,
  useLayoutEffect,
  useMemo,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { View } from "react-native";
import Animated from "react-native-reanimated";
import type { useReviewIndexRail } from "./ReviewSourceIndex";
import type { ReviewRailPreviewState } from "./reviewRailPreview";
import type { ReviewWorkspaceBook } from "@noquitlingo/api";
import {
  reviewBookViewportRows,
  reviewSourceRowId,
  type ReviewBrowseRow,
} from "./reviewBrowseRows";

const NO_BOOKS: ReviewWorkspaceBook[] = [];

/** A read-only first viewport for each resident bucket. Switching between these
 * native views needs neither a React render nor a FlatList cell mount. The
 * actual list retains actions, pagination and the committed scroll position.
 */
export const ReviewRailViewport = memo(function ReviewRailViewport({
  books,
  counts,
  hasMore,
  height,
  rowLimit,
  selectedInitial,
  expanded,
  rail,
  preview,
  active,
  onPrepared,
  canvas,
  renderRow,
}: {
  books: ReviewWorkspaceBook[];
  counts: Record<string, number> | undefined;
  hasMore: boolean;
  height: number;
  rowLimit: number;
  selectedInitial?: string;
  expanded: string[];
  rail: ReturnType<typeof useReviewIndexRail>;
  preview: ReviewRailPreviewState;
  active: boolean;
  onPrepared: (order: string) => void;
  canvas: string;
  renderRow: (
    row: ReviewBrowseRow,
    visible: boolean,
    initial: string,
  ) => ReactNode;
}) {
  // Let the interactive list paint first. Never reuse the lagging projection
  // when a refresh, scope, or query replaces the admitted books.
  const activeInitial = useSyncExternalStore(preview.subscribe, () =>
    active ? preview.get() : null,
  );
  const deferredBooks = useDeferredValue(books, NO_BOOKS);
  const panes = useMemo(() => {
    if (books !== deferredBooks) return [];
    const groups = new Map<string, ReviewWorkspaceBook[]>();
    for (const book of books) {
      const group = groups.get(book.index_initial);
      if (group) group.push(book);
      else groups.set(book.index_initial, [book]);
    }
    const result = [];
    for (const [initial, group] of groups) {
      // An incomplete bucket still uses the ordinary list/seek, never a
      // guessed singleton disclosure or content from another query.
      if (hasMore && group.length !== counts?.[initial]) continue;
      const open =
        selectedInitial === initial
          ? expanded
          : group.length === 1
            ? [reviewSourceRowId(group[0].id)]
            : [];
      const rows = reviewBookViewportRows(group, open, rowLimit);
      // Open agendas have their own live read. Never open/fetch one offscreen.
      if (
        rows.length &&
        !rows.some((row) => row.kind === "unit" && open.includes(row.id))
      )
        result.push({ initial, rows });
    }
    return result;
  }, [
    books,
    deferredBooks,
    counts,
    hasMore,
    rowLimit,
    selectedInitial,
    expanded,
  ]);
  // Page zero is transparent. Keep the offset under native scroll ownership:
  // a Fabric commit for the old letter must not flash it again after lift.
  const order = panes.map((pane) => pane.initial).join("");
  useLayoutEffect(() => {
    rail.geometry.set({ order, height });
    onPrepared(order);
  }, [height, order, rail, onPrepared]);
  useLayoutEffect(
    () => () => {
      rail.geometry.set({ order: "", height: 0 });
      onPrepared("");
    },
    [rail, onPrepared],
  );
  return (
    <View
      testID="review-rail-viewport"
      collapsable={false}
      pointerEvents="none"
      accessibilityElementsHidden={!activeInitial}
      importantForAccessibility={activeInitial ? "auto" : "no-hide-descendants"}
      style={{
        position: "absolute",
        left: 40,
        right: 16,
        top: 0,
        bottom: 0,
        // The transparent first page still has the last measured height
        // until JS receives onLayout. Never expose the next preview below it.
        maxHeight: height,
        overflow: "hidden",
      }}
    >
      <Animated.ScrollView
        ref={rail.strip}
        scrollEnabled={false}
        showsVerticalScrollIndicator={false}
        scrollsToTop={false}
        removeClippedSubviews={false}
      >
        <View style={{ height }} />
        {panes.map(({ initial, rows }) => (
          <View
            key={initial}
            collapsable={false}
            accessibilityElementsHidden={activeInitial !== initial}
            importantForAccessibility={
              activeInitial === initial ? "auto" : "no-hide-descendants"
            }
            style={{ height, overflow: "hidden", backgroundColor: canvas }}
          >
            {rows.map((row) =>
              renderRow(row, activeInitial === initial, initial),
            )}
          </View>
        ))}
      </Animated.ScrollView>
    </View>
  );
});
