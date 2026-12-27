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
  I18nManager,
  Platform,
  StyleSheet,
  View,
  useWindowDimensions,
  type ViewStyle,
  type ViewProps,
  type LayoutChangeEvent,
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
  useAnimatedReaction,
  useAnimatedProps,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withTiming,
  type AnimatedRef,
  type SharedValue,
} from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { authService } from "@noquitlingo/api";
import { usePodcastStore } from "@noquitlingo/store";

import type { PlayerBarHandoff } from "../../components/ui/useMiniPlayerMotion";
import { useActiveMobilePersistenceScopeKey } from "../../lib/useActiveMobilePersistenceScopeKey";
import {
  isBoundedViewport,
  useMobileWindowFrame,
} from "../../lib/mobileWindowInsets";
import { CachedCoverImage } from "../../components/CachedCoverImage";
import { useAudiobookPlaybackValue } from "../audiobook/useAudiobookPlayback";
import { audiobookPlaybackService } from "../../services/AudiobookPlaybackService";
import { mobileAudioOwnership } from "../../services/MobileAudioOwnership";
import { CurrentPodcastArtworkImage } from "../podcast/CurrentPodcastArtwork";
import {
  getPodcastCoverCornerRadius,
  getPodcastPlayerArtworkSize,
  PODCAST_FULL_COVER_RADIUS,
} from "../podcast/playerLayout";
import { getNormalPlayerPresentation } from "./normalPlayerPresentation";
import {
  audiobookPlayerKey,
  getNormalPlaybackKind,
  podcastPlayerKey,
  useNormalPlaybackKind,
} from "./normalPlayback";

type Bounds = { x: number; y: number; width: number; height: number };
type Pose = Bounds & { radius: number };
type PlayerSize = "mini" | "full";
type CoverTarget = {
  mediaKey: string;
  view: AnimatedRef<View>;
  visible: boolean;
  circular: boolean;
  cornerRadiusRatio?: number;
  cornerRadius?: number;
  layoutKey: string;
  ready?: boolean;
};
type KnownTarget = {
  mediaKey: string;
  viewportKey: string;
  layoutKey: string;
  pose: Pose;
};
type Flight = {
  id: number;
  mediaKey: string;
  destination: PlayerSize;
  motionDone: boolean;
  navigate(): void;
  isCurrent(): boolean;
  startMeasuredMotion?: (pose: Pose) => void;
};
type CoverTransitionContext = {
  mediaKey: string | null;
  scopeKey: string | null;
  handoff: PlayerBarHandoff;
  surfaceShown?: SharedValue<boolean>;
  openingAudiobook?: string | null;
  setOpeningAudiobook?: (id: string | null) => void;
  // A transition can expose only the mini-player controls; the full
  // surface additionally tracks its native destination while opening.
  fullLanding?: { root: AnimatedRef<View>; pose: SharedValue<Pose> };
  updateSurface(owner: object, children: ReactNode, focused: boolean): void;
  removeSurface(owner: object): void;
  registerTarget(target: CoverTarget): () => void;
  registerFullTarget(target: CoverTarget): () => void;
  refreshMiniTarget(): void;
  returnToMiniPlayer(mediaKey: string, navigate: () => void): void;
  openFullPlayer(mediaKey: string, navigate: () => void): void;
};

const Context = createContext<CoverTransitionContext | null>(null);
const SurfaceFocusContext = createContext(false);
const SurfaceHostContext = createContext<ReactNode>(null);
export const PlayerSurfaceHost = () => useContext(SurfaceHostContext);

/** Presentation lives above the native stack, already laid out while preloaded.
 * Route ownership and all playback effects remain in the actual route. */
