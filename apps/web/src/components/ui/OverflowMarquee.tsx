import { useLayoutEffect, useRef, useState, type CSSProperties } from "react";

/** Measured title scrolling shared by Podcast and the native-hosted PDF reader.
 * CSS owns the loop and reduced-motion fallback; focus allows manual scrolling. */
export function OverflowMarquee({
  text,
  label,
  testId,
  textClassName = "",
}: {
  text: string;
  label?: string;
  testId?: string;
  textClassName?: string;
}) {
  const viewportRef = useRef<HTMLSpanElement>(null);
  const trackRef = useRef<HTMLSpanElement>(null);
  const [distance, setDistance] = useState(0);
  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    const track = trackRef.current;
    if (!viewport || !track) return;
    viewport.scrollLeft = 0;
    const measure = () =>
      setDistance(
        Math.max(0, Math.ceil(track.scrollWidth - viewport.clientWidth)),
      );
    measure();
    window.addEventListener("resize", measure);
    const observer =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(measure);
    observer?.observe(viewport);
    observer?.observe(track);
    return () => {
      window.removeEventListener("resize", measure);
      observer?.disconnect();
    };
  }, [text]);
  const overflowing = distance > 1;
  const style = overflowing
    ? ({
        "--podcast-title-scroll-distance": `-${distance}px`,
        "--podcast-title-scroll-duration": `${Math.round(Math.max(8, Math.min(28, 6 + distance / 14)) * 10) / 10}s`,
      } as CSSProperties)
    : undefined;
  return (
    <span
      ref={viewportRef}
      data-testid={testId}
      data-player-title-scroll
      data-overflowing={overflowing ? "true" : "false"}
      tabIndex={0}
      aria-label={label}
      title={text}
      className="no-scrollbar block w-full min-w-0 max-w-full overflow-x-auto overscroll-x-contain whitespace-nowrap focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-action-primary-bg"
    >
      <span
        ref={trackRef}
        data-testid={testId ? `${testId}-track` : undefined}
        className={`block w-max min-w-full whitespace-nowrap ${textClassName} ${overflowing ? "podcast-title-marquee" : ""}`}
        style={style}
      >
        {text}
      </span>
    </span>
  );
}
