import { Platform, StyleSheet, type ViewStyle } from "react-native";

import { rgbaToken } from "../../styles/tokens";
import { statusToViewStyle } from "../../styles/status";
import {
  createThemedStyles,
  createThemedValues,
} from "../../theme/mobileTheme";
import { useThemedValue } from "../../theme/mobileThemeContext";

// Keep mobile podcast detail aligned with the active semantic theme.
export const podcastStylesByTheme = createThemedValues(
  ({ colors, themeId }) => {
    const ACCENT_PRIMARY_RGB = colors.action.primaryBgRgb;
    const ACCENT_PRIMARY_HEX = colors.action.primaryBg;

    return {
      ACCENT_PRIMARY_RGB,
      ACCENT_PRIMARY_HEX,
      STYLE_TINT_PRIMARY: statusToViewStyle("primary", themeId),
      STYLE_TINT_SUCCESS: statusToViewStyle("success", themeId),
      STYLE_TINT_DANGER: statusToViewStyle("danger", themeId),
      STYLE_TINT_INFO: {
        borderColor: rgbaToken(colors.status.infoRgb, 0.25),
        backgroundColor: rgbaToken(colors.status.infoRgb, 0.1),
      } satisfies ViewStyle,
      STYLE_TINT_DANGER_SOFT: statusToViewStyle("dangerSoft", themeId),
      STYLE_BORDER_DEFAULT: {
        borderColor: colors.border.subtle,
      } satisfies ViewStyle,
      STYLE_BORDER_BOTTOM_DEFAULT: {
        borderBottomColor: colors.border.subtle,
      } satisfies ViewStyle,
      STYLE_BORDER_SUBTLE: {
        borderColor: colors.surface.subtle,
      } satisfies ViewStyle,
      STYLE_BORDER_PRIMARY: {
        borderColor: ACCENT_PRIMARY_HEX,
      } satisfies ViewStyle,
      STYLE_PODCAST_EPISODE_LIST_ROW: {
        backgroundColor: rgbaToken(colors.surface.canvasRgb, 0.4),
        borderBottomColor: colors.border.subtle,
        borderBottomWidth: StyleSheet.hairlineWidth,
      } satisfies ViewStyle,
      STYLE_PODCAST_EPISODE_LIST_ROW_CURRENT: {
        backgroundColor: rgbaToken(ACCENT_PRIMARY_RGB, 0.1),
      } satisfies ViewStyle,
      STYLE_PLAYER_FLOATING_SURFACE: {
        backgroundColor: rgbaToken(colors.surface.cardRgb, 0.98),
        borderColor: colors.border.default,
        shadowColor: colors.text.primary,
        shadowOpacity: 0.14,
        shadowRadius: 18,
        shadowOffset: { width: 0, height: 10 },
        elevation: 8,
      } satisfies ViewStyle,
      STYLE_PLAYER_PRIMARY_BUTTON: {
        backgroundColor: ACCENT_PRIMARY_HEX,
        // Android elevation paints a separate native outline during ancestor
        // fades, leaving a polygonal hollow flash in both player sizes. Paint
        // the shadow with the button so they share the transition's alpha.
        ...(Platform.OS === "android" && Number(Platform.Version) >= 28
          ? {
              elevation: 0,
              boxShadow: [
                {
                  offsetX: 0,
                  offsetY: 8,
                  blurRadius: 14,
                  color: rgbaToken(ACCENT_PRIMARY_RGB, 0.24),
                },
              ],
            }
          : {
              shadowColor: ACCENT_PRIMARY_HEX,
              shadowOpacity: 0.24,
              shadowRadius: 14,
              shadowOffset: { width: 0, height: 8 },
              elevation: 5,
            }),
      } satisfies ViewStyle,
      STYLE_PLAYER_COVER_FALLBACK: {
        backgroundColor: colors.surface.subtle,
      } satisfies ViewStyle,
      STYLE_PLAYER_SPEED_OPTION: {
        backgroundColor: rgbaToken(colors.surface.canvasRgb, 0.82),
        borderColor: colors.border.default,
      } satisfies ViewStyle,
      STYLE_PLAYER_SPEED_ACTIVE: {
        backgroundColor: ACCENT_PRIMARY_HEX,
        borderColor: ACCENT_PRIMARY_HEX,
      } satisfies ViewStyle,
    };
  },
);

export function usePodcastStyles() {
  return useThemedValue(podcastStylesByTheme);
}

const episodeTitleColors = createThemedStyles(({ colors }) => ({
  primary: { color: colors.text.primary },
  current: { color: colors.action.primaryBg },
  finished: { color: colors.text.muted },
}));

export function usePodcastEpisodeTitleStyle(
  isFinished: boolean,
  isCurrent: boolean,
) {
  const styles = useThemedValue(episodeTitleColors);
  if (isFinished) return styles.finished;
  return isCurrent ? styles.current : styles.primary;
}
