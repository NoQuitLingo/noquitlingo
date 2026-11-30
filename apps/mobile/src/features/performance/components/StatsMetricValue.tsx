import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Text } from "react-native";
import { useI18n } from "@lumoralingo/i18n/react";
import {
  cancelAnimation,
  Easing,
  ReduceMotion,
  useAnimatedReaction,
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
  const number = useSharedValue(value ?? 0);
  const hasEntered = useSharedValue(false);
  const [reading, setReading] = useState({ target: value, value });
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
        number.value = target ?? 0;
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
        if (target !== previous?.target) {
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
      number.value = withTiming(
        target,
        {
          duration: motionTokens.duration.splash * 2,
          easing: Easing.out(Easing.cubic),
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
  const displayed = reading.target === value ? reading.value : value;
  return (
    <Text
      numberOfLines={1}
      accessibilityLabel={label}
      style={{ fontVariant: ["tabular-nums"] }}
      className="text-center text-base font-mono font-bold leading-tight text-text-primary"
    >
      {format(displayed)}
    </Text>
  );
});
