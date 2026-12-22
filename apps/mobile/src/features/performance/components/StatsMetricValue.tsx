import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { ChromeText as Text } from "../../../components/ui/ChromeText";
import { useI18n } from "@noquitlingo/i18n/react";
import {
  cancelAnimation,
  Easing,
  ReduceMotion,
  useAnimatedReaction,
  useReducedMotion,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { motionTokens } from "../../../styles/tokens";
import type { StatsWidgetAppearance } from "../useStatsWidgetVisibility";

type MetricKind = "duration" | "words" | "count" | "rate";

/** Only this small text leaf rerenders while a real, loaded value counts up. */
export const StatsMetricValue = memo(function StatsMetricValue({
  value,
  kind,
  entrance,
  active,
}: {
  active: boolean;
  value: number | null;
  kind: MetricKind;
  entrance: StatsWidgetAppearance;
}) {
  const { formatter } = useI18n();
  const { visible } = entrance;
  // Visibility is measured after the tab paints. Start at the entrance
  // value, not the final total followed by a backwards jump to zero.
  const reduceMotion = useReducedMotion();
  const number = useSharedValue(0);
  const hasEntered = useSharedValue(false);
  const [reading, setReading] = useState({ target: value, value: 0 });
  const mounted = useRef(true);
  const latestValue = useRef(value);
  useLayoutEffect(() => {
    latestValue.current = value;
  }, [value]);
  const publish = useCallback((target: number, next: number) => {
    if (!mounted.current || latestValue.current !== target) return;
    setReading((current) =>
      current.target === target && current.value === next
        ? current
        : { target, value: next },
    );
  }, []);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      cancelAnimation(number);
    };
  }, [number]);

  useAnimatedReaction(
    () => ({ active, visible: visible.value, target: value }),
    (input, previous) => {
      const target = input.target;
      if (!input.active) {
        hasEntered.value = false;
        cancelAnimation(number);
        number.value = 0;
        return;
      }
      if (target === null) {
        cancelAnimation(number);
        number.value = 0;
        return;
      }
      if (!input.visible) {
        // Finish an entrance offscreen. A genuinely changed hidden value can
        // settle immediately, but scrolling/foregrounding never re-arms it.
        if (hasEntered.value && target !== previous?.target) {
          cancelAnimation(number);
          number.value = target;
        }
        return;
      }
      const entering = !hasEntered.value;
      if (!entering && target === previous?.target) return;
      hasEntered.value = true;
      cancelAnimation(number);
      if (entering) number.value = 0;
      // A frame timestamp can precede the start of a newly mounted clock.
      // Bound progress, not the metric: totals can also animate downward.
      const ease = Easing.out(Easing.cubic);
      number.value = withTiming(
        target,
        {
          duration: motionTokens.duration.splash * 2,
          easing: (progress) => ease(Math.max(0, Math.min(1, progress))),
          reduceMotion: ReduceMotion.System,
        },
        (finished) => {
          if (finished) scheduleOnRN(publish, target, target);
        },
      );
    },
    [active, hasEntered, number, publish, value, visible],
  );
  const precision = kind === "rate" ? 100 : 1;
  useAnimatedReaction(
    () => Math.round(number.value * precision) / precision,
    (next, previous) => {
      if (value !== null && next !== previous)
        scheduleOnRN(publish, value, next);
    },
    [number, precision, publish, value],
  );

  const format = useCallback(
    (amount: number | null) => {
      if (amount === null) return "—";
      if (kind === "duration")
        return formatter.formatDuration(amount, {
          maxUnits: 2,
          unitDisplay: "narrow",
        });
      if (kind === "words")
        return formatter.formatNumber(amount, {
          notation: "compact",
          maximumFractionDigits: 1,
        });
      if (kind === "rate")
        return formatter.formatNumber(amount, {
          style: "percent",
          maximumFractionDigits: 0,
        });
      return formatter.formatNumber(amount);
    },
    [formatter, kind],
  );
  const label = useMemo(() => format(value), [format, value]);
  // Late frames for an obsolete target never display in place of newer data.
  const displayed =
    reduceMotion || value === null
      ? value
      : reading.target === value
        ? reading.value
        : reading.target === null
          ? 0
          : value;
  return (
    <Text
      numberOfLines={1}
      adjustsFontSizeToFit
      minimumFontScale={0.75}
      accessibilityLabel={label}
      style={{ fontVariant: ["tabular-nums"] }}
      className="text-center text-base font-mono font-bold leading-tight text-text-primary"
    >
      {format(displayed)}
    </Text>
  );
});
