import { useLayoutEffect, useRef } from "react";

/** Keep the viewed section in place while a different period's projection arrives. */
export function useStatsScrollContinuity(scopeKey: string) {
  const scrollRef = useRef<HTMLElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const anchor = useRef<{ section: HTMLElement; top: number } | null>(null);

  const restore = () => {
    const scroll = scrollRef.current;
    const saved = anchor.current;
    if (!scroll || !saved || !saved.section.isConnected) return;
    const top =
      saved.section.getBoundingClientRect().top -
      scroll.getBoundingClientRect().top;
    scroll.scrollTop += top - saved.top;
  };

  const capture = () => {
    const scroll = scrollRef.current;
    const content = contentRef.current;
    anchor.current = null;
    if (!scroll || !content || scroll.scrollTop <= 0) return;
    const frame = scroll.getBoundingClientRect();
    const sections = Array.from(
      content.querySelectorAll<HTMLElement>("[data-stats-section]"),
    );
    const section = sections.find(
      (element) => element.getBoundingClientRect().bottom > frame.top + 64,
    );
    if (!section) return;
    anchor.current = {
      section,
      top: section.getBoundingClientRect().top - frame.top,
    };
    // A shorter pending shell must not clamp scrollTop before the real data lands.
    content.style.minHeight = `${scroll.scrollHeight}px`;
  };

  useLayoutEffect(() => {
    const scroll = scrollRef.current;
    const content = contentRef.current;
    if (!scroll || !content) return;
    anchor.current = null;
    content.style.minHeight = "";
    scroll.scrollTop = 0;
    const release = () => {
      anchor.current = null;
      content.style.minHeight = "";
    };
    // New user intent wins over restoration, but programmatic scroll events do not.
    const releaseOnKey = (event: KeyboardEvent) => {
      if (
        [
          "ArrowDown",
          "ArrowUp",
          "PageDown",
          "PageUp",
          "Home",
          "End",
          " ",
        ].includes(event.key)
      )
        release();
    };
    scroll.addEventListener("wheel", release, { passive: true });
    scroll.addEventListener("touchstart", release, { passive: true });
    scroll.addEventListener("pointerdown", release);
    scroll.addEventListener("keydown", releaseOnKey);
    const observer =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(restore);
    observer?.observe(content);
    content
      .querySelectorAll("[data-stats-section]")
      .forEach((section) => observer?.observe(section));
    return () => {
      observer?.disconnect();
      scroll.removeEventListener("wheel", release);
      scroll.removeEventListener("touchstart", release);
      scroll.removeEventListener("pointerdown", release);
      scroll.removeEventListener("keydown", releaseOnKey);
    };
  }, [scopeKey]);

  // Apply before paint as well as after delayed chart/label layouts.
  useLayoutEffect(restore);
  return { scrollRef, contentRef, capture };
}
