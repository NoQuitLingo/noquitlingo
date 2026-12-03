import { useMemo, useState } from "react";
import { StyleSheet, useWindowDimensions, View } from "react-native";
import { LegendList, type LegendListProps } from "@legendapp/list/react-native";
import type { PodcastFeed } from "@lumoralingo/api";

import { LibraryFeedCard } from "./PodcastCards";

const insets = StyleSheet.create({
  firstColumn: { paddingEnd: 4 },
  secondColumn: { paddingStart: 4 },
});
const feedKey = (feed: PodcastFeed) => String(feed.id);
const INITIAL_COVERS = 4;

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
  const [firstRowsReady, setFirstRowsReady] = useState(false);
  // Commit the first two rows of artwork before admitting the rest of the library.
  const data = useMemo(
    () =>
      !firstRowsReady && feeds.length > INITIAL_COVERS
        ? feeds.slice(0, INITIAL_COVERS)
        : feeds,
    [feeds, firstRowsReady],
  );
  // A retained feed can change columns on a re-sort without changing identity.
  const extraData = useMemo(
    () => [feeds, onOpen, onUnsubscribe],
    [feeds, onOpen, onUnsubscribe],
  );

  return (
    <LegendList
      {...listProps}
      testID="podcast-library-grid"
      data={data}
      numColumns={2}
      recycleItems={false}
      keyExtractor={feedKey}
      extraData={extraData}
      renderItem={({ item, index }) => (
        <View
          style={index % 2 === 0 ? insets.firstColumn : insets.secondColumn}
        >
          <LibraryFeedCard
            item={item}
            onPress={() => onOpen(item)}
            onUnsubscribePress={() => onUnsubscribe(item)}
          />
        </View>
      )}
      // Only a first-paint estimate. Native measures the cards and the separate
      // header; a missing offscreen cell cannot feed the header into a spacer.
      estimatedItemSize={width / 2 + 80 * fontScale}
      maintainVisibleContentPosition={false}
      onLoad={() => setFirstRowsReady(true)}
      showsVerticalScrollIndicator={false}
    />
  );
}
