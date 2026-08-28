export type LearningActivityLevel = 0 | 1 | 2 | 3 | 4;

export interface LearningActivityScale {
  mode: "empty" | "uniform" | "relative";
  thresholds: [number, number, number];
}

export const toLearningActivityMinutes = (totalSeconds: number): number =>
  Number.isFinite(totalSeconds)
    ? Math.max(0, Math.round(totalSeconds / 60))
    : 0;

const quantile = (sortedValues: number[], percentile: number): number => {
  const index = (sortedValues.length - 1) * percentile;
  const lowerIndex = Math.floor(index);
  const upperIndex = Math.ceil(index);
  const lower = sortedValues[lowerIndex] ?? 0;
  const upper = sortedValues[upperIndex] ?? lower;

  return lower + (upper - lower) * (index - lowerIndex);
};

export const buildLearningActivityScale = (
  dailyTotalsInSeconds: readonly number[],
): LearningActivityScale => {
  const activeMinutes = dailyTotalsInSeconds
    .map(toLearningActivityMinutes)
    .filter((minutes) => minutes > 0)
    .sort((left, right) => left - right);

  if (activeMinutes.length === 0) {
    return {
      mode: "empty",
      thresholds: [0, 0, 0],
    };
  }

  const minimumMinutes = activeMinutes[0] as number;
  const maximumMinutes = activeMinutes[activeMinutes.length - 1] as number;

  if (minimumMinutes === maximumMinutes) {
    return {
      mode: "uniform",
      thresholds: [maximumMinutes, maximumMinutes, maximumMinutes],
    };
  }

  const thirdThreshold = Math.min(
    maximumMinutes - 1,
    Math.round(quantile(activeMinutes, 0.75)),
  );
  const secondThreshold = Math.min(
    thirdThreshold,
    Math.round(quantile(activeMinutes, 0.5)),
  );
  const firstThreshold = Math.min(
    secondThreshold,
    Math.round(quantile(activeMinutes, 0.25)),
  );

  return {
    mode: "relative",
    thresholds: [firstThreshold, secondThreshold, thirdThreshold],
  };
};

export const getLearningActivityLevel = (
  totalSeconds: number,
  scale: LearningActivityScale,
): LearningActivityLevel => {
  const minutes = toLearningActivityMinutes(totalSeconds);
  if (minutes === 0) return 0;
  if (scale.mode !== "relative") return 4;

  const [firstThreshold, secondThreshold, thirdThreshold] = scale.thresholds;
  if (minutes <= firstThreshold) return 1;
  if (minutes <= secondThreshold) return 2;
  if (minutes <= thirdThreshold) return 3;
  return 4;
};
