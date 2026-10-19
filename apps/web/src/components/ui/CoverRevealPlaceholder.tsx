import "./coverReveal.css";

/** The surrounding cover-reveal-boundary reads CachedImage's native readiness.
 * No timers, duplicate loading state, or additional image requests are needed. */
export function CoverRevealPlaceholder() {
  return (
    <span
      aria-hidden="true"
      data-cover-reveal-placeholder
      className="pointer-events-none absolute inset-0 bg-surface-subtle"
    />
  );
}
