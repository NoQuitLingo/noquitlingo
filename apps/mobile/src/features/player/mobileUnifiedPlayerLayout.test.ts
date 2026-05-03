import { describe, expect, it } from "vitest";

import {
  getMobileUnifiedPlayerLayout,
  shouldHideMobileUnifiedPlayerTranscript,
} from "./mobileUnifiedPlayerLayout";

describe("mobile unified player layout", () => {
  it("keeps transcript-first layout by default instead of stacking study tools first", () => {
    const layout = getMobileUnifiedPlayerLayout({
      sourceType: "podcast",
      showSessionTools: false,
    });

    expect(layout.primaryHeaderSections).toEqual(["playback"]);
    expect(layout.inlineToolSections).toEqual([]);
  });

  it("does not expose stacked session tools on podcast intensive listening", () => {
    const layout = getMobileUnifiedPlayerLayout({
      sourceType: "podcast",
      showSessionTools: true,
    });

    expect(layout.primaryHeaderSections).toEqual(["playback"]);
    expect(layout.inlineToolSections).toEqual([]);
    expect(layout.modalToolSections).toEqual([
      "subtitleOffset",
      "focusUnclear",
      "collocations",
      "studyBasket",
      "savedSentences",
    ]);
  });

  it("keeps study tools out of the transcript stream for non-podcast players too", () => {
    const layout = getMobileUnifiedPlayerLayout({
      sourceType: "audiobook",
      showSessionTools: true,
    });

    expect(layout.primaryHeaderSections).toEqual(["playback"]);
    expect(layout.inlineToolSections).toEqual([]);
    expect(layout.modalToolSections).toEqual([
      "subtitleOffset",
      "focusUnclear",
      "collocations",
      "studyBasket",
      "savedSentences",
    ]);
  });

  it("does not hide intensive listening transcripts just because reveal-on-demand is enabled", () => {
    expect(
      shouldHideMobileUnifiedPlayerTranscript({
        focusListeningActive: false,
        focusListeningTranscriptRevealOnDemand: true,
      }),
    ).toBe(false);
  });

  it("hides transcripts only while focus listening is active and reveal-on-demand is enabled", () => {
    expect(
      shouldHideMobileUnifiedPlayerTranscript({
        focusListeningActive: true,
        focusListeningTranscriptRevealOnDemand: true,
      }),
    ).toBe(true);
  });
});
