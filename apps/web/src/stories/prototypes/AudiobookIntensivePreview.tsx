// Fixture controller only: the UI below is the existing Podcast/Unified player,
// not a second audiobook intensive layout. No API or audio engine is mounted.
import { useState } from "react";
import { List } from "lucide-react";
import { Button } from "../../components/ui";
import type {
  AudioPlayerActions,
  AudioPlayerState,
  AudioSegment,
} from "@lumoralingo/shared";
import { AudioPlayerUI } from "../../components/content/renderers/AudioContentRenderer";
import {
  PodcastIntensiveHeader,
  type PodcastKeymapMode,
} from "../../components/podcast/PodcastIntensiveControls";
import {
  StudyBasketPanel,
  HotkeyHelpModal,
} from "../../views/player/PlayerPanels";
import type {
  BookmarkedSentence,
  UnclearMark,
} from "../../views/player/useStudyBasket";

const segments: AudioSegment[] = [
  "You don't know about me without you have read a book by the name of The Adventures of Tom Sawyer; but that ain't no matter.",
  "That book was made by Mr. Mark Twain, and he told the truth, mainly.",
  "There was things which he stretched, but mainly he told the truth.",
  "That is nothing. I never seen anybody but lied one time or another, without it was Aunt Polly, or the widow, or maybe Mary.",
].map((text, index) => ({
  index,
  text,
  sentences: [text],
  startTime: index * 12,
  endTime: (index + 1) * 12,
}));

