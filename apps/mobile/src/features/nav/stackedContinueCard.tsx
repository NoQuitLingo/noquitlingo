import { StyleSheet, Text, View } from "react-native";

import { CoverCard } from "../../components/nav/NavCards";
import { colorTokens, rgbaToken } from "../../styles/tokens";
import type { ContinueItem } from "./navTypes";

interface StackedContinueCardProps {
  imageAuthToken?: string | null;
  item: ContinueItem;
  recyclingKey: string;
  resolveCoverUri: (uri?: string) => string | undefined;
  toneIndex: number;
}

const styles = StyleSheet.create({
  container: {
    aspectRatio: 2 / 3,
    overflow: "visible",
    position: "relative",
    width: "100%",
  },
  layer: {
    position: "absolute",
    width: "92%",
  },
  backLayer: {
    left: 0,
    top: 5,
    transform: [{ rotate: "-7deg" }],
    zIndex: 0,
  },
  middleLayer: {
    right: 0,
    top: 5,
    transform: [{ rotate: "7deg" }],
    zIndex: 1,
  },
  frontLayer: {
    left: "4%",
    top: 8,
    zIndex: 2,
  },
  chapterRail: {
    alignItems: "flex-end",
    gap: 3,
    position: "absolute",
    right: -4,
    top: 7,
    zIndex: 3,
  },
  chapterPill: {
    backgroundColor: rgbaToken(colorTokens.surface.cardRgb, 0.94),
    borderColor: rgbaToken(colorTokens.border.defaultRgb, 0.82),
    borderRadius: 999,
    borderWidth: 1,
    paddingHorizontal: 7,
    paddingVertical: 3,
  },
  chapterText: {
    color: colorTokens.text.primary,
    fontSize: 9,
    fontWeight: "700",
    letterSpacing: 0.4,
    textTransform: "uppercase",
  },
  countPill: {
    backgroundColor: rgbaToken(colorTokens.surface.inverseRgb, 0.82),
    borderColor: rgbaToken(colorTokens.overlay.whiteRgb, 0.35),
    borderRadius: 999,
    borderWidth: 1,
    bottom: 6,
    paddingHorizontal: 7,
    paddingVertical: 3,
    position: "absolute",
    right: 2,
    zIndex: 3,
  },
  countText: {
    color: colorTokens.text.inverse,
    fontSize: 10,
    fontWeight: "800",
  },
});

const layerItems = (item: ContinueItem): ContinueItem[] =>
  item.stackedItems?.length ? item.stackedItems.slice(0, 3) : [item];

export function StackedContinueCardMobile({
  imageAuthToken,
  item,
  recyclingKey,
  resolveCoverUri,
  toneIndex,
}: StackedContinueCardProps) {
  const items = layerItems(item);
  const isStacked = (item.stackCount ?? 1) > 1 && items.length > 1;

  const renderCover = (layerItem: ContinueItem, key: string) => (
    <CoverCard
      title={layerItem.title}
      subtitle={layerItem.subtitle}
      coverGlyph={layerItem.coverGlyph}
      coverImage={resolveCoverUri(layerItem.coverImage)}
      imageAuthToken={imageAuthToken}
      toneIndex={toneIndex}
      typeLabel={layerItem.type}
      modeBadge={layerItem.modeBadge}
      chapterBadge={layerItem.chapterBadge}
      progress={layerItem.progress}
      recyclingKey={`${recyclingKey}-${key}`}
    />
  );

  if (!isStacked) {
    return renderCover(item, "single");
  }

  const [front, middle, back] = items;
  const visibleChapterBadges = items
    .map((stackItem) => stackItem.chapterBadge)
    .filter((badge): badge is string => Boolean(badge));

  return (
    <View
      accessibilityLabel={`${item.title}, ${item.stackCount} unfinished chapters`}
      style={styles.container}
      testID="stacked-continue-card"
    >
      {back ? (
        <View pointerEvents="none" style={[styles.layer, styles.backLayer]}>
          {renderCover(back, "back")}
        </View>
      ) : null}
      {middle ? (
        <View pointerEvents="none" style={[styles.layer, styles.middleLayer]}>
          {renderCover(middle, "middle")}
        </View>
      ) : null}
      <View style={[styles.layer, styles.frontLayer]}>
        {renderCover(front, "front")}
      </View>

      {visibleChapterBadges.length > 0 ? (
        <View pointerEvents="none" style={styles.chapterRail}>
          {visibleChapterBadges.map((badge, index) => (
            <View key={`${badge}-${index}`} style={styles.chapterPill}>
              <Text style={styles.chapterText}>{badge}</Text>
            </View>
          ))}
        </View>
      ) : null}

      <View pointerEvents="none" style={styles.countPill}>
        <Text style={styles.countText}>+{(item.stackCount ?? 1) - 1}</Text>
      </View>
    </View>
  );
}
