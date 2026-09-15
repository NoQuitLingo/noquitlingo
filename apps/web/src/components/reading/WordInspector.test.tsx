/** @vitest-environment jsdom */
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderToString } from "react-dom/server";
import WordInspector from "./WordInspector";

vi.mock("../../api/client", () => ({
  getWordContexts: vi.fn().mockResolvedValue([]),
  getWordUsages: vi.fn().mockResolvedValue([]),
}));

afterEach(() => {
  cleanup();
});

const baseProps = {
  selectedWord: "speculation",
  inspectorData: { found: false },
  isInspecting: false,
  onClose: () => {},
  onPlayAudio: () => {},
  onMarkAsKnown: () => {},
  onAddToReview: () => {},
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

    expect(html).toContain("lg:ps-[calc(18rem+2rem)]");
    expect(html).not.toContain("lg:pe-[calc(21rem+2rem)]");
    expect(html).not.toContain("xl:pe-[calc(23rem+2rem)]");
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
    fireEvent.keyDown(
      screen.getByRole("dialog", { name: /lookup speculation/i }),
      {
        key: "ArrowDown",
      },
    );

    expect(onUserActivity).toHaveBeenCalledTimes(4);
  });

  it("focuses the dialog shell without highlighting TTS and traps Tab navigation", async () => {
    const user = userEvent.setup();
    const { container } = render(
      <>
        <button>Background control</button>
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
            ],
          }}
        />
      </>,
    );

    const dialog = screen.getByRole("dialog", {
      name: /lookup speculation/i,
    });
    const playButton = container.querySelector(
      "button[title='Play pronunciation']",
    ) as HTMLButtonElement;
    const addToReviewButton = screen.getByRole("button", {
      name: /add to review/i,
    });

    await waitFor(() => expect(document.activeElement).toBe(dialog));
    expect(document.activeElement).not.toBe(playButton);

    await user.tab();
    expect(document.activeElement).toBe(playButton);

    addToReviewButton.focus();
    await user.tab();
    expect(document.activeElement).toBe(playButton);

    await user.tab({ shift: true });
    expect(document.activeElement).toBe(addToReviewButton);
    expect(document.activeElement).not.toBe(
      screen.getByRole("button", { name: /background control/i }),
    );
  });

  it("does not transition the browser focus outline on the dialog shell", () => {
    render(<WordInspector {...baseProps} />);

    const className = screen.getByRole("dialog", {
      name: /lookup speculation/i,
    }).className;

    expect(className).toContain("focus:outline-none");
    expect(className).not.toMatch(/\bduration-\d+\b/);
  });

  it("disables expensive backdrop filters on the desktop inspector", () => {
    const { container } = render(<WordInspector {...baseProps} />);
    const dialog = screen.getByRole("dialog", {
      name: /lookup speculation/i,
    });
    const backdrop = dialog.previousElementSibling as HTMLElement;
    const scroller = container.querySelector(
      ".custom-scrollbar",
    ) as HTMLElement;

    expect(backdrop.className).toContain("md:backdrop-blur-none");
    expect(dialog.className).toContain("md:bg-surface-canvas");
    expect(dialog.className).toContain("md:backdrop-blur-none");
    expect(scroller.className).toContain("overscroll-y-contain");
    expect(scroller.style.contain).toBe("layout paint");
    expect(scroller.style.scrollbarGutter).toBe("stable");
  });

  it("gives progressive explanation actions a visual icon affordance", () => {
    const { container } = render(
      <WordInspector
        {...baseProps}
        contextExplanation="A contextual explanation."
        currentStyle="default"
        onExplainStyle={vi.fn()}
      />,
    );

    const simplerButton = screen.getByRole("button", { name: /simpler/i });
    const deepDiveButton = screen.getByRole("button", { name: /deep dive/i });

    expect(simplerButton.querySelector("svg")).not.toBeNull();
    expect(deepDiveButton.querySelector("svg")).not.toBeNull();
    expect(deepDiveButton.querySelector(".lucide-languages")).not.toBeNull();
    expect(container.querySelectorAll("button svg").length).toBeGreaterThan(2);
  });
});
