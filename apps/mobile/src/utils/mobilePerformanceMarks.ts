export function markMobilePerformance(name: string): void {
  const mark = globalThis.performance?.mark;
  if (typeof mark !== "function") return;

  mark.call(globalThis.performance, name);
}

export function measureMobilePerformance(
  name: string,
  startMark: string,
  endMark: string,
): void {
  const measure = globalThis.performance?.measure;
  if (typeof measure !== "function") return;

  try {
    measure.call(globalThis.performance, name, startMark, endMark);
  } catch {
    // Marks are best-effort diagnostic data.
  }
}
