import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  AppState,
  Platform,
  type AppStateStatus,
  type LayoutChangeEvent,
  type ViewProps,
  type ViewStyle,
} from "react-native";
import { Gesture } from "react-native-gesture-handler";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  cancelAnimation,
  Easing,
  Extrapolation,
  interpolate,
  ReduceMotion,
  runOnUI,
  useAnimatedProps,
  useAnimatedReaction,
  useAnimatedStyle,
  useDerivedValue,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withSpring,
  withTiming,
  type SharedValue,
} from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";

import { playMobileHaptic } from "../../lib/mobileHaptics";
import { isBoundedViewport, useMobileWindowFrame } from "../../lib/mobileWindowInsets";
import { rgbaToken } from "../../styles/tokens";
import { useMobileTheme } from "../../theme/mobileThemeContext";
import {
  clampUnit,
  getMiniPlayerChromeMotion,
  getMiniPlayerChromeOpacity,
  getMiniPlayerDockPose,
  getMiniPlayerReleaseSpring,
  getMiniPlayerReleaseTarget,
  MINI_PLAYER_EDGE_COVER_SIZE,
  MINI_PLAYER_HEIGHT,
  MINI_PLAYER_GUTTER,
  MINI_PLAYER_RIPPLE_DURATION,
  smoothUnit,
} from "./miniPlayerDockGeometry";

import {
  getMiniPlayerLiquidConnection,
  MINI_PLAYER_EDGE_PADDING,
} from "./miniPlayerLiquidGeometry";

export { MINI_PLAYER_FOLDED_ARTWORK_RADIUS_RATIO } from "./miniPlayerDockGeometry";

export type PlayerBarHandoff = {
  active: SharedValue<boolean>;
  /** Navigation can prepare a destination while the complete mini stays painted. */
  preparing?: SharedValue<boolean>;
  destination: SharedValue<"mini" | "full">;
  progress: SharedValue<number>;
};

// Outset box shadows require Android 9; retain the existing lift below that.
const USE_LEGACY_ARTWORK_SHADOW =
  Platform.OS === "android" && Number(Platform.Version) < 28;
const SPRING = {
  mass: 1,
  reduceMotion: ReduceMotion.System,
};

