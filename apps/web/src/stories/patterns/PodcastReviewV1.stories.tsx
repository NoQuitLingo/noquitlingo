import { useEffect, useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { BackArrowIcon } from "../../components/ui/DirectionalIcons";
import {
  Bookmark,
  CheckCircle2,
  Flag,
  Headphones,
  Pause,
  Play,
  RotateCcw,
  SkipBack,
  SkipForward,
} from "lucide-react";
import { MemoryRouter } from "react-router-dom";

import {
  PodcastClipButton,
  PodcastClipPlan,
  PodcastClipReviewCard,
  PodcastReviewInventorySummary,
  type PodcastClipCoverage,
  type PodcastClipPlanSaveState,
} from "../../components/podcast/PodcastReviewClipSurfaces";
import { StudyBasketPanel } from "../../views/player/PlayerPanels";
import PlayerToolbar from "../../views/player/PlayerToolbar";
import { ReviewModeNavigator } from "../../views/reviewWorkspace/ReviewModeNavigator";
import type { ReviewWorkspaceData } from "../../views/reviewWorkspace/workspaceData";

const meta = {
  title: "Patterns/Web/Podcast Review V1",
  parameters: {
    layout: "fullscreen",
    docs: {
      description: {
        component:
          "Interactive, fixture-only product review for Podcast clips. It reuses the real player toolbar, Study Basket drawer, Review navigation, and generated design tokens without calling an API or media service.",
      },
    },
  },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

const noop = () => {};

const reviewData: ReviewWorkspaceData = {
  sentence: {
    dueCount: 12,
    items: [
      {
        id: 1,
        sentence_text: "The rhythm gives you the clue.",
        source_id: "storybook:sentence",
      },
    ],
  },
  reading: {
    dueCount: 0,
    totalCount: 8,
    items: [],
  },
  podcast: {
    dueCount: 6,
    newCount: 11,
    pendingSyncCount: 3,
    uploadFailedCount: 0,
    totalCount: 24,
    items: [
      {
        id: 31,
        title: "Why spoken English feels fast",
        subtitle: "Clear Speech Lab",
        content_scope_id: "storybook:podcast:fast-speech",
        current_stage: 1,
        next_due_at: "2026-08-29T18:00:00Z",
      },
    ],
  },
};

const studyBasketItems = {
  lookupItems: [
    {
      key: "lookup-1",
      kind: "phrase" as const,
      text: "predict the reduced sounds",
      sentence:
        "The meaning survives because listeners predict the reduced sounds from rhythm and context.",
      sentenceIndex: 18,
      sourceId: "storybook:podcast:episode-1",
      count: 2,
    },
  ],
  bookmarkedSentences: [
    {
      key: "sentence-1",
      sentence:
        "Replaying a short phrase can be more useful than slowing the whole episode.",
      sentenceIndex: 19,
      sourceId: "storybook:podcast:episode-1",
    },
  ],
  sortedUnclearMarks: [
    {
      key: "unclear-1",
      sentence:
        "The meaning survives because listeners predict the reduced sounds from rhythm and context.",
      sentenceIndex: 18,
      sourceId: "storybook:podcast:episode-1",
      markedAtTime: 1122,
      startTime: 1118,
      endTime: 1130,
      markCount: 2,
      jumpCount: 4,
      lastMarkedAt: "2026-08-29T18:00:00Z",
      autoReplayCountUsed: 2,
    },
  ],
};

function PlayerHeader() {
  return (
    <header className="relative z-20 shrink-0 border-b border-border-default bg-surface-canvas/90 pt-px backdrop-blur-xl">
      <div className="mx-auto flex max-w-4xl items-center gap-3 px-3 py-2.5 sm:px-4 sm:py-3">
        <button
          type="button"
          aria-label="Back"
          className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-border bg-surface-card text-text-muted transition-colors hover:bg-surface-raised hover:text-text-primary"
        >
          <BackArrowIcon className="h-4 w-4" />
        </button>
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-base font-medium text-text-primary sm:text-lg">
            Why spoken English feels fast
          </h1>
          <p className="truncate text-[11px] text-text-secondary sm:text-xs">
            Clear Speech Lab
          </p>
        </div>
      </div>
    </header>
  );
}

function SmallIconButton({
  label,
  children,
  active = false,
  onClick,
}: {
  label: string;
  children: React.ReactNode;
  active?: boolean;
  onClick?: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={active || undefined}
      onClick={onClick}
      className={`inline-flex h-10 w-10 items-center justify-center rounded-xl border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-action-primary-bg/45 ${
        active
          ? "border-action-primary-bg/40 bg-action-primary-bg/10 text-action-primary-bg"
          : "border-border bg-surface-card text-text-muted hover:bg-surface-raised hover:text-text-primary"
      }`}
    >
      {children}
    </button>
  );
}

function PlayerTransport({
  playing,
  onTogglePlay,
}: {
  playing: boolean;
  onTogglePlay: () => void;
}) {
  return (
    <footer className="relative z-20 shrink-0 border-t border-border bg-surface-card/95 px-4 py-3 backdrop-blur-xl">
      <div className="mx-auto grid max-w-4xl grid-cols-[1fr_auto_1fr] items-center gap-3">
        <span className="font-mono text-[10px] text-text-muted">
          18:42 / 42:10
        </span>
        <div className="flex items-center gap-3">
          <button
            type="button"
            aria-label="Back 10 seconds"
            className="text-text-secondary"
          >
            <SkipBack className="h-5 w-5" />
          </button>
          <button
            type="button"
            aria-label={playing ? "Pause" : "Play"}
            onClick={onTogglePlay}
            className="inline-flex h-12 w-12 items-center justify-center rounded-full bg-text-primary text-text-inverse shadow-soft"
          >
            {playing ? (
              <Pause className="h-5 w-5 fill-current" />
            ) : (
              <Play className="ml-0.5 h-5 w-5 fill-current" />
            )}
          </button>
          <button
            type="button"
            aria-label="Forward 10 seconds"
            className="text-text-secondary"
          >
            <SkipForward className="h-5 w-5" />
          </button>
        </div>
        <span className="justify-self-end rounded-lg border border-border bg-surface-canvas px-2 py-1 font-mono text-[10px] text-text-secondary">
          1×
        </span>
      </div>
    </footer>
  );
}

function IntensiveListeningFixture() {
  const [focusListening, setFocusListening] = useState(false);
  const [playing, setPlaying] = useState(true);
  const [clipped, setClipped] = useState(false);
  const [toastVisible, setToastVisible] = useState(false);
  const [coachmarkVisible, setCoachmarkVisible] = useState(true);

  const toggleClip = () => {
    setClipped((value) => !value);
    setToastVisible(true);
    setCoachmarkVisible(false);
  };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (
        event.key.toLowerCase() !== "c" ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        target?.matches("input, textarea, select, [contenteditable='true']")
      ) {
        return;
      }
      event.preventDefault();
      toggleClip();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  return (
    <div className="relative flex h-screen min-h-[680px] flex-col overflow-hidden bg-surface-canvas">
      <PlayerHeader />
      <PlayerToolbar
        sourceType="podcast"
        focusListening={focusListening}
        onSetFocusListening={setFocusListening}
        subtitleOffsetLabel="0.00s"
        subtitleOffsetStepSeconds={0.25}
        onAdjustSubtitleOffset={noop}
        onResetSubtitleOffset={noop}
        showSessionSettings={false}
        onToggleSessionSettings={noop}
        showHotkeyHelp={false}
        onToggleHotkeyHelp={noop}
        keymapMode="standard"
        onSetKeymapMode={noop}
        focusReplayNotice={null}
      />

      <main className="mx-auto flex min-h-0 w-full max-w-4xl flex-1 flex-col justify-center overflow-y-auto px-4 py-6 sm:px-6">
        {focusListening ? (
          <section className="mx-auto w-full max-w-2xl rounded-[2rem] border border-border bg-surface-card px-5 py-8 text-center shadow-card sm:px-8 sm:py-10">
            <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-text-muted">
              18:38 · Transcript hidden
            </p>
            <h2 className="mt-3 text-2xl font-semibold text-text-primary sm:text-3xl">
              Listen before reading
            </h2>
            <div
              className="mx-auto mt-8 flex h-20 max-w-sm items-center justify-center gap-1"
              aria-hidden="true"
            >
              {[34, 58, 82, 44, 92, 66, 38, 76, 50, 86, 62, 30].map(
                (height, index) => (
                  <span
                    key={`${height}-${index}`}
                    className="w-1.5 rounded-full bg-action-primary-bg/65"
                    style={{ height: `${height}%` }}
                  />
                ),
              )}
            </div>
            <div className="mt-8 flex items-center justify-center gap-2">
              <SmallIconButton label="Mark unclear">
                <Flag className="h-[18px] w-[18px]" />
              </SmallIconButton>
              <SmallIconButton label="Save sentence">
                <Bookmark className="h-[18px] w-[18px]" />
              </SmallIconButton>
              <PodcastClipButton
                clipped={clipped}
                onToggle={toggleClip}
                showCoachmark={coachmarkVisible}
              />
            </div>
          </section>
        ) : (
          <section className="mx-auto w-full max-w-3xl space-y-2">
            <div className="grid grid-cols-[3.25rem_minmax(0,1fr)_auto] items-start gap-3 rounded-2xl px-3 py-4 text-text-secondary">
              <time className="pt-1 font-mono text-[10px]">18:31</time>
              <p className="text-base leading-7">
                Native speakers do not pronounce every word with equal weight.
              </p>
              <span className="h-10 w-10" />
            </div>
            <div className="grid grid-cols-[3.25rem_minmax(0,1fr)_auto] items-start gap-3 rounded-2xl border border-action-primary-bg/25 bg-action-primary-bg/5 px-3 py-4 shadow-sm">
              <time className="pt-1 font-mono text-[10px] text-action-primary-bg">
                18:38
              </time>
              <p className="text-lg font-medium leading-8 text-text-primary sm:text-xl">
                The meaning survives because listeners predict the reduced
                sounds from rhythm and context.
              </p>
              <div className="flex items-center gap-1">
                <SmallIconButton label="Save sentence">
                  <Bookmark className="h-[18px] w-[18px]" />
                </SmallIconButton>
                <PodcastClipButton
                  clipped={clipped}
                  onToggle={toggleClip}
                  showCoachmark={coachmarkVisible}
                />
              </div>
            </div>
            <div className="grid grid-cols-[3.25rem_minmax(0,1fr)_auto] items-start gap-3 rounded-2xl px-3 py-4 text-text-secondary">
              <time className="pt-1 font-mono text-[10px]">18:46</time>
              <p className="text-base leading-7">
                Replaying a short phrase can be more useful than slowing the
                whole episode.
              </p>
              <span className="h-10 w-10" />
            </div>
          </section>
        )}
      </main>

      <PlayerTransport
        playing={playing}
        onTogglePlay={() => setPlaying((value) => !value)}
      />

      {toastVisible ? (
        <div className="fixed bottom-20 left-1/2 z-[70] flex -translate-x-1/2 items-center gap-3 rounded-2xl border border-border bg-surface-inverse px-4 py-3 text-sm text-text-inverse shadow-xl">
          <CheckCircle2 className="h-4 w-4" />
          <span>{clipped ? "Clip added" : "Clip removed"}</span>
          <button
            type="button"
            onClick={() => {
              setClipped((value) => !value);
              setToastVisible(false);
            }}
            className="font-semibold underline underline-offset-4"
          >
            Undo
          </button>
        </div>
      ) : null}
    </div>
  );
}

function ClipPlanFixture({
  totalCandidates = 34,
}: {
  totalCandidates?: number;
}) {
  const [coverage, setCoverage] = useState<PodcastClipCoverage>(1);
  const [saveState, setSaveState] = useState<PodcastClipPlanSaveState>("idle");

  useEffect(() => {
    if (saveState !== "saving") return;
    const timer = window.setTimeout(() => setSaveState("saved"), 650);
    return () => window.clearTimeout(timer);
  }, [saveState]);

  return (
    <div className="relative flex h-screen min-h-[700px] flex-col overflow-hidden bg-surface-canvas">
      <PlayerHeader />
      <PlayerToolbar
        sourceType="podcast"
        focusListening={false}
        onSetFocusListening={noop}
        subtitleOffsetLabel="0.00s"
        subtitleOffsetStepSeconds={0.25}
        onAdjustSubtitleOffset={noop}
        onResetSubtitleOffset={noop}
        showSessionSettings={false}
        onToggleSessionSettings={noop}
        showHotkeyHelp={false}
        onToggleHotkeyHelp={noop}
        keymapMode="standard"
        onSetKeymapMode={noop}
        focusReplayNotice={null}
      />
      <main className="min-h-0 flex-1 overflow-hidden px-4 py-8 lg:pe-80">
        <div className="mx-auto max-w-2xl space-y-3 opacity-45">
          {[0, 1, 2, 3, 4].map((index) => (
            <div
              key={index}
              className="h-20 rounded-2xl border border-border bg-surface-card"
            />
          ))}
        </div>
      </main>
      <PlayerTransport playing={false} onTogglePlay={noop} />

      <StudyBasketPanel
        showStudySidebarDesktop
        showStudySidebarMobile
        openStudySidebarMobile={noop}
        setShowStudySidebarDesktop={noop}
        closeStudySidebarMobile={noop}
        lastJumpPosition={{ time: 1122, segmentIndex: 18 }}
        returnToLastJumpPosition={noop}
        {...studyBasketItems}
        removeLookupItem={noop}
        removeBookmarkedSentence={noop}
        focusTranscriptRevealOnDemand
        revealedUnclearKeys={new Set(["unclear-1"])}
        playUnclearMark={noop}
        incrementUnclearMarkJump={noop}
        removeUnclearMark={noop}
        toggleRevealUnclearSentence={noop}
        jumpToSentence={noop}
        defaultUnclearMarkRewindSeconds={4}
        selectedStudyBasketItemKey="unclear:unclear-1"
        selectStudyBasketItem={noop}
        activeSegmentIndex={18}
        currentTime={1122}
        podcastReviewActionSlot={
          <PodcastClipPlan
            totalCandidates={totalCandidates}
            manualClipCount={3}
            coverage={coverage}
            onCoverageChange={(nextCoverage) => {
              setCoverage(nextCoverage);
              setSaveState("idle");
            }}
            saveState={saveState}
            onSave={() => setSaveState("saving")}
          />
        }
      />

      {saveState === "saved" ? (
        <div className="fixed bottom-5 start-5 z-[70] flex items-center gap-2 rounded-xl border border-border bg-surface-inverse px-4 py-3 text-sm text-text-inverse shadow-xl">
          <CheckCircle2 className="h-4 w-4" />
          Saved. Audio will prepare in the background.
        </div>
      ) : null}
    </div>
  );
}

function ReviewHomeFixture() {
  const [preparationDetailsVisible, setPreparationDetailsVisible] =
    useState(false);
  const [lastAction, setLastAction] = useState<"due" | "new" | null>(null);

  return (
    <MemoryRouter initialEntries={["/review?tab=podcast"]}>
      <div className="relative flex h-screen min-h-[700px] flex-col overflow-hidden bg-surface-canvas text-text-primary">
        <div className="pointer-events-none absolute inset-0 bg-gradient-to-b from-surface-raised via-surface-canvas to-surface-canvas" />
        <main className="relative z-10 flex min-h-0 flex-1 flex-col overflow-hidden px-4 py-4 md:px-8 md:py-8">
          <div className="mx-auto flex min-h-full w-full max-w-6xl flex-1 flex-col">
            <ReviewModeNavigator
              activeMode="podcast"
              data={reviewData}
              statusByMode={{ podcast: "6 due · 18 new" }}
            />

            <section className="mx-auto mt-4 grid min-h-0 w-full max-w-5xl flex-1 items-center gap-6 overflow-y-auto px-1 py-5 lg:grid-cols-[minmax(0,1fr)_24rem] lg:px-4">
              <div className="relative mx-auto flex aspect-[4/5] w-full max-w-[25rem] items-center justify-center overflow-hidden rounded-[1.35rem] border border-border-default bg-gradient-to-br from-status-warning-fg/20 via-surface-card to-action-secondary-bg/20 shadow-card">
                <div className="absolute inset-0 bg-gradient-to-t from-surface-inverse/45 via-transparent to-surface-raised/20" />
                <div className="relative flex flex-col items-center text-center">
                  <span className="inline-flex h-16 w-16 items-center justify-center rounded-[1.5rem] border border-border bg-surface-card/85 text-text-primary shadow-soft backdrop-blur-xl">
                    <Headphones className="h-7 w-7" />
                  </span>
                  <p className="mt-5 max-w-64 font-serif text-3xl font-semibold leading-tight text-text-primary">
                    Why spoken English feels fast
                  </p>
                  <p className="mt-3 text-xs font-semibold uppercase tracking-[0.16em] text-text-secondary">
                    Clear Speech Lab
                  </p>
                </div>
                <span className="absolute end-3 top-3 rounded-full border border-border bg-surface-card/85 px-3 py-1 text-[10px] font-semibold uppercase tracking-wide text-text-primary backdrop-blur-xl">
                  Podcast Review
                </span>
              </div>

              <div className="w-full max-w-xl text-start">
                <div className="inline-flex items-center gap-2 rounded-full border border-border bg-surface-card/80 px-3 py-1 text-[11px] font-semibold uppercase tracking-[0.18em] text-text-muted backdrop-blur-xl">
                  <Headphones className="h-3.5 w-3.5" />
                  Listening review
                </div>
                <h1 className="mt-4 text-3xl font-semibold leading-tight tracking-tight text-text-primary md:text-4xl">
                  Podcast Review
                </h1>
                <p className="mt-3 text-sm leading-6 text-text-secondary md:text-base">
                  Review what is due, or start any new clips when you want more.
                </p>
                <PodcastReviewInventorySummary
                  dueCount={6}
                  readyCount={18}
                  pendingSyncCount={2}
                  syncDetailsVisible={preparationDetailsVisible}
                  onToggleSyncDetails={() =>
                    setPreparationDetailsVisible((visible) => !visible)
                  }
                  onStartDue={() => setLastAction("due")}
                  onStartNew={() => setLastAction("new")}
                />
              </div>
            </section>
          </div>
        </main>

        {lastAction ? (
          <div className="fixed bottom-5 left-1/2 z-30 flex -translate-x-1/2 items-center gap-2 rounded-xl border border-border bg-surface-inverse px-4 py-3 text-sm text-text-inverse shadow-xl">
            <Play className="h-4 w-4 fill-current" />
            {lastAction === "due" ? "Start 6 due clips" : "Start new clips"}
          </div>
        ) : null}
      </div>
    </MemoryRouter>
  );
}

const reviewClips = [
  {
    title: "Reduced sounds after prediction",
    duration: "12 sec",
    transcript:
      "The meaning survives because listeners predict the reduced sounds from rhythm and context.",
    previous: "Native speakers do not pronounce every word with equal weight.",
    next: "Replaying a short phrase can be more useful than slowing the whole episode.",
  },
  {
    title: "Stress carries the contrast",
    duration: "9 sec",
    transcript:
      "The stressed word carries the contrast even when the smaller words almost disappear.",
    previous: "Listen for the beat before trying to identify every syllable.",
    next: "Once the rhythm is clear, the missing sounds become easier to predict.",
  },
  {
    title: "Rebuild meaning from rhythm",
    duration: "14 sec",
    transcript:
      "Anchor yourself with the verb phrase, then rebuild the meaning from the rhythm around it.",
    previous:
      "Missing a small linking word does not have to break comprehension.",
    next: "Short, repeated listening makes that prediction more automatic.",
  },
] as const;

function FirstLearningFixture() {
  const [index, setIndex] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [playbackRate, setPlaybackRate] = useState<0.8 | 1>(1);
  const [transcriptVisible, setTranscriptVisible] = useState(false);
  const [contextVisible, setContextVisible] = useState(false);
  const [answered, setAnswered] = useState<string[]>([]);
  const complete = index >= reviewClips.length;
  const clip = reviewClips[Math.min(index, reviewClips.length - 1)];

  const answer = (outcome: "understood" | "unclear") => {
    setAnswered((values) => [...values, outcome]);
    setIndex((value) => value + 1);
    setPlaying(false);
    setPlaybackRate(1);
    setTranscriptVisible(false);
    setContextVisible(false);
  };

  return (
    <MemoryRouter initialEntries={["/review?tab=podcast"]}>
      <div className="relative flex h-screen min-h-[700px] flex-col overflow-hidden bg-surface-canvas text-text-primary">
        <header className="shrink-0 border-b border-border bg-surface-canvas/90 backdrop-blur-xl">
          <div className="mx-auto flex max-w-4xl items-center gap-3 px-4 py-4">
            <button
              type="button"
              aria-label="Back to Podcast Review"
              className="inline-flex h-9 w-9 items-center justify-center rounded-xl border border-border bg-surface-card text-text-secondary"
            >
              <BackArrowIcon className="h-4 w-4" />
            </button>
            <div className="min-w-0 flex-1">
              <h1 className="truncate text-lg font-semibold">Podcast Review</h1>
              <p className="text-xs text-text-secondary">
                New clips · {Math.min(index + 1, reviewClips.length)} /{" "}
                {reviewClips.length}
              </p>
            </div>
            <span className="rounded-full border border-border bg-surface-card px-3 py-1 text-xs text-text-secondary">
              {answered.length} scheduled
            </span>
          </div>
        </header>

        <div className="shrink-0 border-b border-border bg-surface-canvas/80 px-4 py-3 backdrop-blur-xl">
          <ReviewModeNavigator
            activeMode="podcast"
            data={reviewData}
            statusByMode={{ podcast: "6 due · 18 new" }}
          />
        </div>

        <main className="mx-auto flex min-h-0 w-full max-w-4xl flex-1 items-center overflow-y-auto px-4 py-6">
          {complete ? (
            <section className="mx-auto w-full max-w-xl rounded-[2rem] border border-border bg-surface-card p-7 text-center shadow-card">
              <span className="mx-auto inline-flex h-14 w-14 items-center justify-center rounded-full bg-status-success-fg/10 text-status-success-fg">
                <CheckCircle2 className="h-7 w-7" />
              </span>
              <h2 className="mt-5 text-2xl font-semibold text-text-primary">
                First learning complete
              </h2>
              <p className="mt-2 text-sm leading-6 text-text-secondary">
                {answered.length} answered clips are now scheduled. The
                remaining new clips are unchanged.
              </p>
              <button
                type="button"
                onClick={() => {
                  setIndex(0);
                  setAnswered([]);
                }}
                aria-label="Restart prototype"
                className="mx-auto mt-6 inline-flex h-11 w-11 items-center justify-center rounded-xl border border-border bg-surface-canvas text-text-secondary hover:bg-surface-raised"
              >
                <RotateCcw className="h-4 w-4" />
              </button>
            </section>
          ) : (
            <PodcastClipReviewCard
              title={clip.title}
              sourceTitle="Clear Speech Lab"
              durationLabel={clip.duration}
              playing={playing}
              playbackRate={playbackRate}
              transcriptVisible={transcriptVisible}
              contextVisible={contextVisible}
              transcript={clip.transcript}
              previousContext={clip.previous}
              nextContext={clip.next}
              onTogglePlay={() => setPlaying((value) => !value)}
              onReplay={() => setPlaying(true)}
              onToggleSpeed={() =>
                setPlaybackRate((value) => (value === 1 ? 0.8 : 1))
              }
              onToggleTranscript={() =>
                setTranscriptVisible((visible) => !visible)
              }
              onToggleContext={() => setContextVisible((visible) => !visible)}
              onUnderstood={() => answer("understood")}
              onStillUnclear={() => answer("unclear")}
            />
          )}
        </main>
      </div>
    </MemoryRouter>
  );
}

export const IntensiveListening: Story = {
  name: "1 · Intensive listening + Clip",
  render: () => <IntensiveListeningFixture />,
};

export const FinishAndChooseCoverage: Story = {
  name: "2 · Finish in Study Basket",
  render: () => <ClipPlanFixture />,
};

export const ReviewHomeInventory: Story = {
  name: "3 · Review home: due vs new",
  render: () => <ReviewHomeFixture />,
};

export const FirstLearningSession: Story = {
  name: "4 · Audio-first learning",
  render: () => <FirstLearningFixture />,
};

export const MobileFinishSheet: Story = {
  name: "5 · Mobile-width finish sheet",
  globals: {
    viewport: { value: "lumoraMobileWeb", isRotated: false },
  },
  render: () => <ClipPlanFixture />,
};

export const LongEpisodeCoverage: Story = {
  name: "6 · Three-hour episode coverage",
  render: () => <ClipPlanFixture totalCandidates={92} />,
};
