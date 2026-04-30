import { describe, expect, it } from "vitest";

import {
  getSentenceStudySentenceCount,
  isSentenceStudyCapableBundle,
} from "@lumoralingo/shared";

describe("sentence study bundle capabilities", () => {
  it("rejects unsupported image-heavy bundles even with caption sentences", () => {
    expect(
      isSentenceStudyCapableBundle({
        sentence_count: 2,
        metadata: { capabilities: { supports_sentence_study: false } },
      }),
    ).toBe(false);
  });

  it("rejects supported bundles that have no sentences", () => {
    expect(
      isSentenceStudyCapableBundle({
        sentence_count: 0,
        metadata: { capabilities: { supports_sentence_study: true } },
      }),
    ).toBe(false);
  });

  it("counts paragraph block sentences for legacy bundles", () => {
    const bundle = {
      blocks: [
        { type: "heading", sentences: ["Ignored heading."] },
        { type: "paragraph", sentences: ["One.", "Two."] },
      ],
    };

    expect(getSentenceStudySentenceCount(bundle)).toBe(2);
    expect(isSentenceStudyCapableBundle(bundle)).toBe(true);
  });
});
