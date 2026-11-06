import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  type ReactNode,
} from "react";
import {
  Easing,
  useAnimatedReaction,
  useDerivedValue,
  useFrameCallback,
  useSharedValue,
  type FrameInfo,
  type SharedValue,
} from "react-native-reanimated";

const ORBIT_MS = 2800;
const PULSE_MS = 2400;
// Both phases meet here, so wrapping the clock changes neither presentation.
const CYCLE_MS = 16800;
const easeInOut = Easing.bezierFn(0.42, 0, 0.58, 1);

type CoverClock = {
  elapsed: SharedValue<number>;
  acquire: () => () => void;
};
const CoverClockContext = createContext<CoverClock | null>(null);

/** Keep this above recycled/loading rows, not inside a keyed card. Nested
 * providers reuse that clock; standalone previews get their own clock. */
export function BookCoverAnimationProvider({
  children,
}: {
  children: ReactNode;
}) {
  const clock = useContext(CoverClockContext);
  return clock ? children : <CoverClockProvider>{children}</CoverClockProvider>;
}

function CoverClockProvider({ children }: { children: ReactNode }) {
  const elapsed = useSharedValue(0);
  const tick = useCallback(
    ({ timeSincePreviousFrame }: FrameInfo) => {
      "worklet";
      elapsed.value =
        (elapsed.value + (timeSincePreviousFrame ?? 0)) % CYCLE_MS;
    },
    [elapsed],
  );
  const frame = useFrameCallback(tick, false);
  const consumers = useRef(0);
  const acquire = useCallback(() => {
    consumers.current += 1;
    if (consumers.current === 1) frame.setActive(true);
    return () => {
      consumers.current -= 1;
      if (consumers.current === 0) frame.setActive(false);
    };
  }, [frame]);
  const clock = useMemo(() => ({ elapsed, acquire }), [elapsed, acquire]);
  return (
    <CoverClockContext.Provider value={clock}>
      {children}
    </CoverClockContext.Provider>
  );
}

/** A finished/hidden card freezes its phase while other covers can run on.
 * readElapsed also seeds native mounts: a new derived value's JS snapshot may
 * already be stale by the time its view is inserted and its mapper starts. */
export function useBookCoverAnimation(running: boolean) {
  const clock = useContext(CoverClockContext);
  if (!clock) throw new Error("Book covers require an animation provider");
  const { elapsed, acquire } = clock;
  const frozen = useSharedValue<number | null>(null);
  useAnimatedReaction(
    () => running,
    (active) => {
      frozen.value = active ? null : elapsed.value;
    },
    [running],
  );
  useEffect(() => {
    if (running) return acquire();
  }, [acquire, running]);
  const readElapsed = useCallback(() => {
    "worklet";
    return frozen.value ?? elapsed.value;
  }, [elapsed, frozen]);
  const phase = useDerivedValue(readElapsed);
  return { elapsed: phase, readElapsed };
}

export function getBookCoverRotation(elapsed: number) {
  "worklet";
  return ((elapsed % ORBIT_MS) / ORBIT_MS) * 360;
}

export function getBookCoverPulse(elapsed: number, index: number) {
  "worklet";
  const phase = ((elapsed + index * 450) % PULSE_MS) / PULSE_MS;
  const strength =
    phase <= 0.45
      ? easeInOut(phase / 0.45)
      : 1 - easeInOut((phase - 0.45) / 0.55);
  return {
    opacity: 0.25 + 0.65 * strength,
    scale: 0.8 + 0.2 * strength,
  };
}
