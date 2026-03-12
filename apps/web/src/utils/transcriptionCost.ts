export const ALIYUN_TRANSCRIPTION_PRICE_PER_SECOND_CNY = 0.00022;

interface TranscriptionPricingSettings {
  transcriptionRemoteEnabled?: boolean;
  transcriptionRemoteProvider?: "custom" | "aliyun_official" | "faster_whisper";
}

function shouldShowAliyunEstimate(
  settings?: TranscriptionPricingSettings,
): boolean {
  return (
    Boolean(settings?.transcriptionRemoteEnabled) &&
    settings?.transcriptionRemoteProvider === "aliyun_official"
  );
}

function estimateAliyunCost(durationSeconds?: number | null): number | null {
  if (!durationSeconds || durationSeconds <= 0) {
    return null;
  }

  return durationSeconds * ALIYUN_TRANSCRIPTION_PRICE_PER_SECOND_CNY;
}

function formatEstimatedCny(cost: number): string {
  if (cost >= 1) {
    return `¥${cost.toFixed(2)}`;
  }
  if (cost >= 0.1) {
    return `¥${cost.toFixed(3)}`;
  }
  return `¥${cost.toFixed(4)}`;
}

export function withAliyunCostEstimate(
  baseTitle: string,
  durationSeconds: number | null | undefined,
  settings?: TranscriptionPricingSettings,
): string {
  if (!shouldShowAliyunEstimate(settings)) {
    return baseTitle;
  }

  const estimatedCost = estimateAliyunCost(durationSeconds);
  if (estimatedCost === null) {
    return `${baseTitle} (Aliyun estimate unavailable: unknown duration)`;
  }

  return `${baseTitle} (Aliyun est. ${formatEstimatedCny(estimatedCost)})`;
}
