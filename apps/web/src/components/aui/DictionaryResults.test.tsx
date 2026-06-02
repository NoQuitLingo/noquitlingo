import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";

import DictionaryResults from "./DictionaryResults";

describe("DictionaryResults", () => {
  it("renders Collins phrasal verbs when the API returns plain strings", () => {
    const html = renderToString(
      <DictionaryResults
        word="flies"
        source="Collins"
        entries={[
          {
            headword: "fly",
            senses: [],
            phrasal_verbs: ["fly at", "fly into"],
          },
        ] as never[]}
      />,
    );

    expect(html).toContain("Phrasal Verbs");
    expect(html).toContain("fly at");
    expect(html).toContain("fly into");
  });
});
