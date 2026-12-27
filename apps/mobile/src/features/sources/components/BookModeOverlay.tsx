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
} from "react-native";
import {
  modalSupportedOrientations,
  useModalInsets,
} from "../../../components/ui/modalLayout";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import Svg, {
  Defs,
  Ellipse,
  Path,
  RadialGradient,
  Stop,
} from "react-native-svg";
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
import { BookOpen, Headphones, Images } from "lucide-react-native";
import type { SourceShelfItem, SourceType } from "@noquitlingo/api";
import type { MessageDescriptor } from "@noquitlingo/i18n";
import { useI18n } from "@noquitlingo/i18n/react";
import { SentenceStudyIcon } from "../../../components/ui/SentenceStudyIcon";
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
  getBookCoverIdentity,
  getBookModeLayout,
  type CoverArtwork,
} from "./bookModeLayout";
import { focusBookControl } from "./bookCoverAnchor";
import { useMobileWindowBottomInset } from "../../../lib/mobileWindowInsets";

export type BookModeOverlayProps = {
  item: SourceShelfItem;
  activeSourceType?: SourceType;
  imageAuthToken: string | null;
  closing: "return" | "fade" | null;
  pendingMode: string | null;
  error: MessageDescriptor | null;
  onOpen: (item: SourceShelfItem, mode: string) => void;
  onRequestClose: () => void;
  onHidden: () => void;
  onBackground: () => void;
};

