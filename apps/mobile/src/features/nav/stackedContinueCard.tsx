import { useI18n } from "@noquitlingo/i18n/react";
import { memo, useContext, useLayoutEffect, useRef } from "react";
import {
  Animated,
  Easing,
  StyleSheet,
  View,
  type ViewStyle,
} from "react-native";
import {
  ChromeFontScale,
  ChromeText as Text,
} from "../../components/ui/ChromeText";

import { X } from "lucide-react-native";
import { CoverCard } from "../../components/nav/NavCards";
import { StyledPressable } from "../../components/ui/StyledPressable";
import { rgbaToken } from "../../styles/tokens";
import type { ContinueItem } from "./navTypes";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../theme/mobileThemeContext";
import { createThemedStyles } from "../../theme/mobileTheme";

interface StackedContinueCardProps {
  imageAuthToken?: string | null;
  isActive: boolean;
  hideRevealed?: boolean;
  item: ContinueItem;
  recyclingKey: string;
  resolveCoverUri: (uri?: string) => string | undefined;
  toneIndex: number;
}

interface ContinueCardCopyProps {
  item: ContinueItem;
}

const styles = createThemedStyles(({ colors, shadows }) => ({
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
  } as ViewStyle,
  twoCardFrontLayer: {
    transform: [{ translateX: -4 }, { rotate: "-5deg" }],
    zIndex: 2,
  } as ViewStyle,
  threeCardBackLayer: {
    transform: [{ translateX: 8 }, { rotate: "8deg" }],
    zIndex: 0,
  } as ViewStyle,
  threeCardMiddleLayer: {
    zIndex: 1,
  },
  threeCardFrontLayer: {
    transform: [{ translateX: -8 }, { rotate: "-8deg" }],
    zIndex: 2,
  } as ViewStyle,
  handoffNextLayer: {
    zIndex: 1,
  },
  handoffCompletedLayer: {
    zIndex: 2,
  },
  hideLayer: {
    position: "absolute",
    alignSelf: "center",
    top: 0,
    aspectRatio: 2 / 3,
    transformOrigin: "bottom",
  },
  hideTarget: {
    position: "absolute",
    end: 0,
    top: 0,
    width: 48,
    height: 48,
    alignItems: "flex-end",
    padding: 7,
  },
  hideDisc: {
    ...shadows.soft,
    width: 26,
    height: 26,
    borderRadius: 13,
    backgroundColor: colors.surface.inverse,
    borderWidth: 1,
    borderColor: rgbaToken(colors.surface.cardRgb, 0.65),
    alignItems: "center",
    justifyContent: "center",
  },
  hidePressed: { opacity: 0.74 },
  countPill: {
    backgroundColor: rgbaToken(colors.surface.inverseRgb, 0.82),
    borderColor: rgbaToken(colors.overlay.whiteRgb, 0.35),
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
    color: colors.text.inverse,
    fontSize: 10,
    fontWeight: "800",
  },
  copy: {
    alignItems: "flex-start",
    marginTop: 8,
    minHeight: 40,
  },
}));

const layerItems = (item: ContinueItem): ContinueItem[] =>
  item.stackedItems?.length ? item.stackedItems.slice(0, 3) : [item];

const NEXT_CHAPTER_HANDOFF_DELAY_MS = 650;
const NEXT_CHAPTER_HANDOFF_DURATION_MS = 500;

export const getVisibleContinueCardCount = (item: ContinueItem) => {
  if ((item.stackCount ?? 1) <= 1) return 1;
  return Math.max(1, Math.min(item.stackedItems?.length ?? 1, 3));
};

const isNextChapterHandoffItem = (item: ContinueItem) =>
  item.stackTransition === "completed_to_next" &&
  (item.stackCount ?? 1) > 1 &&
  item.stackedItems?.length === 2;

export const getContinueCardSlotWidth = (
  item: ContinueItem,
  cardWidth: number,
) => {
  if (isNextChapterHandoffItem(item)) return cardWidth + 24;

  const layerCount = getVisibleContinueCardCount(item);
  if (layerCount >= 3) return cardWidth + 96;
  if (layerCount === 2) return cardWidth + 56;
  return cardWidth;
};

