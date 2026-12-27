import { Bookmark, Flag, Scissors } from "lucide-react-native";
import { useI18n } from "@noquitlingo/i18n/react";
import { StateTransition } from "../../components/ui/StateTransition";
import { useMobileTheme } from "../../theme/mobileThemeContext";
import { PodcastActionButton } from "../podcast/PodcastListenLayout";
import { PodcastPlayButtonSurface } from "../podcast/PodcastPlayButtonSurface";
import type { SegmentItem } from "./unifiedPlayerTypes";

export function PodcastMarkButton({
  onPress,
  compact,
}: {
  onPress?: () => void;
  compact?: boolean;
}) {
  const { t } = useI18n();
  const { colors } = useMobileTheme();
  return (
    <PodcastActionButton
      compact={compact}
      label={t("player:actions.mark")}
      accessibilityLabel={t("player:hotkeys.markUnclear")}
      onPress={onPress}
    >
      <Flag testID="podcast-mark-icon" size={16} color={colors.text.muted} />
    </PodcastActionButton>
  );
}

type SegmentAction = (segment: SegmentItem) => void;

export function LearningActions({
  segment,
  compact,
  bookmarked,
  clipped,
  onMark,
  onSave,
  onClip,
}: {
  segment: SegmentItem | null;
  compact?: boolean;
  bookmarked: boolean;
  clipped: boolean;
  onMark: SegmentAction;
  onSave?: SegmentAction;
  onClip?: SegmentAction;
}) {
  const { t } = useI18n();
  const { colors } = useMobileTheme();
  const bindAction = (action: SegmentAction) =>
    segment ? () => action(segment) : undefined;
  return (
    <>
      <PodcastMarkButton onPress={bindAction(onMark)} compact={compact} />
      {onSave ? (
        <PodcastActionButton
          compact={compact}
          label={t("player:actions.save")}
          accessibilityLabel={t(
            bookmarked
              ? "player:actions.removeSavedSentence"
              : "player:actions.saveCurrentSentence",
          )}
          accessibilityState={{ selected: bookmarked }}
          onPress={bindAction(onSave)}
        >
          <StateTransition stateKey={bookmarked}>
            <Bookmark
              size={16}
              color={bookmarked ? colors.action.primaryBg : colors.text.muted}
              fill={bookmarked ? colors.action.primaryBg : "none"}
            />
          </StateTransition>
        </PodcastActionButton>
      ) : null}
      {onClip ? (
        <PodcastActionButton
          compact={compact}
          label={t("player:actions.clip")}
          accessibilityLabel={t(
            clipped ? "player:actions.removeClip" : "player:actions.clipMoment",
          )}
          accessibilityState={{ selected: clipped }}
          onPress={bindAction(onClip)}
        >
          <Scissors
            size={16}
            color={clipped ? colors.action.primaryBg : colors.text.muted}
          />
        </PodcastActionButton>
      ) : null}
    </>
  );
}

export function UnifiedPlayerPlayButton({
  isPlaying,
  isBusy,
  disabled,
  onPress,
}: {
  isPlaying: boolean;
  isBusy: boolean;
  disabled: boolean;
  onPress: () => void;
}) {
  const { t } = useI18n();
  return (
    <PodcastPlayButtonSurface
      isPlaying={isPlaying}
      isBuffering={isBusy}
      disabled={disabled}
      label={t(
        isPlaying ? "player:actions.pauseAudio" : "player:actions.playAudio",
      )}
      onPress={onPress}
    />
  );
}
