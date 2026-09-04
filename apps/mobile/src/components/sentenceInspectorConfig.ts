import type { MessageKey } from "@lumoralingo/i18n";

export const SENTENCE_INSPECTOR_STAGES = [1, 2, 3] as const;

export const SENTENCE_INSPECTOR_STAGE_MESSAGE_IDS: Record<
  (typeof SENTENCE_INSPECTOR_STAGES)[number],
  MessageKey
> = {
  1: "learning:sentenceAssistance.readingStages.1",
  2: "learning:sentenceAssistance.readingStages.2",
  3: "learning:sentenceAssistance.readingStages.3",
};

export const getSentenceInspectorStageMessageId = (stage: number): MessageKey =>
  SENTENCE_INSPECTOR_STAGE_MESSAGE_IDS[
    Math.max(1, Math.min(3, Math.floor(stage))) as 1 | 2 | 3
  ];

const SENTENCE_INSPECTOR_TYPE_MESSAGE_IDS: Record<string, MessageKey> = {
  vocabulary: "learning:sentenceAssistance.types.vocabulary",
  grammar: "learning:sentenceAssistance.types.grammar",
  meaning: "learning:sentenceAssistance.types.meaning",
  both: "learning:sentenceAssistance.types.both",
  structure: "learning:sentenceAssistance.types.structure",
  fundamental: "learning:sentenceAssistance.types.fundamental",
  collocation: "learning:sentenceAssistance.types.collocation",
};

export const getSentenceInspectorType = (unclearType?: string | null) => {
  const normalized = (unclearType || "").trim();
  return normalized || "both";
};

export const getSentenceInspectorTypeMessageId = (
  unclearType?: string | null,
): MessageKey =>
  SENTENCE_INSPECTOR_TYPE_MESSAGE_IDS[getSentenceInspectorType(unclearType)] ??
  "learning:sentenceAssistance.types.sentence";
