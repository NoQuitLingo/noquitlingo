import type { UnifiedSourceType } from "./unifiedPlayerTypes";

export type MobileUnifiedPlayerPrimarySection = "playback";

export type MobileUnifiedPlayerToolSection =
  | "subtitleOffset"
  | "focusUnclear"
  | "collocations"
  | "studyBasket"
  | "savedSentences";

export function getMobileUnifiedPlayerLayout({
  sourceType,
  showSessionTools,
}: {
  sourceType: UnifiedSourceType;
  showSessionTools: boolean;
}): {
  primaryHeaderSections: MobileUnifiedPlayerPrimarySection[];
  inlineToolSections: MobileUnifiedPlayerToolSection[];
  modalToolSections: MobileUnifiedPlayerToolSection[];
} {
  const toolSections: MobileUnifiedPlayerToolSection[] = showSessionTools
    ? [
        "subtitleOffset",
        "focusUnclear",
        "collocations",
        "studyBasket",
        "savedSentences",
      ]
    : [];

  return {
    primaryHeaderSections: ["playback"],
    inlineToolSections: [],
    modalToolSections: toolSections,
  };
}

export function shouldHideMobileUnifiedPlayerTranscript({
  focusListeningActive,
  focusListeningTranscriptRevealOnDemand,
}: {
  focusListeningActive: boolean;
  focusListeningTranscriptRevealOnDemand: boolean;
}) {
  return focusListeningActive && focusListeningTranscriptRevealOnDemand;
}
