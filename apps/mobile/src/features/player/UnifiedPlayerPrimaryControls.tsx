import { Bookmark, Flag, Scissors } from "lucide-react-native";
import { useI18n } from "@lumoralingo/i18n/react";
import { StateTransition } from "../../components/ui/StateTransition";
import { useMobileTheme } from "../../theme/mobileThemeContext";
import { PodcastActionButton } from "../podcast/PodcastListenLayout";
import { PodcastPlayButtonSurface } from "../podcast/PodcastPlayButtonSurface";

export function PodcastMarkButton({
  onPress,
  compact,
}: {
  onPress: () => void;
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

export function LearningActions({
  compact,
  bookmarked,
  clipped,
  onMark,
  onSave,
  onClip,
}: {
  compact?: boolean;
  bookmarked: boolean;
  clipped: boolean;
  onMark: () => void;
  onSave?: () => void;
  onClip?: () => void;
}) {
  const { t } = useI18n();
  const { colors, nativeWindFallbacks } = useMobileTheme();
  return (
    <>
      <PodcastMarkButton onPress={onMark} compact={compact} />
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
          style={bookmarked && nativeWindFallbacks.primarySoft}
          onPress={onSave}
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
          style={clipped && nativeWindFallbacks.primarySoft}
          onPress={onClip}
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
