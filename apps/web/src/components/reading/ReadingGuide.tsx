import { useLayoutEffect, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import type { MessageKey } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import { createReadingLexicalGesture } from "@lumoralingo/shared";
import WordInspector from "./WordInspector";
import type {
  ReadingGuidePractice,
  ReadingGuideStep,
} from "./useDesktopReadingGuide";

const prompts: Record<ReadingGuideStep, MessageKey> = {
  showHighlights: "reading:guide.desktop.showHighlights",
  hideHighlights: "reading:guide.desktop.hideHighlights",
  lookup: "reading:guide.desktop.lookup",
  enableMarker: "reading:guide.desktop.enableMarker",
  mark: "reading:guide.desktop.mark",
  disableMarker: "reading:guide.desktop.disableMarker",
  lookupAgain: "reading:guide.desktop.lookup",
  showWordWise: "reading:guide.wordWiseInstruction",
  wordbookHint: "reading:guide.wordWiseWordbookHint",
  hideWordWise: "reading:guide.wordWiseHideInstruction",
  restoreWordWise: "reading:guide.wordWiseRestoreInstruction",
  known: "reading:guide.desktop.known",
  contents: "reading:guide.desktop.contents",
  selectChapter: "reading:guide.desktop.selectChapter",
  more: "reading:guide.desktop.more",
};

// The same English practice content as Mobile. It never queries the dictionary
// or writes wordbook entries, preferences, or the current book's position.
const example = {
  before: "A ",
  word: "lantern",
  between: " lit the ",
  phrase: "stone bridge",
  after: ".",
  wordHint: "small lamp",
  phraseHint: "stone crossing",
  definition: "A bridge made of stone.",
  nextChapter: "We followed the river home.",
};
const sampleSentence = `${example.before}${example.word}${example.between}${example.phrase}${example.after}`;
const sampleDictionaryEntries = [
  {
    headword: example.phrase,
    part_of_speech: "noun",
    senses: [{ index: 1, definition: example.definition }],
  },
];

const focusClass =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring";
const dismissButtonClass = `inline-flex size-7 shrink-0 items-center justify-center rounded-md border border-border text-text-secondary hover:bg-surface-raisedHover hover:text-text-primary ${focusClass}`;

export function ReadingGuide({
  panelRef,
  promptId,
  practice,
  nextChapterTitle,
  hasStudy,
  onTryPhrase,
  onMarkKnown,
  onCloseDefinition,
  onDismiss,
}: {
  panelRef: RefObject<HTMLElement | null>;
  promptId: string;
  practice: ReadingGuidePractice;
  nextChapterTitle?: string;
  hasStudy: boolean;
  onTryPhrase: () => void;
  onMarkKnown: () => void;
  onCloseDefinition: () => void;
  onDismiss: () => void;
}) {
  const { t } = useI18n();
  const {
    step,
    chapter,
    highlightsOn,
    wordWiseOn,
    markerHint,
    phrase,
    definitionOpen,
  } = practice;
  const moreLesson = step === "more";
  const chapterLesson =
    moreLesson || step === "contents" || step === "selectChapter";
  const dismissLabel = t(
    moreLesson ? "common:actions.close" : "reading:guide.skip",
  );
  const [gesture] = useState(() => createReadingLexicalGesture());
  useLayoutEffect(() => gesture.cancel, [gesture, practice]);
  const marked = phrase === "marked";
  const wordHint = highlightsOn && wordWiseOn;
  const phraseHint = marked && (markerHint || wordWiseOn);
  const phraseTarget = ["lookup", "mark", "lookupAgain", "known"].includes(
    step,
  );

  const prompt = t(
    definitionOpen
      ? "reading:guide.desktop.closeDefinition"
      : moreLesson && hasStudy
        ? "reading:guide.desktop.moreWithStudy"
        : prompts[step],
    {
      phrase: example.phrase,
      chapter: nextChapterTitle,
      study: t("learning:sentenceStudy.title"),
    },
  );

  return (
    // Overlay the chapter rather than reserving a full row for this card.
    // Stay beside the More popover's lane at every step, including chapter changes.
    <section
      ref={panelRef}
      aria-label={t("reading:guide.title")}
      className={`absolute end-[calc(var(--reading-more-width)+1.5rem)] top-[var(--reader-chrome-height,0px)] z-[59] max-h-[min(18rem,40dvh)] w-[min(26rem,calc(100%-var(--reading-more-width)-4rem))] overflow-y-auto rounded-b-2xl border border-t-0 border-border bg-surface-card px-4 font-sans shadow-soft sm:end-[calc(var(--reading-more-width)+2rem)] md:end-[calc(var(--reading-more-width)+3rem)] ${definitionOpen ? "py-1.5" : "py-2"}`}
    >
      <div className="flex items-center justify-between gap-3">
        <p
          id={promptId}
          role="status"
          className={`text-sm font-semibold leading-5 text-text-primary ${definitionOpen ? "" : "py-0.5"}`}
        >
          {prompt}
        </p>
        {!definitionOpen && (
          <button
            type="button"
            aria-label={dismissLabel}
            title={dismissLabel}
            onClick={onDismiss}
            className={dismissButtonClass}
          >
            <X aria-hidden="true" className="size-4" />
          </button>
        )}
      </div>
      {/* While the inspector owns the sample, leave just the instruction above it. */}
      <div
        hidden={definitionOpen}
        className="mt-1.5 border-t border-border pt-1.5"
      >
        <p
          lang="en"
          dir="ltr"
          className="font-serif text-lg leading-7 text-text-primary"
        >
          {chapterLesson && chapter === 2 ? (
            example.nextChapter
          ) : (
            <>
              {example.before}
              <span className="inline-flex flex-col items-center align-top">
                <span
                  className={
                    highlightsOn
                      ? "rounded-[2px] border-b-[1.5px] border-dotted border-action-primary-bg/70 bg-action-primary-bg/5"
                      : undefined
                  }
                >
                  {example.word}
                </span>
                {wordHint && (
                  <span className="font-sans text-[11px] leading-tight text-text-secondary">
                    {example.wordHint}
                  </span>
                )}
              </span>
              {example.between}
              <span className="inline-flex flex-col items-center align-top">
                {!chapterLesson ? (
                  <button
                    type="button"
                    data-reading-guide-target={phraseTarget || undefined}
                    aria-label={
                      step === "known"
                        ? `${example.phrase}: ${t("dictionary:actions.markKnown")}`
                        : undefined
                    }
                    aria-describedby={phraseTarget ? promptId : undefined}
                    onClick={(event) => {
                      if (event.detail === 0) {
                        gesture.cancel();
                        if (step === "known") onMarkKnown();
                        else onTryPhrase();
                      } else if (event.detail <= 2) {
                        gesture.activate({
                          key: example.phrase,
                          highlighted: marked,
                          isContinuation: event.detail === 2,
                          single: onTryPhrase,
                          markKnown: onMarkKnown,
                        });
                      }
                    }}
                    className={`rounded hover:bg-surface-raisedHover ${focusClass} ${phraseTarget ? "px-0.5 decoration-dotted underline underline-offset-4" : ""} ${marked ? "study-highlight study-highlight-warm" : phraseTarget ? "text-category-reading-fg" : ""}`}
                  >
                    {example.phrase}
                  </button>
                ) : (
                  <span
                    className={
                      marked
                        ? "study-highlight study-highlight-warm rounded"
                        : undefined
                    }
                  >
                    {example.phrase}
                  </span>
                )}
                {phraseHint && (
                  <span className="font-sans text-[11px] leading-tight text-text-secondary">
                    {example.phraseHint}
                  </span>
                )}
              </span>
              {example.after}
            </>
          )}
        </p>
      </div>
      {definitionOpen &&
        // Match the live inspector's viewport layer. The guide itself sits
        // inside the reader's isolated stacking context.
        createPortal(
          <WordInspector
            selectedWord={example.phrase}
            inspectorData={{
              word: example.phrase,
              found: true,
              sources: [
                {
                  sourceId: "reading-guide",
                  displayName: t("dictionary:lookup.dictionary"),
                  found: true,
                  entries: sampleDictionaryEntries,
                },
              ],
            }}
            isInspecting={false}
            currentSentenceContext={sampleSentence}
            showVocabularyActions={false}
            practice={{ promptId }}
            onClose={onCloseDefinition}
            onMarkAsKnown={() => false}
          />,
          document.body,
        )}
    </section>
  );
}
