import { memo } from "react";
import { ActivityIndicator, Text, TouchableOpacity, View } from "react-native";
import type { SharedValue } from "react-native-reanimated";
import { Pause, Play, SkipBack, SkipForward } from "lucide-react-native";

import { PlaybackSeekBar } from "../player/PlaybackSeekBar";
import { nativeWindFallbacks } from "../../styles/nativeWindFallbacks";
import { colorTokens } from "../../styles/tokens";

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
    const currentSeconds = Math.floor(Math.max(0, positionMillis) / 1000);
    const durationSeconds = Math.floor(Math.max(0, durationMillis) / 1000);

    return (
      <View
        className="px-4 py-4 border-b border-border-default"
        style={nativeWindFallbacks.borderBottomDefault}
      >
        <View className="flex-row justify-end mb-3">
          <TouchableOpacity
            accessibilityLabel="Transcribe audiobook"
            className="px-3 py-2 rounded-lg border border-border-default bg-surface-card"
            style={nativeWindFallbacks.borderDefault}
            onPress={onTranscribe}
            disabled={isTranscribing}
          >
            <Text className="text-text-secondary text-xs font-bold">
              {isTranscribing ? "TRANSCRIBING..." : "TRANSCRIBE"}
            </Text>
          </TouchableOpacity>
        </View>

        <PlaybackSeekBar
          accessibilityLabel="Seek audiobook"
          durationMillis={durationMillis}
          livePositionMillis={livePositionMillis}
          onSeek={onSeek}
          positionMillis={positionMillis}
          syncBlocked={isBuffering}
          testIDPrefix="audiobook-seek-bar"
        />

        <View className="flex-row justify-between mb-4">
          <Text className="text-text-muted text-xs">{currentSeconds}s</Text>
          <Text className="text-text-muted text-xs">{durationSeconds}s</Text>
        </View>

        <View className="flex-row items-center justify-center">
          <TouchableOpacity
            accessibilityLabel="Skip back 10 seconds"
            onPress={() => onSkipBy(-10)}
            className="p-2"
          >
            <SkipBack size={24} color={colorTokens.text.secondary} />
          </TouchableOpacity>

          <TouchableOpacity
            accessibilityLabel={
              isPlaying ? "Pause audiobook" : "Play audiobook"
            }
            onPress={onTogglePlay}
            className="mx-6 w-14 h-14 rounded-full bg-action-primary-bg items-center justify-center"
            disabled={isBuffering}
          >
            {isBuffering ? (
              <ActivityIndicator
                size="small"
                color={colorTokens.text.inverse}
              />
            ) : isPlaying ? (
              <Pause size={28} color={colorTokens.text.inverse} />
            ) : (
              <Play size={28} color={colorTokens.text.inverse} />
            )}
          </TouchableOpacity>

          <TouchableOpacity
            accessibilityLabel="Skip forward 15 seconds"
            onPress={() => onSkipBy(15)}
            className="p-2"
          >
            <SkipForward size={24} color={colorTokens.text.secondary} />
          </TouchableOpacity>
        </View>
      </View>
    );
  },
);

export type { AudiobookPlaybackControlsProps };
