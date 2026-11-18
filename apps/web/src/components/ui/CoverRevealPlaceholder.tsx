import "./coverReveal.css";

/** Non-Home library covers share Four Points + Soft Hinge by default.
 * The surrounding cover-reveal-boundary reads CachedImage's native readiness;
 * Home keeps its separate skeletons and does not use this reveal path. */
export function CoverRevealPlaceholder({
  variant = "book",
}: {
  variant?: "default" | "book";
}) {
  return (
    <span
      aria-hidden="true"
      data-cover-reveal-placeholder
      data-cover-reveal-variant={variant}
      className="pointer-events-none absolute inset-0 bg-surface-subtle"
    >
      {variant === "book" ? (
        <span className="cover-reveal-points">
          <span className="cover-reveal-point" />
          <span className="cover-reveal-point" />
          <span className="cover-reveal-point" />
          <span className="cover-reveal-point" />
        </span>
      ) : null}
    </span>
  );
}
