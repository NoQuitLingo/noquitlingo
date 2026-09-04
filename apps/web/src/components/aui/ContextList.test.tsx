import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import ContextList from "./ContextList";

describe("ContextList", () => {
  it("uses explicit part_of_speech instead of parsing Collins note text", () => {
    const html = renderToStaticMarkup(
      <ContextList
        word="simmer"
        contexts={
          [
            {
              id: 1,
              word: "simmer",
              text_content: "Give it a simmer.",
              source: "Collins - Simmer is also a noun.",
              part_of_speech: "N-COUNT",
              sense_index: 1,
              definition: "A gentle cooking action.",
            },
          ] as never[]
        }
        show_progress={false}
      />,
    );

    expect(html).toContain("N-COUNT");
  });
});
