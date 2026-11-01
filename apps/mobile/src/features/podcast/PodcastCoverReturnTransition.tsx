import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import {
  BackHandler,
  Platform,
  StyleSheet,
  View,
  useWindowDimensions,
  type ViewStyle,
  type ViewProps,
} from "react-native";
import { useIsFocused } from "expo-router";
import Animated, {
  cancelAnimation,
  Easing,
  Extrapolation,
  interpolate,
  measure,
  ReduceMotion,
  runOnUI,
  useAnimatedRef,
  useAnimatedProps,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withTiming,
  type AnimatedRef,
} from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { authService } from "@lumoralingo/api";
import { usePodcastStore } from "@lumoralingo/store";

import type { PlayerBarHandoff } from "../../components/ui/useMiniPlayerMotion";
import { useActiveMobilePersistenceScopeKey } from "../../lib/useActiveMobilePersistenceScopeKey";
import { CurrentPodcastArtworkImage } from "./CurrentPodcastArtwork";
import {
  getPodcastCoverCornerRadius,
  getPodcastPlayerArtworkSize,
} from "./playerLayout";
import { getPodcastPlayerPresentation } from "./podcastPlayerPresentation";

type Bounds = { x: number; y: number; width: number; height: number };
type Pose = Bounds & { radius: number };
type PlayerSize = "mini" | "full";
type CoverTarget = {
  episodeId: number;
  view: AnimatedRef<View>;
  visible: boolean;
  circular: boolean;
  cornerRadiusRatio?: number;
  layoutKey: string;
  ready?: boolean;
};
type KnownTarget = {
  episodeId: number;
  viewportKey: string;
  layoutKey: string;
  pose: Pose;
};
type Flight = {
  id: number;
  episodeId: number;
  destination: PlayerSize;
  motionDone: boolean;
  navigate(): void;
  isCurrent(): boolean;
  startReturnMotion?: (pose: Pose) => void;
};
type CoverTransitionContext = {
  episodeId: number | undefined;
  handoff: PlayerBarHandoff;
  updateSurface(owner: object, children: ReactNode, focused: boolean): void;
  removeSurface(owner: object): void;
  registerTarget(target: CoverTarget): () => void;
  registerFullTarget(target: CoverTarget): () => void;
  refreshMiniTarget(): void;
  returnToMiniPlayer(episodeId: number, navigate: () => void): void;
  openFullPlayer(episodeId: number, navigate: () => void): void;
};

const Context = createContext<CoverTransitionContext | null>(null);
const SurfaceFocusContext = createContext(false);
const SurfaceHostContext = createContext<ReactNode>(null);
export const PodcastPlayerSurfaceHost = () => useContext(SurfaceHostContext);

/** Presentation lives above the native stack, already laid out while preloaded.
 * Route ownership and all playback effects remain in the actual route. */
export function PodcastFullPlayerSurface({
  children,
}: {
  children: ReactNode;
}) {
  const transition = useContext(Context);
  const focused = useIsFocused();
  const owner = useRef({}).current;
  const updateSurface = transition?.updateSurface;
  const removeSurface = transition?.removeSurface;
  useLayoutEffect(() => {
    updateSurface?.(owner, children, focused);
  }, [children, focused, owner, updateSurface]);
  useLayoutEffect(() => () => removeSurface?.(owner), [owner, removeSurface]);
  return transition ? null : children;
}

export const usePodcastFullPlayerFocus = () => useContext(SurfaceFocusContext);
const MOTION = {
  duration: 300,
  easing: Easing.inOut(Easing.cubic),
  reduceMotion: ReduceMotion.System,
};
// Native opacity and the Skia destination can present on adjacent frames.
// Blend only at the landed pose; input still releases immediately on arrival.
const LANDING_BLEND = {
  duration: 90,
  easing: Easing.in(Easing.cubic),
  reduceMotion: ReduceMotion.System,
};
const INITIAL_POSE: Pose = { x: 0, y: 0, width: 40, height: 40, radius: 6 };

