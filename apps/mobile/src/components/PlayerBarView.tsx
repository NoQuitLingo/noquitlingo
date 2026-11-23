import {
  ActivityIndicator,
  Platform,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from "react-native";
import type { ImageProps } from "expo-image";
import {
  useCallback,
  useEffect,
  useState,
  type ReactNode,
  type Ref,
} from "react";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ListMusic, Music, Pause, Play, X } from "lucide-react-native";
import { useI18n } from "@lumoralingo/i18n/react";
import {
  GestureDetector,
  Pressable as GesturePressable,
} from "react-native-gesture-handler";
import Animated from "react-native-reanimated";

import { FloatingBarMaterial } from "../navigation/FloatingBarMaterial";
import { StateTransition } from "./ui/StateTransition";
import {
  MiniPlayerEdgeConnection,
  MiniPlayerEdgeRipple,
} from "./ui/MiniPlayerEdgeEffects";
import {
  MiniPlayerCrownSheen,
  MiniPlayerProgressRing,
} from "./ui/MiniPlayerProgressRing";
import {
  useMiniPlayerMotion,
  type PlayerBarHandoff,
} from "./ui/useMiniPlayerMotion";
import { usePodcastStyles } from "./podcast/podcastStyles";
import { useMobileTheme, useThemedStyles } from "../theme/mobileThemeContext";
import { createThemedStyles } from "../theme/mobileTheme";
import { rgbaToken } from "../styles/tokens";
import { CachedCoverImage } from "./CachedCoverImage";
import { MiniPlayerEdgeView } from "../../modules/mini-player-edge";
import type { MiniPlayerEdgeArtwork } from "./ui/miniPlayerEdgeArtwork";
import {
  MINI_PLAYER_EDGE_COVER_SIZE,
  getMiniPlayerDockPose,
} from "./ui/miniPlayerDockGeometry";
import { MiniPlayerBloomBackdrop } from "./ui/MiniPlayerBloomBackdrop";
import { MiniPlayerSwipeHint } from "./ui/MiniPlayerSwipeHint";

const ANDROID_EDGE_TOUCH_PADDING = 32;

const AnimatedEdgeExclusion = MiniPlayerEdgeView
  ? Animated.createAnimatedComponent(MiniPlayerEdgeView)
  : null;

