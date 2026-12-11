import { useMemo, useRef, useState, type ReactNode } from "react";
import { Text, View } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Svg, {
  Circle,
  Line,
  Path,
  Rect,
  Text as SvgText,
} from "react-native-svg";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../../theme/mobileThemeContext";
import { styles } from "./styles";
import type { ClipLoop } from "./useSavedClipAudio";

// Collapse whole peak buckets (including the last one) to the actual screen
// width. Position never participates in this geometry; only the ink changes.
function waveformGeometry(peaks: Uint8Array, width: number, height: number) {
  const bars = Math.min(peaks.length, Math.max(1, Math.floor(width / 4.5)));
  const maximum = Math.max(1, ...peaks);
  let path = "";
  const ends = [0];
  for (let i = 0; i < bars; i++) {
    const end = Math.floor(((i + 1) * peaks.length) / bars);
    let peak = 0;
    for (let j = Math.floor((i * peaks.length) / bars); j < end; j++)
      peak = Math.max(peak, peaks[j]);
    const x = ((i + 0.5) * width) / bars;
    const half = Math.max(0.5, ((height - 14) * peak) / (2 * maximum));
    path += `M${x.toFixed(1)},${(height / 2 - half).toFixed(1)}v${(2 * half).toFixed(1)}`;
    ends.push(path.length);
  }
  return { path, ends, bars };
}

function hasHundredths(seconds: number) {
  return Math.round(seconds * 100) % 100 !== 0;
}

