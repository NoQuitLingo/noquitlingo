import { useI18n } from "@noquitlingo/i18n/react";
import { useEffect, useRef } from "react";
import { Animated, StyleSheet, View, type ViewStyle } from "react-native";

import { rgbaToken } from "../../../styles/tokens";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../../theme/mobileThemeContext";
import { createThemedStyles } from "../../../theme/mobileTheme";

type SkeletonBlockProps = {
  height: number;
  width?: ViewStyle["width"];
  radius?: number;
  pulse: Animated.Value;
  style?: ViewStyle;
};

function useSkeletonMotion() {
  const opacity = useRef(new Animated.Value(0.54)).current;
  const shimmer = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    const pulseAnimation = Animated.loop(
      Animated.sequence([
        Animated.timing(opacity, {
          toValue: 0.78,
          duration: 1000,
          isInteraction: false,
          useNativeDriver: true,
        }),
        Animated.timing(opacity, {
          toValue: 0.54,
          duration: 1000,
          isInteraction: false,
          useNativeDriver: true,
        }),
      ]),
    );
    const shimmerAnimation = Animated.loop(
      Animated.sequence([
        Animated.timing(shimmer, {
          toValue: 1,
          duration: 1900,
          isInteraction: false,
          useNativeDriver: true,
        }),
        Animated.timing(shimmer, {
          toValue: 0,
          duration: 0,
          isInteraction: false,
          useNativeDriver: true,
        }),
      ]),
    );

    pulseAnimation.start();
    shimmerAnimation.start();
    return () => {
      pulseAnimation.stop();
      shimmerAnimation.stop();
    };
  }, [opacity, shimmer]);

  return { pulse: opacity, shimmer };
}

function SkeletonShimmer({
  shimmer,
  travelDistance,
}: {
  shimmer: Animated.Value;
  travelDistance: number;
}) {
  const themedStyles = useThemedStyles(styles);
  const translateX = shimmer.interpolate({
    inputRange: [0, 1],
    outputRange: [-56, travelDistance],
  });

  return (
    <Animated.View
      testID="nav-home-skeleton-shimmer"
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no"
      style={[themedStyles.sheen, { transform: [{ translateX }] }]}
    />
  );
}

function SkeletonBlock({
  height,
  width = "100%",
  radius = 999,
  pulse,
  style,
}: SkeletonBlockProps) {
  const themedStyles = useThemedStyles(styles);
  return (
    <Animated.View
      accessibilityElementsHidden
      importantForAccessibility="no"
      style={[
        themedStyles.block,
        { height, width, borderRadius: radius, opacity: pulse },
        style,
      ]}
    />
  );
}

function ContinueCardSkeleton({
  width,
  pulse,
  shimmer,
}: {
  width: number;
  pulse: Animated.Value;
  shimmer: Animated.Value;
}) {
  const themedStyles = useThemedStyles(styles);
  return (
    <View className="mr-3" style={{ width }}>
      <View
        className="overflow-hidden rounded-xl border"
        style={themedStyles.coverCard}
      >
        <SkeletonBlock
          pulse={pulse}
          height={20}
          width={58}
          style={themedStyles.coverTypePill}
        />
        <SkeletonShimmer shimmer={shimmer} travelDistance={width + 120} />
      </View>
      <View className="mt-2">
        <SkeletonBlock pulse={pulse} height={13} width="82%" />
        <SkeletonBlock
          pulse={pulse}
          height={11}
          width="58%"
          style={themedStyles.lineSpacing}
        />
      </View>
      <SkeletonBlock
        pulse={pulse}
        height={26}
        width={78}
        style={themedStyles.actionPill}
      />
    </View>
  );
}

function HomeCollectionCardSkeleton({
  pulse,
  shimmer,
}: {
  pulse: Animated.Value;
  shimmer: Animated.Value;
}) {
  const { nativeWindFallbacks } = useMobileTheme();
  const themedStyles = useThemedStyles(styles);
  return (
    <View
      testID="nav-home-collection-skeleton-card"
      className="border-t border-border-default py-5"
      style={themedStyles.collectionStrip}
    >
      <View className="flex-row items-start justify-between gap-3">
        <View className="flex-1">
          <SkeletonBlock pulse={pulse} height={16} width="56%" />
          <SkeletonBlock
            pulse={pulse}
            height={11}
            width="96%"
            style={themedStyles.lineSpacing}
          />
          <SkeletonBlock
            pulse={pulse}
            height={11}
            width="64%"
            style={themedStyles.tightLineSpacing}
          />
        </View>
        <SkeletonBlock pulse={pulse} height={24} width={88} />
      </View>
      <View className="mt-4 flex-row overflow-hidden">
        {[0, 1, 2].map((item) => (
          <View
            key={item}
            className="mr-3"
            style={themedStyles.collectionRailCard}
          >
            <View
              className="overflow-hidden rounded-xl border"
              style={themedStyles.coverCard}
            >
              <SkeletonBlock
                pulse={pulse}
                height={18}
                width={52}
                style={themedStyles.coverTypePill}
              />
            </View>
            <SkeletonBlock
              pulse={pulse}
              height={12}
              width="86%"
              style={themedStyles.lineSpacing}
            />
            <SkeletonBlock
              pulse={pulse}
              height={10}
              width="60%"
              style={themedStyles.tightLineSpacing}
            />
          </View>
        ))}
      </View>
      <View
        className="absolute right-4 top-[72px] h-9 w-9 items-center justify-center rounded-full border border-border-default"
        style={nativeWindFallbacks.borderDefault}
      >
        <SkeletonBlock pulse={pulse} height={16} width={16} />
      </View>
      <SkeletonShimmer shimmer={shimmer} travelDistance={420} />
    </View>
  );
}

