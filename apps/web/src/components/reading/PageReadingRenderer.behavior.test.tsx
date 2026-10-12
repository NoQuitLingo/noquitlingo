import { StrictMode, createRef } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import PageReadingRenderer, {
  type PageReadingLoadedSection,
} from "./PageReadingRenderer";
import type { ReadingTrackerRef } from "../content/types";

const root: PageReadingLoadedSection = {
  sourceId: "epub:book:1",
  title: "One",
  documentRevision: "a".repeat(64),
  blocks: [0, 1, 2].map((index) => ({
    type: "image",
    image_path: `Images/${index}.png`,
    page_index: index,
  })),
};
const next: PageReadingLoadedSection = {
  sourceId: "epub:book:2",
  title: "Two",
  documentRevision: root.documentRevision,
  blocks: [{ type: "image", image_path: "Images/next.png", page_index: 0 }],
};
let scrolled: HTMLElement[];
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("image-page one-shot restoration", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    scrolled = [];
    vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(
      function (this: HTMLElement) {
        scrolled.push(this);
      },
    );
  });
  it.each([false, true])(
    "does not repeat the initial restore when adjacent chapters are appended (StrictMode=%s)",
    async (strict) => {
      const trackerRef = createRef<ReadingTrackerRef>();
      trackerRef.current = {
        setContentSource: vi.fn(),
        setAnchor: vi.fn(),
        setProgressSuppressed: vi.fn(),
        flushProgress: vi.fn(),
        flushActivity: vi.fn(),
        onSentenceView: vi.fn(),
        recordInteraction: vi.fn(),
        onWordClick: vi.fn(),
        onInteraction: vi.fn(),
      };
      const ready = vi.fn();
      const renderPages = (sections: PageReadingLoadedSection[]) => {
        const page = (
          <main>
            <PageReadingRenderer
              articleId={root.sourceId}
              title={root.title}
              documentRevision={root.documentRevision}
              blocks={root.blocks}
              sections={sections}
              initialPageIndex={1}
              trackerRef={trackerRef}
              onInitialPositionReady={ready}
              onImageClick={() => {}}
            />
          </main>
        );
        return strict ? <StrictMode>{page}</StrictMode> : page;
      };
      const view = render(renderPages([root]));
      await act(async () => vi.advanceTimersByTimeAsync(250));
      expect(scrolled).toHaveLength(1);
      expect(scrolled[0].dataset.pageIndex).toBe("1");
      expect(ready).toHaveBeenCalledTimes(1);
      const suppressionCalls = vi.mocked(
        trackerRef.current.setProgressSuppressed,
      ).mock.calls.length;
      view.rerender(renderPages([root, next]));
      await act(async () => vi.advanceTimersByTimeAsync(250));
      expect(scrolled).toHaveLength(1);
      expect(ready).toHaveBeenCalledTimes(1);
      expect(trackerRef.current.setProgressSuppressed).toHaveBeenCalledTimes(
        suppressionCalls,
      );
      expect(
        view.container.querySelector(
          `figure[data-page-section-id="${next.sourceId}"]`,
        ),
      ).toBeInTheDocument();
    },
  );
});

describe("PageReadingRenderer recovery", () => {
  it("renders image metadata and accessible continuation, including an empty chapter", async () => {
    const { rerender } = render(
      <PageReadingRenderer
        articleId="epub:book:0"
        title="Empty Chapter"
        blocks={[]}
        onImageClick={vi.fn()}
      />,
    );
    expect(screen.getByText(/No image pages available/)).toBeVisible();
    rerender(
      <PageReadingRenderer
        articleId="epub:book:0"
        title="Illustrated Chapter"
        documentRevision={"a".repeat(64)}
        blocks={[
          {
            type: "image",
            block_id: "b4",
            anchor_id: "epub:book:0#b4",
            page_index: 4,
            image_path: "images/page 4.png",
            alt: "Page four",
            caption: "Caption four",
          },
        ]}
        previousSection={{ title: "Previous Chapter", sourceId: "epub:book:2" }}
        nextSection={{ title: "Next Chapter", sourceId: "epub:book:1" }}
        onNavigateToSection={vi.fn()}
        onImageClick={vi.fn()}
      />,
    );
    const image = screen.getByRole("img", { name: "Page four" });
    expect(image.closest("figure")).toHaveAttribute("data-page-index", "4");
    expect(image.closest("figure")).toHaveAttribute("data-block-id", "b4");
    expect(image.closest("figure")).toHaveAttribute(
      "data-anchor-id",
      "epub:book:0#b4",
    );
    const url = new URL(image.getAttribute("src")!, "https://app.test");
    expect(url.searchParams.get("source_id")).toBe("epub:book:0");
    expect(url.searchParams.get("path")).toBe("images/page 4.png");
    expect(url.searchParams.get("document_revision")).toBe("a".repeat(64));
    expect(screen.getByText("Caption four")).toBeVisible();
    expect(screen.getByText("Previous Chapter")).toBeVisible();
    expect(
      screen.getByRole("region", { name: "Scroll to next section" }),
    ).toHaveTextContent("Next Chapter");
  });

  it.each(["wheel", "touch"])(
    "opens the cached next section on %s intent when already at the scroll limit",
    (intent) => {
      const onLoadNextSection = vi.fn();
      vi.spyOn(
        HTMLElement.prototype,
        "getBoundingClientRect",
      ).mockImplementation(function (this: HTMLElement) {
        return {
          top: this.dataset.testid === "page-reading-continuation" ? 300 : 0,
          bottom: 600,
          left: 0,
          right: 800,
          width: 800,
          height: 600,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        };
      });
      const view = render(
        <main>
          <PageReadingRenderer
            articleId={root.sourceId}
            title={root.title}
            blocks={root.blocks}
            nextSection={{ sourceId: next.sourceId, title: next.title }}
            onLoadNextSection={onLoadNextSection}
            onImageClick={() => {}}
          />
        </main>,
      );
      const container = view.container.querySelector("main")!;
      expect(onLoadNextSection).not.toHaveBeenCalled();
      if (intent === "wheel") {
        fireEvent.wheel(container, { deltaY: -1800 });
        expect(onLoadNextSection).not.toHaveBeenCalled();
        fireEvent.wheel(container, { deltaY: 1800 });
        fireEvent.wheel(container, { deltaY: 1800 });
      } else {
        fireEvent.touchStart(container, { touches: [{ clientY: 400 }] });
        fireEvent.touchMove(container, { touches: [{ clientY: 100 }] });
        fireEvent.touchMove(container, { touches: [{ clientY: 0 }] });
      }
      // Deliberately emit no scroll event: native scrolling is already clamped.
      expect(onLoadNextSection).toHaveBeenCalledTimes(1);
    },
  );
  it("offers a retry without exposing a failed page URL", async () => {
    const user = userEvent.setup();
    render(
      <PageReadingRenderer
        articleId="epub:book:0"
        title="Illustrated Chapter"
        blocks={[
          {
            type: "image",
            image_path: "private/page.png?token=secret",
            alt: "Page one",
          },
        ]}
        onImageClick={() => undefined}
      />,
    );

    fireEvent.error(screen.getByRole("img", { name: "Page one" }));

    expect(
      screen.getByText("This page image couldn't be loaded."),
    ).toBeVisible();
    expect(screen.queryByText(/token=secret/i)).toBeNull();

    await user.click(screen.getByRole("button", { name: "Try image again" }));

    expect(screen.getByRole("img", { name: "Page one" })).toBeInTheDocument();
  });
});
