import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import type { ImageProps } from "expo-image";
import Animated, { Keyframe, ReduceMotion } from "react-native-reanimated";

import { ListMusic, Music, Pause, Play, X } from "lucide-react-native";
import { useI18n } from "@lumoralingo/i18n/react";
import { StateTransition } from "./ui/StateTransition";

import { usePodcastStyles } from "./podcast/podcastStyles";
import { useMobileTheme } from "../theme/mobileThemeContext";
import { CachedCoverImage } from "./CachedCoverImage";
import { StyledPressable } from "./ui/StyledPressable";

const miniPlayerEntrance = new Keyframe({
  0: { opacity: 0, transform: [{ translateY: 8 }] },
  100: { opacity: 1, transform: [{ translateY: 0 }] },
})
  .duration(180)
  .reduceMotion(ReduceMotion.System);

export type PlayerBarViewProps = {
  title: string;
  artworkSource?: ImageProps["source"];
  durationSeconds?: number | null;
  isPlaying: boolean;
  isLoading: boolean;
  hasPlaybackError?: boolean;
  canRetryPlaybackError?: boolean;
  shouldPauseOnToggle: boolean;
  bottomClassName?: string;
  bottomOffset?: number;
  onPress: () => void;
  onTogglePlay: () => void;
  onOpenCurrentList?: () => void;
  onClose: () => void;
  openPlayerLabel?: string;
  pauseLabel?: string;
  resumeLabel?: string;
  closeLabel?: string;
};

export function PlayerBarView({
  title,
  artworkSource,
  durationSeconds,
  isPlaying,
  isLoading,
  hasPlaybackError = false,
  canRetryPlaybackError = true,
  shouldPauseOnToggle,
  bottomClassName = "bottom-6",
  bottomOffset,
  onPress,
  onTogglePlay,
  onOpenCurrentList,
  onClose,
  openPlayerLabel,
  pauseLabel,
  resumeLabel,
  closeLabel,
}: PlayerBarViewProps) {
  const { colors, floatingGlassSurface } = useMobileTheme();
  const { formatter, t } = useI18n();
  const { STYLE_PLAYER_COVER_FALLBACK, STYLE_PLAYER_PRIMARY_BUTTON } =
    usePodcastStyles();
  const playbackLabel = hasPlaybackError
    ? canRetryPlaybackError
      ? t("podcast:player.playbackInterruptedTitle")
      : t("podcast:player.playbackUnavailable")
    : isLoading
      ? t("podcast:player.status.loading")
      : isPlaying
        ? t("podcast:player.status.playing")
        : t("podcast:player.status.paused");
  const durationLabel = formatter.formatDuration(durationSeconds || 0, {
    maxUnits: 1,
    unitDisplay: "narrow",
  });

  return (
    <Animated.View
      entering={miniPlayerEntrance}
      testID="mini-player"
      className={`absolute ${bottomOffset === undefined ? bottomClassName : ""} left-0 right-0 px-3 z-50`}
      style={bottomOffset === undefined ? undefined : { bottom: bottomOffset }}
    >
      <View
        className="border rounded-2xl p-2 flex-row items-center"
        style={floatingGlassSurface}
      >
        <Pressable
          onPress={onPress}
          className="flex-1 flex-row items-center mr-2"
          accessibilityRole="button"
          accessibilityLabel={openPlayerLabel ?? t("podcast:player.openPlayer")}
        >
          {artworkSource ? (
            <CachedCoverImage
              source={artworkSource}
              contentFit="cover"
              style={styles.artwork}
              transition={0}
            />
          ) : (
            <View
              className="w-10 h-10 rounded-md mr-3 items-center justify-center"
              style={STYLE_PLAYER_COVER_FALLBACK}
            >
              <Music size={16} color={colors.text.muted} />
            </View>
          )}

          <View className="flex-1">
            <Text
              className="text-text-primary text-xs font-bold font-sans"
              numberOfLines={1}
            >
              {title}
            </Text>
            <Text
              className="text-action-primary-bg text-[10px] font-mono"
              numberOfLines={1}
            >
              {formatter.formatList([playbackLabel, durationLabel], {
                style: "short",
                type: "unit",
              })}
            </Text>
          </View>
        </Pressable>

        {hasPlaybackError && !canRetryPlaybackError ? null : (
          <StyledPressable
            onPress={onTogglePlay}
            accessibilityRole="button"
            accessibilityLabel={
              hasPlaybackError
                ? t("podcast:player.retryPlayback")
                : shouldPauseOnToggle
                  ? (pauseLabel ?? t("podcast:player.pause"))
                  : (resumeLabel ?? t("podcast:player.resume"))
            }
            accessibilityState={{ busy: isLoading }}
            className="w-8 h-8 rounded-full items-center justify-center mr-2"
            style={({ pressed }) => [
              STYLE_PLAYER_PRIMARY_BUTTON,
              pressed
                ? { backgroundColor: colors.action.primaryBgPressed }
                : null,
            ]}
          >
            <StateTransition
              stateKey={
                isLoading ? "loading" : isPlaying ? "playing" : "paused"
              }
              animate={!isLoading}
            >
              {isLoading ? (
                <ActivityIndicator size="small" color={colors.text.inverse} />
              ) : isPlaying ? (
                <Pause
                  size={16}
                  color={colors.text.inverse}
                  fill={colors.text.inverse}
                />
              ) : (
                <Play
                  size={16}
                  color={colors.text.inverse}
                  fill={colors.text.inverse}
                  className="ml-0.5"
                />
              )}
            </StateTransition>
          </StyledPressable>
        )}

        {onOpenCurrentList ? (
          <StyledPressable
            onPress={onOpenCurrentList}
            accessibilityRole="button"
            accessibilityLabel={t("podcast:player.openList")}
            hitSlop={{ top: 8, right: 8, bottom: 8, left: 8 }}
            className="w-8 h-8 rounded-full items-center justify-center mr-2"
            style={({ pressed }) => ({
              backgroundColor: pressed
                ? colors.action.ghostBgHover
                : colors.surface.canvas,
            })}
          >
            <ListMusic size={16} color={colors.text.muted} />
          </StyledPressable>
        ) : null}

        <StyledPressable
          onPress={onClose}
          accessibilityRole="button"
          accessibilityLabel={closeLabel ?? t("podcast:player.closeMiniPlayer")}
          hitSlop={{ top: 10, right: 10, bottom: 10, left: 10 }}
          className="p-1 rounded-full"
          style={({ pressed }) => ({
            backgroundColor: pressed
              ? colors.action.ghostBgHover
              : "transparent",
          })}
        >
          <X size={16} color={colors.text.muted} />
        </StyledPressable>
      </View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  artwork: {
    borderRadius: 6,
    height: 40,
    marginRight: 12,
    width: 40,
  },
});
