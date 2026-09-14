import type { ReactNode } from "react";

export function CollapsibleReaderChrome({
  hidden,
  children,
}: {
  hidden: boolean;
  children: ReactNode;
}) {
  return (
    <div
      data-reader-chrome={hidden ? "collapsed" : "visible"}
      aria-hidden={hidden || undefined}
      inert={hidden}
      className="relative z-[60] grid shrink-0 transition-[grid-template-rows] duration-200 motion-reduce:transition-none"
      style={{ gridTemplateRows: hidden ? "0fr" : "1fr" }}
    >
      <div
        className={`min-h-0 ${hidden ? "overflow-hidden" : "overflow-visible"}`}
      >
        {children}
      </div>
    </div>
  );
}
