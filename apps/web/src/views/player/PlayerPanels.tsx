import { ArrowLeft, ArrowRight, ListChecks, Plus, Trash2 } from "lucide-react";
import type {
  BookmarkedSentence,
  LookupItem,
  UnclearMark,
} from "./useStudyBasket";
import { buildUnclearMarkPlaybackRequest } from "./studyBasketPlayback";

interface QuickJumpBadge {
  id: string;
  label: string;
  x: number;
  y: number;
  isSelected: boolean;
  isCollocation: boolean;
}

interface StudyBasketPanelProps {
  showStudySidebarDesktop: boolean;
  showStudySidebarMobile: boolean;
  openStudySidebarMobile: () => void;
  setShowStudySidebarDesktop: (value: boolean) => void;
  closeStudySidebarMobile: () => void;
  handleAddAllToReviewQueue: () => void;
  isAddingToReview: boolean;
  lastJumpPosition: { time: number; segmentIndex: number } | null;
  returnToLastJumpPosition: () => void;
  lookupItems: LookupItem[];
  removeLookupItem: (key: string) => void;
  bookmarkedSentences: BookmarkedSentence[];
  removeBookmarkedSentence: (key: string) => void;
  sortedUnclearMarks: UnclearMark[];
  focusTranscriptRevealOnDemand: boolean;
  revealedUnclearKeys: Set<string>;
  playUnclearMark: (params: {
    startTime: number;
    sentenceIndex: number;
    playbackRate?: number;
  }) => void;
  removeUnclearMark: (key: string) => void;
  toggleRevealUnclearSentence: (key: string) => void;
  jumpToSentence: (index: number) => void;
  defaultUnclearMarkRewindSeconds: number;
}

