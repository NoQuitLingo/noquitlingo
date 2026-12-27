import type { I18nRuntime } from "@noquitlingo/i18n";

export type EpubClientReaderMode = "prose" | "page";

export type ParsedResumeAnchor =
  { kind: "sentence"; index: number } | { kind: "page"; index: number };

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
  metadata?: {
    resume_anchor?: unknown;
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

export type ContentMetricLocalization = Pick<I18nRuntime, "formatter" | "t">;

function formatMetricCount(
  count: number,
  kind: "sentence" | "word",
  localization: ContentMetricLocalization,
) {
  return localization.t(`reading:library.counts.${kind}` as const, {
    count,
    formattedCount: localization.formatter.formatNumber(count),
  });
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
  const progressUnit =
    input.metadata?.progress_unit ?? input.progress_unit ?? null;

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

export function getEpubUnitMetricLabel(
  input: LooseUnitMetricInput,
  localization: ContentMetricLocalization,
): string {
  const contentProfile = getContentProfile(input);
  const sentenceCount = Number(input.sentence_count ?? 0);
  const wordCount = Number(input.word_count ?? 0);
  const hasSentences = Number.isFinite(sentenceCount) && sentenceCount > 0;
  const hasWords = Number.isFinite(wordCount) && wordCount > 0;

  if (contentProfile === "image_pages") {
    return localization.t("reading:library.metrics.imagePages");
  }

  if (contentProfile === "fixed_layout") {
    return localization.t("reading:library.metrics.fixedLayout");
  }

  if (contentProfile === "mixed") {
    return hasSentences
      ? localization.t("reading:library.metrics.mixedWithSentences", {
          sentences: formatMetricCount(sentenceCount, "sentence", localization),
        })
      : localization.t("reading:library.metrics.mixedContent");
  }

  if (hasSentences) {
    return formatMetricCount(sentenceCount, "sentence", localization);
  }

  if (hasWords) {
    return formatMetricCount(wordCount, "word", localization);
  }

  return localization.t("reading:library.metrics.prose");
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
