import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  AccessibilityInfo,
  ActivityIndicator,
  AppState,
  Modal,
  Platform,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
  type ViewStyle,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import Svg, {
  Defs,
  Ellipse,
  Path,
  RadialGradient,
  Stop,
} from "react-native-svg";
import { LegendList, type LegendListRef } from "@legendapp/list/react-native";
import Animated, {
  cancelAnimation,
  Easing,
  ReduceMotion,
  runOnJS,
  useAnimatedProps,
  useAnimatedReaction,
  useAnimatedStyle,
  useDerivedValue,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withTiming,
} from "react-native-reanimated";
import {
  BookOpen,
  Headphones,
  Images,
  MoreHorizontal,
  Target,
  Trash2,
  X,
} from "lucide-react-native";
import type { SourceShelfItem, SourceType } from "@lumoralingo/api";
import type { MessageDescriptor } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import type { useLibraryEntryRemoval } from "@lumoralingo/shared";
import { LibraryEntryRemovalContent } from "../../../components/library/LibraryEntryRemovalSheet";
import { StyledPressable as Pressable } from "../../../components/ui/StyledPressable";
import { radiusTokens, rgbaToken, spacingTokens } from "../../../styles/tokens";
import { createThemedStyles } from "../../../theme/mobileTheme";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../../theme/mobileThemeContext";
import {
  formatModeDescription,
  formatModeLabel,
  getCapabilityRank,
  getShelfIndexPresentation,
  isReadingModeBlockedByIndex,
} from "../screens/SourcesScreen.helpers";
import { AnimatedBook } from "./AnimatedBook";
import {
  BOOK_MODE_FRAME_SPIKE,
  BOOK_MODE_FRAME_SCRIM_OPACITY,
} from "./BookModeFrame.spike";
import {
  coverInModal,
  getBookCoverIdentity,
  getBookModeLayout,
  type BookCoverAnchor,
  type CoverArtwork,
  type CoverRect,
} from "./bookModeLayout";
import { focusBookControl, measureCoverView } from "./bookCoverAnchor";

export type BookModeOverlayProps = {
  item: SourceShelfItem;
  items: SourceShelfItem[];
  activeSourceType?: SourceType;
  imageAuthToken: string | null;
  origin?: BookCoverAnchor;
  closing: "return" | "fade" | null;
  pendingMode: string | null;
  error: MessageDescriptor | null;
  removal: ReturnType<typeof useLibraryEntryRemoval>;
  loadingMore: boolean;
  pageError: boolean;
  onLoadMore: () => void;
  onRetryPage: () => void;
  onSelect: (item: SourceShelfItem) => void;
  onOpen: (item: SourceShelfItem, mode: string) => void;
  onRemove: (item: SourceShelfItem) => void;
  onRequestClose: () => void;
  onHidden: () => void;
  onBackground: () => void;
  onHideCover: (identity: string | null) => void;
  measureCover: (
    itemId: number,
    identity: string,
  ) => Promise<BookCoverAnchor | null>;
};

function useOverlayAccessibility() {
  // Reanimated supplies the initial native snapshot; the scoped listener below
  // also handles preference changes while this chooser remains mounted.
  const initialReducedMotion = useReducedMotion();
  const [reducedMotion, setReducedMotion] = useState(initialReducedMotion);
  const [reducedTransparency, setReducedTransparency] = useState(false);
  useEffect(() => {
    let active = true;
    let motionEvent = false;
    let transparencyEvent = false;
    const motion = AccessibilityInfo.addEventListener(
      "reduceMotionChanged",
      (value) => {
        motionEvent = true;
        if (active) setReducedMotion(value);
      },
    );
    const transparency = AccessibilityInfo.addEventListener(
      "reduceTransparencyChanged",
      (value) => {
        transparencyEvent = true;
        if (active) setReducedTransparency(value);
      },
    );
    void AccessibilityInfo.isReduceMotionEnabled().then((value) => {
      if (active && !motionEvent) setReducedMotion(value);
    });
    void AccessibilityInfo.isReduceTransparencyEnabled().then((value) => {
      if (active && !transparencyEvent) setReducedTransparency(value);
    });
    return () => {
      active = false;
      motion.remove();
      transparency.remove();
    };
  }, []);
  return { reducedMotion, reducedTransparency };
}

const timing = {
  duration: 350,
  easing: Easing.out(Easing.cubic),
  reduceMotion: ReduceMotion.System,
};

const panelExitTiming = {
  duration: 320,
  easing: Easing.inOut(Easing.cubic),
  reduceMotion: ReduceMotion.System,
};

const AnimatedPath = Animated.createAnimatedComponent(Path);