function StudyBasketContent({
  lastJumpPosition,
  returnToLastJumpPosition,
  lookupItems,
  removeLookupItem,
  bookmarkedSentences,
  removeBookmarkedSentence,
  sortedUnclearMarks,
  focusTranscriptRevealOnDemand,
  revealedUnclearKeys,
  playUnclearMark,
  removeUnclearMark,
  toggleRevealUnclearSentence,
  jumpToSentence,
  defaultUnclearMarkRewindSeconds,
}: Omit<
  StudyBasketPanelProps,
  | "showStudySidebarDesktop"
  | "showStudySidebarMobile"
  | "setShowStudySidebarDesktop"
  | "closeStudySidebarMobile"
  | "handleAddAllToReviewQueue"
  | "isAddingToReview"
>) {
  return (
    <>
      <div className="text-[11px] text-text-muted leading-relaxed">
        Batch add collected lookups and bookmarked sentences to your review
        queue.
      </div>
      {lastJumpPosition && (
        <button
          onClick={returnToLastJumpPosition}
          className="w-full px-2 py-1.5 rounded border border-border bg-bg-surface text-xs text-text-secondary hover:bg-bg-elevated"
        >
          Back to Previous Position
        </button>
      )}

      <section>
        <div className="text-[11px] text-text-muted uppercase tracking-wider mb-2">
          Lookups ({lookupItems.length})
        </div>
        <div className="space-y-2">
          {lookupItems.map((item) => (
            <div
              key={item.key}
              onClick={() => jumpToSentence(item.sentenceIndex)}
              className="rounded-lg border border-border bg-bg-surface p-2 cursor-pointer hover:border-accent-primary/40"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm text-text-primary font-medium truncate">
                  {item.text}
                </span>
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    removeLookupItem(item.key);
                  }}
                  className="text-text-muted hover:text-semantic-danger"
                  title="Remove lookup"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
              <div className="text-[10px] text-text-muted mt-1 line-clamp-2">
                {item.sentence || "(No context sentence)"}
              </div>
            </div>
          ))}
          {lookupItems.length === 0 && (
            <div className="text-xs text-text-muted">
              Click words/collocations in active subtitle lines.
            </div>
          )}
        </div>
      </section>

      <section>
        <div className="text-[11px] text-text-muted uppercase tracking-wider mb-2">
          Saved Sentences ({bookmarkedSentences.length})
        </div>
        <div className="space-y-2">
          {bookmarkedSentences.map((item) => (
            <div
              key={item.key}
              onClick={() => jumpToSentence(item.sentenceIndex)}
              className="rounded-lg border border-border bg-bg-surface p-2 cursor-pointer hover:border-accent-primary/40"
            >
              <div className="flex items-start justify-between gap-2">
                <p className="text-sm text-text-secondary leading-snug">
                  {item.sentence}
                </p>
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    removeBookmarkedSentence(item.key);
                  }}
                  className="text-text-muted hover:text-semantic-danger mt-0.5"
                  title="Remove sentence"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          ))}
          {bookmarkedSentences.length === 0 && (
            <div className="text-xs text-text-muted">
              Bookmark useful subtitle sentences first.
            </div>
          )}
        </div>
      </section>

      <section>
        <div className="text-[11px] text-text-muted uppercase tracking-wider mb-2">
          Unclear Marks ({sortedUnclearMarks.length})
        </div>
        <div className="space-y-2">
          {sortedUnclearMarks.map((item) => {
            const showSentence =
              !focusTranscriptRevealOnDemand ||
              revealedUnclearKeys.has(item.key);
            return (
              <div
                key={item.key}
                onClick={() =>
                  playUnclearMark(
                    buildUnclearMarkPlaybackRequest({
                      startTime: item.startTime,
                      sentenceIndex: item.sentenceIndex,
                    }),
                  )
                }
                className="rounded-lg border border-border bg-bg-surface p-2 cursor-pointer hover:border-accent-primary/40"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] text-text-muted font-mono">
                    #{item.sentenceIndex} • x{item.markCount}
                  </span>
                  <button
                    onClick={(event) => {
                      event.stopPropagation();
                      removeUnclearMark(item.key);
                    }}
                    className="text-text-muted hover:text-semantic-danger"
                    title="Mark resolved"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>

                {showSentence ? (
                  <p className="mt-1 text-sm text-text-secondary leading-snug">
                    {item.sentence || "(No transcript text)"}
                  </p>
                ) : (
                  <p className="mt-1 text-xs text-text-muted">
                    Transcript hidden - click Show Transcript when needed.
                  </p>
                )}

                <div className="mt-2 flex items-center gap-1.5">
                  <button
                    onClick={(event) => {
                      event.stopPropagation();
                      playUnclearMark(
                        buildUnclearMarkPlaybackRequest({
                          startTime: item.startTime,
                          sentenceIndex: item.sentenceIndex,
                        }),
                      );
                    }}
                    className="px-2 py-1 rounded border border-border text-[11px] text-text-secondary hover:text-text-primary hover:bg-bg-elevated"
                  >
                    Play
                  </button>
                  <button
                    onClick={(event) => {
                      event.stopPropagation();
                      playUnclearMark(
                        buildUnclearMarkPlaybackRequest({
                          startTime: item.startTime,
                          sentenceIndex: item.sentenceIndex,
                          playbackRate: 0.8,
                        }),
                      );
                    }}
                    className="px-2 py-1 rounded border border-border text-[11px] text-text-secondary hover:text-text-primary hover:bg-bg-elevated"
                  >
                    0.8x
                  </button>
                  <button
                    onClick={(event) => {
                      event.stopPropagation();
                      playUnclearMark(
                        buildUnclearMarkPlaybackRequest({
                          startTime: item.startTime,
                          sentenceIndex: item.sentenceIndex,
                          playbackRate: 0.6,
                        }),
                      );
                    }}
                    className="px-2 py-1 rounded border border-border text-[11px] text-text-secondary hover:text-text-primary hover:bg-bg-elevated"
                  >
                    0.6x
                  </button>
                  {focusTranscriptRevealOnDemand && (
                    <button
                      onClick={(event) => {
                        event.stopPropagation();
                        toggleRevealUnclearSentence(item.key);
                      }}
                      className="px-2 py-1 rounded border border-border text-[11px] text-text-secondary hover:text-text-primary hover:bg-bg-elevated"
                    >
                      {showSentence ? "Hide" : "Show"} Transcript
                    </button>
                  )}
                </div>
              </div>
            );
          })}
          {sortedUnclearMarks.length === 0 && (
            <div className="text-xs text-text-muted">
              In Focus mode, press M (desktop) or tap Mark (mobile) to mark
              unclear moments (rewinds {defaultUnclearMarkRewindSeconds}s).
            </div>
          )}
        </div>
      </section>
    </>
  );
}