export type PlayerBarViewProps = {
  title: string;
  artworkSource?: ImageProps["source"];
  artwork?: ReactNode;
  progressRing?: ReactNode;
  edgeDocking?: boolean;
  scrollEdgeRoute?: string;
  edgeArtwork?: MiniPlayerEdgeArtwork;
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
  showSwipeHint?: boolean;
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
  progressRing,
  edgeDocking = false,
  scrollEdgeRoute = "",
  edgeArtwork,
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
  showSwipeHint = false,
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
  const accessoryIconColor =
    edgeDocking && Platform.OS === "ios" && !Platform.isPad
      ? colors.text.primary
      : colors.text.muted;
  const viewport = useWindowDimensions(),
    insets = useSafeAreaInsets();
  const atScreenEdge = getMiniPlayerDockPose(
    viewport.width,
    58,
    0,
    edgeDocking,
    insets.left,
    insets.right,
  ).atScreenEdge;
  const sourceKey =
    typeof artworkSource === "string"
      ? artworkSource
      : artworkSource &&
          typeof artworkSource === "object" &&
          !Array.isArray(artworkSource) &&
          "uri" in artworkSource
        ? artworkSource.uri
        : undefined;
  const [materialLease, setMaterialLease] = useState<{
    source: typeof sourceKey;
    artwork?: MiniPlayerEdgeArtwork;
  }>();
  const receiveMaterial = useCallback(
    (value: MiniPlayerEdgeArtwork | undefined) =>
      setMaterialLease({ source: sourceKey, artwork: value }),
    [sourceKey],
  );
  const materialArtwork =
    edgeArtwork ??
    (materialLease?.source === sourceKey ? materialLease?.artwork : undefined);
  const artworkDepth = useThemedStyles(artworkDepthStyles);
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
    edgeExclusionProps,
    backingLayoutStyle,
    backingStyle,
    backingMotionStyle,
    backingViewportStyle,
    surfaceLayoutStyle,
    surfaceStyle,
    clipLayoutStyle,
    clipStyle,
    rowStyle,
    rowMotionStyle,
    detailsStyle,
    dockPose,
    edgeConnection,
    edgeArtworkReady,
    edgeCanvasLayoutStyle,
    edgeCanvasStyle,
    edgeCoverOpacity,
    impactAge,
    impactStrength,
    artworkLayoutStyle,
    artworkStyle,
    swipeHintStyle,
    artworkClipStyle,
    artworkShadowStyle,
    artworkEdgeStyle,
    progressRingLayoutStyle,
    progressRingStyle,
    crownSheenStyle,
  } = useMiniPlayerMotion({
    collapsed: controlledCollapsed,
    onCollapsedChange,
    visible: !hidden,
    playing: isPlaying && !isLoading && !hasPlaybackError,
    edgeDocking,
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
  const dockHitTarget = edgeDocking && collapsed;
  const tallerEdgeTarget = edgeDocking && Platform.OS === "android";
  const dockHitStyle = [
    styles.dockHitTarget,
    tallerEdgeTarget && styles.tallDockHitTarget,
  ];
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
    <GestureDetector gesture={gesture}>
      <Animated.View
        testID="mini-player"
        collapsable={false}
        needsOffscreenAlphaCompositing
        animatedProps={interactionProps}
        className={`absolute ${bottomOffset === undefined ? bottomClassName : ""} left-0 right-0 z-50`}
        style={[
          bottomOffset === undefined ? undefined : { bottom: bottomOffset },
          tallerEdgeTarget && styles.edgeTouchBounds,
          visibilityStyle,
        ]}
      >
        <View
          collapsable={false}
          pointerEvents="box-none"
          onLayout={onLayout}
          style={styles.gestureHost}
        >
          {/* Its left edge follows the cover; the fixed right edge clips the
              unscaled glass as the bar shortens. This layer never owns input. */}
          <Animated.View
            pointerEvents="none"
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            style={[
              StyleSheet.absoluteFill,
              edgeDocking && styles.backingViewport,
              backingLayoutStyle,
              backingViewportStyle,
            ]}
          >
            <Animated.View
              style={[
                StyleSheet.absoluteFill,
                styles.backing,
                edgeDocking
                  ? styles.edgeBacking
                  : [
                      floatingGlassSurface,
                      { backgroundColor: colors.surface.canvas },
                    ],
                backingStyle,
                backingMotionStyle,
              ]}
            >
              {edgeDocking ? (
                <FloatingBarMaterial
                  cornerRadius={15}
                  testID="mini-player-background"
                  // The dock clips this glass behind the cover. Keep its live
                  // scroll edge through the pull so its tint doesn't jump on release.
                  scrollEdgeRoute={hidden ? null : scrollEdgeRoute}
                />
              ) : null}
              {!atScreenEdge && materialArtwork ? (
                <MiniPlayerBloomBackdrop
                  key={materialArtwork.identity}
                  artwork={materialArtwork}
                  edgeLayout={edgeDocking}
                  playing={
                    isPlaying &&
                    !isLoading &&
                    !hasPlaybackError &&
                    !hidden &&
                    !collapsed &&
                    !isMoving
                  }
                />
              ) : null}
            </Animated.View>
          </Animated.View>
          {edgeDocking && edgeArtwork ? (
            <Animated.View
              key={edgeArtwork.identity}
              pointerEvents="none"
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
              style={[
                styles.edgeEffect,
                edgeCanvasLayoutStyle,
                edgeCanvasStyle,
              ]}
            >
              <MiniPlayerEdgeConnection
                artwork={edgeArtwork}
                connection={edgeConnection}
                pose={dockPose}
                artworkReady={edgeArtworkReady}
                coverOpacity={edgeCoverOpacity}
                playing={
                  atScreenEdge &&
                  isPlaying &&
                  !isLoading &&
                  !hasPlaybackError &&
                  !hidden &&
                  !collapsed &&
                  !isMoving
                }
              />
            </Animated.View>
          ) : null}
          {/* The moving surface must own pans while press controls are disabled.
              Its native background is hittable by Android Gesture Handler; an
              empty transparent View is skipped. The retained clip below stays
              excluded while folded so touches beside the dock reach the page. */}
          <Animated.View
            testID="mini-player-surface"
            pointerEvents="auto"
            style={[styles.surface, surfaceLayoutStyle, surfaceStyle]}
          >
            {/* Only the cover casts this shadow. Keep its soft edges outside
                the row clip without exposing the row or enlarging hit bounds. */}
            <Animated.View
              pointerEvents="none"
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
              style={[
                styles.artworkShadow,
                isMoving ? artworkDepth.flightShadow : artworkDepth.shadow,
                artworkLayoutStyle,
                artworkShadowStyle,
              ]}
            />
            <Animated.View
              pointerEvents="none"
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
              style={[styles.artworkFrame, artworkLayoutStyle, artworkStyle]}
            >
              {/* Measure the image independently of the folding clip. */}
              <Animated.View
                ref={artworkRef}
                onLayout={onArtworkLayout}
                collapsable={false}
                style={[styles.artwork, styles.artworkClip, artworkClipStyle]}
              >
                {/* Composite the square image and its matte first, then apply
                    the single rounded clip above. A second rounded dark backing
                    can show through the image's antialiased edge as a rim. */}
                <View
                  renderToHardwareTextureAndroid
                  style={[
                    styles.artwork,
                    { backgroundColor: colors.surface.mediaCanvas },
                  ]}
                >
                  {artwork ??
                    (artworkSource ? (
                      <CachedCoverImage
                        source={artworkSource}
                        onMaterialArtwork={receiveMaterial}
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
                <Animated.View
                  pointerEvents="none"
                  accessibilityElementsHidden
                  importantForAccessibility="no-hide-descendants"
                  style={[
                    StyleSheet.absoluteFill,
                    artworkDepth.edge,
                    artworkEdgeStyle,
                  ]}
                />
              </Animated.View>
            </Animated.View>
            {/* This clip stays full-width after its row slides offscreen.
                Empty chrome must pass touches to the page underneath; only
                the dedicated dock target owns input while folded. */}
            <Animated.View
              testID="mini-player-expanded-content"
              pointerEvents={dockHitTarget ? "none" : "box-none"}
              style={[styles.clip, clipLayoutStyle, clipStyle]}
            >
              <Animated.View
                style={[
                  styles.row,
                  edgeDocking && styles.edgeRow,
                  rowStyle,
                  rowMotionStyle,
                ]}
              >
                {/* Gesture Handler cancels a press when the parent pan wins.
                    The artwork remains mounted in both modes; the edge dock
                    gets its own full-surface hit target below. */}
                <GesturePressable
                  cancelable
                  disabled={interactionBlocked || dockHitTarget}
                  accessible={!dockHitTarget}
                  accessibilityElementsHidden={dockHitTarget}
                  importantForAccessibility={
                    dockHitTarget ? "no-hide-descendants" : "auto"
                  }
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
                  <View
                    pointerEvents="none"
                    style={[
                      styles.artworkPlaceholder,
                      edgeDocking && styles.edgeArtworkPlaceholder,
                    ]}
                  />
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
                            : "transparent",
                        },
                      ]}
                    >
                      <ListMusic size={16} color={accessoryIconColor} />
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
                    <X size={16} color={accessoryIconColor} />
                  </GesturePressable>
                </Animated.View>
              </Animated.View>
            </Animated.View>
            {/* The crown overlaps the cover, but never owns a separate tap. */}
            <Animated.View
              pointerEvents="none"
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
              style={[
                styles.progressRing,
                progressRingLayoutStyle,
                progressRingStyle,
              ]}
            >
              {progressRing ?? <MiniPlayerProgressRing />}
              <Animated.View
                pointerEvents="none"
                style={[StyleSheet.absoluteFill, crownSheenStyle]}
              >
                <MiniPlayerCrownSheen />
              </Animated.View>
            </Animated.View>
            {showSwipeHint && !controlsHidden ? (
              <Animated.View
                testID="mini-player-swipe-hint"
                pointerEvents="none"
                accessibilityElementsHidden
                importantForAccessibility="no-hide-descendants"
                style={[
                  styles.artworkFrame,
                  styles.swipeHint,
                  artworkLayoutStyle,
                  swipeHintStyle,
                ]}
              >
                <MiniPlayerSwipeHint />
              </Animated.View>
            ) : null}
            {edgeDocking && AnimatedEdgeExclusion ? (
              // ExpoView does not implement RN's pointer-events interface on
              // Android. Exclude its whole subtree at a retained RN boundary
              // so this full-width region cannot cover the expanded buttons.
              <View
                collapsable={false}
                pointerEvents="none"
                accessible={false}
                importantForAccessibility="no-hide-descendants"
                style={dockHitStyle}
              >
                <AnimatedEdgeExclusion
                  animatedProps={edgeExclusionProps}
                  style={StyleSheet.absoluteFill}
                />
              </View>
            ) : null}
            {edgeDocking ? (
              <GesturePressable
                testID="mini-player-docked-control"
                cancelable
                disabled={!dockHitTarget || interactionBlocked}
                pointerEvents={
                  dockHitTarget && !interactionBlocked ? "auto" : "none"
                }
                accessible={dockHitTarget}
                accessibilityElementsHidden={!dockHitTarget}
                importantForAccessibility={
                  dockHitTarget ? "auto" : "no-hide-descendants"
                }
                accessibilityRole="button"
                accessibilityLabel={t("podcast:player.expandMiniPlayer", {
                  title,
                })}
                accessibilityState={{
                  expanded: false,
                  disabled: interactionBlocked,
                }}
                onPress={guardPress(expand)}
                style={dockHitStyle}
              />
            ) : null}
          </Animated.View>
          {edgeDocking ? (
            <Animated.View
              pointerEvents="none"
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
              style={[
                styles.edgeEffect,
                styles.edgeRipple,
                edgeCanvasLayoutStyle,
                edgeCanvasStyle,
              ]}
            >
              <MiniPlayerEdgeRipple
                pose={dockPose}
                age={impactAge}
                strength={impactStrength}
              />
            </Animated.View>
          ) : null}
        </View>
      </Animated.View>
    </GestureDetector>
  );
}

