import { ArrowRight, ArrowUpRight, Compass } from "lucide-react";

interface NavNoHistoryTaskHeroProps {
  onStartReading: () => void;
  onStartPodcast: () => void;
  onStartAudiobook: () => void;
  onOpenDiscover: () => void;
}

export default function NavNoHistoryTaskHero({
  onStartReading,
  onStartPodcast,
  onStartAudiobook,
  onOpenDiscover,
}: NavNoHistoryTaskHeroProps) {
  return (
    <div
      data-home-state="no-history"
      className="rounded-[2rem] border border-border bg-surface-card/95 p-5 shadow-xl backdrop-blur-xl sm:p-7 lg:p-8"
    >
      <div className="grid gap-4 lg:grid-cols-[1.1fr_0.9fr] lg:gap-5">
        <section
          data-intent-group="start"
          className="p-0 sm:rounded-3xl sm:border sm:border-border-default sm:bg-surface-card/90 sm:p-6"
        >
          <h3 className="mt-2 text-2xl font-bold tracking-tight text-text-primary sm:text-3xl">
            Start your first 5-minute session
          </h3>
          <p className="mt-2 max-w-xl text-sm text-text-secondary sm:text-base">
            One click opens the actual learning workspace. No setup wall.
          </p>

          <p className="mt-4 text-xs font-semibold uppercase tracking-wider text-text-primary">
            Quick actions
          </p>
          <div className="mt-2 grid gap-2 sm:grid-cols-3">
            <button
              type="button"
              onClick={onStartReading}
              className="inline-flex items-center justify-center gap-2 rounded-2xl bg-action-primary-bg px-4 py-3.5 text-sm font-semibold text-text-inverse transition hover:opacity-90"
            >
              Start Reading
              <ArrowRight className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={onStartPodcast}
              className="inline-flex items-center justify-center gap-2 rounded-2xl border border-border-default bg-surface-raised/75 px-4 py-2.5 text-sm font-medium text-text-secondary"
            >
              Start Podcast
            </button>
            <button
              type="button"
              onClick={onStartAudiobook}
              className="inline-flex items-center justify-center gap-2 rounded-2xl border border-border-default bg-surface-raised/75 px-4 py-2.5 text-sm font-medium text-text-secondary"
            >
              Start Audiobook
            </button>
          </div>
        </section>

        <section
          data-intent-group="discover"
          className="p-0 sm:rounded-3xl sm:border sm:border-border-default sm:bg-surface-card/90 sm:p-5"
        >
          <p className="mb-3 text-xs font-semibold uppercase tracking-wider text-text-muted">
            Discover sources first
          </p>
          <button
            type="button"
            onClick={onOpenDiscover}
            className="group w-full rounded-2xl border border-border-default bg-surface-raised/85 px-4 py-3 text-left transition hover:border-action-primary-bg/35"
          >
            <p className="inline-flex items-center gap-1.5 text-sm font-semibold text-text-primary">
              <Compass className="h-4 w-4" />
              Find something to learn
              <ArrowUpRight className="h-3.5 w-3.5" />
            </p>
            <p className="mt-1 text-xs text-text-muted">
              Explore reading, podcasts, and audiobooks
            </p>
          </button>
        </section>
      </div>
    </div>
  );
}
