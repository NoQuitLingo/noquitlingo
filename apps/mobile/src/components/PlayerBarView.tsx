import { ActivityIndicator, Platform, StyleSheet, View } from "react-native";
import { ChromeText as Text } from "./ui/ChromeText";
import type { ImageProps } from "expo-image";
import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useState,
  type ReactNode,
  type Ref,
} from "react";
import {
  SafeAreaView,
  useSafeAreaInsets,
} from "react-native-safe-area-context";
import {
  ListMusic,
  Music,
  Pause,
  Play,
  RotateCcw,
  X,
} from "lucide-react-native";
import { useI18n } from "@lumoralingo/i18n/react";
import {
  GestureDetector,
  Pressable as GesturePressable,
} from "react-native-gesture-handler";
import Animated from "react-native-reanimated";

import {
  getSafeSidePadding,
  ReportDockedPlayback,
  ReportMiniPlayerHeight,
  useMobileWindowFrame,
  useMobileWindowInsets,
} from "../lib/mobileWindowInsets";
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
import {
  MiniPlayerEdgeView,
  PlayerDockViewport,
} from "../../modules/mini-player-edge";
import type { MiniPlayerEdgeArtwork } from "./ui/miniPlayerEdgeArtwork";
import {
  MINI_PLAYER_EDGE_COVER_SIZE,
  MINI_PLAYER_HEIGHT,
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
  tabBottom?: number;
  sideInsets?: { left: number; right: number };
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
  retryLabel?: string;
  listLabel?: string;
  closeLabel?: string;
  errorLabel?: string;
};