function SourceGridCardSkeleton({
  pulse,
  shimmer,
}: {
  pulse: Animated.Value;
  shimmer: Animated.Value;
}) {
  const themedStyles = useThemedStyles(styles);
  return (
    <View
      testID="nav-source-grid-skeleton-card"
      style={themedStyles.sourceGridCard}
    >
      <View
        className="overflow-hidden rounded-xl border"
        style={themedStyles.sourceGridCover}
      >
        <SkeletonBlock
          pulse={pulse}
          height={18}
          width={52}
          style={themedStyles.coverTypePill}
        />
        <SkeletonShimmer shimmer={shimmer} travelDistance={260} />
      </View>
      <View className="mt-2">
        <SkeletonBlock pulse={pulse} height={13} width="86%" />
        <SkeletonBlock
          pulse={pulse}
          height={11}
          width="62%"
          style={themedStyles.tightLineSpacing}
        />
      </View>
    </View>
  );
}

export function NavHomeLoadingSkeleton({
  contentWidth,
  continueCardWidth = Math.min(182, Math.max(150, contentWidth * 0.46)),
}: {
  contentWidth: number;
  continueCardWidth?: number;
}) {
  const { t } = useI18n();
  const themedStyles = useThemedStyles(styles);
  const { pulse, shimmer } = useSkeletonMotion();

  return (
    <View
      accessibilityRole="progressbar"
      accessibilityLabel={t("navigation:dashboard.source.loadingHome")}
      accessibilityState={{ busy: true }}
      className="mt-2"
    >
      <View className="mb-5">
        <SkeletonBlock
          pulse={pulse}
          height={27}
          width="82%"
          style={themedStyles.heroLine}
        />
      </View>

      <View className="flex-row overflow-hidden">
        {Array.from(
          { length: Math.ceil(contentWidth / (continueCardWidth + 12)) },
          (_, item) => (
            <ContinueCardSkeleton
              key={item}
              width={continueCardWidth}
              pulse={pulse}
              shimmer={shimmer}
            />
          ),
        )}
      </View>

      <View className="mt-7 gap-2.5">
        {[0, 1, 2].map((item) => (
          <HomeCollectionCardSkeleton
            key={item}
            pulse={pulse}
            shimmer={shimmer}
          />
        ))}
      </View>
    </View>
  );
}

function HomeCollectionCardsLoadingSkeleton({ label }: { label: string }) {
  const { pulse, shimmer } = useSkeletonMotion();

  return (
    <View
      accessibilityRole="progressbar"
      accessibilityLabel={label}
      accessibilityState={{ busy: true }}
    >
      <View className="gap-2.5">
        {[0, 1, 2].map((item) => (
          <HomeCollectionCardSkeleton
            key={item}
            pulse={pulse}
            shimmer={shimmer}
          />
        ))}
      </View>
    </View>
  );
}

function SourceGridLoadingSkeleton({ label }: { label: string }) {
  const { pulse, shimmer } = useSkeletonMotion();

  return (
    <View
      accessibilityRole="progressbar"
      accessibilityLabel={label}
      accessibilityState={{ busy: true }}
    >
      <View className="mt-1 flex-row flex-wrap justify-between">
        {[0, 1, 2, 3].map((item) => (
          <SourceGridCardSkeleton key={item} pulse={pulse} shimmer={shimmer} />
        ))}
      </View>
    </View>
  );
}

export function NavHomeCollectionLoadingSkeleton() {
  const { t } = useI18n();
  return (
    <HomeCollectionCardsLoadingSkeleton
      label={t("navigation:dashboard.source.loadingCollections")}
    />
  );
}

export function ReadingSourcesLoadingSkeleton() {
  const { t } = useI18n();
  return (
    <SourceGridLoadingSkeleton
      label={t("navigation:dashboard.source.loadingReading")}
    />
  );
}

export function AudiobookSourcesLoadingSkeleton() {
  const { t } = useI18n();
  return (
    <SourceGridLoadingSkeleton
      label={t("navigation:dashboard.source.loadingAudiobook")}
    />
  );
}

export function VisualReadingSourcesLoadingSkeleton() {
  const { t } = useI18n();
  return (
    <SourceGridLoadingSkeleton
      label={t("navigation:dashboard.source.loadingVisualReading")}
    />
  );
}

const styles = createThemedStyles(({ colors }) => ({
  block: {
    backgroundColor: rgbaToken("107, 114, 128", 0.15),
  },
  sheen: {
    position: "absolute",
    top: -4,
    bottom: -4,
    left: -40,
    width: 28,
    borderRadius: 999,
    backgroundColor: rgbaToken("255, 255, 255", 0.24),
  },
  coverCard: {
    aspectRatio: 2 / 3,
    backgroundColor: rgbaToken(colors.action.primaryBgRgb, 0.08),
    borderColor: colors.border.subtle,
  },
  coverTypePill: {
    position: "absolute",
    left: 8,
    top: 8,
  },
  lineSpacing: {
    marginTop: 8,
  },
  tightLineSpacing: {
    marginTop: 6,
  },
  actionPill: {
    marginTop: 10,
  },
  heroLine: {
    marginTop: 12,
  },
  collectionStrip: {
    position: "relative",
    overflow: "hidden",
    borderColor: colors.border.default,
  },
  collectionRailCard: {
    width: 112,
  },
  sourceGridCard: {
    width: "48%",
    marginBottom: 14,
  },
  sourceGridCover: {
    position: "relative",
    overflow: "hidden",
    aspectRatio: 2 / 3,
    backgroundColor: rgbaToken(colors.action.primaryBgRgb, 0.08),
    borderColor: colors.border.subtle,
  },
}));
