import { Text, useWindowDimensions, View } from "react-native";
import { BookOpen, type LucideIcon } from "lucide-react-native";

import { createThemedStyles } from "../../theme/mobileTheme";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../theme/mobileThemeContext";
import { StyledPressable } from "../ui/StyledPressable";

export function MobileLibraryEmptyState({
  title,
  message,
  singleLineMessage = false,
  icon: Icon = BookOpen,
  action,
}: {
  title: string;
  message: string;
  singleLineMessage?: boolean;
  icon?: LucideIcon;
  action?: {
    label: string;
    onPress: () => void;
    icon?: LucideIcon;
    variant?: "primary" | "secondary";
  };
}) {
  const { colors } = useMobileTheme();
  const styles = useThemedStyles(emptyStateStyles);
  const { fontScale } = useWindowDimensions();
  const fitMessageToLine = singleLineMessage && fontScale <= 1;
  const isSecondary = action?.variant === "secondary";
  const ActionIcon = action?.icon;
  const actionText = isSecondary
    ? styles.secondaryButtonText
    : styles.primaryButtonText;

  return (
    <View style={styles.card}>
      <Icon color={colors.text.muted} size={42} />
      <Text accessibilityRole="header" style={styles.title}>
        {title}
      </Text>
      <Text
        adjustsFontSizeToFit={fitMessageToLine}
        numberOfLines={fitMessageToLine ? 1 : undefined}
        style={[styles.message, singleLineMessage ? styles.wideMessage : null]}
      >
        {message}
      </Text>
      {action ? (
        <StyledPressable
          accessibilityRole="button"
          onPress={action.onPress}
          style={({ pressed }) => [
            styles.button,
            isSecondary ? styles.secondaryButton : styles.primaryButton,
            pressed
              ? isSecondary
                ? styles.secondaryButtonPressed
                : styles.primaryButtonPressed
              : null,
          ]}
        >
          {ActionIcon ? (
            <ActionIcon color={actionText.color} size={17} />
          ) : null}
          <Text style={actionText}>{action.label}</Text>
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
    borderCurve: "continuous",
    borderWidth: 1,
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
  wideMessage: {
    maxWidth: "100%",
  },
  button: {
    alignItems: "center",
    borderRadius: 999,
    flexDirection: "row",
    gap: 7,
    justifyContent: "center",
    maxWidth: "100%",
    minHeight: 44,
    paddingHorizontal: 18,
    paddingVertical: 8,
  },
  primaryButton: {
    backgroundColor: colors.action.primaryBg,
    marginTop: 20,
  },
  primaryButtonPressed: { backgroundColor: colors.action.primaryBgPressed },
  primaryButtonText: {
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
