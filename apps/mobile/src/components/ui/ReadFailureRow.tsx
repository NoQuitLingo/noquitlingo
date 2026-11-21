import { Text, View } from "react-native";
import { createThemedStyles } from "../../theme/mobileTheme";
import { useThemedStyles } from "../../theme/mobileThemeContext";
import { RetryIconButton } from "./RetryIconButton";

export function ReadFailureRow({
  message,
  onRetry,
  retryAccessibilityLabel,
  retrying,
  variant = "list",
}: {
  message: string;
  onRetry?: () => void;
  retryAccessibilityLabel?: string;
  retrying?: boolean;
  variant?: "list" | "footer" | "screen" | "media";
}) {
  const themedStyles = useThemedStyles(styles);
  const isList = variant === "list" || variant === "footer";
  const onMediaCanvas = variant === "media";
  return (
    <View
      style={[
        themedStyles.row,
        isList && themedStyles.listRow,
        variant === "footer" && themedStyles.footerCard,
      ]}
    >
      <Text
        accessibilityLiveRegion="polite"
        accessibilityRole="alert"
        style={[
          themedStyles.message,
          isList ? themedStyles.listMessage : themedStyles.screenMessage,
          onMediaCanvas && themedStyles.mediaMessage,
        ]}
      >
        {message}
      </Text>
      {onRetry && retryAccessibilityLabel ? (
        <RetryIconButton
          accessibilityLabel={retryAccessibilityLabel}
          busy={retrying}
          onMediaCanvas={onMediaCanvas}
          onPress={onRetry}
        />
      ) : null}
    </View>
  );
}

const styles = createThemedStyles(({ colors }) => ({
  row: {
    alignItems: "center",
    flexDirection: "row",
    maxWidth: "100%",
  },
  listRow: {
    gap: 8,
    minHeight: 52,
    paddingHorizontal: 12,
    paddingVertical: 4,
  },
  footerCard: {
    backgroundColor: colors.surface.card,
    borderColor: colors.border.default,
    borderRadius: 12,
    borderWidth: 1,
  },
  message: {
    color: colors.text.primary,
    flexShrink: 1,
  },
  listMessage: {
    flex: 1,
    fontSize: 14,
    lineHeight: 20,
  },
  screenMessage: {
    fontSize: 18,
    fontWeight: "700",
  },
  mediaMessage: {
    color: colors.overlay.white,
  },
}));