/** A sibling of the open target, with the same origin and fan as the front cover. */
export function ContinueBookHideButton({
  item,
  width,
  label,
  onHide,
  onDismiss,
}: {
  item: ContinueItem;
  width: number;
  label: string;
  onHide: () => void;
  onDismiss: () => void;
}) {
  const themed = useThemedStyles(styles);
  const { colors } = useMobileTheme();
  const count = isNextChapterHandoffItem(item)
    ? 1
    : getVisibleContinueCardCount(item);
  return (
    <View
      pointerEvents="box-none"
      style={[
        themed.hideLayer,
        { width },
        count === 3 && themed.threeCardFrontLayer,
        count === 2 && themed.twoCardFrontLayer,
      ]}
    >
      <StyledPressable
        accessible
        accessibilityRole="button"
        accessibilityLabel={label}
        onAccessibilityEscape={onDismiss}
        onTouchStart={(event) => event.stopPropagation()}
        onPress={onHide}
        style={themed.hideTarget}
      >
        {({ pressed }) => (
          <View
            pointerEvents="none"
            style={[themed.hideDisc, pressed && themed.hidePressed]}
          >
            <X size={16} strokeWidth={2.5} color={colors.text.inverse} />
          </View>
        )}
      </StyledPressable>
    </View>
  );
}

export const ContinueCardCopyMobile = memo(function ContinueCardCopyMobile({
  item,
}: ContinueCardCopyProps) {
  const lines = useContext(ChromeFontScale) > 1.5 ? 2 : 1;
  const themedStyles = useThemedStyles(styles);
  return (
    <View style={themedStyles.copy} testID="continue-card-copy">
      <Text
        className="text-text-primary text-xs font-bold"
        numberOfLines={lines}
      >
        {item.title}
      </Text>
      <Text className="text-text-muted text-[11px]" numberOfLines={1}>
        {item.subtitle}
      </Text>
    </View>
  );
});

