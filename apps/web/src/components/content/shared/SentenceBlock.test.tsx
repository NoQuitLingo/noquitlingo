import { describe, expect, it } from "vitest";
import { renderToString } from "react-dom/server";
import { SentenceBlock } from "./SentenceBlock";

describe("SentenceBlock collocation precedence", () => {
  it("keeps study-word highlight when collocation overlaps a studied word", () => {
    const html = renderToString(
      <SentenceBlock
        text="Speculation mounted quickly."
        showHighlights={true}
        studyWordSet={new Set(["speculation"])}
        collocations={[
          {
            text: "speculation mounted",
            key_word: "speculation",
            start_word_idx: 0,
            end_word_idx: 1,
          },
        ]}
      />,
    );

    expect(html).toContain("study-highlight");
  });
});