/** Exactly one native host; the shelf and all domain owners remain in the screen. */
export function BookModeOverlay(props: BookModeOverlayProps) {
  const {
    item,
    items,
    activeSourceType,
    imageAuthToken,
    closing,
    pendingMode,
    error,
    removal,
  } = props;
  const { colors, colorScheme } = useMobileTheme();
  const styles = useThemedStyles(overlayStyles);
  const { formatter, formatMessage, t } = useI18n();
  const insets = useSafeAreaInsets();
  const dimensions = useWindowDimensions();
  const { reducedMotion, reducedTransparency } = useOverlayAccessibility();
  const identity = getBookCoverIdentity(item, activeSourceType);
  const modes = Object.entries(item.mode_capabilities ?? {})
    .filter(([, capability]) => capability !== "unsupported")
    .sort(
      (a, b) =>
        getCapabilityRank(b[1]) - getCapabilityRank(a[1]) ||
        formatter.compare(a[0], b[0]),
    );
  const layout = getBookModeLayout({
    width: dimensions.width - insets.left - insets.right,
    height: dimensions.height - insets.top - insets.bottom,
    fontScale: dimensions.fontScale,
    labels: modes.map(([mode]) => formatModeLabel(mode, t)),
  });
  const spikeBookTop = Math.max(
    spacingTokens.md,
    (dimensions.height - insets.top - insets.bottom) * 0.6 -
      (layout.bookWidth * 1.5) / 2,
  );
  const spikePanelTop = spikeBookTop + (layout.bookWidth * 1.5) / 2;
  const spikeSlideDistance = Math.max(
    0,
    dimensions.height - insets.top - spikeBookTop + spacingTokens.md,
  );
  const spikePanelWidth = dimensions.width - insets.left - insets.right;
  const spikeWaveHeight = Math.min(
    spikePanelWidth * 0.12,
    spacingTokens.xxl * 1.5,
  );
  const compactModeRow =
    modes.length === 2 &&
    dimensions.fontScale <= 1.3 &&
    spikePanelWidth - spacingTokens.xl * 2 >= 300;
  const indexState = getShelfIndexPresentation(item, { formatter, t });
  const callbacks = useRef(props);
  callbacks.current = props;
  const host = useRef<View>(null);
  const bookSlot = useRef<View>(null);
  const heading = useRef<Text>(null);
  const optionsButton = useRef<View>(null);
  const removeButton = useRef<View>(null);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const alive = useRef(true);
  const introduced = useRef(false);
  const interrupted = useRef(false);
  const currentIdentity = useRef(identity);
  currentIdentity.current = identity;
  const artwork = useRef<{ identity: string; kind: CoverArtwork } | null>(null);
  const ready = useRef<((kind: CoverArtwork | null) => void) | null>(null);
  const [shown, setShown] = useState(false);
  const [artworkReadyIdentity, setArtworkReadyIdentity] = useState<
    string | null
  >(null);
  const [bookDragging, setBookDragging] = useState(false);
  const [visible, setVisible] = useState(true);
  const hidden = useRef(false);
  const confirming = Boolean(removal.data.selection);
  const wasConfirming = useRef(confirming);
  useEffect(() => {
    if (wasConfirming.current && !confirming) focusBookControl(heading.current);
    wasConfirming.current = confirming;
  }, [confirming]);
  const progress = useSharedValue(1);
  const opacity = useSharedValue(0);
  const depth = useSharedValue(0);
  const transfer = useSharedValue({ dx: 0, dy: 0, scale: 1 });
  const bodyOpacity = useSharedValue(1);
  const panelProgress = useSharedValue(0);
  const panelActive = useSharedValue(false);
  const wavePhase = useSharedValue(0);
  const waveStrength = useSharedValue(0);
  const spikeSlideOffset = useDerivedValue(() =>
    reducedMotion ? 0 : (1 - panelProgress.value) * spikeSlideDistance,
  );
  const bookStyle = useAnimatedStyle((): ViewStyle => {
    if (BOOK_MODE_FRAME_SPIKE) {
      // The book rides with the panel instead of zooming or flying from a cell.
      // Its opacity still waits for actual artwork readiness independently.
      return {
        opacity: opacity.value,
        transform: [{ translateY: spikeSlideOffset.value }],
      };
    }
    return {
      opacity: opacity.value,
      transform: [
        { translateX: transfer.value.dx * (1 - progress.value) },
        { translateY: transfer.value.dy * (1 - progress.value) },
        {
          scale:
            transfer.value.scale + (1 - transfer.value.scale) * progress.value,
        },
      ],
    };
  });
  const bodyStyle = useAnimatedStyle(() => ({
    opacity: BOOK_MODE_FRAME_SPIKE ? panelProgress.value : bodyOpacity.value,
  }));
  const spikePanelStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: spikeSlideOffset.value }],
  }));
  const spikeTitleStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: spikeSlideOffset.value }],
  }));
  const spikeShadowStyle = useAnimatedStyle(() => ({
    opacity: bodyOpacity.value * panelProgress.value * opacity.value,
    transform: [{ translateY: spikeSlideOffset.value }],
  }));
  const waveProps = useAnimatedProps(() => {
    const phase = wavePhase.value;
    const strength = waveStrength.value;
    const width = spikePanelWidth;
    const height = spikeWaveHeight;
    const span = Math.PI * 1.5;
    const heightAt = (position: number) =>
      height *
      (0.5 +
        0.28 * strength * Math.sin(span * position - phase) +
        0.08 * (1 - strength) * Math.cos(Math.PI * 2 * position));
    const slopeAt = (position: number) =>
      height *
      (0.28 * strength * span * Math.cos(span * position - phase) -
        0.08 * (1 - strength) * Math.PI * 2 * Math.sin(Math.PI * 2 * position));
    // One traveling wave around a level waterline: neither side is permanently
    // higher. Matching slopes keep the four cubic segments joined smoothly.
    const segments = 4;
    const step = 1 / segments;
    const path = [`M 0 ${heightAt(0)}`];
    for (let index = 0; index < segments; index += 1) {
      const start = index * step;
      const end = start + step;
      path.push(
        `C ${width * (start + step / 3)} ${heightAt(start) + (slopeAt(start) * step) / 3} ${width * (end - step / 3)} ${heightAt(end) - (slopeAt(end) * step) / 3} ${width * end} ${heightAt(end)}`,
      );
    }
    path.push(`L ${width} ${height} L 0 ${height} Z`);
    return { d: path.join(" ") };
  });
  useAnimatedReaction(
    () =>
      panelActive.value &&
      !reducedMotion &&
      panelProgress.value === 1 &&
      artworkReadyIdentity === identity &&
      opacity.value === 1 &&
      progress.value === 1,
    (canFlow, previous) => {
      if (canFlow === previous) return;
      cancelAnimation(wavePhase);
      cancelAnimation(waveStrength);
      // Freeze the current surface on dismissal; resetting it would visibly
      // snap the edge before the sheet has even started moving.
      if (!canFlow) {
        if (reducedMotion) waveStrength.value = 0;
        return;
      }
      waveStrength.value = withTiming(1, {
        duration: 1000,
        reduceMotion: ReduceMotion.System,
      });
      wavePhase.value = withRepeat(
        withTiming(wavePhase.value + Math.PI * 2, {
          duration: 7000,
          easing: Easing.linear,
          reduceMotion: ReduceMotion.System,
        }),
        -1,
        false,
        undefined,
        ReduceMotion.System,
      );
    },
  );
  useEffect(() => {
    if (!BOOK_MODE_FRAME_SPIKE) return;
    panelActive.value = shown && !closing;
    if (shown && !closing) {
      panelProgress.value = reducedMotion
        ? 1
        : withTiming(1, { ...timing, duration: 480 });
    }
    // The exit effect coordinates panel and cover, and owns final dismissal.
    return () => {
      panelActive.value = false;
      cancelAnimation(panelProgress);
      cancelAnimation(wavePhase);
      cancelAnimation(waveStrength);
    };
  }, [
    closing,
    panelActive,
    panelProgress,
    reducedMotion,
    shown,
    wavePhase,
    waveStrength,
  ]);
  // The scrim is independent of the fully opaque foreground surfaces.
  const scrimStyle = bodyStyle;
  const finishVisual = useCallback(() => {
    if (!alive.current) return;
    callbacks.current.onHideCover(null);
    setVisible(false);
  }, []);
  const finishHost = useCallback(() => {
    if (hidden.current || !alive.current) return;
    hidden.current = true;
    callbacks.current.onHidden();
  }, []);

  const handleBookInteraction = useCallback(
    (active: boolean) => {
      setBookDragging(active);
      if (!active) return;
      interrupted.current = true;
      cancelAnimation(progress);
      cancelAnimation(opacity);
      cancelAnimation(depth);
      progress.value = 1;
      opacity.value = 1;
      depth.value = 1;
      callbacks.current.onHideCover(null);
    },
    [depth, opacity, progress],
  );

  const geometryKey = [
    dimensions.width,
    dimensions.height,
    dimensions.fontScale,
    insets.top,
    insets.bottom,
    insets.left,
    insets.right,
  ].join(":");
  const previousGeometry = useRef(geometryKey);
  useLayoutEffect(() => {
    if (previousGeometry.current === geometryKey) return;
    previousGeometry.current = geometryKey;
    interrupted.current = true;
    cancelAnimation(progress);
    cancelAnimation(opacity);
    cancelAnimation(depth);
    callbacks.current.onHideCover(null);
    if (callbacks.current.closing) finishVisual();
    else {
      progress.value = 1;
      opacity.value =
        !BOOK_MODE_FRAME_SPIKE || artwork.current?.identity === identity
          ? 1
          : 0;
      depth.value = 1;
    }
  }, [depth, finishVisual, geometryKey, identity, opacity, progress]);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      ready.current = null;
      cancelAnimation(progress);
      cancelAnimation(opacity);
      cancelAnimation(depth);
      cancelAnimation(bodyOpacity);
    };
  }, [bodyOpacity, depth, opacity, progress]);

  // iOS waits for the native dismissal. Android has no documented onDismiss:
  // hand off only after the false visibility commit has reached the native host.
  useEffect(() => {
    if (visible || Platform.OS === "ios") return;
    const frame = requestAnimationFrame(finishHost);
    return () => cancelAnimationFrame(frame);
  }, [finishHost, visible]);

  const measureBook = useCallback(async () => {
    const [window, book] = await Promise.all([
      measureCoverView(host.current),
      measureCoverView(bookSlot.current),
    ]);
    if (!window || !book || book.width <= 0 || book.height <= 0) return null;
    return {
      host: window,
      book: { ...book, x: book.x - window.x, y: book.y - window.y },
    };
  }, []);
  const setTransfer = useCallback(
    (from: CoverRect, to: CoverRect) => {
      transfer.value = {
        dx: from.x + from.width / 2 - to.x - to.width / 2,
        dy: from.y + from.height / 2 - to.y - to.height / 2,
        scale: from.width / to.width,
      };
    },
    [transfer],
  );

  useEffect(() => {
    if (!shown || closing) return;
    let cancelled = false;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    let settleReadiness: ((kind: CoverArtwork | null) => void) | undefined;
    let stopWatching: (() => void) | undefined;
    cancelAnimation(progress);
    cancelAnimation(opacity);
    cancelAnimation(depth);
    callbacks.current.onHideCover(null);
    const entrance = !introduced.current;
    introduced.current = true;
    const origin =
      entrance && !interrupted.current ? callbacks.current.origin : undefined;
    const enter = async () => {
      if (BOOK_MODE_FRAME_SPIKE && artwork.current?.identity !== identity) {
        // Let the panel rise while the existing scoped cover owner restores and
        // decodes its warm image. Never reveal a temporary generated cover just
        // because the old 120ms handoff window elapsed. Terminal failure still
        // resolves with the real generated-cover fallback.
        opacity.value = 0;
        await new Promise<CoverArtwork | null>((resolve) => {
          settleReadiness = resolve;
          ready.current = resolve;
        });
        if (ready.current === settleReadiness) ready.current = null;
        if (cancelled || !alive.current || callbacks.current.closing) return;
      }
      if (BOOK_MODE_FRAME_SPIKE || !origin || reducedMotion) {
        const revealTiming = {
          ...timing,
          duration: BOOK_MODE_FRAME_SPIKE ? 280 : 150,
        };
        progress.value = 1;
        depth.value = reducedMotion ? 1 : withTiming(1, revealTiming);
        opacity.value = reducedMotion ? 1 : withTiming(1, revealTiming);
        return;
      }
      opacity.value = 0;
      const readiness =
        artwork.current?.identity === identity
          ? Promise.resolve(artwork.current.kind)
          : new Promise<CoverArtwork | null>((resolve) => {
              settleReadiness = resolve;
              ready.current = resolve;
              deadline = setTimeout(() => resolve(null), 120);
            });
      const [geometry, kind] = await Promise.all([measureBook(), readiness]);
      clearTimeout(deadline);
      if (ready.current === settleReadiness) ready.current = null;
      if (cancelled || !alive.current || callbacks.current.closing) return;
      if (interrupted.current) {
        progress.value = 1;
        depth.value = 1;
        opacity.value = 1;
        return;
      }
      const source =
        geometry && kind === origin.artwork && origin.identity === identity
          ? coverInModal(origin, geometry.host)
          : null;
      if (
        source &&
        geometry &&
        Math.abs(source.width / source.height - 2 / 3) < 0.03
      ) {
        setTransfer(source, geometry.book);
        progress.value = 0;
        depth.value = 0;
        opacity.value = 1;
        callbacks.current.onHideCover(identity);
        progress.value = withTiming(1, timing);
        depth.value = withTiming(1, timing);
        stopWatching = origin.watch(() => {
          if (cancelled || !alive.current) return;
          cancelAnimation(progress);
          cancelAnimation(depth);
          progress.value = 1;
          depth.value = 1;
          callbacks.current.onHideCover(null);
        });
      } else {
        progress.value = 1;
        depth.value = withTiming(1, { ...timing, duration: 150 });
        opacity.value = withTiming(1, { ...timing, duration: 150 });
      }
    };
    // Selection replaces the single book; obsolete bitmaps never queue up.
    if (!entrance) opacity.value = reducedMotion ? 1 : 0;
    void enter();
    return () => {
      cancelled = true;
      clearTimeout(deadline);
      stopWatching?.();
      settleReadiness?.(null);
      if (ready.current === settleReadiness) ready.current = null;
    };
  }, [
    closing,
    depth,
    dimensions.height,
    dimensions.width,
    identity,
    measureBook,
    opacity,
    progress,
    reducedMotion,
    setTransfer,
    shown,
  ]);

  useEffect(() => {
    if (!closing) return;
    let cancelled = false;
    let stopWatching: (() => void) | undefined;
    cancelAnimation(progress);
    cancelAnimation(opacity);
    cancelAnimation(depth);
    const exit = async () => {
      if (
        reducedMotion ||
        !shown ||
        (!BOOK_MODE_FRAME_SPIKE && interrupted.current)
      ) {
        finishVisual();
        return;
      }
      // The spike slides back down with its panel, never toward a shelf column.
      // The non-spike handoff still requires an uninterrupted anchor.
      const canReturn =
        !BOOK_MODE_FRAME_SPIKE && closing === "return" && !interrupted.current;
      const [anchor, geometry] = canReturn
        ? await Promise.all([
            callbacks.current.measureCover(item.item_db_id, identity),
            measureBook(),
          ])
        : [null, null];
      if (cancelled || !alive.current) return;
      const source =
        anchor &&
        geometry &&
        artwork.current?.identity === identity &&
        anchor.identity === identity &&
        artwork.current.kind === anchor.artwork
          ? coverInModal(anchor, geometry.host)
          : null;
      const done = (finished?: boolean) => {
        "worklet";
        if (finished) runOnJS(finishVisual)();
      };
      const exitTiming = BOOK_MODE_FRAME_SPIKE
        ? panelExitTiming
        : { ...timing, duration: 240 };
      const coverDone = BOOK_MODE_FRAME_SPIKE ? undefined : done;
      if (BOOK_MODE_FRAME_SPIKE) {
        // One completion owner: the native modal stays mounted until the panel
        // has reached the bottom, including after an interrupted entrance.
        panelProgress.value = withTiming(0, exitTiming, done);
      } else {
        bodyOpacity.value = withTiming(0, { ...timing, duration: 160 });
      }
      if (source && geometry) {
        setTransfer(source, geometry.book);
        callbacks.current.onHideCover(identity);
        opacity.value = 1;
        depth.value = withTiming(0, exitTiming);
        progress.value = withTiming(0, exitTiming, coverDone);
        stopWatching = anchor!.watch(() => {
          if (cancelled || !alive.current) return;
          cancelAnimation(progress);
          cancelAnimation(depth);
          callbacks.current.onHideCover(null);
          opacity.value = withTiming(
            0,
            { ...timing, duration: 120 },
            coverDone,
          );
        });
      } else {
        if (!BOOK_MODE_FRAME_SPIKE) callbacks.current.onHideCover(null);
        opacity.value = withTiming(
          0,
          BOOK_MODE_FRAME_SPIKE ? exitTiming : { ...timing, duration: 160 },
          coverDone,
        );
      }
    };
    void exit();
    return () => {
      cancelled = true;
      stopWatching?.();
    };
  }, [
    bodyOpacity,
    closing,
    depth,
    finishVisual,
    identity,
    item.item_db_id,
    measureBook,
    opacity,
    panelProgress,
    progress,
    reducedMotion,
    setTransfer,
    shown,
  ]);

  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") return;
      interrupted.current = true;
      panelActive.value = false;
      cancelAnimation(panelProgress);
      cancelAnimation(wavePhase);
      cancelAnimation(waveStrength);
      cancelAnimation(progress);
      cancelAnimation(opacity);
      cancelAnimation(depth);
      callbacks.current.onHideCover(null);
      callbacks.current.onBackground();
      if (callbacks.current.closing) finishVisual();
      else {
        progress.value = 1;
        opacity.value = 1;
        depth.value = 1;
      }
    });
    return () => subscription.remove();
  }, [
    depth,
    finishVisual,
    opacity,
    panelActive,
    panelProgress,
    progress,
    wavePhase,
    waveStrength,
  ]);

  const disabled = Boolean(pendingMode || closing);
  const canRemove =
    item.item_type === "book" &&
    Boolean(item.item_id?.trim()) &&
    item.source_format?.trim().toLowerCase() !== "plain_text";
  const showOptions = optionsOpen && !disabled && !confirming && canRemove;
  useEffect(() => setOptionsOpen(false), [identity, disabled]);
  useEffect(() => {
    if (showOptions) focusBookControl(removeButton.current);
  }, [showOptions]);
  const dismissOptions = () => {
    setOptionsOpen(false);
    focusBookControl(optionsButton.current);
  };
  const close = () => {
    const selection = removal.data.selection;
    if (selection) {
      if (!removal.data.isRemoving) removal.actions.cancel(selection);
    } else if (showOptions) dismissOptions();
    else props.onRequestClose();
  };
  const singleMode = modes.length === 1;
  return (
    <Modal
      transparent
      animationType="none"
      presentationStyle="overFullScreen"
      statusBarTranslucent
      navigationBarTranslucent
      hardwareAccelerated={BOOK_MODE_FRAME_SPIKE}
      visible={visible}
      onRequestClose={close}
      onDismiss={finishHost}
      onShow={() => {
        setShown(true);
        focusBookControl(heading.current);
      }}
      testID="book-mode-overlay"
    >
      <GestureHandlerRootView style={styles.host}>
        <StatusBar
          barStyle={colorScheme === "dark" ? "light-content" : "dark-content"}
        />
        <View
          ref={host}
          collapsable={false}
          accessibilityViewIsModal
          onAccessibilityEscape={close}
          style={styles.host}
        >
          <Animated.View
            pointerEvents="none"
            style={[
              StyleSheet.absoluteFill,
              {
                backgroundColor: reducedTransparency
                  ? colors.surface.canvas
                  : rgbaToken(
                      BOOK_MODE_FRAME_SPIKE
                        ? colors.overlay.scrimRgb
                        : colors.surface.canvasRgb,
                      BOOK_MODE_FRAME_SPIKE
                        ? BOOK_MODE_FRAME_SCRIM_OPACITY
                        : 0.98,
                    ),
              },
              scrimStyle,
            ]}
          />
          <Pressable
            accessible={false}
            importantForAccessibility="no-hide-descendants"
            onPress={close}
            style={StyleSheet.absoluteFill}
            testID="book-mode-backdrop"
          />
          <View
            pointerEvents={confirming || showOptions ? "none" : "box-none"}
            accessibilityElementsHidden={confirming || showOptions}
            importantForAccessibility={
              confirming || showOptions ? "no-hide-descendants" : "auto"
            }
            style={[
              styles.host,
              {
                paddingTop: insets.top,
                paddingLeft: insets.left,
                paddingRight: insets.right,
              },
            ]}
          >
            {!BOOK_MODE_FRAME_SPIKE ? (
              <View pointerEvents="box-none" style={styles.header}>
                {canRemove ? (
                  <Pressable
                    ref={optionsButton}
                    accessibilityRole="button"
                    accessibilityLabel={t(
                      "sources:library.bookOverlay.options",
                      {
                        title: item.title,
                      },
                    )}
                    accessibilityState={{ disabled, expanded: showOptions }}
                    disabled={disabled}
                    onPress={() => setOptionsOpen(true)}
                    style={({ pressed }) => [
                      styles.utility,
                      pressed && styles.utilityPressed,
                    ]}
                    testID="book-mode-options"
                  >
                    <MoreHorizontal size={22} color={colors.text.secondary} />
                  </Pressable>
                ) : null}
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t("common:actions.close")}
                  onPress={close}
                  style={({ pressed }) => [
                    styles.utility,
                    pressed && styles.utilityPressed,
                  ]}
                  testID="book-mode-close"
                >
                  <X size={22} color={colors.text.primary} />
                </Pressable>
              </View>
            ) : null}
            <ScrollView
              scrollEnabled={!bookDragging}
              pointerEvents="box-none"
              showsVerticalScrollIndicator={false}
              contentContainerStyle={[
                styles.content,
                BOOK_MODE_FRAME_SPIKE && styles.spikeContent,
                { paddingBottom: Math.max(spacingTokens.xxl, insets.bottom) },
              ]}
              onScrollBeginDrag={() => {
                interrupted.current = true;
                cancelAnimation(progress);
                cancelAnimation(depth);
                progress.value = 1;
                depth.value = 1;
                props.onHideCover(null);
              }}
            >
              {BOOK_MODE_FRAME_SPIKE ? (
                <>
                  <Pressable
                    accessible={false}
                    onPress={close}
                    style={StyleSheet.absoluteFill}
                  />
                  <Animated.View
                    pointerEvents="box-none"
                    style={[
                      styles.spikePanel,
                      { top: spikePanelTop },
                      spikePanelStyle,
                    ]}
                    testID="book-mode-lower-panel"
                  >
                    <Svg
                      width="100%"
                      height={spikeWaveHeight}
                      viewBox={`0 0 ${spikePanelWidth} ${spikeWaveHeight}`}
                      accessible={false}
                    >
                      <AnimatedPath
                        animatedProps={waveProps}
                        fill={colors.surface.card}
                        onPress={(event) => event.stopPropagation()}
                      />
                    </Svg>
                    <Pressable
                      accessible={false}
                      onPress={(event) => event.stopPropagation()}
                      style={[
                        styles.spikePanelFill,
                        { top: spikeWaveHeight - StyleSheet.hairlineWidth },
                      ]}
                    />
                  </Animated.View>
                </>
              ) : null}
              <View
                accessible={false}
                pointerEvents={BOOK_MODE_FRAME_SPIKE ? "box-none" : "auto"}
                style={[
                  styles.bookRow,
                  BOOK_MODE_FRAME_SPIKE && {
                    paddingTop: spikeBookTop,
                  },
                ]}
                accessibilityElementsHidden
                importantForAccessibility="no-hide-descendants"
              >
                {!BOOK_MODE_FRAME_SPIKE ? (
                  <Pressable
                    accessible={false}
                    onPress={close}
                    style={StyleSheet.absoluteFill}
                  />
                ) : null}
                {BOOK_MODE_FRAME_SPIKE ? (
                  <Animated.View
                    pointerEvents="none"
                    style={[
                      styles.spikeBookShadow,
                      { width: layout.bookWidth * 1.16 },
                      spikeShadowStyle,
                    ]}
                  >
                    <Svg width="100%" height="100%" accessible={false}>
                      <Defs>
                        <RadialGradient
                          id="bookGroundShadow"
                          cx="50%"
                          cy="50%"
                          rx="50%"
                          ry="50%"
                        >
                          <Stop
                            offset="0"
                            stopColor={rgbaToken(colors.overlay.scrimRgb, 1)}
                            stopOpacity={0.22}
                          />
                          <Stop
                            offset="0.45"
                            stopColor={rgbaToken(colors.overlay.scrimRgb, 1)}
                            stopOpacity={0.1}
                          />
                          <Stop
                            offset="1"
                            stopColor={rgbaToken(colors.overlay.scrimRgb, 1)}
                            stopOpacity={0}
                          />
                        </RadialGradient>
                      </Defs>
                      <Ellipse
                        cx="50%"
                        cy="50%"
                        rx="50%"
                        ry="50%"
                        fill="url(#bookGroundShadow)"
                      />
                    </Svg>
                  </Animated.View>
                ) : null}
                <View
                  ref={bookSlot}
                  pointerEvents={BOOK_MODE_FRAME_SPIKE ? "auto" : "none"}
                  collapsable={false}
                  style={{
                    width: layout.bookWidth,
                    height: layout.bookWidth * 1.5,
                  }}
                >
                  <Animated.View style={bookStyle}>
                    <AnimatedBook
                      key={identity}
                      item={item}
                      activeSourceType={activeSourceType}
                      imageAuthToken={imageAuthToken}
                      width={layout.bookWidth}
                      depth={depth}
                      reducedMotion={reducedMotion}
                      interactive={BOOK_MODE_FRAME_SPIKE}
                      interactionEnabled={
                        !disabled &&
                        (!BOOK_MODE_FRAME_SPIKE ||
                          artworkReadyIdentity === identity)
                      }
                      onInteractionChange={handleBookInteraction}
                      onArtworkReady={(kind) => {
                        if (currentIdentity.current !== identity) return;
                        artwork.current = { identity, kind };
                        setArtworkReadyIdentity(identity);
                        ready.current?.(kind);
                      }}
                    />
                  </Animated.View>
                </View>
              </View>
              <Animated.View
                // Native text measurements must be renewed on live Dynamic Type
                // changes; the shelf and animated cover remain mounted.
                key={dimensions.fontScale}
                style={[
                  styles.controls,
                  bodyStyle,
                  BOOK_MODE_FRAME_SPIKE && spikeTitleStyle,
                ]}
                pointerEvents={closing ? "none" : "auto"}
              >
                <Text
                  ref={heading}
                  accessibilityRole="header"
                  accessibilityLabel={item.title}
                  numberOfLines={BOOK_MODE_FRAME_SPIKE ? 3 : 2}
                  ellipsizeMode="tail"
                  style={styles.heading}
                  testID="book-mode-title"
                >
                  {item.title}
                </Text>
                <View
                  testID="book-mode-actions"
                  style={[
                    styles.modes,
                    BOOK_MODE_FRAME_SPIKE
                      ? [
                          styles.compactModes,
                          compactModeRow && styles.compactModeRow,
                          singleMode && styles.compactSingleMode,
                        ]
                      : [
                          singleMode && styles.singleModes,
                          layout.arc && styles.arc,
                          !layout.arc && layout.columns === 2 && styles.grid,
                        ],
                  ]}
                >
                  {modes.map(([mode], index) => {
                    const blocked = isReadingModeBlockedByIndex(item, mode);
                    const opensPdf =
                      mode === "pdf" ||
                      (mode === "reading" &&
                        item.source_format?.trim().toLowerCase() === "pdf");
                    const label =
                      BOOK_MODE_FRAME_SPIKE && opensPdf
                        ? t("sources:library.bookOverlay.openPdf")
                        : formatModeLabel(mode, t);
                    const description = formatModeDescription(
                      opensPdf ? "pdf" : mode,
                      t,
                    );
                    const reason = blocked
                      ? (indexState?.label ??
                        t("sources:library.index.notReady"))
                      : null;
                    const Icon =
                      mode === "sentence_study"
                        ? Target
                        : mode.startsWith("audiobook")
                          ? Headphones
                          : mode === "pdf" || mode === "visual_reading"
                            ? Images
                            : BookOpen;
                    const primary =
                      (singleMode || (BOOK_MODE_FRAME_SPIKE && index === 0)) &&
                      !blocked;
                    const foreground = primary
                      ? colors.action.primaryFg
                      : blocked || disabled
                        ? colors.text.secondary
                        : colors.text.primary;
                    return (
                      <View
                        key={`${mode}:${singleMode ? "single" : layout.arc ? "arc" : "compact"}`}
                        style={[
                          styles.modeGroup,
                          BOOK_MODE_FRAME_SPIKE
                            ? compactModeRow && styles.compactModeGroup
                            : [
                                singleMode && styles.singleModeGroup,
                                layout.arc && styles.arcModeGroup,
                                !layout.arc &&
                                  layout.columns === 2 &&
                                  styles.gridModeGroup,
                                { marginTop: layout.modeOffsets[index] },
                              ],
                        ]}
                      >
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={label}
                          accessibilityHint={[description, reason]
                            .filter(Boolean)
                            .join(". ")}
                          accessibilityState={{
                            disabled: blocked || disabled,
                            busy: pendingMode === mode,
                          }}
                          disabled={blocked || disabled}
                          onPress={() => props.onOpen(item, mode)}
                          style={({ pressed }) => [
                            styles.mode,
                            BOOK_MODE_FRAME_SPIKE
                              ? styles.compactMode
                              : [
                                  layout.arc && styles.arcMode,
                                  singleMode && styles.singleMode,
                                ],
                            primary && styles.primaryMode,
                            (blocked || (disabled && pendingMode !== mode)) &&
                              styles.disabledMode,
                            pressed &&
                              (primary
                                ? styles.primaryPressed
                                : styles.utilityPressed),
                          ]}
                          testID={`book-mode-action-${mode}`}
                        >
                          {pendingMode === mode ? (
                            <ActivityIndicator color={foreground} />
                          ) : (
                            <Icon
                              size={BOOK_MODE_FRAME_SPIKE ? 18 : 22}
                              color={foreground}
                            />
                          )}
                          <Text
                            style={[
                              styles.modeLabel,
                              BOOK_MODE_FRAME_SPIKE && styles.compactModeLabel,
                              { color: foreground },
                            ]}
                          >
                            {label}
                          </Text>
                        </Pressable>
                        {(!BOOK_MODE_FRAME_SPIKE && singleMode) ||
                        pendingMode === mode ? (
                          <Text
                            accessibilityLiveRegion="polite"
                            style={styles.description}
                          >
                            {pendingMode === mode
                              ? t("sources:library.bookOverlay.opening", {
                                  mode: formatModeLabel(
                                    opensPdf ? "pdf" : mode,
                                    t,
                                  ),
                                })
                              : description}
                          </Text>
                        ) : null}
                        {reason ? (
                          <Text style={styles.blocked}>{reason}</Text>
                        ) : null}
                      </View>
                    );
                  })}
                  {modes.length === 0 ? (
                    <Text style={styles.description}>
                      {t("sources:library.modes.none")}
                    </Text>
                  ) : null}
                </View>
                {!BOOK_MODE_FRAME_SPIKE && indexState ? (
                  <View style={styles.notice}>
                    <Text style={styles.noticeTitle}>{indexState.label}</Text>
                    <Text style={styles.description}>{indexState.detail}</Text>
                  </View>
                ) : null}
                {error ? (
                  <Text
                    accessibilityRole="alert"
                    accessibilityLiveRegion="assertive"
                    style={styles.error}
                  >
                    {formatMessage(error)}
                  </Text>
                ) : null}
                {!BOOK_MODE_FRAME_SPIKE ? (
                  <View style={styles.shelf}>
                    <Text
                      accessibilityRole="header"
                      style={styles.sectionTitle}
                    >
                      {t("sources:library.bookOverlay.books")}
                    </Text>
                    <BookTitleStrip
                      items={items}
                      selectedId={item.item_db_id}
                      disabled={disabled}
                      reducedMotion={reducedMotion}
                      onSelect={props.onSelect}
                      onLoadMore={props.onLoadMore}
                      onRetry={props.onRetryPage}
                      loading={props.loadingMore}
                      failed={props.pageError}
                      fontScale={dimensions.fontScale}
                    />
                  </View>
                ) : null}
              </Animated.View>
            </ScrollView>
          </View>
          {showOptions ? (
            <View
              style={StyleSheet.absoluteFill}
              accessibilityViewIsModal
              onAccessibilityEscape={dismissOptions}
            >
              <Pressable
                accessible={false}
                style={StyleSheet.absoluteFill}
                onPress={dismissOptions}
              />
              <View
                style={[
                  styles.options,
                  {
                    top: insets.top + 56,
                    right: insets.right + spacingTokens.lg,
                    left: insets.left + spacingTokens.lg,
                  },
                ]}
              >
                <Pressable
                  ref={removeButton}
                  accessibilityRole="button"
                  accessibilityLabel={t("content:libraryRemoval.a11y", {
                    title: item.title,
                  })}
                  onPress={() => {
                    setOptionsOpen(false);
                    props.onRemove(item);
                  }}
                  style={({ pressed }) => [
                    styles.remove,
                    pressed && styles.utilityPressed,
                  ]}
                >
                  <Trash2 size={18} color={colors.status.error} />
                  <Text style={styles.removeText}>
                    {t("content:libraryRemoval.action")}
                  </Text>
                </Pressable>
              </View>
            </View>
          ) : null}
          {confirming ? (
            <View style={StyleSheet.absoluteFill}>
              <LibraryEntryRemovalContent {...removal} />
            </View>
          ) : null}
        </View>
      </GestureHandlerRootView>
    </Modal>
  );
}

