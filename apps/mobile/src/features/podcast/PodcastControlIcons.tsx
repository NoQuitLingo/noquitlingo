import { PODCAST_DOWNLOADED_ICON } from "@lumoralingo/shared";
import {
  BookOpen,
  BookOpenCheck,
  BookOpenText,
  Gauge,
  Icon,
} from "lucide-react-native";
import { StyleSheet, View } from "react-native";
import { Path } from "react-native-svg";
import { themeVariablesByTheme } from "../../styles/tokens";
import { useMobileTheme } from "../../theme/mobileThemeContext";
import type { PodcastTranscriptActionKind } from "./transcriptionAction";

export const podcastControlIconSize = 18;

export const episodeActionIconSize = 16;

function useTranscriptIconColor(kind: PodcastTranscriptActionKind) {
  const { colors, themeId } = useMobileTheme();
  if (kind === "retry") return colors.status.error;
  if (kind !== "open") return colors.text.muted;
  const readyFg =
    themeVariablesByTheme[themeId][
      "--component-podcast-transcriptIcon-readyFg"
    ];
  return typeof readyFg === "string" ? readyFg : colors.text.muted;
}

export function PodcastEpisodeTranscriptIcon({
  kind,
}: {
  kind: PodcastTranscriptActionKind;
}) {
  const color = useTranscriptIconColor(kind);
  const Book = kind === "open" ? BookOpenText : BookOpen;
  return <Book size={episodeActionIconSize} color={color} />;
}

export function PodcastDownloadedIcon() {
  const { colors } = useMobileTheme();
  return (
    <Icon
      icon={PODCAST_DOWNLOADED_ICON}
      size={episodeActionIconSize}
      color={colors.status.success}
    />
  );
}

export function PodcastTranscriptIcon({ checked }: { checked: boolean }) {
  const Book = checked ? BookOpenCheck : BookOpen;
  const color = useTranscriptIconColor(checked ? "open" : "start");
  return (
    <Book size={episodeActionIconSize} color={color} fill="none">
      {checked && (
        <Path d="M3 5v12" fill="none" stroke={color} strokeLinecap="round" />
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
