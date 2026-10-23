import { useEffect, useState } from "react";

export function StatsMetricValue({
  value,
  format,
  visitKey,
  entered,
  reducedMotion,
}: {
  value: number | null;
  format: (value: number) => string;
  visitKey: string;
  entered: boolean;
  reducedMotion: boolean;
}) {
  const [reading, setReading] = useState({ visitKey, target: value, value: 0 });
  useEffect(() => {
    if (value === null || !entered || reducedMotion) return;
    // Consume the same Web-target token as the graph CSS, not RN output.
    const duration = getComputedStyle(document.documentElement)
      .getPropertyValue("--motion-duration-splash")
      .trim();
    const durationMs =
      Number.parseFloat(duration) * (duration.endsWith("ms") ? 1 : 1000) * 2;
    let frame = 0;
    let start: number | undefined;
    const tick = (now: number) => {
      start ??= now;
      const progress =
        durationMs > 0 ? Math.min(1, (now - start) / durationMs) : 1;
      setReading({
        visitKey,
        target: value,
        value: value * (1 - (1 - progress) ** 3),
      });
      if (progress < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [entered, reducedMotion, value, visitKey]);
  const label = value === null ? "—" : format(value);
  const displayed =
    value === null || reducedMotion
      ? value
      : reading.visitKey === visitKey && reading.target === value
        ? reading.value
        : 0;
  return (
    <span className="tabular-nums" aria-label={label} aria-live="off">
      {displayed === null ? "—" : format(displayed)}
    </span>
  );
}