function measureView(ref: RefObject<View | null>): Promise<Bounds | null> {
  return new Promise((resolve) => {
    if (!ref.current) return resolve(null);
    const timeout = setTimeout(() => resolve(null), 250);
    ref.current.measureInWindow((x, y, width, height) => {
      clearTimeout(timeout);
      resolve(width > 0 && height > 0 ? { x, y, width, height } : null);
    });
  });
}

/** Keep one admitted, full-resolution image warm; move it without a React mount
 * or a bitmap capture on the interaction path. Geometry is prepared while idle. */
export function PodcastCoverReturnProvider({
  children,
}: {
  children: ReactNode;
}) {
  const root = useAnimatedRef<View>();
  const viewport = useWindowDimensions();
  const viewportKey = `${viewport.width}:${viewport.height}:${viewport.fontScale}`;
  const imageSize = Math.max(1, getPodcastPlayerArtworkSize(viewport));
  const episode = usePodcastStore((state) => state.currentEpisode);
  const scopeKey = useActiveMobilePersistenceScopeKey();
  const imageIdentity = JSON.stringify([
    scopeKey,
    episode?.id,
    episode?.image_url,
  ]);
  const imageReady = useRef<string | null>(null);
  const targets = useRef<Record<PlayerSize, CoverTarget | null>>({
    mini: null,
    full: null,
  });
  const known = useRef<Record<PlayerSize, KnownTarget | null>>({
    mini: null,
    full: null,
  });
  const sequence = useRef(0);
  const flight = useRef<Flight | null>(null);
  const timeout = useRef<ReturnType<typeof setTimeout> | null>(null);
  const active = useSharedValue(false);
  const progress = useSharedValue(1);
  const destination = useSharedValue<PlayerSize>("mini");
  const arrivedFlightId = useSharedValue(0);
  const floatingCoverOpacity = useSharedValue(0);
  const fromPose = useSharedValue<Pose>(INITIAL_POSE);
  const toPose = useSharedValue<Pose>(INITIAL_POSE);
  const reduceMotion = useReducedMotion();
  const surfaceOwner = useRef<object | null>(null);
  const surfaceFocused = useRef(false);
  const [surface, setSurface] = useState<{
    children: ReactNode;
    focused: boolean;
  } | null>(null);
  const surfaceShown = useSharedValue(false);
  const updateSurface = useCallback(
    (owner: object, children: ReactNode, focused: boolean) => {
      // A second stack can preload the same episode. It must not replace the
      // presentation (and native refs) owned by the currently focused route.
      if (surfaceOwner.current !== owner && surfaceFocused.current && !focused)
        return;
      surfaceOwner.current = owner;
      surfaceFocused.current = focused;
      surfaceShown.value = focused;
      setSurface({ children, focused });
    },
    [surfaceShown],
  );
  const removeSurface = useCallback(
    (owner: object) => {
      if (surfaceOwner.current !== owner) return;
      surfaceOwner.current = null;
      surfaceFocused.current = false;
      surfaceShown.value = false;
      // Retain the outgoing presentation until the shrinking cover lands, even
      // if the native route has already unmounted. It is never interactive here.
      if (!flight.current) setSurface(null);
    },
    [surfaceShown],
  );

  const finish = useCallback(
    (id: number, keepLandingCover = false) => {
      if (id !== sequence.current) return;
      sequence.current += 1;
      flight.current = null;
      if (!surfaceOwner.current) setSurface(null);
      if (timeout.current) clearTimeout(timeout.current);
      timeout.current = null;
      runOnUI(() => {
        cancelAnimation(progress);
        active.value = false;
        progress.value = 1;
        if (!keepLandingCover) {
          cancelAnimation(floatingCoverOpacity);
          floatingCoverOpacity.value = 0;
        }
      })();
    },
    [active, floatingCoverOpacity, progress],
  );

  const finishIfReady = useCallback(() => {
    const current = flight.current;
    if (!current?.motionDone) return;
    const target = targets.current[current.destination];
    const isCurrent = current.isCurrent();
    if (
      !isCurrent ||
      (target?.visible &&
        target.episodeId === current.episodeId &&
        target.ready !== false)
    ) {
      // Normal RN cleanup must not cut short the independent landing blend.
      // Withdrawal/cancellation still removes the floating paint immediately.
      finish(
        current.id,
        isCurrent &&
          current.destination === "mini" &&
          arrivedFlightId.value === current.id,
      );
    }
  }, [arrivedFlightId, finish]);

  const motionFinished = useCallback(
    (id: number) => {
      if (flight.current?.id !== id) return;
      flight.current.motionDone = true;
      // Native returns already navigated before motion. Opening the full
      // player still defers its route commit until the cover has arrived.
      flight.current.navigate();
      finishIfReady();
    },
    [finishIfReady],
  );

  const remember = useCallback(
    (size: PlayerSize, target: CoverTarget) => {
      if (target.ready === false) return;
      void measureView(target.view).then((bounds) => {
        if (!bounds || targets.current[size] !== target) return;
        const pose = {
          ...bounds,
          radius: getPodcastCoverCornerRadius(bounds, target, size),
        };
        known.current[size] = {
          episodeId: target.episodeId,
          viewportKey,
          layoutKey: target.layoutKey,
          pose,
        };
        const pendingReturn = flight.current;
        if (
          size === "mini" &&
          target.visible &&
          pendingReturn?.episodeId === target.episodeId &&
          pendingReturn.startReturnMotion
        ) {
          const startMotion = pendingReturn.startReturnMotion;
          pendingReturn.startReturnMotion = undefined;
          startMotion(pose);
        }
        finishIfReady();
      });
    },
    [finishIfReady, viewportKey],
  );

  const register = useCallback(
    (size: PlayerSize, target: CoverTarget) => {
      targets.current[size] = target;
      remember(size, target);
      finishIfReady();
      return () => {
        if (targets.current[size] === target) targets.current[size] = null;
        // Retain only measured geometry for this episode/viewport, not a native
        // screen or bitmap. The full-player route can safely unmount on Back.
      };
    },
    [finishIfReady, remember],
  );

  const registerTarget = useCallback(
    (target: CoverTarget) => register("mini", target),
    [register],
  );
  const registerFullTarget = useCallback(
    (target: CoverTarget) => register("full", target),
    [register],
  );
  const refreshMiniTarget = useCallback(() => {
    const target = targets.current.mini;
    if (target) remember("mini", target);
  }, [remember]);

  const start = useCallback(
    (
      episodeId: number,
      from: PlayerSize,
      source: AnimatedRef<View>,
      navigate: () => void,
    ) => {
      // UI arrival releases input before its RN cleanup is delivered. A first
      // tap in that interval must retire the landed return, not be discarded.
      if (flight.current?.id === arrivedFlightId.value) {
        finish(flight.current.id);
      }
      if (flight.current) {
        if (from === "full" && flight.current.destination === "full") {
          finish(flight.current.id);
          navigate();
        }
        return;
      }
      const to: PlayerSize = from === "mini" ? "full" : "mini";
      const landing = known.current[to];
      if (
        reduceMotion ||
        imageReady.current !== imageIdentity ||
        !landing ||
        landing.episodeId !== episodeId ||
        landing.viewportKey !== viewportKey ||
        landing.layoutKey !== targets.current[to]?.layoutKey ||
        (from === "mini" && !surfaceOwner.current)
      ) {
        // A first/unmeasured destination gets ordinary navigation, never a cover
        // parked on screen while waiting for an arbitrary mount deadline.
        runOnUI(() => {
          cancelAnimation(floatingCoverOpacity);
          floatingCoverOpacity.value = 0;
        })();
        navigate();
        return;
      }
      const id = ++sequence.current;
      const runtimeIsCurrent = authService.captureRuntimeGuard();
      const isCurrent = () =>
        runtimeIsCurrent() &&
        usePodcastStore.getState().currentEpisode?.id === episodeId;
      let navigated = false;
      const navigateOnce = () => {
        if (navigated || !isCurrent()) return;
        navigated = true;
        navigate();
      };
      const fallback = () => {
        if (flight.current?.id !== id) return;
        finish(id);
        navigateOnce();
      };
      const navigateOnStart =
        from === "full" &&
        getPodcastPlayerPresentation(Platform.OS).navigateOnReturnStart;
      const startReturnMotion = (end: Pose) => {
        if (flight.current?.id !== id || !isCurrent()) {
          finish(id);
          return;
        }
        runOnUI(() => {
          if (!active.value) return;
          const host = root() == null ? null : measure(root);
          if (!host) {
            scheduleOnRN(fallback);
            return;
          }
          toPose.value = {
            ...end,
            x: end.x - host.pageX,
            y: end.y - host.pageY,
          };
          progress.value = withTiming(1, MOTION, (completed) => {
            if (!completed) return;
            // Unlock immediately, revealing the destination renderer. Retain
            // the identical landed image over it briefly: a native hard cut
            // can beat Skia's next picture and expose one blank frame.
            arrivedFlightId.value = id;
            active.value = false;
            floatingCoverOpacity.value = withTiming(0, LANDING_BLEND);
            scheduleOnRN(motionFinished, id);
          });
        })();
      };
      flight.current = {
        id,
        episodeId,
        destination: to,
        motionDone: false,
        navigate: navigateOnce,
        isCurrent,
        startReturnMotion: navigateOnStart ? startReturnMotion : undefined,
      };
      timeout.current = setTimeout(() => {
        if (flight.current?.id !== id) return;
        navigateOnce();
        finish(id);
      }, 2500);
      const end = landing.pose;
      // A mini source may be inset or docked, not the old 40pt/6pt tile.
      // Capture only its shape, not the registration's native ref, on the UI thread.
      const sourceShape = {
        circular: targets.current[from]?.circular ?? false,
        cornerRadiusRatio: targets.current[from]?.cornerRadiusRatio,
      };
      // Prepare geometry and hide the original cover in one UI-thread turn.
      // A native return holds this opaque pose while its route is removed.
      runOnUI(() => {
        // Fabric's measure binding throws for a detached null shadow-node ref,
        // rather than returning null. A route can retire before this UI turn.
        if (source() == null || root() == null) {
          scheduleOnRN(fallback);
          return;
        }
        const origin = measure(source);
        const host = measure(root);
        if (!origin || !host) {
          scheduleOnRN(fallback);
          return;
        }
        fromPose.value = {
          x: origin.pageX - host.pageX,
          y: origin.pageY - host.pageY,
          width: origin.width,
          height: origin.height,
          radius: getPodcastCoverCornerRadius(origin, sourceShape, from),
        };
        toPose.value = { ...end, x: end.x - host.pageX, y: end.y - host.pageY };
        destination.value = to;
        progress.value = 0;
        cancelAnimation(floatingCoverOpacity);
        floatingCoverOpacity.value = 1;
        active.value = true;
        if (navigateOnStart) {
          // The measured, newly visible mini target starts motion after the
          // navigation commit, rather than competing with its native updates.
          scheduleOnRN(navigateOnce);
        } else {
          progress.value = withTiming(1, MOTION, (completed) => {
            if (completed) scheduleOnRN(motionFinished, id);
          });
        }
      })();
    },
    [
      active,
      arrivedFlightId,
      destination,
      finish,
      floatingCoverOpacity,
      fromPose,
      imageIdentity,
      motionFinished,
      progress,
      reduceMotion,
      root,
      toPose,
      viewportKey,
    ],
  );

  const returnToMiniPlayer = useCallback(
    (episodeId: number, navigate: () => void) => {
      const full = targets.current.full;
      if (!full || full.episodeId !== episodeId || !full.visible) {
        navigate();
        return;
      }
      start(episodeId, "full", full.view, navigate);
    },
    [start],
  );
  const openFullPlayer = useCallback(
    (episodeId: number, navigate: () => void) => {
      const mini = targets.current.mini;
      if (!mini || mini.episodeId !== episodeId || !mini.visible) {
        navigate();
        return;
      }
      start(episodeId, "mini", mini.view, navigate);
    },
    [start],
  );

  useEffect(
    () => () => {
      finish(sequence.current);
      known.current = { mini: null, full: null };
    },
    [episode?.id, finish, scopeKey, viewportKey],
  );

  useEffect(() => {
    const subscription = BackHandler.addEventListener("hardwareBackPress", () =>
      Boolean(flight.current),
    );
    return () => subscription.remove();
  }, []);

  const handoff = useMemo(
    () => ({ active, destination, progress }),
    [active, destination, progress],
  );
  const value = useMemo(
    () => ({
      episodeId: episode?.id,
      handoff,
      updateSurface,
      removeSurface,
      registerTarget,
      registerFullTarget,
      refreshMiniTarget,
      returnToMiniPlayer,
      openFullPlayer,
    }),
    [
      episode?.id,
      handoff,
      updateSurface,
      removeSurface,
      registerTarget,
      registerFullTarget,
      refreshMiniTarget,
      returnToMiniPlayer,
      openFullPlayer,
    ],
  );

  const surfaceStyle = useAnimatedStyle(() => ({
    opacity: active.value
      ? interpolate(
          progress.value,
          destination.value === "full" ? [0, 0.8] : [0, 0.35],
          destination.value === "full" ? [0, 1] : [1, 0],
          Extrapolation.CLAMP,
        )
      : surfaceShown.value
        ? 1
        : 0,
  }));
  const surfaceProps = useAnimatedProps<ViewProps>(() => ({
    pointerEvents: !active.value && surfaceShown.value ? "auto" : "none",
    accessibilityElementsHidden: active.value || !surfaceShown.value,
    importantForAccessibility:
      !active.value && surfaceShown.value ? "auto" : "no-hide-descendants",
  }));

  const coverStyle = useAnimatedStyle((): ViewStyle => {
    const p = progress.value;
    const a = fromPose.value;
    const b = toPose.value;
    const width = a.width + (b.width - a.width) * p;
    const height = a.height + (b.height - a.height) * p;
    const scaleX = width / imageSize;
    const scaleY = height / imageSize;
    return {
      opacity: floatingCoverOpacity.value,
      borderRadius:
        (a.radius + (b.radius - a.radius) * p) / Math.min(scaleX, scaleY),
      transform: [
        { translateX: a.x + (b.x - a.x) * p },
        { translateY: a.y + (b.y - a.y) * p },
        { scaleX },
        { scaleY },
      ],
    };
  });

  const surfaceElement = surface ? (
    <Animated.View
      style={[StyleSheet.absoluteFill, { zIndex: 60 }, surfaceStyle]}
      animatedProps={surfaceProps}
    >
      <SurfaceFocusContext.Provider value={surface.focused}>
        {surface.children}
      </SurfaceFocusContext.Provider>
    </Animated.View>
  ) : null;

  return (
    <Context.Provider value={value}>
      <SurfaceHostContext.Provider value={surfaceElement}>
        <Animated.View ref={root} collapsable={false} style={styles.root}>
          {children}
          {episode ? (
            <Animated.View
              testID="podcast-cover-flight"
              pointerEvents="none"
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
              style={[
                styles.cover,
                { width: imageSize, height: imageSize },
                coverStyle,
              ]}
            >
              <CurrentPodcastArtworkImage
                episode={episode}
                style={StyleSheet.absoluteFill}
                onDisplay={() => {
                  imageReady.current = imageIdentity;
                }}
              />
            </Animated.View>
          ) : null}
        </Animated.View>
      </SurfaceHostContext.Provider>
    </Context.Provider>
  );
}

export const usePodcastCoverReturn = () => useContext(Context);

const styles = StyleSheet.create({
  root: { flex: 1 },
  cover: {
    position: "absolute",
    left: 0,
    top: 0,
    overflow: "hidden",
    transformOrigin: "top left",
    zIndex: 100,
    elevation: 24,
    shadowColor: "transparent",
  },
});
