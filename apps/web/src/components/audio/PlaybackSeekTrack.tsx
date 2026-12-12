const THUMB_SIZE = 12;

/** Shared visuals for the native range and the mini-player's click-to-seek slider. */
export function PlaybackSeekTrack({
  progressPercent,
  scrubbing = false,
  animateProgress = false,
}: {
  progressPercent: number;
  scrubbing?: boolean;
  animateProgress?: boolean;
}) {
  // Keep the entire handle inside the player, including at either endpoint.
  const scale = scrubbing ? 1.2 : 1;
  const radius = (THUMB_SIZE * scale) / 2;
  return (
    <div
      aria-hidden="true"
      dir="ltr"
      className="pointer-events-none absolute inset-0 flex items-center"
    >
      <div className="absolute inset-x-0 h-[3px] rounded-full bg-border-default" />
      <div
        className={`relative h-[4px] rounded-full bg-action-primary-bg ${animateProgress ? "motion-safe:transition-[width] duration-100 ease-linear" : ""}`}
        style={{
          width: `clamp(${radius}px, ${progressPercent}%, calc(100% - ${radius}px))`,
        }}
      >
        <div
          className="absolute left-full top-1/2 rounded-full bg-action-primary-bg motion-safe:transition-transform duration-100"
          style={{
            width: THUMB_SIZE,
            height: THUMB_SIZE,
            transform: `translate(-50%, -50%) scale(${scale})`,
          }}
        />
      </div>
    </div>
  );
}