export function PlayerBarView({
  title,
  artworkSource,
  artwork,
  progressRing,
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
  tabBottom,
  sideInsets,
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
  retryLabel,
  listLabel,
  closeLabel,
  errorLabel,
}: PlayerBarViewProps) {
  const { colors } = useMobileTheme();
  // Match the main navigation foreground rather than the muted metadata.
  const accessoryIconColor = colors.text.primary;
  const viewport = useMobileWindowFrame();
  const localInsets = useSafeAreaInsets();
  const safe = sideInsets ?? localInsets;
  const physical = useMobileWindowInsets();
  const BarBounds = Platform.OS === "ios" ? SafeAreaView : View;
  const maxWidth = Platform.OS === "ios" ? 500 : undefined;
  const reportHeight = useContext(ReportMiniPlayerHeight);
  useLayoutEffect(() => {
    reportHeight?.(MINI_PLAYER_HEIGHT);
    return () => reportHeight?.(0);
  }, [reportHeight]);
  const atScreenEdge = getMiniPlayerDockPose(
    viewport.width,
    MINI_PLAYER_HEIGHT,
    0,
    safe.left,
    safe.right,
    maxWidth,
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
    plateLayoutStyle,
    backingLayoutStyle,
    backingStyle,
    backingMotionStyle,
    backingViewportStyle,
    surfaceLayoutStyle,
    surfaceStyle,
    clipStyle,
    rowStyle,
    rowMotionStyle,
    controlsMotionStyle,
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
    sideInsets: safe,
    maxWidth,
    collapsed: controlledCollapsed,
    onCollapsedChange,
    visible: !hidden,
    playing: isPlaying && !isLoading && !hasPlaybackError,
    handoff,
  });
  useEffect(() => {
    if (!isMoving) onArtworkLayout?.();
  }, [isMoving, onArtworkLayout]);
  const guardPress = (action: () => void) => () => {
    if (!handoff?.active.value) action();
  };
  const interactionBlocked = hidden || isMoving;
  const reportPlayback = useContext(ReportDockedPlayback);
  useLayoutEffect(() => {
    if (!reportPlayback || !collapsed || interactionBlocked || hasPlaybackError)
      return;
    reportPlayback({
      playing: shouldPauseOnToggle,
      toggle: () => {
        if (!handoff?.active.value) onTogglePlay();
      },
    });
    return () => reportPlayback(null);
  }, [
    collapsed,
    handoff,
    hasPlaybackError,
    interactionBlocked,
    onTogglePlay,
    reportPlayback,
    shouldPauseOnToggle,
  ]);
  const controlsHidden = interactionBlocked || collapsed;
  const dockHitTarget = collapsed;
  const tallerEdgeTarget = Platform.OS === "android";
  const dockHitStyle = [
    styles.dockHitTarget,
    tallerEdgeTarget && styles.tallDockHitTarget,
  ];
  const playbackLabel = hasPlaybackError
    ? (errorLabel ??
      (canRetryPlaybackError
        ? t("podcast:player.playbackInterruptedTitle")
        : t("podcast:player.playbackUnavailable")))
    : isLoading
      ? t("podcast:player.status.loading")
      : isPlaying
        ? t("podcast:player.status.playing")
        : t("podcast:player.status.paused");
  const durationLabel =
    // Drop the optional duration rather than reading "Paused, 1…" on a
    // narrow large-type bar. The full player retains the exact timeline.
    !(
      Platform.OS === "ios" &&
      viewport.fontScale > 1.5 &&
      viewport.width - safe.left - safe.right < 460
    ) &&
    durationSeconds &&
    durationSeconds >= 1
      ? formatter.formatDuration(durationSeconds, {
          maxUnits: 1,
          unitDisplay: "narrow",
        })
      : null;

  const bar = (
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
        <BarBounds
          pointerEvents="box-none"
          {...(Platform.OS === "ios" && {
            edges: ["left", "right"] as const,
            // UIKit owns the cutout. Only add clearance that the active
            // tab requires beyond the physical window's safe area.
            style: getSafeSidePadding({
              left: Math.max(0, safe.left - physical.left),
              right: Math.max(0, safe.right - physical.right),
            }),
          })}
        >
          <View
            collapsable={false}
            pointerEvents="box-none"
            onLayout={(event) => {
              // The two text lines can exceed the minimum at large font sizes.
              reportHeight?.(event.nativeEvent.layout.height);
              onLayout(event);
            }}
          >
            <Animated.View
              pointerEvents="box-none"
              style={[styles.gestureHost, plateLayoutStyle]}
            >
              {/* Its left edge follows the cover; the fixed right edge clips the
              unscaled glass as the bar shortens. This layer never owns input. */}
              <Animated.View
                pointerEvents="none"
                accessibilityElementsHidden
                importantForAccessibility="no-hide-descendants"
                style={[
                  styles.backingViewport,
                  backingLayoutStyle,
                  backingViewportStyle,
                ]}
              >
                <Animated.View
                  style={[
                    StyleSheet.absoluteFill,
                    styles.backing,
                    backingStyle,
                    backingMotionStyle,
                  ]}
                >
                  <FloatingBarMaterial
                    cornerRadius={15}
                    testID="mini-player-background"
                    // Keep the same glass mounted behind the cover while docking.
                    scrollEdgeRoute={hidden ? null : scrollEdgeRoute}
                  />
                  {!atScreenEdge && materialArtwork ? (
                    <MiniPlayerBloomBackdrop
                      key={materialArtwork.identity}
                      artwork={materialArtwork}
                      edgeLayout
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
              {atScreenEdge && materialArtwork ? (
                <Animated.View
                  key={materialArtwork.identity}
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
                    artwork={materialArtwork}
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
                  style={[
                    styles.artworkFrame,
                    artworkLayoutStyle,
                    artworkStyle,
                  ]}
                >
                  {/* Measure the image independently of the folding clip. */}
                  <Animated.View
                    ref={artworkRef}
                    onLayout={onArtworkLayout}
                    collapsable={false}
                    style={[
                      styles.artwork,
                      styles.artworkClip,
                      artworkClipStyle,
                    ]}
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
                  style={[styles.clip, clipStyle]}
                >
                  <Animated.View style={[styles.row, rowStyle, rowMotionStyle]}>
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
                        style={[styles.artworkPlaceholder]}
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
                          {durationLabel
                            ? formatter.formatList(
                                [playbackLabel, durationLabel],
                                {
                                  style: "short",
                                  type: "unit",
                                },
                              )
                            : playbackLabel}
                        </Text>
                      </Animated.View>
                    </GesturePressable>

                    <Animated.View
                      pointerEvents={controlsHidden ? "none" : "auto"}
                      accessibilityElementsHidden={controlsHidden}
                      importantForAccessibility={
                        controlsHidden ? "no-hide-descendants" : "auto"
                      }
                      style={[
                        styles.controls,
                        controlsMotionStyle,
                        detailsStyle,
                      ]}
                    >
                      {hasPlaybackError && !canRetryPlaybackError ? null : (
                        <GesturePressable
                          cancelable
                          disabled={controlsHidden}
                          onPress={guardPress(onTogglePlay)}
                          accessibilityRole="button"
                          accessibilityLabel={
                            hasPlaybackError
                              ? (retryLabel ??
                                t("podcast:player.retryPlayback"))
                              : shouldPauseOnToggle
                                ? (pauseLabel ?? t("podcast:player.pause"))
                                : (resumeLabel ?? t("podcast:player.resume"))
                          }
                          accessibilityState={{ busy: isLoading }}
                          style={({ pressed }) => [
                            styles.controlButton,
                            STYLE_PLAYER_PRIMARY_BUTTON,
                            pressed
                              ? {
                                  backgroundColor:
                                    colors.action.primaryBgPressed,
                                }
                              : null,
                          ]}
                        >
                          <StateTransition
                            stateKey={
                              hasPlaybackError
                                ? "retry"
                                : isLoading
                                  ? "loading"
                                  : isPlaying
                                    ? "playing"
                                    : "paused"
                            }
                            animate={!isLoading}
                          >
                            {hasPlaybackError ? (
                              <RotateCcw
                                size={16}
                                color={colors.text.inverse}
                              />
                            ) : isLoading ? (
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
                          accessibilityLabel={
                            listLabel ?? t("podcast:player.openList")
                          }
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
                {AnimatedEdgeExclusion ? (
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
              </Animated.View>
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
            </Animated.View>
          </View>
        </BarBounds>
      </Animated.View>
    </GestureDetector>
  );
  return PlayerDockViewport ? (
    <PlayerDockViewport
      style={styles.dockViewport}
      pointerEvents="box-none"
      measuredWidth={viewport.width}
      tabBottom={hidden ? null : (tabBottom ?? null)}
    >
      {bar}
    </PlayerDockViewport>
  ) : (
    bar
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
  dockViewport: { ...StyleSheet.absoluteFill, zIndex: 50 },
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
    position: "absolute",
    borderRadius: 16,
    overflow: "hidden",
  },
  // The cover owns the shadow; a glass shadow spills left after folding.
  backing: {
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
    // The surface already owns the width. An animated width reset to
    // undefined can retain the narrow panel's clip after a rotation.
    alignSelf: "stretch",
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
    paddingLeft: 0,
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
    width: MINI_PLAYER_EDGE_COVER_SIZE,
    height: 40,
    marginRight: 12,
  },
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
