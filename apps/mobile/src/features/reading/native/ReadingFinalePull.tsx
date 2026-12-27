import { createContext, useContext } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import type { Gesture } from "react-native-gesture-handler";
import Animated, {
  useAnimatedStyle,
  type SharedValue,
} from "react-native-reanimated";
import { useI18n } from "@noquitlingo/i18n/react";
import { PullProgressAffordance } from "../../../components/PullProgressAffordance";
import { createThemedStyles } from "../../../theme/mobileTheme";
import { useThemedStyles } from "../../../theme/mobileThemeContext";

export type FinaleAction = {
  pullProgress: SharedValue<number>;
  active: boolean;
  /** UI worklet; taps schedule it on UI, native pan calls it directly. */
  finish: () => void;
  registerPanGesture: (gesture: ReturnType<typeof Gesture.Pan> | null) => void;
};
export const FinaleContext = createContext<FinaleAction | null>(null);
export const useReadingFinale = () => useContext(FinaleContext);

export function ReadingFinaleFooter({
  pullProgress,
  onFinish,
}: {
  pullProgress: SharedValue<number>;
  onFinish: () => Promise<void>;
}) {
  const themed = useThemedStyles(themedStyles);
  const { t } = useI18n();
  const idle = useAnimatedStyle(() => ({
    opacity: pullProgress.value >= 1 ? 0 : 1,
  }));
  const ready = useAnimatedStyle(() => ({
    opacity: pullProgress.value >= 1 ? 1 : 0,
  }));
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t("reading:finale.close")}
      onPress={() => void onFinish()}
      style={styles.footer}
      testID="reading-finale-trigger"
    >
      <PullProgressAffordance
        direction="up"
        idleVisible
        progressRingTestID="reading-finale-pull-progress-ring"
        testID="reading-finale-pull-affordance"
        pullValue={pullProgress}
        translateDistance={12}
      >
        <Text style={themed.arrow}>↑</Text>
      </PullProgressAffordance>
      <View
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      >
        <Animated.Text style={[themed.title, idle]}>
          {t("reading:finale.pull")}
        </Animated.Text>
        <Animated.Text style={[themed.title, StyleSheet.absoluteFill, ready]}>
          {t("reading:finale.release")}
        </Animated.Text>
      </View>
    </Pressable>
  );
}
const styles = StyleSheet.create({
  footer: {
    minHeight: 112,
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    padding: 14,
  },
});
const themedStyles = createThemedStyles(({ colors }) => ({
  title: {
    color: colors.text.primary,
    fontSize: 15,
    fontWeight: "700",
    textAlign: "center",
  },
  arrow: {
    color: colors.action.primaryFg,
    fontSize: 20,
    fontWeight: "800",
    lineHeight: 22,
  },
}));
