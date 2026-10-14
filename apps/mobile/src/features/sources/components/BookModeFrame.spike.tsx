import { Text } from "react-native";
import { useI18n } from "@lumoralingo/i18n/react";
import { StyledPressable } from "../../../components/ui/StyledPressable";
import { radiusTokens, spacingTokens } from "../../../styles/tokens";
import { useMobileTheme } from "../../../theme/mobileThemeContext";

// Throwaway book modal: a lower panel behind the hero, plus drag-to-tilt.
// Keep the book, title, and supported mode actions; shelf browsing stays separate.
// Run with `pnpm --dir apps/mobile dev:book-overlay`; normal launches are unchanged.
export const BOOK_MODE_FRAME_SPIKE =
  __DEV__ && process.env.EXPO_PUBLIC_BOOK_OVERLAY_SPIKE === "frame";

export const BOOK_MODE_FRAME_SCRIM_OPACITY = 0.48;

export function BookModeFrameSpikeLauncher({
  disabled,
  onOpen,
}: {
  disabled: boolean;
  onOpen: () => void;
}) {
  const { colors } = useMobileTheme();
  const { t } = useI18n();
  return (
    <StyledPressable
      accessibilityRole="button"
      accessibilityLabel={t("sources:library.bookOverlay.preview.openLabel")}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onOpen}
      style={({ pressed }) => ({
        minHeight: 48,
        justifyContent: "center",
        paddingHorizontal: spacingTokens.lg,
        paddingVertical: spacingTokens.sm,
        marginBottom: spacingTokens.md,
        borderRadius: radiusTokens.md,
        backgroundColor: pressed
          ? colors.surface.cardHover
          : colors.surface.card,
      })}
      testID="book-mode-frame-spike-launcher"
    >
      <Text
        style={{
          color: disabled ? colors.text.secondary : colors.text.primary,
          fontSize: 14,
          fontWeight: "500",
        }}
      >
        {t("sources:library.bookOverlay.preview.open")}
      </Text>
      <Text style={{ color: colors.text.secondary, fontSize: 12 }}>
        {t("sources:library.bookOverlay.preview.tiltHint")}
      </Text>
    </StyledPressable>
  );
}