export function FullPlayerSurface({ children }: { children: ReactNode }) {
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

export const usePlayerCoverTransition = () => useContext(Context);

// The root navigator may have already changed routes while the outgoing
// player is still painted. Retain the feedback measurement, but don't move
// an interactive card across either transport during the cover handoff.
export function PlayerFeedbackFrame({
  overPlayer,
  children,
}: {
  overPlayer: boolean;
  children: ReactNode;
}) {
  const transition = usePlayerCoverTransition();
  const active = transition?.handoff.active;
  const shown = transition?.surfaceShown;
  const { width, height } = useMobileWindowFrame();
  const hidden = () => {
    "worklet";
    return Boolean(active?.value || (shown && shown.value !== overPlayer));
  };
  const style = useAnimatedStyle(() => ({ opacity: hidden() ? 0 : 1 }));
  const props = useAnimatedProps<ViewProps>(() => ({
    pointerEvents: hidden() ? "none" : "box-none",
    accessibilityElementsHidden: hidden(),
  }));
  return (
    <Animated.View
      pointerEvents="box-none"
      animatedProps={props}
      style={[
        { position: "absolute", top: 0, start: 0, width, height, zIndex: 900 },
        style,
      ]}
    >
      {children}
    </Animated.View>
  );
}

export function useFullPlayerCover(
  mediaKey: string | null,
  artworkUrl?: string | null,
) {
  const transition = usePlayerCoverTransition();
  const focused = useContext(SurfaceFocusContext);
  const artworkRef = useAnimatedRef<View>();
  const [layoutKey, setLayoutKey] = useState("");
  const [displayedIdentity, setDisplayedIdentity] = useState<string | null>(
    null,
  );
  const activeCover = transition?.mediaKey === mediaKey ? transition : null;
  const handoff = activeCover?.handoff;
  const root = activeCover?.fullLanding?.root;
  const landing = activeCover?.fullLanding?.pose;
  // The first layout can precede attachment of the native safe-area
  // provider. Ancestor padding then moves the face without another local
  // onLayout. During opening, land on the face actually on screen.
  useAnimatedReaction(
    () =>
      landing &&
      handoff?.active.value &&
      handoff.destination.value === "full" &&
      !handoff.preparing?.value
        ? handoff.progress.value
        : null,
    (progress) => {
      if (
        progress === null ||
        !landing ||
        !root ||
        root() == null ||
        artworkRef() == null
      )
        return;
      const face = measure(artworkRef);
      const origin = measure(root);
      if (!face || !origin || face.width <= 0 || face.height <= 0) return;
      const x = face.pageX - origin.pageX;
      const y = face.pageY - origin.pageY;
      const pose = landing.value;
      if (
        pose.x !== x ||
        pose.y !== y ||
        pose.width !== face.width ||
        pose.height !== face.height
      ) {
        landing.value = {
          x,
          y,
          width: face.width,
          height: face.height,
          radius: pose.radius,
        };
      }
    },
  );
  const artworkVisibilityStyle = useAnimatedStyle(() => ({
    opacity: handoff?.active.value && !handoff.preparing?.value ? 0 : 1,
  }));
  const register = activeCover?.registerFullTarget;
  const displayIdentity = JSON.stringify([
    transition?.scopeKey,
    mediaKey,
    artworkUrl,
  ]);
  const onArtworkLayout = useCallback(({ nativeEvent }: LayoutChangeEvent) => {
    const { x, y, width, height } = nativeEvent.layout;
    setLayoutKey(JSON.stringify([x, y, width, height]));
  }, []);
  const onArtworkDisplay = useCallback(() => {
    setDisplayedIdentity(displayIdentity);
  }, [displayIdentity]);
  const ready = displayedIdentity === displayIdentity;
  useEffect(() => {
    if (!register || !layoutKey || !mediaKey) return;
    return register({
      mediaKey,
      view: artworkRef,
      visible: focused,
      circular: false,
      cornerRadius: PODCAST_FULL_COVER_RADIUS,
      layoutKey,
      ready,
    });
  }, [artworkRef, focused, layoutKey, mediaKey, ready, register]);

  return {
    artworkRef,
    artworkVisibilityStyle,
    onArtworkLayout,
    onArtworkDisplay,
  };
}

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
export function PlayerCoverTransitionProvider({
  children,
}: {
  children: ReactNode;
}) {
  const root = useAnimatedRef<View>();
  const viewport = useWindowDimensions();
  const bounded = isBoundedViewport(viewport);
  const viewportKey = `${viewport.width}:${viewport.height}:${viewport.fontScale}`;
  const kind = useNormalPlaybackKind();
  const imageSize = Math.max(1, getPodcastPlayerArtworkSize(viewport, true));
  const episode = usePodcastStore((state) =>
    kind === "podcast" ? state.currentEpisode : null,
  );
  const audiobookId = useAudiobookPlaybackValue((state) =>
    kind === "audiobook" && state.currentTrackId ? state.activeBookId : null,
  );
  const audiobookArtwork = useAudiobookPlaybackValue((state) =>
    audiobookId ? state.artworkUrl : null,
  );
  const mediaKey = audiobookId
    ? audiobookPlayerKey(audiobookId)
    : episode
      ? podcastPlayerKey(episode.id)
      : null;
  const scopeKey = useActiveMobilePersistenceScopeKey();
  const imageIdentity = JSON.stringify([
    scopeKey,
    mediaKey,
    audiobookArtwork ?? episode?.image_url,
  ]);
  const artworkDisplayed = useCallback(() => {
    imageReady.current = imageIdentity;
  }, [imageIdentity]);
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
  const preparing = useSharedValue(false);
  const progress = useSharedValue(1);
  const destination = useSharedValue<PlayerSize>("mini");
  const arrivedFlightId = useSharedValue(0);
  const floatingCoverOpacity = useSharedValue(0);
  const fromPose = useSharedValue<Pose>(INITIAL_POSE);
  const toPose = useSharedValue<Pose>(INITIAL_POSE);
  const reduceMotion = useReducedMotion();
  const surfaceOwner = useRef<object | null>(null);
  const surfaceFocused = useRef(false);
  // Home resolves the chapter and starts playback before pushing the
  // route. Don't expose the new mini-player in that intermediate commit.
  const [openingAudiobook, setOpeningAudiobook] = useState<string | null>(null);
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
        preparing.value = false;
        progress.value = 1;
        if (!keepLandingCover) {
          cancelAnimation(floatingCoverOpacity);
          floatingCoverOpacity.value = 0;
        }
      })();
    },
    [active, floatingCoverOpacity, preparing, progress],
  );

  const finishIfReady = useCallback(() => {
    const current = flight.current;
    if (!current?.motionDone) return;
    const target = targets.current[current.destination];
    const isCurrent = current.isCurrent();
    if (
      !isCurrent ||
      (target?.visible &&
        target.mediaKey === current.mediaKey &&
        target.ready !== false)
    ) {
      // Opening also needs a paint handoff: the newly mounted native image can
      // present after its onDisplay callback. Keep the landed copy briefly over
      // it, just as on return to the Skia mini player.
      if (isCurrent && arrivedFlightId.value !== current.id) {
        const id = current.id;
        runOnUI(() => {
          arrivedFlightId.value = id;
          active.value = false;
          floatingCoverOpacity.value = withTiming(0, LANDING_BLEND);
        })();
      }
      // Normal RN cleanup must not cut short the independent landing blend.
      // Withdrawal/cancellation still removes the floating paint immediately.
      finish(current.id, isCurrent);
    }
  }, [active, arrivedFlightId, finish, floatingCoverOpacity]);

  const motionFinished = useCallback(
    (id: number) => {
      if (flight.current?.id !== id) return;
      flight.current.motionDone = true;
      // Cold opens and native returns already navigated before motion. A warm
      // opening commits its preloaded route only once the cover has arrived.
      flight.current.navigate();
      finishIfReady();
    },
    [finishIfReady],
  );

  const remember = useCallback(
    (size: PlayerSize, target: CoverTarget) => {
      // Layout readiness starts the flight; image readiness owns only its final
      // paint handoff. The retained source already supplies the moving pixels.
      void measureView(target.view).then((bounds) => {
        if (!bounds || targets.current[size] !== target) return;
        const pose = {
          ...bounds,
          radius: getPodcastCoverCornerRadius(bounds, target, size),
        };
        known.current[size] = {
          mediaKey: target.mediaKey,
          viewportKey,
          layoutKey: target.layoutKey,
          pose,
        };
        const pending = flight.current;
        if (
          size === pending?.destination &&
          target.visible &&
          pending.mediaKey === target.mediaKey &&
          pending.startMeasuredMotion
        ) {
          const startMotion = pending.startMeasuredMotion;
          pending.startMeasuredMotion = undefined;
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
      requestedMediaKey: string,
      from: PlayerSize,
      source: AnimatedRef<View>,
      navigate: () => void,
    ) => {
      if (requestedMediaKey !== mediaKey) {
        navigate();
        return;
      }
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
      const hasLanding = Boolean(
        landing &&
        landing.mediaKey === requestedMediaKey &&
        landing.viewportKey === viewportKey &&
        landing.layoutKey === targets.current[to]?.layoutKey,
      );
      const canFly =
        imageReady.current === imageIdentity && (from === "mini" || hasLanding);
      const surfaceOnly = bounded && from === "full" && !canFly;
      if (!surfaceOnly && (reduceMotion || !canFly)) {
        // Without admitted artwork (or a return target), ordinary navigation
        // remains available. A full page need not be preloaded to animate open.
        runOnUI(() => {
          cancelAnimation(floatingCoverOpacity);
          floatingCoverOpacity.value = 0;
        })();
        navigate();
        return;
      }
      const id = ++sequence.current;
      const runtimeIsCurrent = authService.captureRuntimeGuard();
      const generation = mobileAudioOwnership.getSnapshot()?.generation;
      const isCurrent = () => {
        if (
          !runtimeIsCurrent() ||
          kind !== getNormalPlaybackKind() ||
          generation !== mobileAudioOwnership.getSnapshot()?.generation
        )
          return false;
        if (kind === "audiobook") {
          const playback = audiobookPlaybackService.getSnapshot();
          return (
            playback.activeBookId === audiobookId &&
            playback.artworkUrl === audiobookArtwork
          );
        }
        const current = usePodcastStore.getState().currentEpisode;
        return (
          current?.id === episode?.id &&
          current?.image_url === episode?.image_url
        );
      };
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
        from === "mini"
          ? !hasLanding || !surfaceOwner.current
          : getNormalPlayerPresentation(Platform.OS).navigateOnReturnStart;
      // A generated cover has no floating bitmap. Keep both real covers
      // painted and the outgoing surface opaque until the underlying route
      // actually registers a visible mini player, not just a cached pose.
      if (surfaceOnly) {
        flight.current = {
          id,
          mediaKey: requestedMediaKey,
          destination: "mini",
          motionDone: false,
          navigate: navigateOnce,
          isCurrent,
          startMeasuredMotion: () => {
            if (!isCurrent()) return finish(id);
            runOnUI(() => {
              if (!active.value) return;
              progress.value = withTiming(
                1,
                { duration: reduceMotion ? 0 : 220 },
                (done) => {
                  if (done) scheduleOnRN(finish, id);
                },
              );
            })();
          },
        };
        timeout.current = setTimeout(fallback, 750);
        runOnUI(() => {
          cancelAnimation(floatingCoverOpacity);
          floatingCoverOpacity.value = 0;
          destination.value = "mini";
          progress.value = 0;
          preparing.value = true;
          active.value = true;
          scheduleOnRN(navigateOnce);
        })();
        return;
      }
      const startMeasuredMotion = (end: Pose) => {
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
          preparing.value = false;
          floatingCoverOpacity.value = 1;
          progress.value = withTiming(1, MOTION, (completed) => {
            if (!completed) return;
            if (to === "mini") {
              // The mounted mini is ready on arrival. A newly mounted full
              // image may still be decoding; finishIfReady owns that handoff.
              arrivedFlightId.value = id;
              active.value = false;
              floatingCoverOpacity.value = withTiming(0, LANDING_BLEND);
            }
            scheduleOnRN(motionFinished, id);
          });
        })();
      };
      flight.current = {
        id,
        mediaKey: requestedMediaKey,
        destination: to,
        motionDone: false,
        navigate: navigateOnce,
        isCurrent,
        startMeasuredMotion: navigateOnStart ? startMeasuredMotion : undefined,
      };
      timeout.current = setTimeout(() => {
        if (flight.current?.id !== id) return;
        navigateOnce();
        finish(id);
      }, 2500);
      const end = hasLanding ? landing!.pose : null;
      // A mini source may be expanded or docked, not the old 40pt/6pt tile.
      // Capture only its shape, not the registration's native ref, on the UI thread.
      const sourceShape = {
        circular: targets.current[from]?.circular ?? false,
        cornerRadiusRatio: targets.current[from]?.cornerRadiusRatio,
        cornerRadius: targets.current[from]?.cornerRadius,
      };
      // Capture the source before navigation. Cold opens keep the complete mini
      // painted until destination layout starts motion; returns retain the cover.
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
        toPose.value = end
          ? { ...end, x: end.x - host.pageX, y: end.y - host.pageY }
          : fromPose.value;
        destination.value = to;
        progress.value = 0;
        cancelAnimation(floatingCoverOpacity);
        preparing.value = from === "mini" && navigateOnStart;
        floatingCoverOpacity.value = preparing.value ? 0 : 1;
        active.value = true;
        if (navigateOnStart) {
          // Mount/pop the destination while retaining the source presentation.
          // Start at its first valid layout, without waiting for another decode.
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
      bounded,
      destination,
      finish,
      floatingCoverOpacity,
      fromPose,
      imageIdentity,
      mediaKey,
      kind,
      audiobookId,
      audiobookArtwork,
      episode?.id,
      episode?.image_url,
      motionFinished,
      preparing,
      progress,
      reduceMotion,
      root,
      toPose,
      viewportKey,
    ],
  );

  const returnToMiniPlayer = useCallback(
    (mediaKey: string, navigate: () => void) => {
      const full = targets.current.full;
      if (!full || full.mediaKey !== mediaKey || !full.visible) {
        navigate();
        return;
      }
      start(mediaKey, "full", full.view, navigate);
    },
    [start],
  );
  const openFullPlayer = useCallback(
    (mediaKey: string, navigate: () => void) => {
      const mini = targets.current.mini;
      if (!mini || mini.mediaKey !== mediaKey || !mini.visible) {
        navigate();
        return;
      }
      start(mediaKey, "mini", mini.view, navigate);
    },
    [start],
  );

  useEffect(
    () => () => {
      finish(sequence.current);
      known.current = { mini: null, full: null };
    },
    [finish, imageIdentity, viewportKey],
  );

  useEffect(() => {
    const subscription = BackHandler.addEventListener("hardwareBackPress", () =>
      Boolean(flight.current),
    );
    return () => subscription.remove();
  }, []);

  const handoff = useMemo(
    () => ({ active, preparing, destination, progress }),
    [active, preparing, destination, progress],
  );
  const value = useMemo(
    () => ({
      mediaKey,
      scopeKey,
      handoff,
      surfaceShown,
      openingAudiobook,
      setOpeningAudiobook,
      fullLanding: bounded ? { root, pose: toPose } : undefined,
      updateSurface,
      removeSurface,
      registerTarget,
      registerFullTarget,
      refreshMiniTarget,
      returnToMiniPlayer,
      openFullPlayer,
    }),
    [
      mediaKey,
      scopeKey,
      handoff,
      surfaceShown,
      openingAudiobook,
      bounded,
      root,
      toPose,
      updateSurface,
      removeSurface,
      registerTarget,
      registerFullTarget,
      refreshMiniTarget,
      returnToMiniPlayer,
      openFullPlayer,
    ],
  );

  // Keep Android's full-screen fade ordered with React's native mounts, just
  // like mini-player chrome. A synchronous opacity update can otherwise be
  // overwritten for one frame by an older mount while the cover keeps moving.
  // This default-valued prop must share the opacity update to bypass that path.
  const orderedSurfaceFade = Platform.OS === "android";
  const surfaceStyle = useAnimatedStyle<ViewStyle>(() => {
    const opening = destination.value === "full";
    // Let the native card finish revealing the return screen behind an
    // opaque player. Only the artwork should move over that screen, never
    // a second set of controls. Generated covers keep their surface fade.
    const flying = bounded && !preparing.value;
    const fade = opening
      ? // Don't expose an almost-empty page while the cover is tiny.
        // The mini leaves first; reveal the page as the artwork grows.
        flying
        ? [0.04, 0.42]
        : [0, 0.8]
      : flying
        ? [0.48, 0.6]
        : [0, bounded && preparing.value ? 1 : 0.35];
    return {
      opacity: active.value
        ? interpolate(
            progress.value,
            fade,
            opening ? [0, 1] : [1, 0],
            Extrapolation.CLAMP,
          )
        : surfaceShown.value
          ? 1
          : 0,
      ...(orderedSurfaceFade ? { backfaceVisibility: "visible" as const } : {}),
    };
  });
  const surfaceProps = useAnimatedProps<ViewProps>(() => ({
    pointerEvents: !active.value && surfaceShown.value ? "auto" : "none",
    accessibilityElementsHidden: active.value || !surfaceShown.value,
    importantForAccessibility:
      !active.value && surfaceShown.value ? "auto" : "no-hide-descendants",
  }));

  const surfaceElement = surface ? (
    <Animated.View
      testID="normal-player-surface"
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
          {episode || audiobookArtwork ? (
            <FlyingCover
              key={imageIdentity}
              crop={Boolean(audiobookId)}
              imageSize={imageSize}
              progress={progress}
              fromPose={fromPose}
              toPose={toPose}
              floatingCoverOpacity={floatingCoverOpacity}
            >
              {episode ? (
                <CurrentPodcastArtworkImage
                  episode={episode}
                  style={StyleSheet.absoluteFill}
                  onDisplay={artworkDisplayed}
                />
              ) : audiobookArtwork ? (
                <CachedCoverImage
                  source={{ uri: audiobookArtwork }}
                  contentFit="cover"
                  style={StyleSheet.absoluteFill}
                  transition={0}
                  onDisplay={artworkDisplayed}
                />
              ) : null}
            </FlyingCover>
          ) : null}
        </Animated.View>
      </SurfaceHostContext.Provider>
    </Context.Provider>
  );
}

// Keep the animated style and native clip under the same artwork key.
// An audiobook writes real clip bounds; a podcast uses transform-only
// motion. Reusing the updater can leave the previous clip's 40pt bounds
// on a full-resolution image even after React replaces the native view.
function FlyingCover({
  children,
  crop,
  imageSize,
  progress,
  fromPose,
  toPose,
  floatingCoverOpacity,
}: {
  children: ReactNode;
  crop: boolean;
  imageSize: number;
  progress: SharedValue<number>;
  fromPose: SharedValue<Pose>;
  toPose: SharedValue<Pose>;
  floatingCoverOpacity: SharedValue<number>;
}) {
  const coverStyle = useAnimatedStyle((): ViewStyle => {
    const p = progress.value;
    const a = fromPose.value;
    const b = toPose.value;
    const width = a.width + (b.width - a.width) * p;
    const height = a.height + (b.height - a.height) * p;
    const x = a.x + (b.x - a.x) * p;
    const y = a.y + (b.y - a.y) * p;
    const radius = a.radius + (b.radius - a.radius) * p;
    if (crop) {
      // Resize the isolated clip so a portrait cover is cropped throughout
      // the flight and keeps its aspect ratio at the square mini landing.
      return {
        opacity: floatingCoverOpacity.value,
        width,
        height,
        borderRadius: radius,
        transform: [{ translateX: x }, { translateY: y }],
      };
    }
    const scaleX = width / imageSize;
    const scaleY = height / imageSize;
    return {
      opacity: floatingCoverOpacity.value,
      borderRadius: radius / Math.min(scaleX, scaleY),
      transform: [{ translateX: x }, { translateY: y }, { scaleX }, { scaleY }],
    };
  });

  return (
    <Animated.View
      testID="normal-player-cover-flight"
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[
        styles.cover,
        { width: imageSize, height: imageSize },
        coverStyle,
      ]}
    >
      {children}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  cover: {
    position: "absolute",
    // The cover flight interpolates physical window coordinates.
    ...(I18nManager.isRTL ? { end: 0 } : { start: 0 }),
    top: 0,
    overflow: "hidden",
    transformOrigin: "top left",
    zIndex: 100,
    elevation: 24,
    shadowColor: "transparent",
  },
});