export const StackedContinueCardMobile = memo(
  function StackedContinueCardMobile({
    imageAuthToken,
    isActive,
    hideRevealed = false,
    item,
    recyclingKey,
    resolveCoverUri,
    toneIndex,
  }: StackedContinueCardProps) {
    const { formatter, t } = useI18n();
    const themedStyles = useThemedStyles(styles);
    const items = layerItems(item);
    const isStacked = (item.stackCount ?? 1) > 1 && items.length > 1;
    const isNextChapterHandoff = isNextChapterHandoffItem(item);
    const handoffProgress = useRef(new Animated.Value(0)).current;
    const handoffIdentity = isNextChapterHandoff
      ? JSON.stringify([item.id, items[0].id, items[1].id])
      : null;
    const lastHandoff = useRef<string | null>(null);
    const handoffStarted = useRef(false);

    useLayoutEffect(() => {
      handoffProgress.stopAnimation();
      if (lastHandoff.current !== handoffIdentity) {
        lastHandoff.current = handoffIdentity;
        handoffStarted.current = false;
        handoffProgress.setValue(0);
      }
      if (hideRevealed && handoffIdentity) {
        // Keep the actionable cover still under the separate hide target.
        handoffStarted.current = true;
        handoffProgress.setValue(1);
        return undefined;
      }
      if (!isActive) {
        // Finish an interrupted reveal while hidden; returning must not put the
        // already-dismissed chapter/badge back on top of the next chapter.
        if (handoffStarted.current) handoffProgress.setValue(1);
        return undefined;
      }
      if (!handoffIdentity || handoffStarted.current) return undefined;

      const timer = setTimeout(() => {
        handoffStarted.current = true;
        Animated.timing(handoffProgress, {
          duration: NEXT_CHAPTER_HANDOFF_DURATION_MS,
          easing: Easing.out(Easing.cubic),
          toValue: 1,
          useNativeDriver: true,
        }).start();
      }, NEXT_CHAPTER_HANDOFF_DELAY_MS);
      return () => {
        clearTimeout(timer);
        handoffProgress.stopAnimation();
      };
    }, [handoffProgress, isActive, handoffIdentity, hideRevealed]);

    const renderCover = (layerItem: ContinueItem, key: string) => (
      <CoverCard
        title={layerItem.title}
        subtitle={layerItem.subtitle}
        coverGlyph={layerItem.coverGlyph}
        coverImage={resolveCoverUri(layerItem.coverImage)}
        imageAuthToken={imageAuthToken}
        toneIndex={toneIndex}
        typeLabel={layerItem.type}
        sourceType={layerItem.sourceType}
        showTypeLabel={layerItem.sourceType !== "comic"}
        modeBadge={
          hideRevealed && layerItem.id === item.id
            ? undefined
            : layerItem.modeBadge
        }
        chapterBadge={
          hideRevealed && layerItem.id === item.id
            ? undefined
            : layerItem.chapterBadge
        }
        // The handoff already identifies the completed chapter. A second
        // progress badge collides with the next one and looks like a reset.
        progress={key === "handoff-completed" ? undefined : layerItem.progress}
        recyclingKey={`${recyclingKey}-${key}`}
      />
    );

    if (!isStacked) {
      return renderCover(item, "single");
    }

    if (isNextChapterHandoff) {
      const [completed, next] = items;
      const nextTransform: Animated.WithAnimatedValue<ViewStyle> = {
        transform: [
          {
            translateX: handoffProgress.interpolate({
              inputRange: [0, 1],
              outputRange: [4, 0],
            }),
          },
          {
            rotate: handoffProgress.interpolate({
              inputRange: [0, 1],
              outputRange: ["5deg", "0deg"],
            }),
          },
        ],
      };
      const completedTransform: Animated.WithAnimatedValue<ViewStyle> = {
        opacity: handoffProgress.interpolate({
          inputRange: [0, 1],
          outputRange: [1, 0],
        }),
        transform: [
          {
            translateX: handoffProgress.interpolate({
              inputRange: [0, 1],
              outputRange: [-4, -48],
            }),
          },
          {
            translateY: handoffProgress.interpolate({
              inputRange: [0, 1],
              outputRange: [0, -18],
            }),
          },
          {
            rotate: handoffProgress.interpolate({
              inputRange: [0, 1],
              outputRange: ["-5deg", "-12deg"],
            }),
          },
        ],
      };

      return (
        <View
          accessibilityLabel={t("navigation:dashboard.continue.handoff", {
            completed:
              completed.chapterBadge ||
              t("navigation:dashboard.continue.chapterFallback"),
            next:
              next.chapterBadge ||
              t("navigation:dashboard.continue.nextChapterFallback"),
          })}
          style={themedStyles.container}
          testID="stacked-continue-card"
        >
          <Animated.View
            pointerEvents="none"
            style={[
              themedStyles.layer,
              themedStyles.handoffNextLayer,
              nextTransform,
            ]}
            testID="continue-handoff-next"
          >
            {renderCover(next, "handoff-next")}
          </Animated.View>
          <Animated.View
            pointerEvents="none"
            style={[
              themedStyles.layer,
              themedStyles.handoffCompletedLayer,
              completedTransform,
            ]}
            testID="continue-handoff-completed"
          >
            {renderCover(completed, "handoff-completed")}
          </Animated.View>

          <View
            pointerEvents="none"
            style={themedStyles.countPill}
            testID="continue-stack-count"
          >
            <Text style={themedStyles.countText}>
              {t("navigation:dashboard.continue.nextBadge")}
            </Text>
          </View>
        </View>
      );
    }

    const [front, middle, back] = items;

    return (
      <View
        accessibilityLabel={t("navigation:dashboard.continue.stackA11y", {
          count: item.stackCount ?? 1,
          formattedCount: formatter.formatNumber(item.stackCount ?? 1),
          title: item.title,
        })}
        style={themedStyles.container}
        testID="stacked-continue-card"
      >
        {back ? (
          <View
            pointerEvents="none"
            style={[themedStyles.layer, themedStyles.threeCardBackLayer]}
            testID="continue-stack-layer-back"
          >
            {renderCover(back, "back")}
          </View>
        ) : null}
        {middle ? (
          <View
            pointerEvents="none"
            style={[
              themedStyles.layer,
              back
                ? themedStyles.threeCardMiddleLayer
                : themedStyles.twoCardBackLayer,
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
            themedStyles.layer,
            back
              ? themedStyles.threeCardFrontLayer
              : themedStyles.twoCardFrontLayer,
          ]}
          testID="continue-stack-layer-front"
        >
          {renderCover(front, "front")}
        </View>

        <View
          pointerEvents="none"
          style={themedStyles.countPill}
          testID="continue-stack-count"
        >
          <Text style={themedStyles.countText}>
            +{(item.stackCount ?? 1) - 1}
          </Text>
        </View>
      </View>
    );
  },
);
