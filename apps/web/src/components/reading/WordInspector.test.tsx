/** @vitest-environment jsdom */
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { renderToString } from "react-dom/server";
import WordInspector from "./WordInspector";

vi.mock("../../api/client", () => ({
  getWordContexts: vi.fn().mockResolvedValue([]),
  getWordUsages: vi.fn().mockResolvedValue([]),
}));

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

  it("reports activity for interactions inside the inspector", async () => {
    const user = userEvent.setup();
    const onUserActivity = vi.fn();
    const { container } = render(
      <WordInspector
        {...baseProps}
        inspectorData={{
          found: true,
          sources: [
            {
              sourceId: "free_ecdict",
              displayName: "Free ECDICT",
              found: true,
              entries: [{ headword: "speculation" }],
            },
            {
              sourceId: "local_collins",
              displayName: "Collins",
              found: true,
              entries: [{ headword: "speculation" }],
            },
          ],
        }}
        onUserActivity={onUserActivity}
      />,
    );

    await user.click(screen.getByRole("button", { name: /collins/i }));
    fireEvent.scroll(container.querySelector(".custom-scrollbar")!);
    fireEvent.keyDown(container.firstElementChild!, {
      key: "ArrowDown",
    });

    expect(onUserActivity).toHaveBeenCalledTimes(3);
  });
});
