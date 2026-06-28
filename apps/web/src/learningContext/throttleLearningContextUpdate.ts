export function shouldPublishLearningContextUpdate(
  previousSignature: string | undefined,
  nextSignature: string,
  nowMs: number,
  lastPublishedAtMs: number,
  minIntervalMs: number,
): boolean {
  if (previousSignature !== nextSignature) return true;
  return nowMs - lastPublishedAtMs >= minIntervalMs;
}
