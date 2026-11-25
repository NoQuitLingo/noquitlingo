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

function hasShakeStrength(
  a: MotionPhase,
  b: MotionPhase,
  threshold: number,
  gravityKnown: boolean,
) {
  let stronger = Math.max(a.peakG, b.peakG);
  let weaker = Math.min(a.peakG, b.peakG);
  if (!gravityKnown) {
    // On foreground return the first sample may already be part of the push.
    // Don't guess a gravity direction: subtract its largest plausible magnitude.
    // The separation of the two peaks cancels a common gravity vector, so at
    // least one motion peak must also be at least half that distance.
    const span = Math.hypot(
      a.peak.x - b.peak.x,
      a.peak.y - b.peak.y,
      a.peak.z - b.peak.z,
    );
    stronger = Math.max(stronger - (1 + GRAVITY_BAND_G), span / 2);
    weaker -= 1 + GRAVITY_BAND_G;
  }
  return stronger >= threshold && weaker >= threshold * BRAKING_FRACTION;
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
    if (elapsed > MAX_SAMPLE_GAP_MS) {
      gravity = undefined;
      phase = previous = undefined;
    }
    if (!gravity && !outsideGravityBand) {
      gravity = { x, y, z };
      // Never pair a raw phase with one measured relative to gravity.
      phase = previous = undefined;
      return false;
    }

    const motion = gravity
      ? { x: x - gravity.x, y: y - gravity.y, z: z - gravity.z }
      : { x, y, z };
    // Don't let a strong pulse bias the gravity estimate and invent a rebound.
    if (gravity && !outsideGravityBand) {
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
      !hasShakeStrength(phase, previous, threshold, gravity !== undefined) ||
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