function BookTitleStrip({
  items,
  selectedId,
  disabled,
  reducedMotion,
  onSelect,
  onLoadMore,
  onRetry,
  loading,
  failed,
  fontScale,
}: {
  items: SourceShelfItem[];
  selectedId: number;
  disabled: boolean;
  reducedMotion: boolean;
  onSelect: (item: SourceShelfItem) => void;
  onLoadMore: () => void;
  onRetry: () => void;
  loading: boolean;
  failed: boolean;
  fontScale: number;
}) {
  const styles = useThemedStyles(overlayStyles);
  const { colors, themeId } = useMobileTheme();
  const { t } = useI18n();
  const list = useRef<LegendListRef>(null);
  const current = useRef({ items, selectedId, reducedMotion });
  current.current = { items, selectedId, reducedMotion };
  const revealSelection = useCallback(() => {
    const value = current.current;
    const index = value.items.findIndex(
      (item) => item.item_db_id === value.selectedId,
    );
    if (index >= 0)
      void list.current?.scrollToIndex({
        index,
        viewPosition: 0.5,
        animated: !value.reducedMotion,
      });
  }, []);
  useEffect(revealSelection, [selectedId, revealSelection]);
  return (
    <View style={{ height: Math.max(64, 38 * fontScale + 24) }}>
      <LegendList
        ref={list}
        horizontal
        data={items}
        recycleItems
        estimatedItemSize={156}
        showsHorizontalScrollIndicator={false}
        keyExtractor={(item) => String(item.item_db_id)}
        extraData={`${selectedId}:${disabled}:${themeId}:${fontScale}`}
        onLoad={revealSelection}
        onEndReached={() => {
          if (!loading && !failed) onLoadMore();
        }}
        onEndReachedThreshold={0.4}
        renderItem={({ item }) => (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={item.title}
            accessibilityState={{
              selected: item.item_db_id === selectedId,
              disabled,
            }}
            disabled={disabled}
            onPress={() => onSelect(item)}
            style={[
              styles.titleChip,
              item.item_db_id === selectedId ? styles.selectedChip : null,
            ]}
          >
            <Text
              numberOfLines={2}
              ellipsizeMode="tail"
              style={[
                styles.chipText,
                item.item_db_id === selectedId && styles.selectedChipText,
              ]}
            >
              {item.title}
            </Text>
          </Pressable>
        )}
        ListFooterComponent={
          failed ? (
            <Pressable
              accessibilityRole="button"
              onPress={onRetry}
              style={styles.titleChip}
            >
              <Text style={styles.chipText}>{t("common:actions.retry")}</Text>
            </Pressable>
          ) : loading ? (
            <ActivityIndicator
              style={styles.titleChip}
              color={colors.text.primary}
            />
          ) : null
        }
      />
    </View>
  );
}

