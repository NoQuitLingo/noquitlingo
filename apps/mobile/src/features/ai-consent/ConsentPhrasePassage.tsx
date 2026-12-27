import { Text, View } from "react-native";
import {
  consentSampleChapter as chapter,
  consentSamplePhrase,
} from "@noquitlingo/shared";

import { rgbaToken } from "../../styles/tokens";
import { createThemedStyles } from "../../theme/mobileTheme";
import { useThemedStyles } from "../../theme/mobileThemeContext";

export { consentSamplePhrase };

/** The same authored English reading passage opens both lookup examples. */
export function ConsentPhrasePassage({ onLookup }: { onLookup?: () => void }) {
  const style = useThemedStyles(styles);
  return (
    <View style={style.chapter}>
      <Text style={style.kicker}>{chapter.number}</Text>
      <Text accessibilityRole="header" style={style.title}>
        {chapter.heading}
      </Text>
      <Text style={style.prose}>{chapter.opening}</Text>
      <Text style={style.prose}>
        {chapter.quoteStart}
        <Text
          accessibilityRole={onLookup ? "button" : undefined}
          accessibilityLabel={onLookup ? consentSamplePhrase : undefined}
          onPress={onLookup}
          style={style.phrase}
        >
          {consentSamplePhrase}
        </Text>
        {chapter.quoteEnd}
      </Text>
      <Text style={style.prose}>{chapter.ending}</Text>
    </View>
  );
}

const styles = createThemedStyles(({ colors }) => ({
  chapter: { gap: 16 },
  kicker: {
    color: colors.text.muted,
    fontSize: 12,
    letterSpacing: 1,
    fontWeight: "700",
    textTransform: "uppercase",
  },
  title: {
    color: colors.text.primary,
    fontSize: 24,
    lineHeight: 33,
    fontFamily: "Merriweather-Bold",
    marginBottom: 8,
  },
  prose: {
    color: colors.text.primary,
    fontFamily: "Merriweather",
    fontSize: 18,
    lineHeight: 34,
  },
  phrase: {
    backgroundColor: rgbaToken(colors.learning.phraseHighlightBgRgb, 0.18),
    textDecorationLine: "underline",
    textDecorationColor: colors.learning.phraseHighlightBorder,
  },
}));
