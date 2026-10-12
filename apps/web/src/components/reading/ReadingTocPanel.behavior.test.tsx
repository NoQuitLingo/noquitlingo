import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import ReadingTocPanel from "./ReadingTocPanel";

describe("ReadingTocPanel behavior", () => {
  it("centers the current chapter when the panel opens", async () => {
    const scrollIntoView = vi
      .spyOn(HTMLElement.prototype, "scrollIntoView")
      .mockImplementation(() => undefined);

    render(
      <ReadingTocPanel
        toc={[
          {
            id: "part-1",
            title: "Part One",
            children: [
              {
                id: "chapter-1",
                title: "Chapter One",
                source_id: "epub:book:0",
              },
              {
                id: "chapter-2",
                title: "Chapter Two",
                source_id: "epub:book:1",
              },
            ],
          },
          { id: "appendix", title: "Appendix" },
        ]}
        currentSourceId="epub:book:1"
        tocProgressBySourceId={{
          "epub:book:0": { status: "completed", progressPercent: 100 },
          "epub:book:1": { status: "in_progress", progressPercent: 45 },
        }}
        onClose={() => undefined}
        onSelectSourceId={() => undefined}
      />,
    );

    expect(screen.getByText("Part One")).toBeVisible();
    expect(
      screen.getByRole("button", { name: /chapter one/i }),
    ).toHaveTextContent("Done");
    expect(screen.getByRole("button", { name: /appendix/i })).toBeDisabled();
    expect(screen.getByRole("button", { name: /appendix/i })).toHaveTextContent(
      "Unavailable",
    );
    expect(
      screen.getByRole("button", { name: /chapter two/i }),
    ).toHaveAttribute("aria-current", "page");
    await waitFor(() => {
      expect(scrollIntoView).toHaveBeenCalledWith({ block: "center" });
    });
  });

  it("selects a navigable chapter and closes from accessible controls", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const onSelectSourceId = vi.fn();

    render(
      <ReadingTocPanel
        toc={[
          {
            id: "part-1",
            title: "Part One",
            children: [
              {
                id: "chapter-1",
                title: "Chapter One",
                source_id: "epub:book:0",
              },
              {
                id: "chapter-2",
                title: "Chapter Two",
                source_id: "epub:book:1",
                fragment: "opening",
              },
            ],
          },
        ]}
        currentSourceId="epub:book:0"
        onClose={onClose}
        onSelectSourceId={onSelectSourceId}
      />,
    );

    expect(
      screen.getByRole("complementary", { name: /table of contents/i }),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /chapter two/i }));
    expect(onSelectSourceId).toHaveBeenCalledWith({
      type: "navigate",
      sourceId: "epub:book:1",
      fragment: "opening",
      depth: 1,
    });

    await user.click(
      screen.getByRole("button", { name: /close table of contents/i }),
    );
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
