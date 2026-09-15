import { useLayoutEffect, useRef, type ReactNode } from "react";

/** The reader keeps one viewport size. Its scrollable content consumes the
 * inherited inset once; hiding chrome must never resize or re-anchor that reader. */
export function CollapsibleReaderChrome({
  hidden,
  children,
}: {
  hidden: boolean;
  children: ReactNode;
}) {
  const slotRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const owner = slotRef.current?.parentElement;
    const content = contentRef.current;
    if (!owner || !content) return;
    const previous = owner.style.getPropertyValue("--reader-chrome-height");
    const measure = () => {
      owner.style.setProperty(
        "--reader-chrome-height",
        `${content.offsetHeight}px`,
      );
    };
    measure();
    const observer =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(measure);
    observer?.observe(content);
    window.addEventListener("resize", measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", measure);
      if (previous) owner.style.setProperty("--reader-chrome-height", previous);
      else owner.style.removeProperty("--reader-chrome-height");
    };
  }, []);
  return (
    <div ref={slotRef} className="relative z-[60] h-0 min-w-0 shrink-0">
      <div
        ref={contentRef}
        data-reader-chrome={hidden ? "collapsed" : "visible"}
        aria-hidden={hidden || undefined}
        inert={hidden}
        className="absolute inset-x-0 min-w-0 transition-[top,visibility] duration-200 motion-reduce:transition-none"
        style={{
          // Position, not layout height. Unlike transform this also preserves
          // AppTopNav's viewport-fixed mobile navigation containing block.
          top: hidden ? "calc(-1 * var(--reader-chrome-height, 0px))" : 0,
          visibility: hidden ? "hidden" : "visible",
          pointerEvents: hidden ? "none" : undefined,
        }}
      >
        {children}
      </div>
    </div>
  );
}