export function useMiniPlayerMotion({
  sideInsets,
  maxWidth,
  collapsed: controlledCollapsed,
  onCollapsedChange,
  visible = true,
  playing = false,
  handoff,
}: {
  sideInsets?: { left: number; right: number };
  maxWidth?: number;
  collapsed?: boolean;
  onCollapsedChange?: (collapsed: boolean) => void;
  visible?: boolean;
  playing?: boolean;
  handoff?: PlayerBarHandoff;
}) {
  const { colors, floatingGlassSurface } = useMobileTheme();
  const viewport = useMobileWindowFrame();
  const bounded = isBoundedViewport(viewport);
  const localInsets = useSafeAreaInsets();
  const insets = sideInsets ?? localInsets;
  const reduceMotion = useReducedMotion();
  const surfaceElevation =
    typeof floatingGlassSurface.elevation === "number"
      ? floatingGlassSurface.elevation
      : 0;
  const clearSurface = rgbaToken(colors.surface.cardRgb, 0);
  const [localCollapsed, setLocalCollapsed] = useState(false);
  const [isMoving, setIsMoving] = useState(false);
  const collapsed = controlledCollapsed ?? localCollapsed;
  const owner = useRef({
    controlled: controlledCollapsed !== undefined,
    onCollapsedChange,
  });
  const acknowledgedCollapsed = useRef(collapsed);
  const mounted = useRef(true);
  useLayoutEffect(() => {
    owner.current = {
      controlled: controlledCollapsed !== undefined,
      onCollapsedChange,
    };
  }, [controlledCollapsed, onCollapsedChange]);
  const generation = useSharedValue(0);
  const hapticGeneration = useSharedValue(-1);
  const pullHapticPlayed = useSharedValue(false);
  const progress = useSharedValue(collapsed ? 1 : 0);
  const target = useSharedValue(collapsed ? 1 : 0);
  // iOS measures the inner gesture host, already inside both side insets.
  const left = Platform.OS === "ios" ? 0 : insets.left;
  const right = Platform.OS === "ios" ? 0 : insets.right;
  const width = useSharedValue(
    Platform.OS === "ios" ? viewport.width - insets.left - insets.right : viewport.width,
  );
  const height = useSharedValue(MINI_PLAYER_HEIGHT);
  const dragOrigin = useSharedValue(0);
  const dragStartTranslation = useSharedValue(0);
  const dragDistance = useSharedValue(1);
  const dragging = useSharedValue(false);
  const crownPulse = useSharedValue(0);
  const moving = useSharedValue(false);
  const edgeArtworkReady = useSharedValue(false);
  const crownReveal = useSharedValue(collapsed ? 1 : 0);
  const impactAge = useSharedValue(MINI_PLAYER_RIPPLE_DURATION);
  const impactStrength = useSharedValue(0);
  const impactVelocity = useSharedValue(0);
  const impactArmed = useSharedValue(!collapsed);
  const expandedPose = useDerivedValue(() =>
    getMiniPlayerDockPose(
      width.value,
      height.value,
      0,
      left,
      right,
      maxWidth,
      insets.right === 0,
    ),
  );
  const basePose = useDerivedValue(() =>
    getMiniPlayerDockPose(
      width.value,
      height.value,
      progress.value,
      left,
      right,
      maxWidth,
      insets.right === 0,
    ),
  );
  const dockPose = useDerivedValue(() => {
    const pose = basePose.value;
    const pressure =
      impactAge.value < 500
        ? impactStrength.value * Math.exp(-impactAge.value * 0.011)
        : 0;
    const sx = 1 - pressure * 0.035;
    const sy = 1 + pressure * 0.025;
    return {
      ...pose,
      halfWidth: (pose.size * sx) / 2,
      halfHeight: (pose.size * sy) / 2,
      radiusX: pose.radius * sx,
      radiusY: pose.radius * sy,
    };
  });
  const edgeConnection = useDerivedValue(() =>
    getMiniPlayerLiquidConnection(dockPose.value),
  );
  const chromeOpacity = useDerivedValue(() =>
    getMiniPlayerChromeOpacity(basePose.value),
  );
  const chromeMotion = useDerivedValue(() =>
    getMiniPlayerChromeMotion(basePose.value),
  );
  const returningToMini = useDerivedValue(() =>
    Boolean(handoff?.active.value && handoff.destination.value === "mini"),
  );
  const openingFull = useDerivedValue(() =>
    Boolean(handoff?.active.value && handoff.destination.value === "full"),
  );
  const coverInFlight = useDerivedValue(() =>
    Boolean(handoff?.active.value && !handoff.preparing?.value),
  );
  const edgeCanvasVisible = useDerivedValue(
    () =>
      basePose.value.atScreenEdge &&
      (visible || returningToMini.value || openingFull.value),
  );
  // Keep the full material while preparing/opening; its parent fades only once
  // motion progresses. Transfer just the cover when the floating copy moves.
  const edgeCoverOpacity = useDerivedValue(() => (coverInFlight.value ? 0 : 1));

  const playDockHaptic = useCallback(
    (version: number) => {
      playMobileHaptic(
        "gesture",
        () =>
          mounted.current &&
          visible &&
          !handoff?.active.value &&
          version === generation.value,
      );
    },
    [generation, handoff, visible],
  );

  // Use the rendered liquid bridge's actual break, including impact deformation.
  // Crossing its boundary repeatedly during one drag still gives only one pulse.
  useAnimatedReaction(
    () => edgeConnection.value !== null,
    (connected, previous) => {
      if (
        previous !== true ||
        connected ||
        !visible ||
        handoff?.active.value ||
        !basePose.value.atScreenEdge ||
        hapticGeneration.value !== generation.value ||
        pullHapticPlayed.value
      )
        return;
      pullHapticPlayed.value = true;
      scheduleOnRN(playDockHaptic, generation.value);
    },
  );

  // Contact starts one finite animation, not a permanently ticking frame loop.
  // Do not gate this on `moving`: the spring may finish on the contact frame
  // and clear that flag before this reaction runs. Crossing + arming owns the
  // impact, and a short sticky tug cannot repeatedly retrigger it.
  useAnimatedReaction(
    () => basePose.value,
    (pose, previous) => {
      if (!pose.atScreenEdge || !visible || handoff?.active.value) return;
      if (pose.x < getMiniPlayerDockPose(pose.width, pose.height, 1).x - 32) {
        impactArmed.value = true;
      }
      if (
        !previous ||
        !impactArmed.value ||
        pose.x + pose.size / 2 < pose.width ||
        previous.x + previous.size / 2 >= previous.width
      )
        return;
      impactArmed.value = false;
      if (hapticGeneration.value === generation.value) {
        scheduleOnRN(playDockHaptic, generation.value);
      }
      // Reduced motion only disables the visual ripple, not touch feedback.
      if (reduceMotion) return;
      impactStrength.value =
        0.22 + 0.78 * clampUnit(Math.abs(impactVelocity.value) / 1500);
      cancelAnimation(impactAge);
      impactAge.value = 0;
      impactAge.value = withTiming(MINI_PLAYER_RIPPLE_DURATION, {
        duration: MINI_PLAYER_RIPPLE_DURATION,
        easing: Easing.linear,
        reduceMotion: ReduceMotion.System,
      });
    },
  );

  useAnimatedReaction(
    () =>
      !visible || handoff?.active.value ? -2 : moving.value ? -1 : target.value,
    (mode, previous) => {
      if (mode === previous) return;
      cancelAnimation(crownReveal);
      // The dock badge still waits for contact to settle. Expanded controls
      // instead follow the cover's arrival, not the tail of its rebound.
      crownReveal.value =
        mode === 1
          ? withTiming(1, { duration: 90, reduceMotion: ReduceMotion.System })
          : 0;
    },
  );

  const publishMotionState = useCallback(
    (version: number, inMotion: boolean, destination: number) => {
      // UI input can outrun React. A queued completion from the previous swipe
      // must not enable controls or acknowledge an obsolete destination.
      if (!mounted.current || version !== generation.value) return;
      setIsMoving(inMotion);
      if (inMotion) return;
      const next = destination === 1;
      if (acknowledgedCollapsed.current === next) return;
      acknowledgedCollapsed.current = next;
      if (!owner.current.controlled) setLocalCollapsed(next);
      owner.current.onCollapsedChange?.(next);
    },
    [generation],
  );

  useAnimatedReaction(
    () => progress.value,
    (value, previous) => {
      if (
        previous === null ||
        previous >= 0 ||
        value < 0 ||
        !moving.value ||
        dragging.value ||
        target.value !== 0
      )
        return;
      // One leftward excursion, then stop as it returns to rest. Do not let
      // another spring oscillation pull the expanded bar back toward the dock.
      cancelAnimation(progress);
      progress.value = 0;
      moving.value = false;
      scheduleOnRN(publishMotionState, generation.value, false, 0);
    },
  );

  const settle = useCallback(
    (next: number, velocity = 0) => {
      "worklet";
      target.value = next;
      moving.value = true;
      const version = generation.value;
      const distance = Math.max(1, expandedPose.value.travel);
      impactVelocity.value = next === 1 ? Math.max(120, Math.abs(velocity)) : 0;
      progress.value = withSpring(
        next,
        {
          ...SPRING,
          ...getMiniPlayerReleaseSpring(velocity, distance),
          // The right wall remains firm. Only an inward flick gets the small
          // left-end rebound; taps and slow releases retain their gentle snap.
          overshootClamping: next !== 0 || velocity >= -380,
        },
        (finished) => {
          if (finished && version === generation.value && !dragging.value) {
            moving.value = false;
            // Publish only after settling: React/Fabric work at release can
            // interrupt the flight, and its echoed mode can restart an old spring.
            scheduleOnRN(publishMotionState, version, false, next);
          }
        },
      );
    },
    [
      dragging,
      expandedPose,
      generation,
      impactVelocity,
      moving,
      progress,
      publishMotionState,
      target,
    ],
  );

  const expand = useCallback(() => {
    // Taps, like pans, start on the UI thread; React only records the final mode.
    runOnUI(() => {
      if (!visible || handoff?.active.value) return;
      generation.value += 1;
      cancelAnimation(progress);
      dragging.value = false;
      scheduleOnRN(publishMotionState, generation.value, true, 0);
      settle(0);
    })();
  }, [
    dragging,
    generation,
    handoff,
    progress,
    publishMotionState,
    settle,
    visible,
  ]);

  useLayoutEffect(() => {
    // An acknowledgement is not a new motion request. Only a genuinely external
    // mode change may replace the current UI-thread destination.
    if (acknowledgedCollapsed.current === collapsed) return;
    acknowledgedCollapsed.current = collapsed;
    runOnUI((next: number) => {
      generation.value += 1;
      cancelAnimation(progress);
      dragging.value = false;
      scheduleOnRN(publishMotionState, generation.value, true, next);
      settle(next);
    })(collapsed ? 1 : 0);
  }, [collapsed, dragging, generation, progress, publishMotionState, settle]);

  const park = useCallback(() => {
    "worklet";
    generation.value += 1;
    cancelAnimation(progress);
    cancelAnimation(impactAge);
    cancelAnimation(crownReveal);
    crownReveal.value = target.value === 1 ? 1 : 0;
    progress.value = target.value;
    impactAge.value = MINI_PLAYER_RIPPLE_DURATION;
    impactArmed.value = target.value === 0;
    dragging.value = false;
    moving.value = false;
    scheduleOnRN(publishMotionState, generation.value, false, target.value);
  }, [
    crownReveal,
    dragging,
    generation,
    impactAge,
    impactArmed,
    moving,
    progress,
    publishMotionState,
    target,
  ]);

  useEffect(() => {
    if (!visible || AppState.currentState !== "active") runOnUI(park)();
    const subscription = AppState.addEventListener("change", (state) => {
      if (state !== "active") runOnUI(park)();
    });
    return () => subscription.remove();
  }, [park, visible]);
  useAnimatedReaction(
    () => handoff?.active.value ?? false,
    (active) => {
      if (active) park();
    },
  );
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      runOnUI(() => {
        generation.value += 1;
        cancelAnimation(progress);
        cancelAnimation(impactAge);
        cancelAnimation(crownReveal);
      })();
    };
  }, [crownReveal, generation, impactAge, progress]);

  useEffect(() => {
    // Animate only the small crown, on the UI thread, while visibly playing.
    // No timer, progress subscription or animated cover measurement is needed.
    cancelAnimation(crownPulse);
    crownPulse.value = 0;
    if (!visible || !collapsed || !playing) return;
    const update = (state: AppStateStatus) => {
      cancelAnimation(crownPulse);
      crownPulse.value =
        state === "active"
          ? withRepeat(
              withTiming(1, {
                duration: 1800,
                easing: Easing.inOut(Easing.sin),
                reduceMotion: ReduceMotion.System,
              }),
              -1,
              true,
              undefined,
              ReduceMotion.System,
            )
          : 0;
    };
    update(AppState.currentState);
    const subscription = AppState.addEventListener("change", update);
    return () => {
      subscription.remove();
      cancelAnimation(crownPulse);
    };
  }, [collapsed, crownPulse, playing, visible]);

  const onLayout = useCallback(
    ({ nativeEvent }: LayoutChangeEvent) => {
      // A resized viewport cancels the gesture in its previous coordinate space.
      runOnUI((nextWidth: number, nextHeight: number) => {
        if (width.value === nextWidth && height.value === nextHeight) return;
        park();
        width.value = nextWidth;
        height.value = nextHeight;
      })(
        nativeEvent.layout.width,
        Math.max(MINI_PLAYER_HEIGHT, nativeEvent.layout.height),
      );
    },
    [height, park, width],
  );

  const gesture = useMemo(
    () =>
      Gesture.Pan()
        .enabled(visible)
        .onTouchesDown((_event, manager) => {
          if (handoff?.active.value) manager.fail();
        })
        // Keep one recognizer through fold/unfold acknowledgements, including
        // when a new pointer arrives before React has received the last mode.
        .activeOffsetX([-4, 4])
        .failOffsetY([-12, 12])
        .maxPointers(1)
        .shouldCancelWhenOutside(false)
        .onStart((event) => {
          if (width.value <= height.value) return;
          generation.value += 1;
          hapticGeneration.value = generation.value;
          pullHapticPlayed.value = false;
          cancelAnimation(progress);
          dragOrigin.value = progress.value;
          // On short panes the first sample can already span much of the
          // available travel. Keep the usual activation threshold elsewhere.
          dragStartTranslation.value = bounded ? 0 : event.translationX;
          dragDistance.value = Math.max(1, expandedPose.value.travel);
          if (bounded) {
            progress.value = Math.min(1, dragOrigin.value + event.translationX / dragDistance.value);
          }
          dragging.value = true;
          moving.value = true;
          scheduleOnRN(
            publishMotionState,
            generation.value,
            true,
            target.value,
          );
        })
        .onUpdate((event) => {
          if (!dragging.value) return;
          impactVelocity.value = event.velocityX;
          // Preserve an in-flight left rebound when picked up again. The pose
          // rubber-bands negative progress; the physical right wall stays firm.
          progress.value = Math.min(
            1,
            dragOrigin.value +
              (event.translationX - dragStartTranslation.value) /
                dragDistance.value,
          );
        })
        .onEnd((event, success) => {
          if (!dragging.value) return;
          dragging.value = false;
          if (!success) {
            settle(target.value);
            return;
          }
          const next = getMiniPlayerReleaseTarget(
            target.value,
            event.translationX,
            event.velocityX,
            dragDistance.value,
          );
          settle(next, event.velocityX);
        })
        .onFinalize(() => {
          // Recover an active drag if cancellation bypassed onEnd. Ordinary
          // taps must leave the current spring alone.
          if (!dragging.value) return;
          dragging.value = false;
          settle(target.value);
        }),
    [
      bounded,
      dragDistance,
      dragOrigin,
      dragStartTranslation,
      dragging,
      generation,
      handoff,
      hapticGeneration,
      height,
      impactVelocity,
      expandedPose,
      moving,
      progress,
      publishMotionState,
      pullHapticPlayed,
      settle,
      target,
      visible,
      width,
    ],
  );

  const visibilityStyle = useAnimatedStyle(() => ({
    opacity: returningToMini.value && handoff?.preparing?.value
      ? 1
      : returningToMini.value
      ? interpolate(
          handoff?.progress.value ?? 0,
          // On short panes, avoid a second blurred cover before landing.
          bounded ? [0.96, 1] : [0.55, 0.9],
          [0, 1],
          Extrapolation.CLAMP,
        )
      : openingFull.value
        ? interpolate(
            handoff?.progress.value ?? 0,
            [0, bounded ? 0.1 : 0.3],
            [1, 0],
            Extrapolation.CLAMP,
          )
        : visible
          ? 1
          : 0,
  }));
  const interactionProps = useAnimatedProps<ViewProps>(() => ({
    pointerEvents: !visible || handoff?.active.value ? "none" : "box-none",
    accessibilityElementsHidden: !visible || Boolean(handoff?.active.value),
    importantForAccessibility:
      !visible || handoff?.active.value ? "no-hide-descendants" : "auto",
  }));
  const edgeExclusionProps = useAnimatedProps(() => ({
    // Android decides edge ownership at pointer-down. Release the exclusion
    // once the cover is pulled inward, hidden, or handed to the full player.
    active:
      visible &&
      basePose.value.atScreenEdge &&
      progress.value > 0.999 &&
      !handoff?.active.value,
  }));
  // Reanimated's native fast path admits a whole style update, not selected
  // fields. Even a constant width/top in a moving style forces a Fabric commit.
  // Keep layout-only mappers independent of progress and impact entirely.
  // The 58pt hit surface includes a transparent border. Keep the glass 56pt
  // tall, with the cover flush to its edges both at rest and at the dock.
  const backingInset = (MINI_PLAYER_HEIGHT - MINI_PLAYER_EDGE_COVER_SIZE) / 2;
  // At rest let Yoga lay out all three layers against the new safe width
  // in one pass. Measured coordinates are needed only while moving/docked.
  const fitHost = useDerivedValue(
    () => Platform.OS === "ios" && !moving.value && target.value === 0,
  );
  const plateLayoutStyle = useAnimatedStyle<ViewStyle>(() => ({
    alignSelf: "center",
    width: "100%",
    maxWidth: fitHost.value && maxWidth ? maxWidth + 2 * MINI_PLAYER_GUTTER : "100%",
  }));
  const backingLayoutStyle = useAnimatedStyle<ViewStyle>(() => ({
    ...(Platform.OS === "ios" && {
      left: fitHost.value ? MINI_PLAYER_GUTTER + backingInset : "auto" as const,
    }),
    right: (fitHost.value ? MINI_PLAYER_GUTTER : expandedPose.value.marginRight) + backingInset,
    width: fitHost.value ? "auto" : expandedPose.value.expandedWidth - 2 * backingInset,
    top: backingInset,
    bottom: backingInset,
    borderRadius: 15,
  }));
  // Android's synchronous opacity path can outrun a pending React mount, then
  // flash back to that mount's older opacity for one frame. Keep the chrome
  // fades in Fabric's ordered transactions. This default-valued, non-layout
  // prop is not admitted by Reanimated 4.5's synchronous path; it must travel
  // WITH opacity, not in a separate static style. Cover motion stays synchronous.
  const orderedChromeFade = Platform.OS === "android";
  const backingStyle = useAnimatedStyle<ViewStyle>(() => ({
    // The native layer always supplies the backdrop; admitting the artwork
    // transfers only the cover, bloom and shadow to the canvas.
    opacity: chromeOpacity.value.backing,
    ...(orderedChromeFade ? { backfaceVisibility: "visible" } : {}),
  }));
  const backingMotionStyle = useAnimatedStyle(() => {
    const pose = basePose.value;
    return {
      // Slide the unscaled glass through its viewport. Moving its rounded left
      // end shortens the visible bar without squeezing the buttons or corners.
      transform: [
        {
          translateX: pose.atScreenEdge
            ? chromeMotion.value.contentOffsetX
            : pose.surfaceOffsetX,
        },
      ],
    };
  });
  const surfaceLayoutStyle = useAnimatedStyle<ViewStyle>(() => ({
    width: fitHost.value ? "auto" : expandedPose.value.expandedWidth,
    marginRight: fitHost.value ? MINI_PLAYER_GUTTER : expandedPose.value.marginRight,
    ...(Platform.OS === "ios" && {
      alignSelf: fitHost.value ? "stretch" as const : "flex-end" as const,
      marginLeft: fitHost.value ? MINI_PLAYER_GUTTER : 0,
    }),
    borderRadius: 16,
    borderWidth: 1,
    backgroundColor: clearSurface,
    borderColor: clearSurface,
    elevation: surfaceElevation + 1,
    shadowColor: clearSurface,
    shadowOpacity: 0,
  }));
  const surfaceStyle = useAnimatedStyle((): ViewStyle => {
    const pose = basePose.value;
    if (fitHost.value) {
      return { width: "auto", marginRight: MINI_PLAYER_GUTTER, transform: [{ translateX: 0 }] };
    }
    if (pose.atScreenEdge) {
      return {
        // The translation already includes travel through the right gutter.
        // Reset the floating tile to the expanded plate, not its moving margin.
        ...(Platform.OS === "ios" && {
          width: pose.expandedWidth,
          marginRight: expandedPose.value.marginRight,
        }),
        transform: [
          { translateX: pose.surfaceLeft - pose.expandedLeft },
        ],
      };
    }
    // A cutout/floating tile still needs its bounded surface, not an offscreen
    // tail. It intentionally retains the ordinary layout animation fallback.
    return {
      width: pose.surfaceWidth,
      marginRight: pose.marginRight,
      transform: [{ translateX: pose.surfaceOffsetX }],
    };
  });
  const backingViewportStyle = useAnimatedStyle(() => ({
    transform: [
      {
        translateX: basePose.value.atScreenEdge
          ? basePose.value.surfaceOffsetX
          : 0,
      },
    ],
  }));
  const clipStyle = useAnimatedStyle(() => ({
    // Keep the right edge fixed; the full-sized row slides behind it. The
    // moving cover and its badge are siblings, outside this chrome-only clip.
    borderRadius: basePose.value.atScreenEdge
      ? 15
      : 15 - 5 * basePose.value.progress,
    transform: [{ translateX: chromeMotion.value.viewportOffsetX }],
  }));
  const rowStyle = useAnimatedStyle<ViewStyle>(() => ({
    width: fitHost.value ? "100%" : Math.max(0, expandedPose.value.expandedWidth - 2),
  }));
  const rowMotionStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: chromeMotion.value.contentOffsetX }],
  }));
  const controlsMotionStyle = useAnimatedStyle(() => {
    const pose = basePose.value;
    // The centred plate doesn't follow a tug. Keep the fading transport
    // against its right edge until the artwork has taken over.
    return {
      transform: [{
        translateX: pose.atScreenEdge
          ? 0
          : pose.expandedLeft + pose.surfaceOffsetX - pose.surfaceLeft,
      }],
    };
  });
  const detailsStyle = useAnimatedStyle<ViewStyle>(() => {
    // The parent already fades in the returning bar with its glass. Do not
    // withhold its title/buttons until navigation retires the cover flight;
    // the route can still mark the mini hidden while that flight is landing.
    return {
      opacity:
        returningToMini.value || openingFull.value || visible
          ? chromeOpacity.value.details
          : 0,
      ...(orderedChromeFade ? { backfaceVisibility: "visible" } : {}),
    };
  });
  const progressRingLayoutStyle = useAnimatedStyle(() => {
    const pose = expandedPose.value;
    const canvas = height.value - 2;
    return pose.atScreenEdge
      ? { left: 0, top: 0, width: 19, height: 19 }
      : {
          left: canvas * (36 / 56),
          top: canvas * (36 / 56),
          width: canvas * (19 / 56),
          height: canvas * (19 / 56),
        };
  });
  const progressRingStyle = useAnimatedStyle((): ViewStyle => {
    const pose = basePose.value;
    if (pose.atScreenEdge) {
      const inward = smoothUnit((pose.progress - 0.68) / 0.3);
      return {
        transform: [
          {
            translateX:
              pose.x -
              pose.surfaceLeft -
              1 +
              18 -
              (12 + pose.size / 2) * inward -
              9.5,
          },
          {
            translateY: pose.y - 1 + 17 + Math.sin(inward * Math.PI) * 3 - 9.5,
          },
        ],
        opacity: handoff?.active.value
          ? 0
          : crownReveal.value * smoothUnit((pose.progress - 0.7) / 0.26),
      };
    }
    const reveal = interpolate(
      progress.value,
      [0.78, 1],
      [0, 1],
      Extrapolation.CLAMP,
    );
    return {
      opacity: crownReveal.value * reveal,
      transform: [
        { translateX: -3 * (1 - reveal) },
        { translateY: -3 * (1 - reveal) },
        { scale: 0.8 + 0.2 * reveal },
      ],
    };
  });
  // Breathe light inside the crown, not its size or the surrounding shadow.
  const crownSheenStyle = useAnimatedStyle(() => ({
    opacity: 0.28 * crownPulse.value,
  }));
  const artworkLayoutStyle = useAnimatedStyle(() => ({
    top: (height.value - 2 - 40) / 2,
  }));
  const artworkPose = useDerivedValue((): ViewStyle => ({
    borderRadius: (basePose.value.radius * 40) / basePose.value.size,
    // The measured image, its shadow, and the passive liquid share one pose.
    transform: [
      { translateX: basePose.value.translateX },
      { translateY: basePose.value.translateY },
      { scaleX: dockPose.value.halfWidth / 20 },
      { scaleY: dockPose.value.halfHeight / 20 },
    ],
  }));
  const artworkClipStyle = useAnimatedStyle(() => ({
    borderRadius: artworkPose.value.borderRadius,
  }));
  const artworkStyle = useAnimatedStyle((): ViewStyle => ({
    ...artworkPose.value,
    opacity:
      coverInFlight.value ||
      (edgeArtworkReady.value && basePose.value.atScreenEdge)
        ? 0
        : 1,
    // The square child composites the matte with the image before clipping.
    // Do not draw another rounded dark shape behind that antialiased edge.
    backgroundColor: USE_LEGACY_ARTWORK_SHADOW
      ? colors.surface.mediaCanvas
      : clearSurface,
    ...(USE_LEGACY_ARTWORK_SHADOW
      ? {
          elevation: 2 * basePose.value.progress,
          shadowColor: colors.overlay.scrim,
        }
      : {}),
  }));
  // Keep the cue above both the native image and its optional Skia paint.
  const swipeHintStyle = useAnimatedStyle((): ViewStyle => ({
    ...artworkPose.value,
    opacity:
      visible && !moving.value && target.value === 0 && !handoff?.active.value
        ? 1
        : 0,
  }));
  const artworkShadowStyle = useAnimatedStyle((): ViewStyle => ({
    ...artworkPose.value,
    // The admitted canvas owns the combined cover+liquid shadow. Until then,
    // retain the native cover's lift rather than the glass's broad shadow.
    opacity:
      coverInFlight.value ||
      (edgeArtworkReady.value && basePose.value.atScreenEdge)
        ? 0
        : basePose.value.progress,
  }));
  const artworkEdgeStyle = useAnimatedStyle(() => ({
    borderRadius: artworkPose.value.borderRadius,
    // Fade the whole keyline before contact: removing only the straight right
    // border leaves the upper/lower rounded corners drawn across the liquid.
    // The combined silhouette shadow preserves depth around the free edge.
    // The resting tile may use a keyline; in flight it reads as a dark frame.
    opacity: moving.value
      ? 0
      : basePose.value.progress *
        (1 - smoothUnit((edgeConnection.value?.merge ?? 0) / 0.22)),
  }));
  const edgeCanvasLayoutStyle = useAnimatedStyle(() => ({
    left: 0,
    top: -MINI_PLAYER_EDGE_PADDING,
    width: width.value,
    height: height.value + MINI_PLAYER_EDGE_PADDING * 2,
    elevation: surfaceElevation + 1,
    shadowColor: clearSurface,
    shadowOpacity: 0,
  }));
  const edgeCanvasStyle = useAnimatedStyle(() => ({
    // The canvas is a stationary sibling of the moving hit surface. Do not
    // cancel a parent's native transform with a separately presented canvas.
    opacity: edgeCanvasVisible.value ? 1 : 0,
  }));

  return {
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
  };
}