export function AudiobookIntensivePreview({
  chapter,
  chapterTitle,
  onBack,
  onOpenChapters,
}: {
  chapter: number;
  chapterTitle: string;
  onBack: () => void;
  onOpenChapters: () => void;
}) {
  const sourceId = `storybook:audiobook:huck:${chapter}`;
  const [visibility, setVisibility] = useState<"mask" | "show">("mask");
  const [menuOpen, setMenuOpen] = useState(false);
  const [help, setHelp] = useState(false);
  const [sidebar, setSidebar] = useState(true);
  const [mobileSidebar, setMobileSidebar] = useState(false);
  const [replayCount, setReplayCount] = useState(2);
  const [replayEnabled, setReplayEnabled] = useState(true);
  const [reveal, setReveal] = useState(true);
  const [offset, setOffset] = useState(0);
  const [keymap, setKeymap] = useState<PodcastKeymapMode>("standard");
  const [bookmarks, setBookmarks] = useState<BookmarkedSentence[]>([]);
  const [marks, setMarks] = useState<UnclearMark[]>([]);
  const [revealedKeys, setRevealedKeys] = useState(new Set<string>());
  const [notice, setNotice] = useState<string | null>(null);
  const [state, setState] = useState<AudioPlayerState>({
    isPlaying: false,
    isLoading: false,
    currentTime: 15,
    duration: 655,
    playbackRate: 1,
    activeSegmentIndex: 1,
    progress: (15 / 655) * 100,
    loopMode: "off",
    loopStart: null,
    loopEnd: null,
    error: null,
  });
  const seek = (seconds: number) =>
    setState((s) => {
      const currentTime = Math.max(0, Math.min(s.duration, seconds));
      return {
        ...s,
        currentTime,
        progress: (currentTime / s.duration) * 100,
        activeSegmentIndex: Math.min(
          segments.length - 1,
          Math.floor(currentTime / 12),
        ),
      };
    });
  const actions: AudioPlayerActions = {
    play: async () => setState((s) => ({ ...s, isPlaying: true })),
    pause: () => setState((s) => ({ ...s, isPlaying: false })),
    togglePlay: () => setState((s) => ({ ...s, isPlaying: !s.isPlaying })),
    seekTo: seek,
    seekToSegment: (i) => seek(segments[i]?.startTime ?? 0),
    setPlaybackRate: (playbackRate) =>
      setState((s) => ({ ...s, playbackRate })),
    skip: (seconds) => seek(state.currentTime + seconds),
    toggleSegmentLoop: () =>
      setState((s) => ({
        ...s,
        loopMode: s.loopMode === "segment" ? "off" : "segment",
      })),
    setABStart: () =>
      setState((s) => ({ ...s, loopMode: "ab", loopStart: s.currentTime })),
    setABEnd: () =>
      setState((s) => ({ ...s, loopMode: "ab", loopEnd: s.currentTime })),
    clearABLoop: () =>
      setState((s) => ({
        ...s,
        loopMode: "off",
        loopStart: null,
        loopEnd: null,
      })),
    toggleABLoop: () =>
      setState((s) => ({ ...s, loopMode: s.loopMode === "ab" ? "off" : "ab" })),
    retry: () => {},
  };
  const toggleBookmark = (segment: AudioSegment) =>
    setBookmarks((items) =>
      items.some((v) => v.key === String(segment.index))
        ? items.filter((v) => v.key !== String(segment.index))
        : [
            ...items,
            {
              key: String(segment.index),
              sentence: segment.text,
              sentenceIndex: segment.index,
              sourceId,
            },
          ],
    );
  const mark = () => {
    const segment = segments[state.activeSegmentIndex];
    setMarks((items) => [
      ...items.filter((v) => v.key !== String(segment.index)),
      {
        key: String(segment.index),
        sentence: segment.text,
        sentenceIndex: segment.index,
        sourceId,
        markedAtTime: state.currentTime,
        startTime: Math.max(0, state.currentTime - 4),
        endTime: state.currentTime,
        markCount: 1,
        jumpCount: 0,
        lastMarkedAt: "2026-09-19T00:00:00Z",
        autoReplayCountUsed: replayEnabled ? replayCount : 0,
      },
    ]);
    if (replayEnabled) seek(Math.max(0, state.currentTime - 4));
    setNotice("Marked · playback is simulated in this preview");
  };
  return (
    <div className="relative flex h-full min-h-0 flex-col bg-surface-canvas text-text-primary">
      <div
        className={`flex min-h-0 flex-1 flex-col ${sidebar ? "lg:pe-72" : ""}`}
      >
        <PodcastIntensiveHeader
          title={`Chapter ${chapter} · ${chapterTitle}`}
          feedTitle="Adventures of Huckleberry Finn"
          backLabel="Back to listening"
          navigationActions={
            <Button
              variant="outline"
              size="icon"
              aria-label="Chapters"
              title="Chapters"
              aria-haspopup="dialog"
              onClick={onOpenChapters}
            >
              <List size={18} />
            </Button>
          }
          menuOpen={menuOpen}
          transcriptVisibility={visibility}
          onBack={onBack}
          onToggleMenu={() => setMenuOpen(!menuOpen)}
          onCloseMenu={() => setMenuOpen(false)}
          onOpenShortcutMap={() => setHelp(true)}
          onTranscriptVisibilityChange={setVisibility}
          replayEnabled={replayEnabled}
          replayCount={replayCount}
          revealContextOnFinalReplay={reveal}
          subtitleOffsetLabel={`${offset.toFixed(2)}s`}
          keymapMode={keymap}
          onSetReplayEnabled={setReplayEnabled}
          onSetReplayCount={setReplayCount}
          onSetRevealContextOnFinalReplay={setReveal}
          onAdjustSubtitleOffset={(delta) => setOffset(offset + delta)}
          onResetSubtitleOffset={() => setOffset(0)}
          onSetKeymapMode={setKeymap}
        />
        <main className="min-h-0 flex-1">
          <AudioPlayerUI
            bundle={{
              id: sourceId,
              source_type: "audiobook",
              title: chapterTitle,
              language: "en",
              blocks: [],
              metadata: {},
            }}
            segments={segments}
            state={state}
            actions={actions}
            transcriptVisibility={visibility}
            showPodcastIntensiveControls
            podcastKeymapMode={keymap}
            podcastUnclearCount={marks.length}
            podcastReplayNotice={notice}
            onPodcastMark={mark}
            bookmarkedSentenceKeys={new Set(bookmarks.map((v) => v.key))}
            getSentenceKey={(segment) => String(segment.index)}
            onToggleSentenceBookmark={toggleBookmark}
            showHighlights={false}
          />
        </main>
      </div>
      <StudyBasketPanel
        showStudySidebarDesktop={sidebar}
        showStudySidebarMobile={mobileSidebar}
        openStudySidebarMobile={() => setMobileSidebar(true)}
        setShowStudySidebarDesktop={setSidebar}
        closeStudySidebarMobile={() => setMobileSidebar(false)}
        lastJumpPosition={null}
        returnToLastJumpPosition={() => {}}
        lookupItems={[]}
        removeLookupItem={() => {}}
        bookmarkedSentences={bookmarks}
        removeBookmarkedSentence={(key) =>
          setBookmarks(bookmarks.filter((v) => v.key !== key))
        }
        sortedUnclearMarks={marks}
        focusTranscriptRevealOnDemand={visibility === "mask"}
        revealedUnclearKeys={revealedKeys}
        playUnclearMark={(value) => seek(value.startTime)}
        incrementUnclearMarkJump={() => {}}
        removeUnclearMark={(key) =>
          setMarks(marks.filter((v) => v.key !== key))
        }
        toggleRevealUnclearSentence={(key) =>
          setRevealedKeys((items) => {
            const next = new Set(items);
            if (next.has(key)) next.delete(key);
            else next.add(key);
            return next;
          })
        }
        jumpToSentence={(index) => seek(segments[index]?.startTime ?? 0)}
        defaultUnclearMarkRewindSeconds={4}
        activeSegmentIndex={state.activeSegmentIndex}
        currentTime={state.currentTime}
      />
      <HotkeyHelpModal
        showHotkeyHelp={help}
        setShowHotkeyHelp={setHelp}
        keymapMode={keymap}
      />
    </div>
  );
}
