import { useI18n } from "@lumoralingo/i18n/react";
import { memo, useCallback, useMemo } from "react";
import {
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import { useSharedValue, withTiming } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { LegendList } from "@legendapp/list/react-native";
import { PullProgressAffordance } from "../../../components/PullProgressAffordance";
import { CoverCard } from "../../../components/nav/NavCards";
import type { CollectionId, SourceCard } from "../navTypes";
import { useMobileTheme } from "../../../theme/mobileThemeContext";
import { ForwardArrowIcon } from "../../../components/ui/DirectionalIcons";

const COLLECTION_PULL_ENTER_THRESHOLD = 56;
const COLLECTION_PULL_MAX_OFFSET = 72;
const HOME_COLLECTION_RAIL_DRAW_DISTANCE = 160;
const HOME_COLLECTION_RAIL_GAP = 12;
const HOME_COLLECTION_RAIL_TEXT_HEIGHT = 60;
const HOME_COLLECTION_SOURCE_CARD_MAX_WIDTH = 132;
const HOME_COLLECTION_SOURCE_CARD_SCALE = 0.85;
const homeCollectionRailStyles = StyleSheet.create({
  content: {
    paddingStart: 0,
    paddingEnd: 20,
  },
  list: {
    marginTop: 16,
  },
  separator: {
    width: HOME_COLLECTION_RAIL_GAP,
  },
  pullAffordance: {
    position: "absolute",
    end: 12,
    top: 68,
    zIndex: 8,
  },
});

const getSourceCardKey = (source: SourceCard) => source.id;

function HomeCollectionRailSeparator() {
  return <View style={homeCollectionRailStyles.separator} />;
}

type HomeCollectionRailProps = {
  collectionId: CollectionId;
  imageAuthToken: string | null;
  onEnterCollection: (collectionId: CollectionId) => void;
  onOpenSource: (source: SourceCard) => void;
  resolveRenderCoverUri: (uri?: string | null) => string | null;
  sourceCardWidth: number;
  sources: SourceCard[];
};

export const HomeCollectionRail = memo(function HomeCollectionRail({
  collectionId,
  imageAuthToken,
  onEnterCollection,
  onOpenSource,
  resolveRenderCoverUri,
  sourceCardWidth,
  sources,
}: HomeCollectionRailProps) {
  const { locale, t } = useI18n();
  const { colors } = useMobileTheme();
  const railX = useSharedValue(0);
  const railContentWidth = useSharedValue(0);
  const railViewportWidth = useSharedValue(0);
  const edgePullStartTranslationX = useSharedValue(Number.NaN);
  const pullOffset = useSharedValue(0);
  const pullReady = useSharedValue(false);
  const railItemWidth = Math.round(
    Math.min(HOME_COLLECTION_SOURCE_CARD_MAX_WIDTH, sourceCardWidth) *
      HOME_COLLECTION_SOURCE_CARD_SCALE,
  );
  const railItemStyle = useMemo(
    () => ({ width: railItemWidth }),
    [railItemWidth],
  );
  const railListStyle = useMemo(
    () => [
      homeCollectionRailStyles.list,
      {
        height:
          Math.ceil(railItemWidth / (2 / 3)) + HOME_COLLECTION_RAIL_TEXT_HEIGHT,
      },
    ],
    [railItemWidth],
  );

  const resetPull = useCallback(() => {
    edgePullStartTranslationX.value = Number.NaN;
    pullOffset.value = withTiming(0, { duration: 140 });
    pullReady.value = false;
  }, [edgePullStartTranslationX, pullOffset, pullReady]);

  const handleRailScroll = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      railX.value = event.nativeEvent.contentOffset.x;
      railContentWidth.value = event.nativeEvent.contentSize.width;
      railViewportWidth.value = event.nativeEvent.layoutMeasurement.width;
    },
    [railContentWidth, railViewportWidth, railX],
  );
  const handleRailLayout = useCallback(
    (event: LayoutChangeEvent) => {
      railViewportWidth.value = event.nativeEvent.layout.width;
    },
    [railViewportWidth],
  );
  const handleRailContentSizeChange = useCallback(
    (width: number) => {
      railContentWidth.value = width;
    },
    [railContentWidth],
  );

  const renderSource = useCallback(
    ({ item: source }: { item: SourceCard }) => (
      <View style={railItemStyle}>
        <TouchableOpacity
          accessibilityLabel={t("navigation:dashboard.a11y.openSource", {
            title: source.title,
          })}
          accessibilityRole="button"
          activeOpacity={0.78}
          onPress={() => onOpenSource(source)}
        >
          <CoverCard
            title={source.title}
            subtitle={source.subtitle}
            coverGlyph={source.coverGlyph}
            coverImage={resolveRenderCoverUri(source.coverImage)}
            imageAuthToken={imageAuthToken}
            toneIndex={source.toneIndex}
            typeLabel={
              source.sourceType === "epub"
                ? "EPUB"
                : source.sourceType.toUpperCase()
            }
            problemLabel={
              source.isProblem
                ? t("navigation:dashboard.source.failed")
                : undefined
            }
            recyclingKey={source.id}
            showBorder={false}
          />
          <View className="mt-2 min-h-[44px]">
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
    ),
    [
      imageAuthToken,
      locale,
      onOpenSource,
      railItemStyle,
      resolveRenderCoverUri,
      t,
    ],
  );

  const railGesture = useMemo(
    () =>
      Gesture.Simultaneous(
        Gesture.Native(),
        Gesture.Pan()
          .activeOffsetX([-8, 8])
          .failOffsetY([-28, 28])
          .onBegin(() => {
            const atRightEdge =
              railContentWidth.value > 0 &&
              railViewportWidth.value > 0 &&
              (railContentWidth.value <= railViewportWidth.value + 2 ||
                railX.value + railViewportWidth.value >=
                  railContentWidth.value - 2);
            edgePullStartTranslationX.value = atRightEdge ? 0 : Number.NaN;
          })
          .onUpdate((event) => {
            const atRightEdge =
              railContentWidth.value > 0 &&
              railViewportWidth.value > 0 &&
              (railContentWidth.value <= railViewportWidth.value + 2 ||
                railX.value + railViewportWidth.value >=
                  railContentWidth.value - 2);
            if (!atRightEdge) {
              edgePullStartTranslationX.value = Number.NaN;
              pullOffset.value = 0;
              pullReady.value = false;
              return;
            }

            if (Number.isNaN(edgePullStartTranslationX.value)) {
              edgePullStartTranslationX.value = event.translationX;
            }

            const pullDistance = Math.max(
              0,
              edgePullStartTranslationX.value - event.translationX,
            );
            if (
              pullDistance <= 8 ||
              Math.abs(event.translationY) > pullDistance
            ) {
              pullOffset.value = 0;
              pullReady.value = false;
              return;
            }

            const nextOffset = Math.min(
              COLLECTION_PULL_MAX_OFFSET,
              pullDistance * 0.55,
            );
            pullOffset.value = nextOffset;
            pullReady.value = nextOffset >= COLLECTION_PULL_ENTER_THRESHOLD;
          })
          .onEnd((_event, success) => {
            if (success && pullReady.value) {
              scheduleOnRN(onEnterCollection, collectionId);
            }
            edgePullStartTranslationX.value = Number.NaN;
            pullOffset.value = withTiming(0, { duration: 140 });
            pullReady.value = false;
          })
          .onFinalize(() => {
            edgePullStartTranslationX.value = Number.NaN;
            pullOffset.value = withTiming(0, { duration: 140 });
            pullReady.value = false;
          }),
      ),
    [
      edgePullStartTranslationX,
      collectionId,
      onEnterCollection,
      pullOffset,
      pullReady,
      railContentWidth,
      railViewportWidth,
      railX,
    ],
  );

  return (
    <View
      className="relative"
      testID={`mobile-home-collection-rail-shell-${collectionId}`}
    >
      <GestureDetector gesture={railGesture}>
        <LegendList
          data={sources}
          horizontal
          keyExtractor={getSourceCardKey}
          renderItem={renderSource}
          recycleItems
          maintainVisibleContentPosition={false}
          drawDistance={HOME_COLLECTION_RAIL_DRAW_DISTANCE}
          estimatedItemSize={railItemWidth + HOME_COLLECTION_RAIL_GAP}
          ItemSeparatorComponent={HomeCollectionRailSeparator}
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={homeCollectionRailStyles.content}
          style={railListStyle}
          testID={`mobile-home-collection-rail-${collectionId}`}
          scrollEventThrottle={16}
          onScroll={handleRailScroll}
          onLayout={handleRailLayout}
          onContentSizeChange={handleRailContentSizeChange}
          onTouchCancel={resetPull}
        />
      </GestureDetector>
      <PullProgressAffordance
        direction="right"
        progressRingTestID={`mobile-home-collection-pull-progress-ring-${collectionId}`}
        pullValue={pullOffset}
        style={homeCollectionRailStyles.pullAffordance}
        testID={`mobile-home-collection-pull-affordance-${collectionId}`}
        translateDistance={COLLECTION_PULL_ENTER_THRESHOLD * 0.18}
        triggerValue={COLLECTION_PULL_ENTER_THRESHOLD}
      >
        <ForwardArrowIcon size={20} color={colors.text.inverse} />
      </PullProgressAffordance>
    </View>
  );
});