const overlayStyles = createThemedStyles(({ colors, shadows }) => ({
  host: { flex: 1 },
  header: {
    flexDirection: "row",
    direction: "ltr",
    justifyContent: "flex-end",
    alignItems: "center",
    gap: spacingTokens.xs,
    paddingHorizontal: spacingTokens.md,
    paddingVertical: spacingTokens.xs,
  },
  utility: {
    width: 48,
    height: 48,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radiusTokens.lg,
  },
  utilityPressed: { backgroundColor: colors.surface.subtle },
  content: { paddingHorizontal: spacingTokens.xl },
  spikeContent: { flexGrow: 1 },
  spikePanel: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
  },
  spikePanelFill: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: colors.surface.card,
  },
  spikeBookShadow: {
    position: "absolute",
    bottom: spacingTokens.sm,
    height: spacingTokens.xl,
  },
  bookRow: {
    alignItems: "center",
    paddingTop: spacingTokens.md,
    paddingBottom: spacingTokens.xxl,
  },
  controls: { gap: spacingTokens.xl },
  heading: {
    alignSelf: "center",
    maxWidth: 440,
    color: colors.text.primary,
    fontSize: 16,
    lineHeight: 22,
    fontWeight: "600",
    textAlign: "center",
    paddingHorizontal: spacingTokens.sm,
  },
  modes: { gap: spacingTokens.md },
  singleModes: { alignItems: "center" },
  compactModes: { alignSelf: "center", width: "100%", maxWidth: 440 },
  compactModeRow: { flexDirection: "row", alignItems: "stretch" },
  compactModeGroup: { flex: 1, minWidth: 0 },
  compactSingleMode: { maxWidth: 280 },
  compactMode: {
    flexGrow: 1,
    borderRadius: radiusTokens.lg,
    paddingVertical: spacingTokens.sm,
    paddingHorizontal: spacingTokens.md,
  },
  compactModeLabel: { fontSize: 14, lineHeight: 20 },
  disabledMode: { opacity: 0.5 },
  arc: { flexDirection: "row", alignItems: "flex-start" },
  grid: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "space-between",
  },
  modeGroup: { gap: spacingTokens.sm },
  singleModeGroup: { alignItems: "center", width: "100%", maxWidth: 320 },
  arcModeGroup: { flex: 1, minWidth: 0 },
  gridModeGroup: { width: "48%" },
  mode: {
    minHeight: 52,
    borderRadius: radiusTokens.xl,
    backgroundColor: colors.surface.subtle,
    paddingVertical: spacingTokens.md,
    paddingHorizontal: spacingTokens.lg,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: spacingTokens.sm,
  },
  arcMode: {
    flexDirection: "column",
    minHeight: 88,
    paddingHorizontal: spacingTokens.sm,
  },
  singleMode: {
    minWidth: 200,
    maxWidth: "100%",
    paddingHorizontal: spacingTokens.xxl,
  },
  primaryMode: { backgroundColor: colors.action.primaryBg },
  primaryPressed: { backgroundColor: colors.action.primaryBgHover },
  modeLabel: {
    flexShrink: 1,
    fontSize: 16,
    fontWeight: "600",
    textAlign: "center",
  },
  description: {
    color: colors.text.secondary,
    fontSize: 13,
    lineHeight: 19,
    textAlign: "center",
  },
  blocked: {
    color: colors.status.warning,
    fontSize: 13,
    lineHeight: 19,
    textAlign: "center",
  },
  notice: {
    backgroundColor: colors.surface.card,
    borderRadius: radiusTokens.lg,
    padding: spacingTokens.md,
    gap: spacingTokens.xs,
  },
  noticeTitle: {
    color: colors.text.primary,
    fontSize: 14,
    fontWeight: "500",
    textAlign: "center",
  },
  error: {
    color: colors.status.error,
    backgroundColor: colors.surface.card,
    borderRadius: radiusTokens.md,
    padding: spacingTokens.md,
    fontSize: 14,
    lineHeight: 20,
    textAlign: "center",
  },
  shelf: { gap: spacingTokens.md, marginTop: spacingTokens.xs },
  sectionTitle: {
    color: colors.text.secondary,
    fontSize: 13,
    fontWeight: "500",
    textAlign: "auto",
  },
  titleChip: {
    width: 148,
    minHeight: 56,
    justifyContent: "center",
    borderRadius: radiusTokens.lg,
    backgroundColor: colors.surface.card,
    paddingVertical: spacingTokens.sm,
    paddingHorizontal: spacingTokens.md,
    marginEnd: spacingTokens.sm,
  },
  selectedChip: { backgroundColor: colors.surface.subtle },
  chipText: {
    color: colors.text.secondary,
    fontSize: 13,
    lineHeight: 19,
    textAlign: "auto",
  },
  selectedChipText: { color: colors.text.primary, fontWeight: "500" },
  options: {
    position: "absolute",
    backgroundColor: colors.surface.card,
    borderRadius: radiusTokens.xl,
    padding: spacingTokens.xs,
    ...shadows.soft,
  },
  remove: {
    minHeight: 48,
    flexDirection: "row",
    gap: spacingTokens.md,
    alignItems: "center",
    padding: spacingTokens.md,
    borderRadius: radiusTokens.lg,
  },
  removeText: {
    flexShrink: 1,
    color: colors.status.error,
    fontSize: 15,
    textAlign: "auto",
  },
}));
