import { useEffect, useRef } from "react";
import {
  Animated,
  StyleSheet,
  Text,
  View,
  type ViewStyle,
} from "react-native";

import { nativeWindFallbacks } from "../../../styles/nativeWindFallbacks";
import { colorTokens, rgbaToken } from "../../../styles/tokens";

type SkeletonBlockProps = {
  height: number;
  width?: ViewStyle["width"];
  radius?: number;
  pulse: Animated.Value;
  style?: ViewStyle;
};

function useSkeletonPulse() {
  const opacity = useRef(new Animated.Value(0.58)).current;

  useEffect(() => {
    const animation = Animated.loop(
      Animated.sequence([
        Animated.timing(opacity, {
          toValue: 1,
          duration: 760,
          useNativeDriver: true,
        }),
        Animated.timing(opacity, {
          toValue: 0.58,
          duration: 760,
          useNativeDriver: true,
        }),
      ]),
    );

    animation.start();
    return () => {
      animation.stop();
    };
  }, [opacity]);

  return opacity;
}

function SkeletonBlock({
  height,
  width = "100%",
  radius = 999,
  pulse,
  style,
}: SkeletonBlockProps) {
  return (
    <Animated.View
      accessibilityElementsHidden
      importantForAccessibility="no"
      style={[
        styles.block,
        { height, width, borderRadius: radius, opacity: pulse },
        style,
      ]}
    />
  );
}

function ContinueCardSkeleton({
  width,
  pulse,
}: {
  width: number;
  pulse: Animated.Value;
}) {
  return (
    <View className="mr-3" style={{ width }}>
      <View className="overflow-hidden rounded-xl border" style={styles.coverCard}>
        <SkeletonBlock
          pulse={pulse}
          height={20}
          width={58}
          style={styles.coverTypePill}
        />
        <SkeletonBlock
          pulse={pulse}
          height={34}
          width={48}
          radius={14}
          style={styles.coverGlyph}
        />
      </View>
      <View className="mt-2">
        <SkeletonBlock pulse={pulse} height={13} width="82%" />
        <SkeletonBlock
          pulse={pulse}
          height={11}
          width="58%"
          style={styles.lineSpacing}
        />
      </View>
      <SkeletonBlock pulse={pulse} height={26} width={78} style={styles.actionPill} />
    </View>
  );
}

function SourceCardSkeleton({ pulse }: { pulse: Animated.Value }) {
  return (
    <View className="rounded-2xl border px-4 py-4" style={styles.sourceCard}>
      <View className="flex-row items-center justify-between">
        <View className="flex-1 pr-3">
          <SkeletonBlock pulse={pulse} height={16} width="56%" />
          <SkeletonBlock
            pulse={pulse}
            height={11}
            width="96%"
            style={styles.lineSpacing}
          />
          <SkeletonBlock
            pulse={pulse}
            height={11}
            width="64%"
            style={styles.tightLineSpacing}
          />
          <SkeletonBlock pulse={pulse} height={12} width={88} style={styles.metaLine} />
        </View>
        <View className="h-14 w-[104px] flex-row items-end justify-end">
          {[0, 1, 2].map((item) => (
            <Animated.View
              key={item}
              style={[
                styles.miniCover,
                {
                  marginLeft: item > 0 ? -12 : 0,
                  opacity: pulse,
                  zIndex: 3 - item,
                },
              ]}
            />
          ))}
        </View>
      </View>
    </View>
  );
}

export function NavHomeLoadingSkeleton({ contentWidth }: { contentWidth: number }) {
  const pulse = useSkeletonPulse();
  const continueCardWidth = Math.min(182, Math.max(150, contentWidth * 0.46));

  return (
    <View
      accessibilityRole="progressbar"
      accessibilityLabel="Loading home dashboard"
      className="mt-2"
    >
      <Text className="text-text-muted text-[10px] font-bold uppercase tracking-wide">
        Loading home dashboard
      </Text>

      <View className="mb-5 mt-3">
        <View
          className="self-start rounded-full border border-border-default bg-bg-elevated px-3 py-1"
          style={nativeWindFallbacks.borderDefault}
        >
          <Text className="text-text-muted text-[10px] uppercase font-bold">
            Continue Learning
          </Text>
        </View>
        <SkeletonBlock pulse={pulse} height={27} width="82%" style={styles.heroLine} />
      </View>

      <View className="flex-row overflow-hidden">
        {[0, 1, 2].map((item) => (
          <ContinueCardSkeleton key={item} width={continueCardWidth} pulse={pulse} />
        ))}
      </View>

      <View className="mb-4 mt-7 flex-row items-end justify-between">
        <View>
          <Text className="text-text-primary text-lg font-bold">
            Explore Collections
          </Text>
          <SkeletonBlock pulse={pulse} height={11} width={190} style={styles.lineSpacing} />
        </View>
        <SkeletonBlock pulse={pulse} height={24} width={82} />
      </View>

      <View className="gap-2.5">
        {[0, 1, 2].map((item) => (
          <SourceCardSkeleton key={item} pulse={pulse} />
        ))}
      </View>
    </View>
  );
}

export function NavSourcesLoadingSkeleton() {
  const pulse = useSkeletonPulse();

  return (
    <View
      accessibilityRole="progressbar"
      accessibilityLabel="Loading source collections"
    >
      <Text className="text-text-muted text-[10px] font-bold uppercase tracking-wide mb-3">
        Loading source collections
      </Text>
      <View className="gap-2.5">
        {[0, 1, 2].map((item) => (
          <SourceCardSkeleton key={item} pulse={pulse} />
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  block: {
    backgroundColor: rgbaToken("107, 114, 128", 0.15),
  },
  coverCard: {
    aspectRatio: 2 / 3,
    backgroundColor: rgbaToken(colorTokens.accent.primaryRgb, 0.08),
    borderColor: colorTokens.border.subtle,
  },
  coverTypePill: {
    position: "absolute",
    left: 8,
    top: 8,
  },
  coverGlyph: {
    position: "absolute",
    left: 12,
    bottom: 12,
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
  metaLine: {
    marginTop: 12,
  },
  sourceCard: {
    backgroundColor: rgbaToken("249, 250, 251", 0.94),
    borderColor: colorTokens.border.subtle,
  },
  miniCover: {
    width: 40,
    height: 56,
    borderRadius: 8,
    backgroundColor: rgbaToken("107, 114, 128", 0.13),
  },
});
