import {
  createContext,
  memo,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { I18nManager, StyleSheet, View, type LayoutChangeEvent } from "react-native";
import Animated, {
  cancelAnimation,
  Easing,
  ReduceMotion,
  runOnUI,
  useAnimatedReaction,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
  type SharedValue,
} from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { Defs, LinearGradient, Rect, Stop, Svg } from "react-native-svg";
import { motionTokens, rgbaToken } from "../../../styles/tokens";
import { useMobileTheme } from "../../../theme/mobileThemeContext";
import {
  useStatsWidgetVisibility,
  type StatsWidgetViewport,
} from "../useStatsWidgetVisibility";

type ChartReveal = {
  progress: SharedValue<number>;
  settled: boolean;
  setPlotReady: (plot: object, ready: boolean | null) => void;
};
const nativeOnly = { cssInterop: false } as const;
// Soften a few columns at once without animating every bar or heatmap cell.
const REVEAL_FEATHER_WIDTH = 64;
const ChartRevealContext = createContext<ChartReveal | null>(null);

/** Enter once per active period visit; scrolling only gates the first start. */
export function StatsChartReveal({
  children,
  testID,
  active,
  ...viewport
}: StatsWidgetViewport & {
  children: ReactNode;
  testID: string;
}) {
  const { ref, onLayout, visible, appearance } = useStatsWidgetVisibility({
    ...viewport,
    active,
  });
  const progress = useSharedValue(0);
  const plotsReady = useSharedValue(false);
  const startedAppearance = useSharedValue(-1);
  const [animation, setAnimation] = useState({
    appearance: 0,
    complete: false,
  });
  const mounted = useRef(true);
  const beginReveal = useCallback((version: number) => {
    if (mounted.current)
      setAnimation((current) =>
        version > current.appearance
          ? { appearance: version, complete: false }
          : current,
      );
  }, []);
  const finishReveal = useCallback((version: number) => {
    if (mounted.current)
      setAnimation((current) =>
        version === current.appearance && !current.complete
          ? { ...current, complete: true }
          : current,
      );
  }, []);
  const clearReveal = useCallback((version: number) => {
    if (mounted.current)
      setAnimation((current) =>
        version === current.appearance && current.complete
          ? { ...current, complete: false }
          : current,
      );
  }, []);
  const plots = useRef(new Map<object, boolean>());
  const setPlotReady = useCallback(
    (plot: object, ready: boolean | null) => {
      if (ready === null) plots.current.delete(plot);
      else plots.current.set(plot, ready);
      plotsReady.value =
        plots.current.size > 0 && [...plots.current.values()].every(Boolean);
    },
    [plotsReady],
  );
  useAnimatedReaction(
    () => ({
      active,
      visible: visible.value,
      appearance: appearance.value,
      ready: plotsReady.value,
    }),
    (input) => {
      if (!input.active) {
        cancelAnimation(progress);
        progress.value = 0;
        if (startedAppearance.value >= 0)
          scheduleOnRN(clearReveal, startedAppearance.value);
        startedAppearance.value = -1;
        return;
      }
      // A parent layout is not proof that the graph has committed. In a cold
      // render the whole animation could otherwise finish behind opacity: 0.
      // Once started, finish even offscreen and keep the committed result.
      // A vertical scroll or app foreground is not a new period visit.
      if (!input.visible || !input.ready || startedAppearance.value >= 0)
        return;
      startedAppearance.value = input.appearance;
      cancelAnimation(progress);
      progress.value = 0;
      scheduleOnRN(beginReveal, input.appearance);
    },
    [
      active,
      appearance,
      beginReveal,
      clearReveal,
      plotsReady,
      progress,
      startedAppearance,
      visible,
    ],
  );
  useLayoutEffect(() => {
    if (!active || !animation.appearance || animation.complete) return;
    // Reattach the animated styles in a React commit before starting their UI
    // clock. Cold rendering must not consume the reveal while still hidden.
    runOnUI((version: number) => {
      "worklet";
      if (startedAppearance.value !== version) return;
      progress.value = withTiming(
        1,
        {
          duration: motionTokens.duration.splash * 2,
          easing: Easing.out(Easing.cubic),
          reduceMotion: ReduceMotion.System,
        },
        (finished) => {
          if (finished) scheduleOnRN(finishReveal, version);
        },
      );
    })(animation.appearance);
  }, [active, animation, finishReveal, progress, startedAppearance]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      cancelAnimation(progress);
    };
  }, [progress]);
  const reveal = useMemo(
    () => ({ progress, settled: animation.complete, setPlotReady }),
    [animation.complete, progress, setPlotReady],
  );

  return (
    <ChartRevealContext.Provider value={reveal}>
      <View
        {...nativeOnly}
        ref={ref}
        collapsable={false}
        onLayout={onLayout}
        testID={testID}
      >
        {children}
      </View>
    </ChartRevealContext.Provider>
  );
}

