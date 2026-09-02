import { ChevronDown, ChevronUp } from "lucide-react-native";
import { Pressable, StyleSheet, View } from "react-native";

import {
  useMobileTheme,
  useThemedStyles,
} from "../../../theme/mobileThemeContext";
import { createThemedStyles } from "../../../theme/mobileTheme";
interface ReadingReviewHighlightNavigationProps {
  previousTarget: number | null;
  nextTarget: number | null;
  onJumpToSentence: (sentenceIndex: number) => void;
}

export function ReadingReviewHighlightNavigation({
  previousTarget,
  nextTarget,
  onJumpToSentence,
}: ReadingReviewHighlightNavigationProps) {
  const { colors } = useMobileTheme();
  const themedStyles = useThemedStyles(styles);
  const previousDisabled = previousTarget === null;
  const nextDisabled = nextTarget === null;

  return (
    <View
      accessibilityLabel="Article highlight navigation"
      style={themedStyles.container}
      testID="reading-review-highlight-navigation"
    >
      <Pressable
        accessibilityHint="Jumps to the previous highlighted sentence"
        accessibilityLabel="Previous article highlight"
        accessibilityRole="button"
        accessibilityState={{ disabled: previousDisabled }}
        disabled={previousDisabled}
        onPress={() => {
          if (previousTarget !== null) onJumpToSentence(previousTarget);
        }}
        style={({ pressed }) => [
          themedStyles.button,
          previousDisabled && themedStyles.disabled,
          pressed && !previousDisabled && themedStyles.pressed,
        ]}
        testID="reading-review-previous-highlight"
      >
        <ChevronUp
          color={
            previousDisabled ? colors.text.disabled : colors.text.secondary
          }
          size={18}
          strokeWidth={2.5}
        />
      </Pressable>
      <Pressable
        accessibilityHint="Jumps to the next highlighted sentence"
        accessibilityLabel="Next article highlight"
        accessibilityRole="button"
        accessibilityState={{ disabled: nextDisabled }}
        disabled={nextDisabled}
        onPress={() => {
          if (nextTarget !== null) onJumpToSentence(nextTarget);
        }}
        style={({ pressed }) => [
          themedStyles.button,
          nextDisabled && themedStyles.disabled,
          pressed && !nextDisabled && themedStyles.pressed,
        ]}
        testID="reading-review-next-highlight"
      >
        <ChevronDown
          color={nextDisabled ? colors.text.disabled : colors.text.secondary}
          size={18}
          strokeWidth={2.5}
        />
      </Pressable>
    </View>
  );
}

const styles = createThemedStyles(({ colors }) => ({
  button: {
    alignItems: "center",
    backgroundColor: colors.surface.raised,
    borderColor: colors.border.default,
    borderRadius: 14,
    borderWidth: 1,
    height: 44,
    justifyContent: "center",
    width: 44,
  },
  container: {
    alignSelf: "flex-end",
    flexDirection: "row",
    gap: 8,
  },
  disabled: {
    opacity: 0.35,
  },
  pressed: {
    opacity: 0.65,
  },
}));
