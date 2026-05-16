import React, { memo, useCallback, useMemo } from "react";
import {
  FlatList,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
  type ListRenderItemInfo,
  type StyleProp,
  type ViewStyle,
} from "react-native";

import { CoverCard } from "../../../components/nav/NavCards";
import type { SourceCard } from "../navTypes";

const INITIAL_RENDER_COUNT = 8;
const MAX_RENDER_PER_BATCH = 6;
const WINDOW_SIZE = 5;

type NavSourceGridProps = {
  sources: SourceCard[];
  sourceCardWidth: number;
  resolveRenderCoverUri: (uri?: string) => string | undefined;
  onOpenSource: (source: SourceCard) => void;
  ListHeaderComponent?: React.ReactElement | null;
  contentContainerStyle?: StyleProp<ViewStyle>;
  style?: StyleProp<ViewStyle>;
};

type SourceGridCardProps = {
  source: SourceCard;
  cellStyle: StyleProp<ViewStyle>;
  resolveRenderCoverUri: (uri?: string) => string | undefined;
  onOpenSource: (source: SourceCard) => void;
};

const styles = StyleSheet.create({
  cell: {
    marginBottom: 8,
  },
  columnWrapper: {
    justifyContent: "space-between",
  },
  content: {
    paddingBottom: 120,
  },
  list: {
    flex: 1,
  },
});

const SourceGridCard = memo(function SourceGridCard({
  cellStyle,
  onOpenSource,
  resolveRenderCoverUri,
  source,
}: SourceGridCardProps) {
  const handlePress = useCallback(() => {
    onOpenSource(source);
  }, [onOpenSource, source]);

  return (
    <View className="mb-2" style={cellStyle}>
      <TouchableOpacity onPress={handlePress}>
        <CoverCard
          title={source.title}
          subtitle={source.subtitle}
          coverGlyph={source.coverGlyph}
          coverImage={resolveRenderCoverUri(source.coverImage)}
          toneIndex={source.toneIndex}
          typeLabel={
            source.sourceType === "epub" ? "EPUB" : source.sourceType.toUpperCase()
          }
          showBorder={false}
        />
        <View className="mt-2 min-h-[48px]">
          <Text
            className="text-text-primary text-xs font-bold"
            numberOfLines={2}
          >
            {source.title}
          </Text>
          <Text
            className="text-text-muted text-[11px] mt-0.5"
            numberOfLines={1}
          >
            {source.subtitle}
          </Text>
        </View>
      </TouchableOpacity>
    </View>
  );
});

export function NavSourceGrid({
  contentContainerStyle,
  ListHeaderComponent,
  onOpenSource,
  resolveRenderCoverUri,
  sourceCardWidth,
  sources,
  style,
}: NavSourceGridProps) {
  const cellStyle = useMemo<StyleProp<ViewStyle>>(
    () => [styles.cell, { width: sourceCardWidth }],
    [sourceCardWidth],
  );

  const renderItem = useCallback(
    ({ item }: ListRenderItemInfo<SourceCard>) => (
      <SourceGridCard
        cellStyle={cellStyle}
        source={item}
        resolveRenderCoverUri={resolveRenderCoverUri}
        onOpenSource={onOpenSource}
      />
    ),
    [cellStyle, onOpenSource, resolveRenderCoverUri],
  );

  const keyExtractor = useCallback((item: SourceCard) => item.id, []);

  return (
    <FlatList
      data={sources}
      keyExtractor={keyExtractor}
      renderItem={renderItem}
      numColumns={2}
      columnWrapperStyle={styles.columnWrapper}
      initialNumToRender={INITIAL_RENDER_COUNT}
      maxToRenderPerBatch={MAX_RENDER_PER_BATCH}
      windowSize={WINDOW_SIZE}
      removeClippedSubviews
      showsVerticalScrollIndicator={false}
      ListHeaderComponent={ListHeaderComponent}
      contentContainerStyle={[styles.content, contentContainerStyle]}
      style={[styles.list, style]}
    />
  );
}
