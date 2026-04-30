export type SentenceStudyContentAnchor =
  | { kind: "sentence"; index: number }
  | { kind: "page"; index: number };

export interface SentenceStudyContentProgress {
  source_type: string;
  source_id: string;
  anchor: SentenceStudyContentAnchor | null;
  updated_at: string | null;
}

export interface ResolveSentenceStudyInitialIndexInput {
  totalSentences: number;
  learningProgressIndex?: number | null;
  contentProgress?: SentenceStudyContentProgress | null;
}

function clampSentenceIndex(value: number, totalSentences: number): number {
  const maxIndex = Math.max(0, totalSentences - 1);
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.min(Math.max(0, Math.floor(value)), maxIndex);
}

export function resolveSentenceStudyInitialIndex({
  totalSentences,
  learningProgressIndex,
  contentProgress,
}: ResolveSentenceStudyInitialIndexInput): number {
  const anchor = contentProgress?.anchor;
  if (anchor?.kind === "sentence") {
    return clampSentenceIndex(anchor.index, totalSentences);
  }

  return clampSentenceIndex(learningProgressIndex ?? 0, totalSentences);
}

export function getLocalDateString(date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}
