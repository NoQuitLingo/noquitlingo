import { memo } from "react";
import { StyleSheet } from "react-native";

import { OverflowMarquee } from "../../components/ui/OverflowMarquee";
import { createThemedStyles } from "../../theme/mobileTheme";
import { useThemedStyles } from "../../theme/mobileThemeContext";

export const PodcastEpisodeHeaderTitle = memo(
  function PodcastEpisodeHeaderTitle({
    title,
    active,
  }: {
    title: string;
    active: boolean;
  }) {
    const { title: titleStyle } = useThemedStyles(themedStyles);
    return (
      <OverflowMarquee
        title={title}
        active={active}
        textStyle={titleStyle}
        style={styles.slot}
        testID="podcast-header-title"
        expandOnPress
      />
    );
  },
);

const styles = StyleSheet.create({
  slot: { flex: 1, minHeight: 44 },
});

const themedStyles = createThemedStyles(({ colors }) => ({
  title: {
    color: colors.text.primary,
    fontSize: 12,
    lineHeight: 16,
    fontWeight: "700",
    writingDirection: "auto",
  },
}));
