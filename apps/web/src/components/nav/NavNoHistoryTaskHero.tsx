import {
  ArrowRight,
  ArrowUpRight,
  Headphones,
  Radio,
} from "lucide-react";

interface NavNoHistoryTaskHeroProps {
  onStartReading: () => void;
  onStartPodcast: () => void;
  onStartAudiobook: () => void;
  onOpenReadingOptions: () => void;
  onOpenPodcastOptions: () => void;
  onOpenAudiobookOptions: () => void;
}

export default function NavNoHistoryTaskHero({
  onStartReading,
  onStartPodcast,
  onStartAudiobook,
  onOpenReadingOptions,
  onOpenPodcastOptions,
  onOpenAudiobookOptions,
}: NavNoHistoryTaskHeroProps) {
  return (
    <div
      data-home-state="no-history"
      className="rounded-[2rem] border border-border bg-bg-surface/95 p-5 shadow-xl backdrop-blur-xl sm:p-7 lg:p-8"
    >
      <div className="grid gap-4 lg:grid-cols-[1.1fr_0.9fr] lg:gap-5">
        <section
          data-intent-group="start"
          className="rounded-3xl border border-border-default bg-bg-surface/90 p-5 sm:p-6"
        >
          <h3 className="mt-2 text-2xl font-bold tracking-tight text-text-primary sm:text-3xl">
            Start your first 5-minute session
          </h3>
          <p className="mt-2 max-w-xl text-sm text-text-secondary sm:text-base">
            One click opens the actual learning workspace. No setup wall.
          </p>

          <p className="mt-5 text-[11px] font-semibold uppercase tracking-wider text-text-muted">
            Guide only
          </p>
          <ol className="mt-2 flex flex-wrap items-center gap-2 text-sm text-text-secondary">
            <li className="inline-flex items-center gap-2 rounded-full border border-border-default bg-bg-elevated/70 px-3 py-1.5">
              <span className="font-semibold text-text-muted">1</span>
              <span>Choose source</span>
            </li>
            <li className="inline-flex items-center gap-2 rounded-full border border-border-default bg-bg-elevated/70 px-3 py-1.5">
              <span className="font-semibold text-text-muted">2</span>
              <span>Pick mode</span>
            </li>
            <li className="inline-flex items-center gap-2 rounded-full border border-border-default bg-bg-elevated/70 px-3 py-1.5">
              <span className="font-semibold text-text-muted">3</span>
              <span>Start session</span>
            </li>
          </ol>

          <p className="mt-4 text-xs font-semibold uppercase tracking-wider text-text-primary">
            Quick actions
          </p>
          <div className="mt-2 grid gap-2 sm:grid-cols-3">
            <button
              type="button"
              onClick={onStartReading}
              className="inline-flex items-center justify-center gap-2 rounded-2xl bg-accent-primary px-4 py-3 text-sm font-semibold text-text-inverse transition hover:opacity-90"
            >
              Start Reading
              <ArrowRight className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={onStartPodcast}
              className="inline-flex items-center justify-center gap-2 rounded-2xl border border-border-default bg-bg-elevated px-4 py-3 text-sm font-semibold text-text-secondary"
            >
              Start Podcast
            </button>
            <button
              type="button"
              onClick={onStartAudiobook}
              className="inline-flex items-center justify-center gap-2 rounded-2xl border border-border-default bg-bg-elevated px-4 py-3 text-sm font-semibold text-text-secondary"
            >
              Start Audiobook
            </button>
          </div>
        </section>

        <section
          data-intent-group="discover"
          className="rounded-3xl border border-border-default bg-bg-surface/90 p-4 sm:p-5"
        >
          <p className="mb-3 text-xs font-semibold uppercase tracking-wider text-text-muted">
            Discover sources first
          </p>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 lg:grid-cols-1">
            <button
              type="button"
              onClick={onOpenReadingOptions}
              className="group rounded-2xl border border-border-default bg-bg-elevated/85 p-4 text-left transition hover:border-accent-primary/35"
            >
              <p className="inline-flex items-center gap-1 text-sm font-semibold text-text-primary">
                Discover Reading Sources
                <ArrowUpRight className="h-3.5 w-3.5" />
              </p>
              <p className="mt-1 text-xs text-text-muted">
                Find reading sources
              </p>
            </button>

            <button
              type="button"
              onClick={onOpenPodcastOptions}
              className="group rounded-2xl border border-border-default bg-bg-elevated/85 p-4 text-left transition hover:border-accent-primary/35"
            >
              <p className="inline-flex items-center gap-2 text-sm font-semibold text-text-primary">
                <Radio className="h-4 w-4" />
                Discover Podcasts
                <ArrowUpRight className="h-3.5 w-3.5" />
              </p>
              <p className="mt-1 text-xs text-text-muted">
                Discover new channels
              </p>
            </button>

            <button
              type="button"
              onClick={onOpenAudiobookOptions}
              className="group rounded-2xl border border-border-default bg-bg-elevated/85 p-4 text-left transition hover:border-accent-primary/35"
            >
              <p className="inline-flex items-center gap-2 text-sm font-semibold text-text-primary">
                <Headphones className="h-4 w-4" />
                Discover Audiobooks
                <ArrowUpRight className="h-3.5 w-3.5" />
              </p>
              <p className="mt-1 text-xs text-text-muted">
                Browse audiobook sources
              </p>
            </button>
          </div>
        </section>
      </div>
    </div>
  );
}
