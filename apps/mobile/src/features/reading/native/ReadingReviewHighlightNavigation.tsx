import { ChevronDown, ChevronUp } from "lucide-react-native";
import { Pressable, StyleSheet, View } from "react-native";

import { colorTokens } from "../../../styles/tokens";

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
  const previousDisabled = previousTarget === null;
  const nextDisabled = nextTarget === null;

  return (
    <View
      accessibilityLabel="Article highlight navigation"
      style={styles.container}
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
          styles.button,
          previousDisabled && styles.disabled,
          pressed && !previousDisabled && styles.pressed,
        ]}
        testID="reading-review-previous-highlight"
      >
        <ChevronUp
          color={
            previousDisabled
              ? colorTokens.text.disabled
              : colorTokens.text.secondary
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
          styles.button,
          nextDisabled && styles.disabled,
          pressed && !nextDisabled && styles.pressed,
        ]}
        testID="reading-review-next-highlight"
      >
        <ChevronDown
          color={
            nextDisabled
              ? colorTokens.text.disabled
              : colorTokens.text.secondary
          }
          size={18}
          strokeWidth={2.5}
        />
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  button: {
    alignItems: "center",
    backgroundColor: colorTokens.surface.raised,
    borderColor: colorTokens.border.default,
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
});
