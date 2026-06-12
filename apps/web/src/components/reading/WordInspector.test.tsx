import { describe, expect, it } from "vitest";
import { renderToString } from "react-dom/server";
import WordInspector from "./WordInspector";

const baseProps = {
  selectedWord: "speculation",
  inspectorData: { found: false },
  isInspecting: false,
  onClose: () => {},
  onPlayAudio: () => {},
  onMarkAsKnown: () => {},
  currentSentenceContext: "Speculation mounted.",
};

describe("WordInspector known-state action", () => {
  it("shows unmark action when word is already known", () => {
    const html = renderToString(
      <WordInspector {...baseProps} isWordKnown={true} />,
    );

    expect(html).toContain("Unmark Known");
  });

  it("renders above the reading lookup drawer layer", () => {
    const html = renderToString(<WordInspector {...baseProps} />);

    expect(html).toContain("z-[90]");
  });

  it("can reserve the content review sidebar rail on desktop", () => {
    const html = renderToString(
      <WordInspector {...baseProps} reserveReviewSidebarSpace />,
    );

    expect(html).toContain("lg:pr-[calc(21rem+2rem)]");
    expect(html).toContain("xl:pr-[calc(23rem+2rem)]");
  });
});
