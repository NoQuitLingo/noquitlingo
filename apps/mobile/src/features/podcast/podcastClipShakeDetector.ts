import type { PodcastClipShakeStrength } from "@lumoralingo/shared";
import type { AccelerometerMeasurement } from "expo-sensors";

const GENTLE_PEAK_G = 0.5;
const FIRM_PEAK_G = 4.5;
const PEAK_STEP_G = (FIRM_PEAK_G - GENTLE_PEAK_G) / 4; // Four steps from level 1 to 5.
const SHAKE_WINDOW_MS = 320;
const MAX_SAMPLE_GAP_MS = 80;
const GRAVITY_FILTER_MS = 400;
const GRAVITY_BAND_G = 0.12;
const PHASE_MIN_G = 0.4;
const BRAKING_FRACTION = 0.6;
const DIRECTION_COSINE = 0.5;

type Vector = Pick<AccelerometerMeasurement, "x" | "y" | "z">;
type MotionPhase = {
  startedAt: number;
  peak: Vector;
  peakG: number;
  sustained: boolean;
  outsideGravityBand: boolean;
};

function dot(a: Vector, b: Vector) {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

export function createPodcastClipShakeDetector(
  strength: PodcastClipShakeStrength,
) {
  const threshold = GENTLE_PEAK_G + (strength - 1) * PEAK_STEP_G;
  let gravity: Vector | undefined;
  let lastAt = -Infinity;
  let phase: MotionPhase | undefined;
  let previous: MotionPhase | undefined;
  const endPhase = () => {
    if (phase?.sustained) previous = phase;
    phase = undefined;
  };

  return ({ x, y, z, timestamp }: AccelerometerMeasurement) => {
    const at = timestamp * 1000;
    const elapsed = at - lastAt;
    if (elapsed <= 0) return false;
    lastAt = at;
    // A tilt can move the gravity vector without changing its length (~1 g).
    const outsideGravityBand =
      Math.abs(Math.hypot(x, y, z) - 1) > GRAVITY_BAND_G;
    if (!gravity || elapsed > MAX_SAMPLE_GAP_MS) {
      gravity = outsideGravityBand ? undefined : { x, y, z };
      phase = previous = undefined;
      return false;
    }

    const motion = { x: x - gravity.x, y: y - gravity.y, z: z - gravity.z };
    // Don't let a strong pulse bias the gravity estimate and invent a rebound.
    if (!outsideGravityBand) {
      const weight = elapsed / (GRAVITY_FILTER_MS + elapsed);
      gravity.x += motion.x * weight;
      gravity.y += motion.y * weight;
      gravity.z += motion.z * weight;
    }

    const magnitude = Math.hypot(motion.x, motion.y, motion.z);
    if (magnitude < PHASE_MIN_G) {
      endPhase();
      return false;
    }

    if (
      !phase ||
      dot(phase.peak, motion) < DIRECTION_COSINE * phase.peakG * magnitude
    ) {
      endPhase();
      phase = {
        startedAt: at,
        peak: motion,
        peakG: magnitude,
        sustained: false,
        outsideGravityBand,
      };
      return false;
    }

    // Require adjacent aligned samples on both sides, not a spike and its rebound.
    phase.sustained = true;
    phase.outsideGravityBand ||= outsideGravityBand;
    if (magnitude > phase.peakG) {
      phase.peak = motion;
      phase.peakG = magnitude;
    }
    // Strength sets the required force, not the timing. Either phase can supply
    // the peak; the other still needs enough force to be a deliberate reversal.
    if (
      !previous ||
      at - previous.startedAt > SHAKE_WINDOW_MS ||
      Math.max(phase.peakG, previous.peakG) < threshold ||
      Math.min(phase.peakG, previous.peakG) < threshold * BRAKING_FRACTION ||
      !(phase.outsideGravityBand || previous.outsideGravityBand) ||
      dot(phase.peak, previous.peak) >
        -DIRECTION_COSINE * phase.peakG * previous.peakG
    ) {
      return false;
    }
    phase = previous = undefined;
    return true;
  };
}
