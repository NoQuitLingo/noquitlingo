import { Text, View } from "react-native";
import { Check } from "lucide-react-native";
import { OverflowMarquee } from "../../../components/ui/OverflowMarquee";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../../theme/mobileThemeContext";
import { styles } from "./styles";

export function ClipHeaderTitles({
  episodeTitle,
  subtitle,
  completed,
  focused,
}: {
  episodeTitle: string;
  subtitle: string;
  completed: boolean;
  focused: boolean;
}) {
  const st = useThemedStyles(styles);
  const { colors } = useMobileTheme();

  return (
    <View style={st.fill}>
      <OverflowMarquee
        key={`episode:${episodeTitle}`}
        title={episodeTitle}
        active={focused}
        textStyle={st.episode}
        heading
        testID="clip-episode-title"
      />
      {completed ? (
        <View style={st.subtitle}>
          <Check size={14} accessible={false} color={colors.text.secondary} />
          <Text numberOfLines={1} style={st.subtitleText}>
            {subtitle}
          </Text>
        </View>
      ) : (
        <OverflowMarquee
          key={`show:${subtitle}`}
          title={subtitle}
          active={focused}
          textStyle={st.subtitleText}
          testID="clip-show-title"
        />
      )}
    </View>
  );
}
