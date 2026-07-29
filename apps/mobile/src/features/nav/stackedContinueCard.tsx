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

interface ContinueCardCopyProps {
  item: ContinueItem;
}

const styles = StyleSheet.create({
  container: {
    aspectRatio: 2 / 3,
    overflow: "visible",
    position: "relative",
    width: "100%",
  },
  layer: {
    bottom: 0,
    left: 0,
    position: "absolute",
    right: 0,
    top: 0,
    transformOrigin: "bottom",
  },
  twoCardBackLayer: {
    transform: [{ translateX: 4 }, { rotate: "5deg" }],
    zIndex: 1,
  },
  twoCardFrontLayer: {
    transform: [{ translateX: -4 }, { rotate: "-5deg" }],
    zIndex: 2,
  },
  threeCardBackLayer: {
    transform: [{ translateX: 8 }, { rotate: "8deg" }],
    zIndex: 0,
  },
  threeCardMiddleLayer: {
    zIndex: 1,
  },
  threeCardFrontLayer: {
    transform: [{ translateX: -8 }, { rotate: "-8deg" }],
    zIndex: 2,
  },
  countPill: {
    backgroundColor: rgbaToken(colorTokens.surface.inverseRgb, 0.82),
    borderColor: rgbaToken(colorTokens.overlay.whiteRgb, 0.35),
    borderCurve: "continuous",
    borderRadius: 999,
    borderWidth: 1,
    bottom: 6,
    paddingHorizontal: 7,
    paddingVertical: 3,
    left: 6,
    position: "absolute",
    zIndex: 3,
  },
  countText: {
    color: colorTokens.text.inverse,
    fontSize: 10,
    fontWeight: "800",
  },
  copy: {
    marginTop: 8,
    minHeight: 40,
  },
});

const layerItems = (item: ContinueItem): ContinueItem[] =>
  item.stackedItems?.length ? item.stackedItems.slice(0, 3) : [item];

export const getVisibleContinueCardCount = (item: ContinueItem) => {
  if ((item.stackCount ?? 1) <= 1) return 1;
  return Math.max(1, Math.min(item.stackedItems?.length ?? 1, 3));
};

export const getContinueCardSlotWidth = (
  item: ContinueItem,
  cardWidth: number,
) => {
  const layerCount = getVisibleContinueCardCount(item);
  if (layerCount >= 3) return cardWidth + 96;
  if (layerCount === 2) return cardWidth + 56;
  return cardWidth;
};

export function ContinueCardCopyMobile({ item }: ContinueCardCopyProps) {
  return (
    <View style={styles.copy} testID="continue-card-copy">
      <Text className="text-text-primary text-xs font-bold" numberOfLines={1}>
        {item.title}
      </Text>
      <Text className="text-text-muted text-[11px]" numberOfLines={1}>
        {item.subtitle}
      </Text>
    </View>
  );
}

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

  return (
    <View
      accessibilityLabel={`${item.title}, ${item.stackCount} unfinished chapters`}
      style={styles.container}
      testID="stacked-continue-card"
    >
      {back ? (
        <View
          pointerEvents="none"
          style={[styles.layer, styles.threeCardBackLayer]}
          testID="continue-stack-layer-back"
        >
          {renderCover(back, "back")}
        </View>
      ) : null}
      {middle ? (
        <View
          pointerEvents="none"
          style={[
            styles.layer,
            back ? styles.threeCardMiddleLayer : styles.twoCardBackLayer,
          ]}
          testID={
            back ? "continue-stack-layer-middle" : "continue-stack-layer-back"
          }
        >
          {renderCover(middle, "middle")}
        </View>
      ) : null}
      <View
        pointerEvents="none"
        style={[
          styles.layer,
          back ? styles.threeCardFrontLayer : styles.twoCardFrontLayer,
        ]}
        testID="continue-stack-layer-front"
      >
        {renderCover(front, "front")}
      </View>

      <View
        pointerEvents="none"
        style={styles.countPill}
        testID="continue-stack-count"
      >
        <Text style={styles.countText}>+{(item.stackCount ?? 1) - 1}</Text>
      </View>
    </View>
  );
}