export function StudyBasketPanel({
  showStudySidebarDesktop,
  showStudySidebarMobile,
  openStudySidebarMobile,
  setShowStudySidebarDesktop,
  closeStudySidebarMobile,
  handleAddAllToReviewQueue,
  isAddingToReview,
  lastJumpPosition,
  returnToLastJumpPosition,
  lookupItems,
  removeLookupItem,
  bookmarkedSentences,
  removeBookmarkedSentence,
  sortedUnclearMarks,
  focusTranscriptRevealOnDemand,
  revealedUnclearKeys,
  playUnclearMark,
  removeUnclearMark,
  toggleRevealUnclearSentence,
  jumpToSentence,
  defaultUnclearMarkRewindSeconds,
}: StudyBasketPanelProps) {
  return (
    <>
      {!showStudySidebarDesktop && (
        <button
          onClick={() => setShowStudySidebarDesktop(true)}
          className="hidden lg:flex fixed right-0 top-1/2 -translate-y-1/2 z-50 flex-col items-center gap-1 rounded-l-2xl border border-r-0 border-border bg-bg-surface/95 px-2 py-2 text-[10px] text-text-secondary shadow-lg backdrop-blur-sm hover:text-text-primary hover:bg-bg-elevated transition-colors"
          title="Expand study basket"
        >
          <ListChecks className="w-4 h-4" />
          <ArrowLeft className="w-4 h-4" />
        </button>
      )}

      <aside
        data-study-basket-panel="desktop"
        className={`hidden lg:flex fixed right-0 top-[calc(var(--lumoralingo-titlebar-height,0px)+0.75rem)] bottom-4 z-50 w-80 max-w-[92vw] rounded-l-2xl border border-r-0 border-border bg-bg-surface/95 backdrop-blur-xl flex-col overflow-hidden shadow-2xl transition-all duration-200 ${
          showStudySidebarDesktop
            ? "translate-x-0 opacity-100"
            : "translate-x-full opacity-0 pointer-events-none"
        }`}
        aria-hidden={!showStudySidebarDesktop}
      >
        <div className="p-3 border-b border-border space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="text-xs uppercase tracking-widest text-text-muted font-mono">
              Study Basket
            </div>
            <button
              onClick={() => setShowStudySidebarDesktop(false)}
              className="inline-flex items-center justify-center rounded border border-border h-7 w-7 text-text-muted hover:text-text-primary hover:bg-bg-elevated transition-colors"
              title="Collapse study basket"
            >
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>

          <button
            onClick={handleAddAllToReviewQueue}
            disabled={isAddingToReview}
            className="w-full inline-flex items-center justify-center gap-1 px-2 py-1.5 rounded border border-accent-primary/40 bg-accent-primary/15 text-accent-primary text-[11px] disabled:opacity-60"
          >
            <Plus className="w-3 h-3" />
            {isAddingToReview ? "Adding..." : "Add All to Review"}
          </button>
        </div>

        <div
          data-study-basket-scroll="desktop"
          className="p-3 overflow-y-auto space-y-4 min-h-0"
        >
          <StudyBasketContent
            lastJumpPosition={lastJumpPosition}
            returnToLastJumpPosition={returnToLastJumpPosition}
            lookupItems={lookupItems}
            removeLookupItem={removeLookupItem}
            bookmarkedSentences={bookmarkedSentences}
            removeBookmarkedSentence={removeBookmarkedSentence}
            sortedUnclearMarks={sortedUnclearMarks}
            focusTranscriptRevealOnDemand={focusTranscriptRevealOnDemand}
            revealedUnclearKeys={revealedUnclearKeys}
            playUnclearMark={playUnclearMark}
            removeUnclearMark={removeUnclearMark}
            toggleRevealUnclearSentence={toggleRevealUnclearSentence}
            jumpToSentence={jumpToSentence}
            defaultUnclearMarkRewindSeconds={defaultUnclearMarkRewindSeconds}
          />
        </div>
      </aside>

      {showStudySidebarMobile && (
        <button
          onClick={closeStudySidebarMobile}
          className="lg:hidden fixed inset-0 z-40 bg-text-primary/20"
          aria-label="Close study basket"
        />
      )}

      <button
        onClick={openStudySidebarMobile}
        className={`lg:hidden fixed right-0 top-1/2 -translate-y-1/2 z-50 inline-flex flex-col items-center gap-1 rounded-l-2xl border border-r-0 border-border bg-bg-surface/95 px-2 py-2 text-[10px] text-text-secondary shadow-lg backdrop-blur-sm transition-all ${
          showStudySidebarMobile
            ? "opacity-0 pointer-events-none"
            : "opacity-100"
        }`}
        title="Open study basket"
      >
        <ListChecks className="w-4 h-4" />
        <ArrowLeft className="w-4 h-4" />
      </button>

      <aside
        className={`lg:hidden fixed inset-x-0 bottom-0 z-50 max-h-[80vh] rounded-t-2xl border-x border-t border-border bg-bg-surface/95 shadow-2xl backdrop-blur-xl flex flex-col overflow-hidden transition-transform duration-200 ${
          showStudySidebarMobile
            ? "translate-y-0"
            : "translate-y-[110%] pointer-events-none"
        }`}
      >
        <div className="p-3 border-b border-border flex items-center justify-between">
          <div className="text-xs uppercase tracking-widest text-text-muted font-mono">
            Study Basket
          </div>
          <button
            onClick={closeStudySidebarMobile}
            className="text-text-muted hover:text-text-primary"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
        </div>
        <div className="p-3 space-y-3 overflow-y-auto min-h-0 overscroll-y-contain pb-[calc(env(safe-area-inset-bottom,0px)+0.75rem)]">
          <button
            onClick={handleAddAllToReviewQueue}
            disabled={isAddingToReview}
            className="w-full inline-flex items-center justify-center gap-2 px-3 py-2 rounded border border-accent-primary/40 bg-accent-primary/15 text-accent-primary text-xs disabled:opacity-60"
          >
            <Plus className="w-3.5 h-3.5" />
            {isAddingToReview ? "Adding..." : "Add All to Review"}
          </button>
          <div className="text-xs text-text-muted">
            Lookups: {lookupItems.length} | Sentences:{" "}
            {bookmarkedSentences.length} | Unclear: {sortedUnclearMarks.length}
          </div>
          <StudyBasketContent
            lastJumpPosition={lastJumpPosition}
            returnToLastJumpPosition={returnToLastJumpPosition}
            lookupItems={lookupItems}
            removeLookupItem={removeLookupItem}
            bookmarkedSentences={bookmarkedSentences}
            removeBookmarkedSentence={removeBookmarkedSentence}
            sortedUnclearMarks={sortedUnclearMarks}
            focusTranscriptRevealOnDemand={focusTranscriptRevealOnDemand}
            revealedUnclearKeys={revealedUnclearKeys}
            playUnclearMark={playUnclearMark}
            removeUnclearMark={removeUnclearMark}
            toggleRevealUnclearSentence={toggleRevealUnclearSentence}
            jumpToSentence={jumpToSentence}
            defaultUnclearMarkRewindSeconds={defaultUnclearMarkRewindSeconds}
          />
        </div>
      </aside>
    </>
  );
}

