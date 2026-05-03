import type { UnifiedSourceType } from "./unifiedPlayerTypes";

export type MobileUnifiedPlayerPrimarySection = "playback";

export type MobileUnifiedPlayerToolSection =
  | "collocations";

export function getMobileUnifiedPlayerLayout({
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
    ? ["collocations"]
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