/** Opt only the graph into the wipe, never its text, axes labels or legend. */
export function StatsChartRevealPlot({
  children,
  testID,
  ready = true,
  reservedHeight,
  maskHeight,
  staticLeftInset = 0,
}: {
  children: ReactNode;
  testID: string;
  ready?: boolean;
  reservedHeight?: number;
  /** Restrict the wipe to bottom-aligned cells, leaving month labels static. */
  maskHeight?: number;
  /** Leave the visible weekday labels outside the wipe. */
  staticLeftInset?: number;
}) {
  const reveal = useContext(ChartRevealContext);
  return reveal ? (
    <AnimatedPlot
      reveal={reveal}
      testID={testID}
      ready={ready}
      reservedHeight={reservedHeight}
      maskHeight={maskHeight}
      staticLeftInset={staticLeftInset}
    >
      {children}
    </AnimatedPlot>
  ) : (
    <>{children}</>
  );
}

function AnimatedPlot({
  children,
  testID,
  ready,
  reservedHeight,
  maskHeight,
  staticLeftInset,
  reveal: { progress, setPlotReady, settled },
}: {
  children: ReactNode;
  testID: string;
  ready: boolean;
  reservedHeight?: number;
  maskHeight?: number;
  staticLeftInset: number;
  reveal: ChartReveal;
}) {
  const width = useSharedValue(0);
  const [laidOut, setLaidOut] = useState(false);
  const plot = useRef({}).current;
  useLayoutEffect(() => () => setPlotReady(plot, null), [plot, setPlotReady]);
  useLayoutEffect(() => {
    setPlotReady(plot, ready && laidOut);
  }, [laidOut, plot, ready, setPlotReady]);
  const onLayout = useCallback(
    (event: LayoutChangeEvent) => {
      width.value = event.nativeEvent.layout.width;
      setLaidOut(event.nativeEvent.layout.width > 0);
    },
    [width],
  );
  return (
    <View
      {...nativeOnly}
      onLayout={onLayout}
      testID={testID}
      style={[styles.clip, { minHeight: reservedHeight }]}
    >
      {children}
      {!settled ? (
        <PlotMask
          testID={`${testID}-mask`}
          progress={progress}
          width={width}
          height={maskHeight}
          left={staticLeftInset}
        />
      ) : null}
    </View>
  );
}

// Native layout and a fresh snapshot may update the plot mid-reveal. Keep the
// animated host out of those React commits: Fabric must not reapply its initial
// starting transform and cover an animation that is already running (or finishing).
const PlotMask = memo(function PlotMask({
  testID,
  progress,
  width,
  height,
  left,
}: {
  testID: string;
  progress: SharedValue<number>;
  width: SharedValue<number>;
  height?: number;
  left: number;
}) {
  const { colors } = useMobileTheme();
  const gradientId = useId();
  const surface = rgbaToken(colors.surface.cardRgb, 1);
  const rtl = I18nManager.isRTL;
  const maskStyle = useAnimatedStyle(() => ({
    transform: [
      {
        translateX: (rtl ? -1 : 1) * (
          (Math.max(0, width.value - left) + REVEAL_FEATHER_WIDTH) *
            progress.value -
          REVEAL_FEATHER_WIDTH
        ),
      },
    ],
  }));
  return (
    <View
      {...nativeOnly}
      pointerEvents="none"
      accessible={false}
      importantForAccessibility="no-hide-descendants"
      testID={`${testID}-clip`}
      style={[styles.maskClip, { height: height ?? "100%", left }]}
    >
      <Animated.View
        {...nativeOnly}
        testID={testID}
        style={[styles.mask, maskStyle]}
      >
        <Svg width={REVEAL_FEATHER_WIDTH} height="100%">
          <Defs>
            <LinearGradient id={gradientId} x1={rtl ? "1" : "0"} y1="0" x2={rtl ? "0" : "1"} y2="0">
              <Stop offset="0" stopColor={surface} stopOpacity={0} />
              <Stop offset="0.25" stopColor={surface} stopOpacity={0.15} />
              <Stop offset="0.75" stopColor={surface} stopOpacity={0.85} />
              <Stop offset="1" stopColor={surface} stopOpacity={1} />
            </LinearGradient>
          </Defs>
          <Rect width="100%" height="100%" fill={`url(#${gradientId})`} />
        </Svg>
        <View
          {...nativeOnly}
          style={[styles.solidMask, { backgroundColor: surface }]}
        />
      </Animated.View>
    </View>
  );
});

const styles = StyleSheet.create({
  clip: { overflow: "hidden" },
  // One cover per viewport, not animated wrappers on every virtualized week.
  // Removing it on completion also prevents stale Fabric styles hiding cells.
  // Clip the feather to the graph so it never fades static weekday labels.
  maskClip: { position: "absolute", right: 0, bottom: 0, overflow: "hidden" },
  mask: { ...StyleSheet.absoluteFill, right: -REVEAL_FEATHER_WIDTH },
  solidMask: { ...StyleSheet.absoluteFill, left: REVEAL_FEATHER_WIDTH },
});
