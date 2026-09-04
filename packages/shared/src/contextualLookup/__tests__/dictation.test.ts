import { describe, expect, it } from "vitest";

import { RealtimeCaptionTranscriptAccumulator } from "../../voice/realtimeCaptionTranscript";
import { composeDictationDraft } from "../dictation";

describe("RealtimeCaptionTranscriptAccumulator", () => {
  it("replaces a partial hypothesis instead of appending revisions", () => {
    const transcript = new RealtimeCaptionTranscriptAccumulator();
    transcript.applyPartial({ segmentId: 1, revision: 1, text: "I can" });
    transcript.applyPartial({ segmentId: 1, revision: 2, text: "I can't" });
    expect(transcript.text).toBe("I can't");
  });

  it("ignores stale revisions and preserves finalized segments", () => {
    const transcript = new RealtimeCaptionTranscriptAccumulator();
    transcript.applyPartial({ segmentId: 1, revision: 2, text: "First" });
    transcript.applyPartial({ segmentId: 1, revision: 1, text: "Stale" });
    transcript.applyFinal({ segmentId: 1, text: "First." });
    transcript.applyPartial({ segmentId: 2, revision: 1, text: "Second" });
    expect(transcript.text).toBe("First. Second");
  });
});

describe("composeDictationDraft", () => {
  it("keeps the typed draft and replaces only the spoken suffix", () => {
    expect(composeDictationDraft("Please explain", "this phrase", 1000)).toBe(
      "Please explain this phrase",
    );
    expect(composeDictationDraft("", "  What does it mean? ", 1000)).toBe(
      "What does it mean?",
    );
  });

  it("respects the composer character limit", () => {
    expect(composeDictationDraft("1234", "5678", 6)).toBe("1234 5");
  });
});
