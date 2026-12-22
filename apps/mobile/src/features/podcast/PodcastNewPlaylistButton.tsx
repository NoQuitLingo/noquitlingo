import { Plus } from "lucide-react-native";
import { useI18n } from "@noquitlingo/i18n/react";

import { StyledPressable } from "../../components/ui/StyledPressable";
import { createThemedStyles } from "../../theme/mobileTheme";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../theme/mobileThemeContext";

interface PodcastNewPlaylistButtonProps {
  onPress: () => void;
}

export function PodcastNewPlaylistButton({
  onPress,
}: PodcastNewPlaylistButtonProps) {
  const { colors } = useMobileTheme();
  const { t } = useI18n();
  const themedStyles = useThemedStyles(styles);
  return (
    <StyledPressable
      accessibilityLabel={t("podcast:playlists.createNewA11y")}
      accessibilityRole="button"
      hitSlop={4}
      onPress={onPress}
      style={({ pressed }) => [
        themedStyles.button,
        pressed ? themedStyles.pressed : null,
      ]}
    >
      <Plus color={colors.text.primary} size={20} strokeWidth={1.8} />
    </StyledPressable>
  );
}

const styles = createThemedStyles(({ colors }) => ({
  button: {
    alignItems: "center",
    borderRadius: 999,
    height: 36,
    justifyContent: "center",
    width: 36,
  },
  pressed: {
    backgroundColor: colors.surface.raisedHover,
  },
}));