type Props = {
  duration: number;
  position: number;
  playing: boolean;
  disabled: boolean;
  height: number;
  onClockHeight: (height: number) => void;
  controls: ReactNode;
  label: string;
  peaks: Uint8Array | null;
  formatTime: (seconds: number, precise?: boolean) => string;
  onStep: (sign: -1 | 1) => void;
  loop: ClipLoop;
  formatValue: (seconds: number) => string;
  onTap: (to: number) => Promise<void>;
  onSeek: (to: number, resume: boolean) => Promise<void>;
};
export function ClipWaveform(props: Props) {
  const {
    position,
    duration,
    disabled,
    height,
    onClockHeight,
    controls,
    peaks,
    label,
    formatTime,
    formatValue,
    loop,
  } = props;
  const fine = loop.stage !== "off";
  const marking = loop.stage === "setA" || loop.stage === "setB";
  const { colors } = useMobileTheme(),
    st = useThemedStyles(styles);
  const [width, setWidth] = useState(0),
    [preview, setPreview] = useState<number | null>(null);
  const latest = useRef(props),
    wasPlaying = useRef(false),
    generation = useRef(0);
  latest.current = props;
  const canSeek = !disabled && duration > 0 && width > 0;
  const geometry = useMemo(
    () => (peaks && width > 0 ? waveformGeometry(peaks, width, height) : null),
    [peaks, width, height],
  );
  const gesture = useMemo(() => {
    const secondsAt = (x: number) =>
      Math.min(1, Math.max(0, x / width)) * duration;
    const commit = (x: number, tap: boolean) => {
      const to = secondsAt(x),
        token = ++generation.current;
      if (!tap) setPreview(to);
      const op = tap
        ? latest.current.onTap(to)
        : latest.current.onSeek(to, wasPlaying.current);
      void op.finally(() => {
        if (token === generation.current) setPreview(null);
      });
    };
    // A vertical swipe can still scroll the page. Native recognition separates
    // ordinary tap jitter from a deliberate horizontal scrub.
    const pan = Gesture.Pan()
      .withTestId("clip-wave-drag")
      .enabled(canSeek)
      .runOnJS(true)
      .activeOffsetX([-6, 6])
      .failOffsetY([-10, 10])
      .maxPointers(1)
      .onBegin(() => {
        wasPlaying.current = latest.current.playing;
        ++generation.current;
      })
      .onStart((e) => setPreview(secondsAt(e.x)))
      .onUpdate((e) => setPreview(secondsAt(e.x)))
      .onEnd((e, success) => {
        if (success) commit(e.x, false);
      })
      .onFinalize((_e, success) => {
        if (!success) setPreview(null);
      });
    const tap = Gesture.Tap()
      .withTestId("clip-wave-tap")
      .enabled(canSeek)
      .runOnJS(true)
      .maxDistance(8)
      .onEnd((e, success) => {
        if (success) commit(e.x, true);
      });
    return Gesture.Exclusive(pan, tap);
  }, [canSeek, duration, width]);
  const current = Math.min(duration, Math.max(0, preview ?? position));
  const elapsedText =
    !fine && preview !== null
      ? formatValue(preview)
      : formatTime(current, fine || (!props.playing && hasHundredths(current)));
  const durationText = formatTime(duration, fine || hasHundredths(duration));
  const fraction = duration > 0 ? current / duration : 0;
  const x = width * fraction;
  // Paint the same bars up to the head. A moving SVG clipPath can retain its
  // original bounds on Android even while the playhead and timestamp advance.
  const played = geometry
    ? geometry.path.slice(
        0,
        geometry.ends[Math.round(geometry.bars * fraction)],
      )
    : "";
  const headRadius = 4;
  const head = Math.min(Math.max(headRadius, x), width - headRadius);
  const axis = (time: number) =>
    Math.max(1, Math.min(width - 1, (width * time) / duration));
  const marker = (time: number, which: "A" | "B") => {
    const mx = axis(time);
    const y = which === "A" ? 0 : height - 15;
    const lx = Math.max(0, Math.min(width - 15, mx - 7.5));
    return (
      <>
        <Line
          x1={mx}
          x2={mx}
          y1={0}
          y2={height}
          stroke={colors.text.primary}
          strokeWidth={1.5}
          strokeDasharray="3 2"
        />
        <Rect
          x={lx}
          y={y}
          width={15}
          height={15}
          rx={3}
          fill={colors.action.primaryBg}
        />
        <SvgText
          x={lx + 7.5}
          y={y + 11.5}
          textAnchor="middle"
          fontSize={10}
          fontWeight="bold"
          fill={colors.action.primaryFg}
        >
          {which}
        </SvgText>
      </>
    );
  };
  return (
    <View>
      <View
        style={st.waveTimes}
        onLayout={({ nativeEvent: { layout } }) => onClockHeight(layout.height)}
      >
        <View style={st.clock}>
          <Text
            style={[st.clockText, st.elapsed]}
            numberOfLines={1}
            testID="local-time"
          >
            {elapsedText}
          </Text>
          <Text style={[st.clockText, st.duration]} numberOfLines={1}>
            / <Text>{durationText}</Text>
          </Text>
        </View>
        {controls}
      </View>
      <GestureDetector gesture={gesture}>
        <View
          testID="clip-waveform"
          collapsable={false}
          accessible
          accessibilityRole="adjustable"
          accessibilityLabel={label}
          accessibilityState={{ disabled: !canSeek }}
          accessibilityValue={{
            min: 0,
            max: Math.ceil(duration),
            now: Math.round(current),
            text: formatValue(current),
          }}
          accessibilityActions={[
            { name: "increment" },
            { name: "decrement" },
            ...(marking ? [{ name: "activate", label }] : []),
          ]}
          onAccessibilityAction={({ nativeEvent: { actionName } }) => {
            if (!canSeek) return;
            if (actionName === "increment" || actionName === "decrement")
              props.onStep(actionName === "increment" ? 1 : -1);
            else if (marking && actionName === "activate")
              void props.onTap(current);
          }}
          onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
          style={{ height }}
        >
          {width > 0 && (
            <Svg
              width={width}
              height={height}
              pointerEvents="none"
              accessible={false}
            >
              {loop.stage === "active" && (
                <Rect
                  x={axis(loop.a)}
                  y={0}
                  width={Math.max(0, axis(loop.b) - axis(loop.a))}
                  height={height}
                  fill={colors.text.primary}
                  opacity={0.13}
                />
              )}
              {geometry ? (
                <>
                  <Path
                    d={geometry.path}
                    stroke={colors.text.primary}
                    strokeWidth={1.6}
                    opacity={0.72}
                    strokeLinecap="round"
                  />
                  {played !== "" && (
                    <Path
                      d={played}
                      stroke={colors.text.primary}
                      strokeWidth={1.6}
                      strokeLinecap="round"
                    />
                  )}
                </>
              ) : (
                <Line
                  x1={0}
                  x2={width}
                  y1={height / 2}
                  y2={height / 2}
                  stroke={colors.border.default}
                />
              )}
              <Line
                x1={head}
                x2={head}
                y1={headRadius}
                y2={height - 2}
                stroke={colors.text.primary}
                strokeWidth={3.5}
                strokeLinecap="round"
              />
              <Circle
                cx={head}
                cy={headRadius}
                r={headRadius}
                fill={colors.text.primary}
              />
              {(loop.stage === "setB" || loop.stage === "active") &&
                marker(loop.a, "A")}
              {loop.stage === "active" && marker(loop.b, "B")}
            </Svg>
          )}
        </View>
      </GestureDetector>
    </View>
  );
}
