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
import { getPodcastPlayerArtworkSize } from "./playerLayout";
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
    (id: number) => {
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
      })();
    },
    [active, progress],
  );

  const finishIfReady = useCallback(() => {
    const current = flight.current;
    if (!current?.motionDone) return;
    const target = targets.current[current.destination];
    if (
      !current.isCurrent() ||
      (target?.visible &&
        target.episodeId === current.episodeId &&
        target.ready !== false)
    ) {
      finish(current.id);
    }
  }, [finish]);

  const motionFinished = useCallback(
    (id: number) => {
      if (flight.current?.id !== id) return;
      flight.current.motionDone = true;
      // Commit deferred navigation after motion; an iOS card return has already
      // navigated to reveal Home, so its navigateOnce callback is now a no-op.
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
          radius:
            target.cornerRadiusRatio !== undefined
              ? Math.min(bounds.width, bounds.height) * target.cornerRadiusRatio
              : target.circular
                ? Math.min(bounds.width, bounds.height) / 2
                : size === "full"
                  ? 16
                  : 6,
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
            if (completed) scheduleOnRN(motionFinished, id);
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
      const sourceRadius = from === "full" ? 16 : 6;
      // Prepare geometry and hide the original cover in one UI-thread turn.
      // An iOS return holds this opaque pose while its card is removed.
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
          radius: sourceRadius,
        };
        toPose.value = { ...end, x: end.x - host.pageX, y: end.y - host.pageY };
        destination.value = to;
        progress.value = 0;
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
      destination,
      finish,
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
      opacity: active.value ? 1 : 0,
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
