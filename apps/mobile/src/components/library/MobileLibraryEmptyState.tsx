import { Text, View } from "react-native";
import { BookOpen, Plus } from "lucide-react-native";

import { createThemedStyles } from "../../theme/mobileTheme";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../theme/mobileThemeContext";
import { StyledPressable } from "../ui/StyledPressable";

export function MobileLibraryEmptyState({
  title,
  message,
  action,
}: {
  title: string;
  message: string;
  action?: {
    label: string;
    onPress: () => void;
    variant: "add" | "secondary";
  };
}) {
  const { colors } = useMobileTheme();
  const styles = useThemedStyles(emptyStateStyles);
  const isAddAction = action?.variant === "add";

  return (
    <View style={styles.card}>
      <BookOpen color={colors.text.muted} size={42} />
      <Text accessibilityRole="header" style={styles.title}>
        {title}
      </Text>
      <Text style={styles.message}>{message}</Text>
      {action ? (
        <StyledPressable
          accessibilityRole="button"
          onPress={action.onPress}
          style={({ pressed }) => [
            styles.button,
            isAddAction ? styles.addButton : styles.secondaryButton,
            pressed
              ? isAddAction
                ? styles.addButtonPressed
                : styles.secondaryButtonPressed
              : null,
          ]}
        >
          {isAddAction ? (
            <Plus color={colors.action.primaryFg} size={17} />
          ) : null}
          <Text
            style={
              isAddAction ? styles.addButtonText : styles.secondaryButtonText
            }
          >
            {action.label}
          </Text>
        </StyledPressable>
      ) : null}
    </View>
  );
}

const emptyStateStyles = createThemedStyles(({ colors }) => ({
  card: {
    alignItems: "center",
    borderColor: colors.border.default,
    borderRadius: 18,
    borderStyle: "dashed",
    borderWidth: 1,
    marginTop: 22,
    paddingHorizontal: 24,
    paddingVertical: 42,
  },
  title: {
    color: colors.text.primary,
    fontSize: 18,
    fontWeight: "700",
    marginTop: 14,
    textAlign: "center",
  },
  message: {
    color: colors.text.muted,
    fontSize: 13,
    lineHeight: 20,
    marginTop: 8,
    maxWidth: 290,
    textAlign: "center",
  },
  button: {
    alignItems: "center",
    borderRadius: 999,
    justifyContent: "center",
    minHeight: 44,
    paddingHorizontal: 18,
  },
  addButton: {
    backgroundColor: colors.action.primaryBg,
    flexDirection: "row",
    gap: 7,
    marginTop: 20,
  },
  addButtonPressed: { backgroundColor: colors.action.primaryBgPressed },
  addButtonText: {
    color: colors.action.primaryFg,
    flexShrink: 1,
    fontSize: 12,
    fontWeight: "700",
  },
  secondaryButton: {
    backgroundColor: colors.surface.card,
    borderColor: colors.border.default,
    borderWidth: 1,
    marginTop: 18,
  },
  secondaryButtonPressed: { backgroundColor: colors.surface.cardHover },
  secondaryButtonText: {
    color: colors.text.primary,
    fontSize: 13,
    fontWeight: "700",
  },
}));
