import { ActivityIndicator, StyleSheet, Text, View } from "react-native";
import type { ImageProps } from "expo-image";
import { useEffect, type ReactNode, type Ref } from "react";
import { ListMusic, Music, Pause, Play, X } from "lucide-react-native";
import { useI18n } from "@lumoralingo/i18n/react";
import {
  GestureDetector,
  Pressable as GesturePressable,
} from "react-native-gesture-handler";
import Animated from "react-native-reanimated";

import { StateTransition } from "./ui/StateTransition";
import {
  useMiniPlayerMotion,
  type PlayerBarHandoff,
} from "./ui/useMiniPlayerMotion";
import { usePodcastStyles } from "./podcast/podcastStyles";
import { useMobileTheme } from "../theme/mobileThemeContext";
import { CachedCoverImage } from "./CachedCoverImage";

export type PlayerBarViewProps = {
  title: string;
  artworkSource?: ImageProps["source"];
  artwork?: ReactNode;
  artworkRef?: Ref<View>;
  handoff?: PlayerBarHandoff;
  onArtworkLayout?: () => void;
  durationSeconds?: number | null;
  isPlaying: boolean;
  isLoading: boolean;
  hasPlaybackError?: boolean;
  canRetryPlaybackError?: boolean;
  shouldPauseOnToggle: boolean;
  bottomClassName?: string;
  bottomOffset?: number;
  hidden?: boolean;
  collapsed?: boolean;
  onCollapsedChange?: (collapsed: boolean) => void;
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
  artwork,
  artworkRef,
  handoff,
  onArtworkLayout,
  durationSeconds,
  isPlaying,
  isLoading,
  hasPlaybackError = false,
  canRetryPlaybackError = true,
  shouldPauseOnToggle,
  bottomClassName = "bottom-6",
  bottomOffset,
  hidden = false,
  collapsed: controlledCollapsed,
  onCollapsedChange,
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
  const {
    collapsed,
    isMoving,
    expand,
    gesture,
    onLayout,
    visibilityStyle,
    interactionProps,
    surfaceStyle,
    clipStyle,
    rowStyle,
    detailsStyle,
    artworkStyle,
  } = useMiniPlayerMotion({
    collapsed: controlledCollapsed,
    onCollapsedChange,
    visible: !hidden,
    handoff,
  });
  useEffect(() => {
    if (!isMoving) onArtworkLayout?.();
  }, [isMoving, onArtworkLayout]);
  const guardPress = (action: () => void) => () => {
    if (!handoff?.active.value) action();
  };
  const interactionBlocked = hidden || isMoving;
  const controlsHidden = interactionBlocked || collapsed;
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
    // The floating cover handles either direction. Keep the actual artwork
    // mounted underneath it so finishing a handoff does not reload the image.
    <Animated.View
      testID="mini-player"
      needsOffscreenAlphaCompositing
      animatedProps={interactionProps}
      className={`absolute ${bottomOffset === undefined ? bottomClassName : ""} left-0 right-0 px-3 z-50`}
      style={[
        bottomOffset === undefined ? undefined : { bottom: bottomOffset },
        visibilityStyle,
      ]}
    >
      <GestureDetector gesture={gesture}>
        <View
          collapsable={false}
          pointerEvents="box-none"
          onLayout={onLayout}
          style={styles.gestureHost}
        >
          {/* One surface owns the shadow, visible bounds and touch area. The
              stationary host above keeps a swipe alive as this surface shrinks. */}
          <Animated.View
            style={[styles.surface, floatingGlassSurface, surfaceStyle]}
          >
            <Animated.View style={[styles.clip, clipStyle]}>
              <Animated.View style={[styles.row, rowStyle]}>
                {/* Gesture Handler cancels a press when the parent pan wins.
                    The same button and artwork remain mounted in both modes. */}
                <GesturePressable
                  cancelable
                  disabled={interactionBlocked}
                  onPress={guardPress(collapsed ? expand : onPress)}
                  style={styles.openPlayer}
                  hitSlop={{ top: 8, bottom: 8, left: 8, right: 0 }}
                  accessibilityRole="button"
                  accessibilityLabel={
                    collapsed
                      ? t("podcast:player.expandMiniPlayer", { title })
                      : (openPlayerLabel ??
                        `${t("podcast:player.openPlayer")}: ${title}`)
                  }
                  accessibilityState={{
                    expanded: !collapsed,
                    disabled: interactionBlocked,
                  }}
                >
                  <Animated.View style={[styles.artworkFrame, artworkStyle]}>
                    {/* Measure the image independently of the folding clip. */}
                    <View
                      ref={artworkRef}
                      onLayout={onArtworkLayout}
                      collapsable={false}
                      style={styles.artwork}
                    >
                      {artwork ??
                        (artworkSource ? (
                          <CachedCoverImage
                            source={artworkSource}
                            contentFit="cover"
                            style={styles.artwork}
                            transition={0}
                          />
                        ) : (
                          <View
                            style={[
                              styles.artwork,
                              styles.artworkFallback,
                              STYLE_PLAYER_COVER_FALLBACK,
                            ]}
                          >
                            <Music size={16} color={colors.text.muted} />
                          </View>
                        ))}
                    </View>
                  </Animated.View>
                  <Animated.View style={[styles.title, detailsStyle]}>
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
                  </Animated.View>
                </GesturePressable>

                <Animated.View
                  pointerEvents={controlsHidden ? "none" : "auto"}
                  accessibilityElementsHidden={controlsHidden}
                  importantForAccessibility={
                    controlsHidden ? "no-hide-descendants" : "auto"
                  }
                  style={[styles.controls, detailsStyle]}
                >
                  {hasPlaybackError && !canRetryPlaybackError ? null : (
                    <GesturePressable
                      cancelable
                      disabled={controlsHidden}
                      onPress={guardPress(onTogglePlay)}
                      accessibilityRole="button"
                      accessibilityLabel={
                        hasPlaybackError
                          ? t("podcast:player.retryPlayback")
                          : shouldPauseOnToggle
                            ? (pauseLabel ?? t("podcast:player.pause"))
                            : (resumeLabel ?? t("podcast:player.resume"))
                      }
                      accessibilityState={{ busy: isLoading }}
                      style={({ pressed }) => [
                        styles.controlButton,
                        STYLE_PLAYER_PRIMARY_BUTTON,
                        pressed
                          ? { backgroundColor: colors.action.primaryBgPressed }
                          : null,
                      ]}
                    >
                      <StateTransition
                        stateKey={
                          isLoading
                            ? "loading"
                            : isPlaying
                              ? "playing"
                              : "paused"
                        }
                        animate={!isLoading}
                      >
                        {isLoading ? (
                          <ActivityIndicator
                            size="small"
                            color={colors.text.inverse}
                          />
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
                    </GesturePressable>
                  )}

                  {onOpenCurrentList ? (
                    <GesturePressable
                      cancelable
                      disabled={controlsHidden}
                      onPress={guardPress(onOpenCurrentList)}
                      accessibilityRole="button"
                      accessibilityLabel={t("podcast:player.openList")}
                      hitSlop={8}
                      style={({ pressed }) => [
                        styles.controlButton,
                        {
                          backgroundColor: pressed
                            ? colors.action.ghostBgHover
                            : colors.surface.canvas,
                        },
                      ]}
                    >
                      <ListMusic size={16} color={colors.text.muted} />
                    </GesturePressable>
                  ) : null}

                  <GesturePressable
                    cancelable
                    disabled={controlsHidden}
                    onPress={guardPress(onClose)}
                    accessibilityRole="button"
                    accessibilityLabel={
                      closeLabel ?? t("podcast:player.closeMiniPlayer")
                    }
                    hitSlop={10}
                    style={({ pressed }) => [
                      styles.closeButton,
                      {
                        backgroundColor: pressed
                          ? colors.action.ghostBgHover
                          : "transparent",
                      },
                    ]}
                  >
                    <X size={16} color={colors.text.muted} />
                  </GesturePressable>
                </Animated.View>
              </Animated.View>
            </Animated.View>
          </Animated.View>
        </View>
      </GestureDetector>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  gestureHost: {
    alignItems: "flex-end",
    direction: "ltr",
  },
  surface: {
    borderWidth: 1,
  },
  clip: {
    overflow: "hidden",
  },
  row: {
    minHeight: 56,
    padding: 8,
    flexDirection: "row",
    alignItems: "center",
    // Collapse is physically rightward in every locale; keep the cover at the
    // leading edge of the clipped row so it is always the bubble's contents.
    direction: "ltr",
  },
  openPlayer: {
    flex: 1,
    minWidth: 52,
    minHeight: 40,
    flexDirection: "row",
    alignItems: "center",
    marginRight: 8,
  },
  artworkFrame: {
    width: 40,
    height: 40,
    marginRight: 12,
    overflow: "hidden",
  },
  artwork: {
    width: 40,
    height: 40,
  },
  artworkFallback: {
    alignItems: "center",
    justifyContent: "center",
  },
  title: {
    flex: 1,
    minWidth: 0,
  },
  controls: {
    flexDirection: "row",
    alignItems: "center",
  },
  controlButton: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: "center",
    justifyContent: "center",
    marginRight: 8,
  },
  closeButton: {
    padding: 4,
    borderRadius: 12,
  },
});
