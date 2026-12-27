import { useCallback, useEffect, useRef, useState } from "react";

// Preserve the seen-on-presentation flag from the original Desktop guide.
const SEEN_KEY = "noquitlingo:reading-guide:v1:dismissed";

type GuideControl = "highlights" | "marker" | "wordWise" | "contents" | "more";
type PracticeChapter = 1 | 2;

export type ReadingGuideStep =
  | "showHighlights"
  | "hideHighlights"
  | "lookup"
  | "enableMarker"
  | "mark"
  | "disableMarker"
  | "lookupAgain"
  | "showWordWise"
  | "wordbookHint"
  | "hideWordWise"
  | "restoreWordWise"
  | "known"
  | "contents"
  | "selectChapter"
  | "more";

const targets: Partial<Record<ReadingGuideStep, GuideControl>> = {
  showHighlights: "highlights",
  hideHighlights: "highlights",
  enableMarker: "marker",
  disableMarker: "marker",
  showWordWise: "wordWise",
  wordbookHint: "highlights",
  hideWordWise: "wordWise",
  restoreWordWise: "wordWise",
  contents: "contents",
  more: "more",
};

export interface ReadingGuidePractice {
  step: ReadingGuideStep;
  chapter: PracticeChapter;
  highlightsOn: boolean;
  markerOn: boolean;
  wordWiseOn: boolean;
  phrase: "unmarked" | "marked" | "known";
  markerHint: boolean;
  definitionOpen: boolean;
}

interface Session extends ReadingGuidePractice {
  articleId: string;
}

function startSession(articleId: string): Session {
  return {
    articleId,
    step: "showHighlights",
    chapter: 1,
    highlightsOn: false,
    markerOn: false,
    wordWiseOn: false,
    phrase: "unmarked",
    markerHint: false,
    definitionOpen: false,
  };
}

function wordWiseStep(practice: ReadingGuidePractice): ReadingGuideStep {
  if (!practice.wordWiseOn) return "showWordWise";
  return practice.highlightsOn ? "hideWordWise" : "wordbookHint";
}

// The step is a suggestion; each control acts on the current sample even when
// it isn't the suggested one. Only the practice state (never the book) changes.
function tryControl(current: Session, control: GuideControl): Session {
  const next = { ...current, definitionOpen: false };
  switch (control) {
    case "highlights": {
      next.highlightsOn = !current.highlightsOn;
      if (next.highlightsOn) {
        next.step =
          current.step === "wordbookHint" ? "hideWordWise" : "hideHighlights";
      } else {
        next.step = current.markerOn ? "mark" : "lookup";
      }
      break;
    }
    case "marker":
      next.markerOn = !current.markerOn;
      next.step = next.markerOn ? "mark" : "lookupAgain";
      break;
    case "wordWise":
      next.wordWiseOn = !current.wordWiseOn;
      if (next.wordWiseOn) {
        // WordWise needs a highlighted example. Supply one in practice if the
        // reader tried WordWise before doing any highlighting.
        if (!current.highlightsOn && current.phrase === "unmarked") {
          next.phrase = "marked";
        }
        next.step =
          current.step === "restoreWordWise" && next.phrase === "marked"
            ? "known"
            : wordWiseStep(next);
      } else {
        next.markerHint = false;
        next.step = "restoreWordWise";
      }
      break;
    case "contents":
      next.step =
        current.step === "selectChapter" ? "contents" : "selectChapter";
      break;
    case "more":
      next.step = "more";
      break;
  }
  return next;
}

export function useDesktopReadingGuide({
  articleId,
  available,
  ready,
  hasContents,
}: {
  articleId: string;
  available: boolean;
  ready: boolean;
  hasContents: boolean;
}) {
  const [session, setSession] = useState<Session | null>(null);
  const seen = useRef(false);
  const active = available && session?.articleId === articleId ? session : null;
  if (session && !active) setSession(null);

  useEffect(() => {
    if (!available || !ready || seen.current) return;
    try {
      if (localStorage.getItem(SEEN_KEY)) {
        seen.current = true;
        return;
      }
    } catch {
      // The guide is still usable without persistent storage.
    }
    setSession(startSession(articleId));
  }, [articleId, available, ready]);

  const presented = Boolean(active);
  useEffect(() => {
    if (!presented || seen.current) return;
    seen.current = true;
    try {
      localStorage.setItem(SEEN_KEY, "1");
    } catch {
      // Do not reopen automatically again during this reader visit.
    }
  }, [presented]);

  const dismiss = useCallback(() => setSession(null), []);
  const closeContents = useCallback(() => {
    setSession((current) =>
      current?.step === "selectChapter"
        ? { ...current, step: "contents" }
        : current,
    );
  }, []);
  const closeDefinition = useCallback(() => {
    setSession((current) => {
      if (!current?.definitionOpen) return current;
      const step =
        current.step === "lookup"
          ? "enableMarker"
          : current.step === "lookupAgain"
            ? wordWiseStep(current)
            : current.step;
      return { ...current, definitionOpen: false, step };
    });
  }, []);

  return {
    session: active,
    target: active && !active.definitionOpen ? targets[active.step] : undefined,
    closeContents,
    closeDefinition,
    open: () => {
      if (available) setSession(startSession(articleId));
    },
    dismiss,
    tryControl: (control: GuideControl) => {
      setSession((current) =>
        current ? tryControl(current, control) : current,
      );
    },
    tryPhrase: () => {
      setSession((current) => {
        if (!current || current.definitionOpen) return current;
        if (!current.markerOn) return { ...current, definitionOpen: true };
        return {
          ...current,
          phrase: "marked",
          markerHint: true,
          step: current.step === "mark" ? "disableMarker" : current.step,
        };
      });
    },
    markKnown: () => {
      setSession((current) => {
        if (!current || current.phrase !== "marked") return current;
        const step =
          current.step === "known"
            ? hasContents
              ? "contents"
              : "more"
            : current.step;
        return { ...current, phrase: "known", markerHint: false, step };
      });
    },
    selectChapter: (chapter: PracticeChapter) => {
      setSession((current) =>
        current?.step === "selectChapter"
          ? { ...current, chapter, step: "more" }
          : current,
      );
    },
  };
}
