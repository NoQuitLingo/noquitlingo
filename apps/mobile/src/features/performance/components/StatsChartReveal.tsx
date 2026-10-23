import {
  createContext,
  memo,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { StyleSheet, View, type LayoutChangeEvent } from "react-native";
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
const ChartRevealContext = createContext<ChartReveal | null>(null);

/** One viewport-owned reveal clock; labels and details remain ordinary content. */
export function StatsChartReveal({
  children,
  testID,
  ...viewport
}: StatsWidgetViewport & {
  children: ReactNode;
  testID: string;
}) {
  const { ref, onLayout, visible, appearance } =
    useStatsWidgetVisibility(viewport);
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
      visible: visible.value,
      appearance: appearance.value,
      ready: plotsReady.value,
    }),
    (input) => {
      if (!input.visible) {
        cancelAnimation(progress);
        progress.value = 0;
        if (startedAppearance.value >= 0)
          scheduleOnRN(clearReveal, startedAppearance.value);
        startedAppearance.value = -1;
        return;
      }
      // A parent layout is not proof that the graph has committed. In a cold
      // render the whole animation could otherwise finish behind opacity: 0.
      if (!input.ready || startedAppearance.value === input.appearance) return;
      startedAppearance.value = input.appearance;
      cancelAnimation(progress);
      progress.value = 0;
      scheduleOnRN(beginReveal, input.appearance);
    },
    [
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
    if (!animation.appearance || animation.complete) return;
    // Reattach the animated styles in a React commit before starting their UI
    // clock. Cold rendering must not consume the reveal while still hidden.
    runOnUI((version: number) => {
      "worklet";
      if (!visible.value || appearance.value !== version) return;
      progress.value = withTiming(
        1,
        {
          duration: motionTokens.duration.splash * 2,
          easing: Easing.inOut(Easing.cubic),
          reduceMotion: ReduceMotion.System,
        },
        (finished) => {
          if (finished) scheduleOnRN(finishReveal, version);
        },
      );
    })(animation.appearance);
  }, [animation, appearance, finishReveal, progress, visible]);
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
// translateX: 0 and cover an animation that is already running (or finishing).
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
  const maskStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: width.value * progress.value }],
  }));
  return (
    <Animated.View
      {...nativeOnly}
      pointerEvents="none"
      accessible={false}
      importantForAccessibility="no-hide-descendants"
      testID={testID}
      style={[
        styles.mask,
        {
          height: height ?? "100%",
          left,
          backgroundColor: rgbaToken(colors.surface.cardRgb, 1),
        },
        maskStyle,
      ]}
    />
  );
});

const styles = StyleSheet.create({
  clip: { overflow: "hidden" },
  // One cover per viewport, not animated wrappers on every virtualized week.
  // Removing it on completion also prevents stale Fabric styles hiding cells.
  mask: { position: "absolute", right: 0, bottom: 0 },
});
