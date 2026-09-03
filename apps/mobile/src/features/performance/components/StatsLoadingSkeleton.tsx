import { useEffect, useRef } from "react";
import { Animated, ScrollView, StyleSheet, View } from "react-native";
import { useI18n } from "@lumoralingo/i18n/react";

import { rgbaToken } from "../../../styles/tokens";
import { useThemedStyles } from "../../../theme/mobileThemeContext";
import { createThemedStyles } from "../../../theme/mobileTheme";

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
  surface: {
    backgroundColor: rgbaToken(colors.surface.cardRgb, 0.96),
    borderWidth: 1,
    borderColor: colors.border.subtle,
    overflow: "hidden",
  },
  control: {
    width: 220,
    height: 42,
    borderRadius: 12,
  },
  refresh: {
    width: 36,
    height: 36,
    borderRadius: 9,
  },
  debugLink: {
    width: 36,
    height: 8,
    borderRadius: 999,
  },
  kpiCard: {
    minHeight: 66,
    flexBasis: "48%",
    flexGrow: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    padding: 12,
    borderRadius: 12,
  },
  icon: {
    width: 18,
    height: 18,
    borderRadius: 5,
  },
  section: {
    marginBottom: 16,
    padding: 16,
    borderRadius: 16,
  },
  sectionHeader: {
    width: 132,
    height: 13,
    borderRadius: 999,
  },
  chart: {
    height: 210,
    marginTop: 20,
    borderRadius: 12,
  },
  heatmap: {
    height: 156,
    marginTop: 20,
    borderRadius: 12,
  },
  rankingRow: {
    height: 44,
    marginTop: 12,
    borderRadius: 10,
  },
  metricValue: {
    width: "54%",
    height: 14,
    borderRadius: 999,
  },
  metricLabel: {
    width: "76%",
    height: 8,
    borderRadius: 999,
  },
}));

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
      testID="stats-skeleton-shimmer"
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no"
      style={[themedStyles.sheen, { transform: [{ translateX }] }]}
    />
  );
}

export function StatsLoadingSkeleton() {
  const { t } = useI18n();
  const themedStyles = useThemedStyles(styles);
  const pulse = useRef(new Animated.Value(0.52)).current;
  const shimmer = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    const pulseAnimation = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, {
          toValue: 0.82,
          duration: 900,
          isInteraction: false,
          useNativeDriver: true,
        }),
        Animated.timing(pulse, {
          toValue: 0.52,
          duration: 900,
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
  }, [pulse, shimmer]);

  const blockStyle = [themedStyles.block, { opacity: pulse }];

  return (
    <ScrollView
      testID="stats-loading-skeleton"
      className="flex-1 px-4 pt-4"
      contentContainerStyle={{ paddingBottom: 120 }}
      accessibilityLabel={t("learning:performance.loading.statistics")}
    >
      <View testID="stats-controls-skeleton" className="mb-8">
        <View className="flex-row items-center justify-between">
          <Animated.View style={[...blockStyle, themedStyles.control]} />
          <Animated.View style={[...blockStyle, themedStyles.refresh]} />
        </View>
        <View className="mt-4 flex-row gap-3">
          {[0, 1, 2, 3].map((item) => (
            <Animated.View
              key={item}
              style={[...blockStyle, themedStyles.debugLink]}
            />
          ))}
        </View>
      </View>

      <View className="mb-6 flex-row flex-wrap gap-2">
        {[0, 1, 2, 3].map((item) => (
          <View
            key={item}
            testID="stats-kpi-skeleton-card"
            style={[themedStyles.surface, themedStyles.kpiCard]}
          >
            <Animated.View style={[...blockStyle, themedStyles.icon]} />
            <View className="flex-1 gap-2">
              <Animated.View
                style={[...blockStyle, themedStyles.metricValue]}
              />
              <Animated.View
                style={[...blockStyle, themedStyles.metricLabel]}
              />
            </View>
            <SkeletonShimmer shimmer={shimmer} travelDistance={220} />
          </View>
        ))}
      </View>

      <View
        testID="stats-trends-skeleton"
        style={[themedStyles.surface, themedStyles.section]}
      >
        <Animated.View style={[...blockStyle, themedStyles.sectionHeader]} />
        <Animated.View style={[...blockStyle, themedStyles.chart]} />
        <SkeletonShimmer shimmer={shimmer} travelDistance={420} />
      </View>

      <View
        testID="stats-activity-skeleton"
        style={[themedStyles.surface, themedStyles.section]}
      >
        <Animated.View style={[...blockStyle, themedStyles.sectionHeader]} />
        <Animated.View style={[...blockStyle, themedStyles.heatmap]} />
        <SkeletonShimmer shimmer={shimmer} travelDistance={420} />
      </View>

      <View
        testID="stats-podcast-skeleton"
        style={[themedStyles.surface, themedStyles.section]}
      >
        <Animated.View style={[...blockStyle, themedStyles.sectionHeader]} />
        {[0, 1, 2].map((item) => (
          <Animated.View
            key={item}
            style={[...blockStyle, themedStyles.rankingRow]}
          />
        ))}
        <SkeletonShimmer shimmer={shimmer} travelDistance={420} />
      </View>
    </ScrollView>
  );
}
