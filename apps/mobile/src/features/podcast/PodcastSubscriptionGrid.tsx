import { useMemo, useState } from "react";
import { Platform, useWindowDimensions, View } from "react-native";
import { LegendList, type LegendListProps } from "@legendapp/list/react-native";
import type { PodcastFeed } from "@noquitlingo/api";

import { useLegendCoverGrid } from "../../components/library/useCoverGridLayout";
import { LibraryFeedCard } from "./PodcastCards";

const COLUMN_GAP = 8;
const feedKey = (feed: PodcastFeed) => String(feed.id);

type Props = Pick<
  LegendListProps<PodcastFeed>,
  "ListHeaderComponent" | "ListEmptyComponent" | "contentContainerStyle"
> & {
  feeds: PodcastFeed[];
  onOpen: (feed: PodcastFeed) => void;
  onUnsubscribe: (feed: PodcastFeed) => void;
};

export function PodcastSubscriptionGrid({
  feeds,
  onOpen,
  onUnsubscribe,
  ...listProps
}: Props) {
  const { width, fontScale } = useWindowDimensions();
  const { listRef, columnCount, coverWidth, rowWidth, onLayout, scrollProps } =
    useLegendCoverGrid(feeds, {
      itemKey: "id",
      gap: COLUMN_GAP,
      paddingHorizontal: 0,
      grouped: true,
      fullPane: true,
    });
  const [firstRowsReady, setFirstRowsReady] = useState(false);
  const rowType = rowWidth
    ? `${columnCount}:${Math.round(rowWidth)}`
    : "default";
  // Keep a whole row at the width it was grouped for. Percentage-width
  // Legend cells otherwise squeeze the old columns into a newly folded pane.
  const rows = useMemo(() => {
    if (Platform.OS !== "ios") return [];
    const count = Math.ceil(feeds.length / columnCount);
    return Array.from(
      { length: firstRowsReady ? count : Math.min(2, count) },
      (_, row) => feeds.slice(row * columnCount, (row + 1) * columnCount),
    );
  }, [columnCount, feeds, firstRowsReady, rowType]);
  const extraData = useMemo(
    () => [feeds, rowWidth, onOpen, onUnsubscribe],
    [feeds, rowWidth, onOpen, onUnsubscribe],
  );

  const card = (item: PodcastFeed) => (
    <LibraryFeedCard
      item={item}
      onPress={() => onOpen(item)}
      onUnsubscribePress={() => onUnsubscribe(item)}
    />
  );
  if (Platform.OS !== "ios") {
    // A portrait-only grid can keep each feed mounted across a re-sort.
    return (
      <LegendList
        {...listProps}
        testID="podcast-library-grid"
        data={firstRowsReady ? feeds : feeds.slice(0, 4)}
        numColumns={2}
        recycleItems={false}
        keyExtractor={feedKey}
        extraData={extraData}
        renderItem={({ item, index }) => (
          <View
            style={index % 2 === 0 ? { paddingEnd: 4 } : { paddingStart: 4 }}
          >
            {card(item)}
          </View>
        )}
        estimatedItemSize={width / 2 + 80 * fontScale}
        maintainVisibleContentPosition={false}
        onLoad={() => setFirstRowsReady(true)}
        showsVerticalScrollIndicator={false}
      />
    );
  }

  return (
    <LegendList
      {...listProps}
      ref={listRef}
      testID="podcast-library-grid"
      data={rows}
      onLayout={onLayout}
      {...scrollProps}
      recycleItems={false}
      keyExtractor={(row) => `${rowType}:${row[0].id}`}
      getItemType={onLayout ? () => rowType : undefined}
      extraData={extraData}
      renderItem={({ item: row }) => (
        <View
          style={{ flexDirection: "row", gap: COLUMN_GAP, width: rowWidth }}
        >
          {row.map((item) => (
            <View key={item.id} style={{ flex: 1, minWidth: 0 }}>
              {card(item)}
            </View>
          ))}
          {Array.from({ length: columnCount - row.length }, (_, index) => (
            <View key={`space-${index}`} style={{ flex: 1 }} />
          ))}
        </View>
      )}
      // Only a first-paint estimate. Native measures the cards and the separate
      // header; a missing offscreen cell cannot feed the header into a spacer.
      estimatedItemSize={(coverWidth ?? width / 2) + 80 * fontScale}
      maintainVisibleContentPosition={false}
      onLoad={() => setFirstRowsReady(true)}
      showsVerticalScrollIndicator={false}
    />
  );
}
