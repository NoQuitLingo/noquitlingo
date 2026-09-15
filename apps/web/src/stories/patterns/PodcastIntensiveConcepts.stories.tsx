import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import type {
  AudioPlayerActions,
  AudioPlayerState,
  AudioSegment,
} from "@lumoralingo/shared";

import { AudioPlayerUI } from "../../components/content/renderers/AudioContentRenderer";
import type { ContentBundle } from "../../components/content/types";
import {
  PodcastIntensiveHeader,
  type PodcastKeymapMode,
  type PodcastReplayStatus,
  type PodcastTranscriptVisibility,
} from "../../components/podcast/PodcastIntensiveControls";
import {
  getReplayWindowSegmentIndexes,
  resolveUnclearMarkReplaySelection,
} from "../../views/player/focusMarking";
import {
  HotkeyHelpModal,
  StudyBasketPanel,
} from "../../views/player/PlayerPanels";

const meta = {
  title: "Patterns/Web/Podcast Intensive Concepts",
  parameters: {
    layout: "fullscreen",
    docs: {
      description: {
        component:
          "The approved single-flow Podcast Intensive page, rendered with the same header, Session Tools, virtualized transcript, mask behavior, action dock, and transport used by the formal Web/Desktop player. Sessions enter in Mask. Mark or M uses a four-second replay window; the final play can reveal only overlapping transcript rows for the current Mask session.",
      },
    },
  },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

const noop = () => undefined;
const REPLAY_ROUND_PREVIEW_MS = 950;
const STORY_ARTWORK_URL =
  "https://images.unsplash.com/photo-1590602847861-f357a9332bbc?auto=format&fit=crop&w=160&q=80";

const episodeBundle: ContentBundle = {
  id: "storybook:podcast-intensive:fast-speech",
  source_type: "podcast",
  title: "Why spoken English feels fast",
  language: "en",
  blocks: [],
  metadata: {
    feed_title: "Clear Speech Lab",
    episode_id: 314,
  },
};

const transcriptSegments: AudioSegment[] = [
  {
    index: 0,
    text: "When speech feels fast, the problem is not always the number of words.",
    sentences: [
      "When speech feels fast, the problem is not always the number of words.",
    ],
    startTime: 1080,
    endTime: 1088,
  },
  {
    index: 1,
    text: "Most learners chase speed, but rhythm is what carries the meaning.",
    sentences: [
      "Most learners chase speed, but rhythm is what carries the meaning.",
    ],
    startTime: 1088,
    endTime: 1097,
  },
  {
    index: 2,
    text: "Native speakers do not pronounce every word with equal weight.",
    sentences: [
      "Native speakers do not pronounce every word with equal weight.",
    ],
    startTime: 1097,
    endTime: 1105,
  },
  {
    index: 3,
    text: "Small words shrink, and the stressed words carry the sentence.",
    sentences: [
      "Small words shrink, and the stressed words carry the sentence.",
    ],
    startTime: 1105,
    endTime: 1113,
  },
  {
    index: 4,
    text: "Listen for the beat first, and the syllables second.",
    sentences: ["Listen for the beat first, and the syllables second."],
    startTime: 1113,
    endTime: 1120,
  },
  {
    index: 5,
    text: "The meaning survives because listeners predict the reduced sounds from rhythm and context.",
    sentences: [
      "The meaning survives because listeners predict the reduced sounds from rhythm and context.",
    ],
    startTime: 1120,
    endTime: 1130,
  },
  {
    index: 6,
    text: "Your brain already does this in your first language, without asking.",
    sentences: [
      "Your brain already does this in your first language, without asking.",
    ],
    startTime: 1130,
    endTime: 1138,
  },
  {
    index: 7,
    text: "Replaying a short phrase can be more useful than slowing the whole episode.",
    sentences: [
      "Replaying a short phrase can be more useful than slowing the whole episode.",
    ],
    startTime: 1138,
    endTime: 1147,
  },
  {
    index: 8,
    text: "Thirty seconds, three times, beats three minutes once.",
    sentences: ["Thirty seconds, three times, beats three minutes once."],
    startTime: 1147,
    endTime: 1154,
  },
  {
    index: 9,
    text: "Once the rhythm is clear, the missing sounds become easier to predict.",
    sentences: [
      "Once the rhythm is clear, the missing sounds become easier to predict.",
    ],
    startTime: 1154,
    endTime: 1163,
  },
  {
    index: 10,
    text: "Mark the moment it breaks down, and come back with the transcript.",
    sentences: [
      "Mark the moment it breaks down, and come back with the transcript.",
    ],
    startTime: 1163,
    endTime: 1172,
  },
  {
    index: 11,
    text: "Fast speech stops being fast the day you stop reading it.",
    sentences: ["Fast speech stops being fast the day you stop reading it."],
    startTime: 1172,
    endTime: 1180,
  },
];

const studyBasketItems = {
  lookupItems: [
    {
      key: "lookup-predict",
      kind: "phrase" as const,
      text: "predict the reduced sounds",
      sentence:
        "The meaning survives because listeners predict the reduced sounds from rhythm and context.",
      sentenceIndex: 5,
      sourceId: episodeBundle.id,
      count: 2,
    },
    {
      key: "lookup-equal-weight",
      kind: "phrase" as const,
      text: "equal weight",
      sentence:
        "Native speakers do not pronounce every word with equal weight.",
      sentenceIndex: 2,
      sourceId: episodeBundle.id,
      count: 1,
    },
  ],
  bookmarkedSentences: [
    {
      key: "saved-short-phrase",
      sentence:
        "Replaying a short phrase can be more useful than slowing the whole episode.",
      sentenceIndex: 7,
      sourceId: episodeBundle.id,
    },
  ],
  sortedUnclearMarks: [
    {
      key: "unclear-rhythm",
      sentence:
        "The meaning survives because listeners predict the reduced sounds from rhythm and context.",
      sentenceIndex: 5,
      sourceId: episodeBundle.id,
      markedAtTime: 1122,
      startTime: 1118,
      endTime: 1124,
      markCount: 2,
      jumpCount: 4,
      lastMarkedAt: "2026-08-29T18:00:00Z",
      autoReplayCountUsed: 2,
    },
    {
      key: "unclear-weight",
      sentence:
        "Native speakers do not pronounce every word with equal weight.",
      sentenceIndex: 2,
      sourceId: episodeBundle.id,
      markedAtTime: 1102,
      startTime: 1098,
      endTime: 1104,
      markCount: 1,
      jumpCount: 2,
      lastMarkedAt: "2026-08-29T17:56:00Z",
      autoReplayCountUsed: 2,
    },
  ],
};

function clampPosition(seconds: number, duration: number): number {
  return Math.max(0, Math.min(duration, seconds));
}

function getSegmentIndexAtTime(seconds: number): number {
  const matchingSegment = transcriptSegments.find(
    (segment) =>
      seconds >= segment.startTime && seconds <= segment.endTime + 0.1,
  );
  if (matchingSegment) return matchingSegment.index;

  return transcriptSegments.reduce((bestIndex, segment) => {
    if (segment.startTime > seconds) return bestIndex;
    return segment.index;
  }, 0);
}

function formatOffset(seconds: number): string {
  if (Math.abs(seconds) < 0.001) return "0.00s";
  return `${seconds > 0 ? "+" : ""}${seconds.toFixed(2)}s`;
}

interface PodcastIntensiveFixtureProps {
  initialVisibility?: PodcastTranscriptVisibility;
  initialMenuOpen?: boolean;
  initialPersistentRevealIndexes?: number[];
  initialReplayStatus?: PodcastReplayStatus | null;
}

function PodcastIntensiveFixture({
  initialVisibility = "mask",
  initialMenuOpen = false,
  initialPersistentRevealIndexes = [],
  initialReplayStatus = null,
}: PodcastIntensiveFixtureProps) {
  const [visibility, setVisibility] =
    useState<PodcastTranscriptVisibility>(initialVisibility);
  const [menuOpen, setMenuOpen] = useState(initialMenuOpen);
  const [showHotkeyHelp, setShowHotkeyHelp] = useState(false);
  const [replayCount, setReplayCount] = useState(2);
  const [lastEnabledReplayCount, setLastEnabledReplayCount] = useState(2);
  const [revealContextOnFinalReplay, setRevealContextOnFinalReplay] =
    useState(true);
  const [subtitleOffsetSeconds, setSubtitleOffsetSeconds] = useState(0);
  const [keymapMode, setKeymapMode] = useState<PodcastKeymapMode>("standard");
  const [showStudyBasket, setShowStudyBasket] = useState(true);
  const [bookmarkedIndexes, setBookmarkedIndexes] = useState<Set<number>>(
    new Set(),
  );
  const [clippedIndexes, setClippedIndexes] = useState<Set<number>>(new Set());
  const [unclearCount, setUnclearCount] = useState(3);
  const [notice, setNotice] = useState<string | null>(null);
  const [persistentRevealIndexes, setPersistentRevealIndexes] = useState(
    () => new Set(initialPersistentRevealIndexes),
  );
  const [replayStatus, setReplayStatus] = useState<PodcastReplayStatus | null>(
    initialReplayStatus,
  );
  const [playback, setPlayback] = useState<AudioPlayerState>({
    isPlaying: true,
    isLoading: false,
    currentTime: 1122,
    duration: 2530,
    playbackRate: 1,
    activeSegmentIndex: 5,
    progress: (1122 / 2530) * 100,
    loopMode: "off",
    loopStart: null,
    loopEnd: null,
    error: null,
  });
  const replayTimersRef = useRef<number[]>([]);

  const clearReplayTimers = useCallback(() => {
    replayTimersRef.current.forEach((timer) => window.clearTimeout(timer));
    replayTimersRef.current = [];
  }, []);

  useEffect(() => clearReplayTimers, [clearReplayTimers]);

  const seekTo = useCallback((seconds: number) => {
    setPlayback((value) => {
      const currentTime = clampPosition(seconds, value.duration);
      return {
        ...value,
        currentTime,
        activeSegmentIndex: getSegmentIndexAtTime(currentTime),
        progress: (currentTime / value.duration) * 100,
      };
    });
  }, []);

  const actions = useMemo<AudioPlayerActions>(
    () => ({
      play: async () => {
        setPlayback((value) => ({ ...value, isPlaying: true }));
      },
      pause: () => {
        setPlayback((value) => ({ ...value, isPlaying: false }));
      },
      togglePlay: () => {
        setPlayback((value) => ({
          ...value,
          isPlaying: !value.isPlaying,
        }));
      },
      seekTo,
      seekToSegment: (index) => {
        const segment = transcriptSegments[index];
        if (!segment) return;
        seekTo(segment.startTime);
      },
      setPlaybackRate: (playbackRate) => {
        setPlayback((value) => ({ ...value, playbackRate }));
      },
      skip: (seconds) => {
        setPlayback((value) => {
          const currentTime = clampPosition(
            value.currentTime + seconds,
            value.duration,
          );
          return {
            ...value,
            currentTime,
            activeSegmentIndex: getSegmentIndexAtTime(currentTime),
            progress: (currentTime / value.duration) * 100,
          };
        });
      },
      toggleSegmentLoop: () => {
        setPlayback((value) => ({
          ...value,
          loopMode: value.loopMode === "segment" ? "off" : "segment",
        }));
      },
      setABStart: () => {
        setPlayback((value) => ({
          ...value,
          loopMode: "ab",
          loopStart: value.currentTime,
        }));
      },
      setABEnd: () => {
        setPlayback((value) => ({
          ...value,
          loopMode: "ab",
          loopEnd: value.currentTime,
        }));
      },
      clearABLoop: () => {
        setPlayback((value) => ({
          ...value,
          loopMode: "off",
          loopStart: null,
          loopEnd: null,
        }));
      },
      toggleABLoop: () => {
        setPlayback((value) => ({
          ...value,
          loopMode: value.loopMode === "ab" ? "off" : "ab",
        }));
      },
      retry: () => {
        setPlayback((value) => ({ ...value, error: null }));
      },
    }),
    [seekTo],
  );

  const revealReplayWindow = useCallback(
    (startTime: number, endTime: number) => {
      const indexes = getReplayWindowSegmentIndexes(transcriptSegments, {
        startTime,
        endTime,
      });
      setPersistentRevealIndexes((current) => {
        const next = new Set(current);
        indexes.forEach((index) => next.add(index));
        return next;
      });
    },
    [],
  );

  const startReplayRound = useCallback(
    (round: number, total: number, startTime: number, endTime: number) => {
      const contextRevealed =
        round === total && revealContextOnFinalReplay && visibility === "mask";
      seekTo(startTime);
      setPlayback((value) => ({ ...value, isPlaying: true }));
      setReplayStatus({
        round,
        total,
        startTime,
        endTime,
        contextRevealed,
      });
      if (contextRevealed) revealReplayWindow(startTime, endTime);
    },
    [revealContextOnFinalReplay, revealReplayWindow, seekTo, visibility],
  );

  const markUnclear = useCallback(() => {
    clearReplayTimers();
    setReplayStatus(null);
    setUnclearCount((value) => value + 1);

    const selection = resolveUnclearMarkReplaySelection(
      transcriptSegments,
      playback.currentTime,
      4,
    );
    const replayWindow = selection.replayWindow;
    if (!replayWindow) {
      setNotice("No subtitle window is available here");
      return;
    }

    if (replayCount <= 0) {
      setNotice("Marked · automatic replay is off");
      return;
    }

    const total = Math.max(1, Math.min(5, replayCount));
    setNotice(null);
    startReplayRound(1, total, replayWindow.startTime, replayWindow.endTime);

    for (let round = 2; round <= total; round += 1) {
      replayTimersRef.current.push(
        window.setTimeout(
          () => {
            startReplayRound(
              round,
              total,
              replayWindow.startTime,
              replayWindow.endTime,
            );
          },
          (round - 1) * REPLAY_ROUND_PREVIEW_MS,
        ),
      );
    }

    replayTimersRef.current.push(
      window.setTimeout(() => {
        setReplayStatus(null);
        seekTo(replayWindow.endTime);
        setNotice(
          revealContextOnFinalReplay && visibility === "mask"
            ? "Replay complete · context stays open"
            : "Replay complete",
        );
      }, total * REPLAY_ROUND_PREVIEW_MS),
    );
  }, [
    clearReplayTimers,
    playback.currentTime,
    replayCount,
    revealContextOnFinalReplay,
    seekTo,
    startReplayRound,
    visibility,
  ]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        (target.matches("input, textarea, select") ||
          Boolean(target.closest("[contenteditable='true']")))
      ) {
        return;
      }
      if (
        event.key.toLowerCase() !== "m" ||
        event.ctrlKey ||
        event.altKey ||
        event.metaKey ||
        event.repeat
      ) {
        return;
      }
      event.preventDefault();
      markUnclear();
    };

    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, [markUnclear]);

  const changeVisibility = (next: PodcastTranscriptVisibility) => {
    if (next === visibility) return;
    setPersistentRevealIndexes(new Set());
    setVisibility(next);
  };

  const toggleActiveBookmark = () => {
    const index = playback.activeSegmentIndex;
    if (index < 0) return;
    setBookmarkedIndexes((current) => {
      const next = new Set(current);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  };

  const toggleActiveClip = () => {
    const index = playback.activeSegmentIndex;
    if (index < 0) return;
    setClippedIndexes((current) => {
      const next = new Set(current);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  };

  const bookmarkedSentenceKeys = new Set(
    [...bookmarkedIndexes].map((index) => `segment:${index}`),
  );

  return (
    <div className="relative h-safe-viewport-titlebar min-h-[720px] overflow-hidden bg-surface-canvas text-text-primary">
      <div className="flex h-full min-h-0 flex-col lg:pe-72">
        <PodcastIntensiveHeader
          title={episodeBundle.title}
          feedTitle="Clear Speech Lab"
          artworkUrl={STORY_ARTWORK_URL}
          menuOpen={menuOpen}
          transcriptVisibility={visibility}
          onBack={noop}
          onToggleMenu={() => setMenuOpen((value) => !value)}
          onCloseMenu={() => setMenuOpen(false)}
          onOpenShortcutMap={() => setShowHotkeyHelp(true)}
          onTranscriptVisibilityChange={changeVisibility}
          replayEnabled={replayCount > 0}
          replayCount={replayCount || lastEnabledReplayCount}
          revealContextOnFinalReplay={revealContextOnFinalReplay}
          subtitleOffsetLabel={formatOffset(subtitleOffsetSeconds)}
          keymapMode={keymapMode}
          onSetReplayEnabled={(enabled) => {
            clearReplayTimers();
            setReplayStatus(null);
            if (!enabled && replayCount > 0) {
              setLastEnabledReplayCount(replayCount);
            }
            setReplayCount(enabled ? lastEnabledReplayCount : 0);
          }}
          onSetReplayCount={(count) => {
            setLastEnabledReplayCount(count);
            setReplayCount(count);
          }}
          onSetRevealContextOnFinalReplay={setRevealContextOnFinalReplay}
          onAdjustSubtitleOffset={(delta) =>
            setSubtitleOffsetSeconds((value) => value + delta)
          }
          onResetSubtitleOffset={() => setSubtitleOffsetSeconds(0)}
          onSetKeymapMode={setKeymapMode}
        />

        <main className="min-h-0 flex-1">
          <AudioPlayerUI
            bundle={episodeBundle}
            segments={transcriptSegments}
            state={playback}
            actions={actions}
            transcriptVisibility={visibility}
            replayRevealedSegmentIndexes={persistentRevealIndexes}
            podcastReplayStatus={replayStatus}
            podcastReplayNotice={notice}
            showPodcastIntensiveControls
            podcastKeymapMode={keymapMode}
            podcastUnclearCount={unclearCount}
            onPodcastMark={markUnclear}
            bookmarkedSentenceKeys={bookmarkedSentenceKeys}
            getSentenceKey={(segment) => `segment:${segment.index}`}
            onToggleSentenceBookmark={toggleActiveBookmark}
            isCurrentMomentClipped={clippedIndexes.has(
              playback.activeSegmentIndex,
            )}
            clippedSegmentIndexes={clippedIndexes}
            onClipCurrentMoment={toggleActiveClip}
            showHighlights={false}
          />
        </main>
      </div>

      <StudyBasketPanel
        showStudySidebarDesktop={showStudyBasket}
        showStudySidebarMobile={false}
        openStudySidebarMobile={noop}
        setShowStudySidebarDesktop={setShowStudyBasket}
        closeStudySidebarMobile={noop}
        lastJumpPosition={{ time: 1108, segmentIndex: 3 }}
        returnToLastJumpPosition={noop}
        {...studyBasketItems}
        removeLookupItem={noop}
        removeBookmarkedSentence={noop}
        focusTranscriptRevealOnDemand
        revealedUnclearKeys={new Set()}
        playUnclearMark={noop}
        incrementUnclearMarkJump={noop}
        removeUnclearMark={noop}
        toggleRevealUnclearSentence={noop}
        jumpToSentence={noop}
        defaultUnclearMarkRewindSeconds={4}
        selectedStudyBasketItemKey="unclear:unclear-rhythm"
        selectStudyBasketItem={noop}
        activeSegmentIndex={playback.activeSegmentIndex}
        currentTime={playback.currentTime}
      />

      <HotkeyHelpModal
        showHotkeyHelp={showHotkeyHelp}
        setShowHotkeyHelp={setShowHotkeyHelp}
        keymapMode={keymapMode}
      />
    </div>
  );
}

/** Primary review target. The established story id remains `frosted-lines`. */
export const FrostedLines: Story = {
  name: "R6 · 01 · Unified mask flow",
  render: () => <PodcastIntensiveFixture />,
};

export const FinalReplayReveal: Story = {
  name: "R6 · State · Final replay reveal",
  render: () => (
    <PodcastIntensiveFixture
      initialPersistentRevealIndexes={[4, 5]}
      initialReplayStatus={{
        round: 2,
        total: 2,
        startTime: 1118,
        endTime: 1124,
        contextRevealed: true,
      }}
    />
  ),
};

export const TranscriptShown: Story = {
  name: "R6 · State · Show transcript",
  render: () => <PodcastIntensiveFixture initialVisibility="show" />,
};

export const SessionToolsOpen: Story = {
  name: "R6 · State · Session tools",
  render: () => <PodcastIntensiveFixture initialMenuOpen />,
};
