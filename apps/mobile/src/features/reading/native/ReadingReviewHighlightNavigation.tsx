import { useI18n } from "@noquitlingo/i18n/react";
import { ChevronDown, ChevronUp } from "lucide-react-native";
import type { ReactNode } from "react";
import { View } from "react-native";
import { StyledPressable } from "../../../components/ui/StyledPressable";

import {
  useMobileTheme,
  useThemedStyles,
} from "../../../theme/mobileThemeContext";
import { createThemedStyles } from "../../../theme/mobileTheme";
type ReadingReviewHighlightNavigationProps = {
  orientation?: "horizontal" | "vertical";
  busy?: boolean;
  children?: ReactNode;
} & (
  | {
      kind?: "highlight";
      previousTarget: number | null;
      nextTarget: number | null;
      onJumpToSentence: (sentenceIndex: number) => void;
    }
  | {
      kind: "task";
      onPrevious?: () => void;
      onNext?: () => void;
    }
);

export function ReadingReviewHighlightNavigation(
  props: ReadingReviewHighlightNavigationProps,
) {
  const { colors } = useMobileTheme();
  const { t } = useI18n();
  const themedStyles = useThemedStyles(styles);
  const taskNavigation = props.kind === "task";
  const onPrevious = taskNavigation
    ? props.onPrevious
    : props.previousTarget === null
      ? undefined
      : () => props.onJumpToSentence(props.previousTarget!);
  const onNext = taskNavigation
    ? props.onNext
    : props.nextTarget === null
      ? undefined
      : () => props.onJumpToSentence(props.nextTarget!);
  const previousDisabled = !onPrevious;
  const nextDisabled = !onNext;

  return (
    <View
      accessibilityLabel={t("reading:review.highlightNavigation")}
      style={[
        themedStyles.container,
        props.orientation === "vertical" && { flexDirection: "column" },
      ]}
      testID="reading-review-highlight-navigation"
    >
      <StyledPressable
        accessibilityHint={
          taskNavigation ? undefined : t("reading:review.previousHighlightHint")
        }
        accessibilityLabel={t(
          taskNavigation
            ? "reading:review.previous"
            : "reading:review.previousHighlight",
        )}
        accessibilityRole="button"
        accessibilityState={{
          disabled: previousDisabled || Boolean(props.busy),
        }}
        disabled={previousDisabled || props.busy}
        onPress={onPrevious}
        style={({ pressed }) => [
          themedStyles.button,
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
      </StyledPressable>
      {props.children}
      <StyledPressable
        accessibilityHint={
          taskNavigation ? undefined : t("reading:review.nextHighlightHint")
        }
        accessibilityLabel={t(
          taskNavigation
            ? "reading:review.next"
            : "reading:review.nextHighlight",
        )}
        accessibilityRole="button"
        accessibilityState={{ disabled: nextDisabled || Boolean(props.busy) }}
        disabled={nextDisabled || props.busy}
        onPress={onNext}
        style={({ pressed }) => [
          themedStyles.button,
          pressed && !nextDisabled && themedStyles.pressed,
        ]}
        testID="reading-review-next-highlight"
      >
        <ChevronDown
          color={nextDisabled ? colors.text.disabled : colors.text.secondary}
          size={18}
          strokeWidth={2.5}
        />
      </StyledPressable>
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
  pressed: {
    backgroundColor: colors.surface.card,
  },
}));
