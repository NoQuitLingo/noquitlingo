import { BookOpen, BookOpenCheck, Gauge } from "lucide-react-native";
import { StyleSheet, View } from "react-native";
import { Path } from "react-native-svg";
import { useMobileTheme } from "../../theme/mobileThemeContext";

export const podcastControlIconSize = 18;

export function PodcastTranscriptIcon({ checked }: { checked: boolean }) {
  const { colors } = useMobileTheme();
  const Book = checked ? BookOpenCheck : BookOpen;
  const color = checked ? colors.action.primaryBg : colors.text.muted;
  return (
    <Book
      size={podcastControlIconSize}
      color={color}
      fill="none"
      strokeWidth={1.5}
    >
      {checked && (
        <Path
          d="M3 5v12"
          fill="none"
          stroke={color}
          strokeWidth={2}
          strokeLinecap="round"
        />
      )}
    </Book>
  );
}

export function PodcastSpeedIcon({ rate = 1 }: { rate?: number }) {
  const { colors } = useMobileTheme();
  const gauge = (
    <Gauge
      size={podcastControlIconSize}
      color={rate !== 1 ? colors.action.primaryBg : colors.text.muted}
    />
  );
  // The dial is symmetric. Mirroring it points the needle left for slow playback.
  return rate < 1 ? <View style={styles.slowGauge}>{gauge}</View> : gauge;
}

const styles = StyleSheet.create({
  slowGauge: { transform: [{ scaleX: -1 }] },
});
