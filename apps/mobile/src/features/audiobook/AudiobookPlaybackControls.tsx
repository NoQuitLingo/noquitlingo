import { memo } from "react";
import { ActivityIndicator, Text, TouchableOpacity, View } from "react-native";
import type { SharedValue } from "react-native-reanimated";
import { Pause, Play, SkipBack, SkipForward } from "lucide-react-native";
import { useI18n } from "@lumoralingo/i18n/react";

import { PlaybackSeekBar } from "../player/PlaybackSeekBar";

import { useMobileTheme } from "../../theme/mobileThemeContext";
type AudiobookPlaybackControlsProps = {
  durationMillis: number;
  isBuffering: boolean;
  isPlaying: boolean;
  isTranscribing: boolean;
  livePositionMillis?: SharedValue<number>;
  onSeek: (millis: number) => void | Promise<void>;
  onSkipBy: (seconds: number) => void;
  onTogglePlay: () => void;
  onTranscribe: () => void;
  positionMillis: number;
};

export const AudiobookPlaybackControls = memo(
  function AudiobookPlaybackControls({
    durationMillis,
    isBuffering,
    isPlaying,
    isTranscribing,
    livePositionMillis,
    onSeek,
    onSkipBy,
    onTogglePlay,
    onTranscribe,
    positionMillis,
  }: AudiobookPlaybackControlsProps) {
    const { formatter, t } = useI18n();
    const { nativeWindFallbacks, colors } = useMobileTheme();
    const currentSeconds = Math.floor(Math.max(0, positionMillis) / 1000);
    const durationSeconds = Math.floor(Math.max(0, durationMillis) / 1000);

    return (
      <View
        className="px-4 py-4 border-b border-border-default"
        style={nativeWindFallbacks.borderBottomDefault}
      >
        <View className="flex-row justify-end mb-3">
          <TouchableOpacity
            accessibilityLabel={t("content:audiobook.transcribe")}
            className="px-3 py-2 rounded-lg border border-border-default bg-surface-card"
            style={nativeWindFallbacks.borderDefault}
            onPress={onTranscribe}
            disabled={isTranscribing}
          >
            <Text className="text-text-secondary text-xs font-bold">
              {isTranscribing
                ? t("content:audiobook.transcribing")
                : t("content:audiobook.transcribeAction")}
            </Text>
          </TouchableOpacity>
        </View>

        <PlaybackSeekBar
          accessibilityLabel={t("content:audiobook.seek")}
          durationMillis={durationMillis}
          livePositionMillis={livePositionMillis}
          onSeek={onSeek}
          positionMillis={positionMillis}
          syncBlocked={isBuffering}
          testIDPrefix="audiobook-seek-bar"
        />

        <View className="flex-row justify-between mb-4">
          <Text className="text-text-muted text-xs">
            {formatter.formatDuration(currentSeconds, {
              maxUnits: 2,
              unitDisplay: "narrow",
            })}
          </Text>
          <Text className="text-text-muted text-xs">
            {formatter.formatDuration(durationSeconds, {
              maxUnits: 2,
              unitDisplay: "narrow",
            })}
          </Text>
        </View>

        <View className="flex-row items-center justify-center">
          <TouchableOpacity
            accessibilityLabel={t("content:audiobook.skipBack")}
            onPress={() => onSkipBy(-10)}
            className="p-2"
          >
            <SkipBack size={24} color={colors.text.secondary} />
          </TouchableOpacity>

          <TouchableOpacity
            accessibilityLabel={t(
              isPlaying
                ? "content:audiobook.pauseAudiobook"
                : "content:audiobook.playAudiobook",
            )}
            onPress={onTogglePlay}
            className="mx-6 w-14 h-14 rounded-full bg-action-primary-bg items-center justify-center"
            disabled={isBuffering}
          >
            {isBuffering ? (
              <ActivityIndicator size="small" color={colors.text.inverse} />
            ) : isPlaying ? (
              <Pause size={28} color={colors.text.inverse} />
            ) : (
              <Play size={28} color={colors.text.inverse} />
            )}
          </TouchableOpacity>

          <TouchableOpacity
            accessibilityLabel={t("content:audiobook.skipForward")}
            onPress={() => onSkipBy(15)}
            className="p-2"
          >
            <SkipForward size={24} color={colors.text.secondary} />
          </TouchableOpacity>
        </View>
      </View>
    );
  },
);

export type { AudiobookPlaybackControlsProps };