const artworkDepthStyles = createThemedStyles(({ colors, colorScheme }) => {
  const lift = {
    offsetX: 0,
    offsetY: 4.38,
    blurRadius: 7.25,
    color: rgbaToken(
      colors.overlay.scrimRgb,
      colorScheme === "dark" ? 0.52 : 0.25,
    ),
  };
  return {
    // A travelling cover keeps its soft lift, not a tight ink-like contact rim.
    flightShadow: { boxShadow: [lift] },
    shadow: {
      // Values are for the unscaled 40pt frame; folding scales with the artwork.
      // Contact shadow first, then the softer downward lift from prototype G.
      boxShadow: [
        {
          offsetX: 0,
          offsetY: 0.94,
          blurRadius: 1.38,
          color: rgbaToken(
            colors.overlay.scrimRgb,
            colorScheme === "dark" ? 0.4 : 0.23,
          ),
        },
        lift,
      ],
    },
    edge: {
      borderWidth: 0.5,
      borderColor: rgbaToken(
        colors.surface.inverseRgb,
        colorScheme === "dark" ? 0.21 : 0.27,
      ),
    },
  };
});

const styles = StyleSheet.create({
  // The recognizer's native host must include the extra touch area. Keep the
  // inner bar's measured geometry and screen position unchanged by offsetting
  // the bottom padding; expanding only a child rect would leave a dead strip.
  edgeTouchBounds: {
    paddingVertical: ANDROID_EDGE_TOUCH_PADDING,
    marginBottom: -ANDROID_EDGE_TOUCH_PADDING,
  },
  tallDockHitTarget: {
    top: -1 - ANDROID_EDGE_TOUCH_PADDING,
    bottom: -1 - ANDROID_EDGE_TOUCH_PADDING,
  },
  gestureHost: {
    alignItems: "flex-end",
    direction: "ltr",
  },
  swipeHint: { zIndex: 5 },
  backingViewport: {
    borderRadius: 16,
    overflow: "hidden",
  },
  backing: {
    borderWidth: 1,
    borderRadius: 16,
  },
  // The edge cover owns the shadow; a glass shadow spills left after folding.
  edgeBacking: {
    borderRadius: 15,
    borderWidth: 0,
    elevation: 0,
    shadowOpacity: 0,
  },
  surface: {
    borderWidth: 1,
    zIndex: 1,
  },
  clip: {
    overflow: "hidden",
    zIndex: 3,
  },
  progressRing: {
    position: "absolute",
    zIndex: 4,
    // Match Android native stacking above the elevated artwork frame.
    elevation: 3,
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
  edgeRow: { paddingLeft: 0 },
  openPlayer: {
    flex: 1,
    minWidth: 52,
    minHeight: 40,
    flexDirection: "row",
    alignItems: "center",
    marginRight: 8,
  },
  // Include the transparent 1pt border so the entire dock is tappable and
  // accessible, rather than just the title button inside the clipped row.
  dockHitTarget: {
    position: "absolute",
    left: -1,
    right: -1,
    top: -1,
    bottom: -1,
    zIndex: 5,
  },
  edgeEffect: { position: "absolute", zIndex: 1 },
  edgeRipple: { zIndex: 3, elevation: 3 },
  artworkShadow: {
    position: "absolute",
    // The foreground has a 1pt border; absolute children start inside it.
    left: 8,
    width: 40,
    height: 40,
  },
  artworkFrame: {
    position: "absolute",
    left: 8,
    width: 40,
    height: 40,
    zIndex: 2,
  },
  artworkPlaceholder: {
    width: 40,
    height: 40,
    marginRight: 12,
  },
  edgeArtworkPlaceholder: { width: MINI_PLAYER_EDGE_COVER_SIZE },
  artworkClip: {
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