interface QuickJumpOverlayProps {
  quickJumpActive: boolean;
  quickJumpBadges: QuickJumpBadge[];
  quickJumpInput: string;
  selectedWord: string | null;
}

export function QuickJumpOverlay({
  quickJumpActive,
  quickJumpBadges,
  quickJumpInput,
  selectedWord,
}: QuickJumpOverlayProps) {
  if (!quickJumpActive || quickJumpBadges.length === 0 || selectedWord) {
    return null;
  }

  return (
    <div className="fixed inset-0 z-40 pointer-events-none">
      {quickJumpBadges.map((badge) => (
        <div
          key={badge.id}
          className={`absolute px-1.5 py-0.5 rounded border text-[10px] font-mono tracking-wide ${
            badge.isSelected
              ? "border-category-amber text-category-amber bg-bg-surface"
              : badge.isCollocation
                ? "border-category-amber/70 text-category-amber/90 bg-bg-elevated"
                : "border-border text-text-primary bg-bg-surface"
          }`}
          style={{ left: `${badge.x}px`, top: `${badge.y}px` }}
        >
          {badge.label}
        </div>
      ))}
      <div className="absolute right-3 bottom-3 rounded-md border border-border bg-bg-surface px-3 py-1 text-[11px] text-text-secondary font-mono shadow-soft">
        Quick Jump {quickJumpInput ? `(${quickJumpInput})` : ""} | ; next , prev
        | K query | Esc close
      </div>
    </div>
  );
}