function useOverlayAccessibility() {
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
    activeSourceType,
    imageAuthToken,
    closing,
    pendingMode,
    error,
  } = props;
  const { colors, colorScheme } = useMobileTheme();
  const styles = useThemedStyles(overlayStyles);
  const { formatter, formatMessage, t } = useI18n();
  const insets = useModalInsets();
  const bottomInset = useMobileWindowBottomInset();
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
    height: dimensions.height - insets.top - bottomInset,
    fontScale: dimensions.fontScale,
  });
  const [bookRowTop, setBookRowTop] = useState<number | null>(null);
  const panelTop =
    (bookRowTop ?? 0) + spacingTokens.md + (layout.bookWidth * 1.5) / 2;
  const slideDistance = dimensions.height - insets.top;
  const panelWidth = dimensions.width - insets.left - insets.right;
  const waveHeight = Math.min(panelWidth * 0.12, spacingTokens.xxl * 1.5);
  const compactModeRow =
    modes.length === 2 &&
    dimensions.fontScale <= 1.3 &&
    panelWidth - spacingTokens.xl * 2 >= 300;
  const indexState = getShelfIndexPresentation(item, { formatter, t });
  const callbacks = useRef(props);
  callbacks.current = props;
  const heading = useRef<Text>(null);
  const alive = useRef(true);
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
  const opacity = useSharedValue(0);
  const depth = useSharedValue(0);
  const panelProgress = useSharedValue(0);
  const panelActive = useSharedValue(false);
  const wavePhase = useSharedValue(0);
  const waveStrength = useSharedValue(0);
  const slideOffset = useDerivedValue(() =>
    reducedMotion ? 0 : (1 - panelProgress.value) * slideDistance,
  );
  // The book rides with the panel; artwork readiness controls only its opacity.
  const bookStyle = useAnimatedStyle(() => ({
    opacity: opacity.value,
    transform: [{ translateY: slideOffset.value }],
  }));
  const bodyStyle = useAnimatedStyle(() => ({ opacity: panelProgress.value }));
  const panelStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: slideOffset.value }],
  }));
  const shadowStyle = useAnimatedStyle(() => ({
    opacity: panelProgress.value * opacity.value,
    transform: [{ translateY: slideOffset.value }],
  }));
  const waveProps = useAnimatedProps(() => {
    const phase = wavePhase.value;
    const strength = waveStrength.value;
    const width = panelWidth;
    const height = waveHeight;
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
    // Matching slopes keep the four cubic segments joined smoothly.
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
      opacity.value === 1,
    (canFlow, previous) => {
      if (canFlow === previous) return;
      cancelAnimation(wavePhase);
      cancelAnimation(waveStrength);
      // Freeze the surface on dismissal instead of snapping the wave edge.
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
    panelActive.value = shown && !closing;
    if (shown && !closing) {
      panelProgress.value = reducedMotion
        ? 1
        : withTiming(1, { ...timing, duration: 480 });
    }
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

  const finishVisual = useCallback(() => {
    if (alive.current) setVisible(false);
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
      cancelAnimation(opacity);
      cancelAnimation(depth);
      opacity.value = 1;
      depth.value = 1;
    },
    [depth, opacity],
  );
  const geometryKey = [
    dimensions.width,
    dimensions.height,
    dimensions.fontScale,
    insets.top,
    bottomInset,
    insets.left,
    insets.right,
  ].join(":");
  const previousGeometry = useRef(geometryKey);
  useLayoutEffect(() => {
    if (previousGeometry.current === geometryKey) return;
    previousGeometry.current = geometryKey;
    cancelAnimation(opacity);
    cancelAnimation(depth);
    if (callbacks.current.closing) finishVisual();
    else {
      opacity.value = artwork.current?.identity === identity ? 1 : 0;
      depth.value = 1;
    }
  }, [depth, finishVisual, geometryKey, identity, opacity]);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      ready.current = null;
      cancelAnimation(opacity);
      cancelAnimation(depth);
    };
  }, [depth, opacity]);
  // iOS hands off on native dismissal. Android has no documented onDismiss.
  useEffect(() => {
    if (visible || Platform.OS === "ios") return;
    const frame = requestAnimationFrame(finishHost);
    return () => cancelAnimationFrame(frame);
  }, [finishHost, visible]);

  useEffect(() => {
    if (!shown || closing) return;
    let cancelled = false;
    let settleReadiness: ((kind: CoverArtwork | null) => void) | undefined;
    cancelAnimation(opacity);
    cancelAnimation(depth);
    const enter = async () => {
      if (artwork.current?.identity !== identity) {
        // The panel/actions appear independently. Wait for the scoped cover
        // owner rather than flashing a generated cover after an arbitrary timer.
        opacity.value = 0;
        await new Promise<CoverArtwork | null>((resolve) => {
          settleReadiness = resolve;
          ready.current = resolve;
        });
        if (ready.current === settleReadiness) ready.current = null;
        if (cancelled || !alive.current || callbacks.current.closing) return;
      }
      const revealTiming = { ...timing, duration: 280 };
      depth.value = reducedMotion ? 1 : withTiming(1, revealTiming);
      opacity.value = reducedMotion ? 1 : withTiming(1, revealTiming);
    };
    void enter();
    return () => {
      cancelled = true;
      settleReadiness?.(null);
      if (ready.current === settleReadiness) ready.current = null;
    };
  }, [
    closing,
    depth,
    dimensions.height,
    dimensions.width,
    identity,
    opacity,
    reducedMotion,
    shown,
  ]);
  useEffect(() => {
    if (!closing) return;
    cancelAnimation(opacity);
    cancelAnimation(depth);
    if (reducedMotion || !shown) {
      finishVisual();
      return;
    }
    const done = (finished?: boolean) => {
      "worklet";
      if (finished) runOnJS(finishVisual)();
    };
    // The panel is the single exit owner, even during an interrupted entrance.
    panelProgress.value = withTiming(0, panelExitTiming, done);
    opacity.value = withTiming(0, panelExitTiming);
  }, [
    closing,
    depth,
    finishVisual,
    opacity,
    panelProgress,
    reducedMotion,
    shown,
  ]);
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") return;
      panelActive.value = false;
      cancelAnimation(panelProgress);
      cancelAnimation(wavePhase);
      cancelAnimation(waveStrength);
      cancelAnimation(opacity);
      cancelAnimation(depth);
      callbacks.current.onBackground();
      if (callbacks.current.closing) finishVisual();
      else {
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
    wavePhase,
    waveStrength,
  ]);

  const disabled = Boolean(pendingMode || closing);
  const close = props.onRequestClose;
  const singleMode = modes.length === 1;
  return (
    <Modal
      supportedOrientations={modalSupportedOrientations}
      transparent
      animationType="none"
      presentationStyle="overFullScreen"
      statusBarTranslucent
      navigationBarTranslucent
      hardwareAccelerated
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
                  : rgbaToken(colors.overlay.scrimRgb, 0.48),
              },
              bodyStyle,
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
            pointerEvents="box-none"
            style={[
              styles.host,
              { paddingTop: insets.top },
              insets.sidePadding ?? {
                paddingLeft: insets.left,
                paddingRight: insets.right,
              },
            ]}
          >
            <ScrollView
              scrollEnabled={!bookDragging}
              automaticallyAdjustContentInsets={false}
              pointerEvents="box-none"
              showsVerticalScrollIndicator={false}
              onScrollBeginDrag={() => {
                cancelAnimation(depth);
                depth.value = 1;
              }}
              contentContainerStyle={[
                styles.content,
                { paddingBottom: Math.max(bottomInset, spacingTokens.sm) },
              ]}
            >
              <Pressable
                accessible={false}
                onPress={close}
                style={StyleSheet.absoluteFill}
              />
              <Animated.View
                pointerEvents="box-none"
                style={[
                  styles.panel,
                  { top: panelTop, opacity: bookRowTop === null ? 0 : 1 },
                  panelStyle,
                ]}
                testID="book-mode-lower-panel"
              >
                <Svg
                  width="100%"
                  height={waveHeight}
                  viewBox={`0 0 ${panelWidth} ${waveHeight}`}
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
                    styles.panelFill,
                    { top: waveHeight - StyleSheet.hairlineWidth },
                  ]}
                />
              </Animated.View>
              <View
                accessible={false}
                pointerEvents="box-none"
                style={styles.bookRow}
                testID="book-mode-cover-row"
                onLayout={(event) => setBookRowTop(event.nativeEvent.layout.y)}
                accessibilityElementsHidden
                importantForAccessibility="no-hide-descendants"
              >
                <Animated.View
                  pointerEvents="none"
                  style={[
                    styles.bookShadow,
                    { width: layout.bookWidth * 1.16 },
                    shadowStyle,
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
                <View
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
                      interactionEnabled={
                        !disabled && artworkReadyIdentity === identity
                      }
                      onInteractionChange={handleBookInteraction}
                      onArtworkReady={(kind) => {
                        if (
                          !alive.current ||
                          currentIdentity.current !== identity
                        )
                          return;
                        artwork.current = { identity, kind };
                        setArtworkReadyIdentity(identity);
                        ready.current?.(kind);
                      }}
                    />
                  </Animated.View>
                </View>
              </View>
              <Animated.View
                key={`${identity}:${dimensions.fontScale}`}
                style={[styles.controls, bodyStyle, panelStyle]}
              >
                <Text
                  ref={heading}
                  accessible
                  accessibilityRole="header"
                  accessibilityLabel={item.title}
                  numberOfLines={3}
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
                    compactModeRow && styles.modeRow,
                    singleMode && styles.singleModes,
                  ]}
                >
                  {modes.map(([mode], index) => {
                    const blocked = isReadingModeBlockedByIndex(item, mode);
                    const opensPdf =
                      mode === "pdf" ||
                      (mode === "reading" &&
                        item.source_format?.trim().toLowerCase() === "pdf");
                    const label = opensPdf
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
                        ? SentenceStudyIcon
                        : mode.startsWith("audiobook")
                          ? Headphones
                          : mode === "pdf" || mode === "visual_reading"
                            ? Images
                            : BookOpen;
                    const primary = (singleMode || index === 0) && !blocked;
                    const foreground = primary
                      ? colors.action.primaryFg
                      : blocked || disabled
                        ? colors.text.secondary
                        : colors.text.primary;
                    return (
                      <View
                        key={mode}
                        style={[
                          styles.modeGroup,
                          compactModeRow && styles.rowModeGroup,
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
                            primary && styles.primaryMode,
                            (blocked || (disabled && pendingMode !== mode)) &&
                              styles.disabledMode,
                            pressed &&
                              (primary
                                ? styles.primaryPressed
                                : styles.secondaryPressed),
                          ]}
                          testID={`book-mode-action-${mode}`}
                        >
                          {pendingMode === mode ? (
                            <ActivityIndicator color={foreground} />
                          ) : (
                            <Icon size={18} color={foreground} />
                          )}
                          <Text
                            style={[styles.modeLabel, { color: foreground }]}
                          >
                            {label}
                          </Text>
                        </Pressable>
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
                {error ? (
                  <Text
                    accessibilityRole="alert"
                    accessibilityLiveRegion="assertive"
                    style={styles.error}
                  >
                    {formatMessage(error)}
                  </Text>
                ) : null}
              </Animated.View>
            </ScrollView>
          </View>
        </View>
      </GestureHandlerRootView>
    </Modal>
  );
}

const overlayStyles = createThemedStyles(({ colors }) => ({
  host: { flex: 1 },
  secondaryPressed: { backgroundColor: colors.surface.subtle },
  content: {
    paddingHorizontal: spacingTokens.xl,
    flexGrow: 1,
    justifyContent: "flex-end",
  },
  panel: { position: "absolute", left: 0, right: 0, bottom: 0 },
  panelFill: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: colors.surface.card,
  },
  bookShadow: {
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
  modes: {
    gap: spacingTokens.md,
    alignSelf: "center",
    width: "100%",
    maxWidth: 440,
  },
  modeRow: { flexDirection: "row", alignItems: "stretch" },
  modeGroup: { gap: spacingTokens.sm },
  rowModeGroup: { flex: 1, minWidth: 0 },
  singleModes: { maxWidth: 280 },
  disabledMode: { opacity: 0.5 },
  mode: {
    minHeight: 52,
    flexGrow: 1,
    borderRadius: radiusTokens.lg,
    backgroundColor: colors.surface.subtle,
    paddingVertical: spacingTokens.sm,
    paddingHorizontal: spacingTokens.md,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: spacingTokens.sm,
  },
  primaryMode: { backgroundColor: colors.action.primaryBg },
  primaryPressed: { backgroundColor: colors.action.primaryBgHover },
  modeLabel: {
    flexShrink: 1,
    fontSize: 14,
    lineHeight: 20,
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
  error: {
    color: colors.status.error,
    backgroundColor: colors.surface.card,
    borderRadius: radiusTokens.md,
    padding: spacingTokens.md,
    fontSize: 14,
    lineHeight: 20,
    textAlign: "center",
  },
}));
