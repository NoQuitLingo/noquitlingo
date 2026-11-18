export default function PodcastBackgroundAmbience() {
  return (
    <>
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0"
        data-testid="podcast-background-ambience"
        style={{
          backgroundImage:
            "radial-gradient(circle at 10% 10%, rgb(var(--color-action-secondary-bg-rgb) / 0.08), transparent 40%), radial-gradient(circle at 90% 0%, rgb(var(--color-action-primary-bg-rgb) / 0.08), transparent 35%)",
        }}
      />
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 opacity-[0.04]"
        style={{
          backgroundImage: `linear-gradient(color-mix(in srgb, var(--color-border-hover) 12%, transparent) 1px, transparent 1px), linear-gradient(90deg, color-mix(in srgb, var(--color-border-hover) 12%, transparent) 1px, transparent 1px)`,
          backgroundSize: "80px 80px",
        }}
      />
    </>
  );
}