interface HotkeyHelpModalProps {
  showHotkeyHelp: boolean;
  setShowHotkeyHelp: (next: boolean) => void;
  keymapMode: "vim" | "standard";
}

export function HotkeyHelpModal({
  showHotkeyHelp,
  setShowHotkeyHelp,
  keymapMode,
}: HotkeyHelpModalProps) {
  if (!showHotkeyHelp) {
    return null;
  }

  return (
    <div
      className="fixed inset-0 z-50 bg-text-primary/20 backdrop-blur-[1px] flex items-center justify-center p-4"
      onClick={() => setShowHotkeyHelp(false)}
    >
      <div
        className="w-full max-w-md rounded-xl border border-border bg-bg-surface shadow-2xl"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="px-4 py-3 border-b border-border flex items-center justify-between">
          <div className="text-sm font-semibold text-text-primary">
            Keyboard Help
          </div>
          <button
            onClick={() => setShowHotkeyHelp(false)}
            className="text-xs px-2 py-0.5 rounded border border-border text-text-secondary hover:text-text-primary"
          >
            Esc
          </button>
        </div>
        <div className="p-4 space-y-3 text-xs text-text-secondary">
          <div className="text-text-muted">
            Mode: {keymapMode === "vim" ? "Vim" : "Standard"}
          </div>
          <div className="grid grid-cols-[90px_1fr] gap-y-2 gap-x-3">
            <div className="text-text-muted">Play/Pause</div>
            <div className="font-mono">Space</div>
            <div className="text-text-muted">Prev/Next sentence</div>
            <div className="font-mono">
              {keymapMode === "vim" ? "k / j" : "ArrowUp / ArrowDown"}
            </div>
            <div className="text-text-muted">Quick Jump</div>
            <div className="font-mono">
              {keymapMode === "vim" ? "s" : "Ctrl+Enter"}
            </div>
            <div className="text-text-muted">Lookup selected</div>
            <div className="font-mono">Shift+K</div>
            <div className="text-text-muted">Jump cycle</div>
            <div className="font-mono">; / ,</div>
            <div className="text-text-muted">Mark unclear (Focus)</div>
            <div className="font-mono">M</div>
            <div className="text-text-muted">Close panel</div>
            <div className="font-mono">Esc</div>
            <div className="text-text-muted">Subtitle offset</div>
            <div className="font-mono">[ / ] / \\</div>
            <div className="text-text-muted">Help</div>
            <div className="font-mono">?</div>
          </div>
        </div>
      </div>
    </div>
  );
}
