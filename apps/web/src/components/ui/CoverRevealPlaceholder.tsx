import "./coverReveal.css";

/** The surrounding cover-reveal-boundary reads CachedImage's native readiness.
 * No timers, duplicate loading state, or additional image requests are needed. */
export function CoverRevealPlaceholder() {
  return (
    <span
      aria-hidden="true"
      data-cover-reveal-placeholder
      className="pointer-events-none absolute inset-0 flex flex-col justify-center gap-2 bg-surface-raised p-4"
    >
      <span className="h-2 w-[72%] rounded bg-surface-subtle" />
      <span className="h-2 w-[48%] rounded bg-surface-subtle" />
      <span className="absolute bottom-5 start-4 h-1.5 w-[30%] rounded bg-surface-subtle" />
    </span>
  );
}
