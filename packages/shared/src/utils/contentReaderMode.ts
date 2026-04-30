export type EpubClientReaderMode = "prose" | "page";

export type ParsedResumeLocator =
  | { kind: "sentence"; sentenceIndex: number }
  | { kind: "page"; pageIndex: number };

export type ParsedResumeAnchor =
  | { kind: "sentence"; index: number }
  | { kind: "page"; index: number };

type LooseBlock = {
  type?: string | null;
  image_path?: string | null;
  sentences?: unknown;
};

type LooseReaderModeInput = {
  content_profile?: string | null;
  progress_unit?: string | null;
  sentence_count?: number | null;
  blocks?: LooseBlock[] | null;
  metadata?: {
    content_profile?: string | null;
    progress_unit?: string | null;
  } | null;
};

type LooseUnitMetricInput = {
  content_profile?: string | null;
  sentence_count?: number | null;
  word_count?: number | null;
  metadata?: {
    content_profile?: string | null;
  } | null;
};

type LooseResumeLocatorInput = {
  resume_anchor?: unknown;
  resume_locator?: unknown;
  resume_sentence_index?: unknown;
  metadata?: {
    resume_anchor?: unknown;
    resume_locator?: unknown;
    resume_sentence_index?: unknown;
  } | null;
};

function getContentProfile(input: LooseReaderModeInput | LooseUnitMetricInput) {
  return input.metadata?.content_profile ?? input.content_profile ?? null;
}

function hasUsableParagraphSentences(input: LooseReaderModeInput): boolean {
  const explicitCount = Number(input.sentence_count ?? 0);
  if (Number.isFinite(explicitCount) && explicitCount > 0) {
    return true;
  }

  if (!Array.isArray(input.blocks)) {
    return false;
  }

  return input.blocks.some((block) => {
    if (block?.type !== "paragraph" || !Array.isArray(block.sentences)) {
      return false;
    }
    return block.sentences.some(
      (sentence) => typeof sentence === "string" && sentence.trim().length > 0,
    );
  });
}

function formatCount(count: number, singular: string, plural: string) {
  return `${count} ${count === 1 ? singular : plural}`;
}

function toNonNegativeInteger(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    return null;
  }
  return value;
}

export function getEpubClientReaderMode(
  input: LooseReaderModeInput,
): EpubClientReaderMode {
  const contentProfile = getContentProfile(input);
  const progressUnit = input.metadata?.progress_unit ?? input.progress_unit ?? null;

  if (contentProfile === "image_pages" || contentProfile === "fixed_layout") {
    return "page";
  }

  if (progressUnit === "page" || progressUnit === "region") {
    return "page";
  }

  if (contentProfile === "mixed") {
    return hasUsableParagraphSentences(input) ? "prose" : "page";
  }

  return "prose";
}

export function getEpubUnitMetricLabel(input: LooseUnitMetricInput): string {
  const contentProfile = getContentProfile(input);
  const sentenceCount = Number(input.sentence_count ?? 0);
  const wordCount = Number(input.word_count ?? 0);
  const hasSentences = Number.isFinite(sentenceCount) && sentenceCount > 0;
  const hasWords = Number.isFinite(wordCount) && wordCount > 0;

  if (contentProfile === "image_pages") {
    return "Image pages";
  }

  if (contentProfile === "fixed_layout") {
    return "Fixed layout";
  }

  if (contentProfile === "mixed") {
    return hasSentences
      ? `Mixed · ${formatCount(sentenceCount, "sentence", "sentences")}`
      : "Mixed content";
  }

  if (hasSentences) {
    return formatCount(sentenceCount, "sentence", "sentences");
  }

  if (hasWords) {
    return formatCount(wordCount, "word", "words");
  }

  return "Prose";
}

export function parseResumeLocator(
  input?: LooseResumeLocatorInput | null,
): ParsedResumeLocator | null {
  const locator = input?.resume_locator ?? input?.metadata?.resume_locator;
  if (locator && typeof locator === "object") {
    const record = locator as Record<string, unknown>;
    if (record.kind === "sentence") {
      const sentenceIndex = toNonNegativeInteger(record.sentence_index);
      if (sentenceIndex !== null) {
        return { kind: "sentence", sentenceIndex };
      }
    }

    if (record.kind === "page") {
      const pageIndex = toNonNegativeInteger(record.page_index);
      if (pageIndex !== null) {
        return { kind: "page", pageIndex };
      }
    }
  }

  const legacySentenceIndex = toNonNegativeInteger(
    input?.resume_sentence_index ?? input?.metadata?.resume_sentence_index,
  );
  if (legacySentenceIndex !== null) {
    return { kind: "sentence", sentenceIndex: legacySentenceIndex };
  }

  return null;
}

export function parseResumeAnchor(
  input?: LooseResumeLocatorInput | null,
): ParsedResumeAnchor | null {
  const anchor = input?.resume_anchor ?? input?.metadata?.resume_anchor;
  if (!anchor || typeof anchor !== "object") {
    return null;
  }

  const record = anchor as Record<string, unknown>;
  const index = toNonNegativeInteger(record.index);
  if (index === null) {
    return null;
  }

  if (record.kind === "sentence") {
    return { kind: "sentence", index };
  }
  if (record.kind === "page") {
    return { kind: "page", index };
  }

  return null;
}
