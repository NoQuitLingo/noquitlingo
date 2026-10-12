import type { ComponentProps } from "react";
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import ReviewHub from "./ReviewHub";

// Presentation uses an already-acquired queue. Real acquisition, denial and
// persistence are owned by ReviewHub.behavior.test.tsx.
vi.mock("./reviewWorkspace/useReviewWorkspaceData", async () => {
  const { mergeReviewWorkspaceData } =
    await import("./reviewWorkspace/workspaceData");
  return {
    useReviewWorkspaceData: (
      initialData: Parameters<typeof mergeReviewWorkspaceData>[0],
    ) => ({
      data: mergeReviewWorkspaceData(initialData),
      error: null,
      retry: vi.fn(),
      scope: null,
      loading: false,
      complete: true,
      ready: { sentence: true, reading: true, podcast: true },
    }),
  };
});
vi.mock(
  "../components/CachedImage",
  () => import("../test/uncachedImageViewMock"),
);

vi.mock("../utils/podcastClipUploadQueue", () => ({
  listPendingPodcastClipUploads: vi.fn(async () => []),
  subscribePendingPodcastClipUploads: vi.fn(() => () => undefined),
}));

function renderHub(
  tab: string,
  initialData: ComponentProps<typeof ReviewHub>["initialData"] = {},
) {
  return render(
    <MemoryRouter initialEntries={[`/review?tab=${tab}`]}>
      <ReviewHub showTopNav={false} initialData={initialData} />
    </MemoryRouter>,
  );
}

function expectModes() {
  const modes = within(
    screen.getByRole("navigation", { name: "Review modes" }),
  );
  expect(modes.getByRole("link", { name: /Sentence Review/ })).toHaveAttribute(
    "href",
    "/review?tab=sentence",
  );
  expect(modes.getByRole("link", { name: /Article Review/ })).toHaveAttribute(
    "href",
    "/review?tab=reading",
  );
  expect(modes.getByRole("link", { name: /Podcast Review/ })).toHaveAttribute(
    "href",
    "/review?tab=podcast",
  );
  return modes;
}

describe("ReviewHub acquired-queue presentation", () => {
  it.each(["metadata", "metadata_json"] as const)(
    "shows article title, source caption, full artwork and launch target (%s)",
    (metadataField) => {
      const image = "https://example.com/book-cover.jpg";
      const view = renderHub("reading", {
        sentence: { dueCount: 2, items: [] },
        reading: {
          dueCount: 1,
          totalCount: 2,
          items: [
            {
              id: 12,
              title: "Chapter 1",
              subtitle: "50e4830c9f80152e",
              unit_source_id: "epub:book:0",
              [metadataField]: {
                source_title: "It Doesn't Have to Be Crazy at Work",
                image_url: image,
                thumbnail_url: "https://example.com/book-cover-thumb.jpg",
              },
            },
          ],
        },
      });
      expect(screen.getByRole("heading", { name: "Chapter 1" })).toBeVisible();
      expect(
        screen.getByTitle("It Doesn't Have to Be Crazy at Work"),
      ).toBeVisible();
      expect(
        screen.queryByText("50e4830c9f80152e", { exact: true }),
      ).toBeNull();
      expect(
        view.container.querySelector("[data-review-cover] img"),
      ).toHaveAttribute("src", image);
      expect(
        expectModes().getByRole("link", { name: /Article Review/ }),
      ).toHaveTextContent("1 due");
      expect(
        screen.getByRole("link", { name: "Continue article review" }),
      ).toHaveAttribute(
        "href",
        "/reading?source_id=epub%3Abook%3A0&review_item_id=12&review_mode=content_review",
      );
    },
  );

  it("shows sentence chapter context and source artwork", () => {
    const sentence =
      "Fitzhugh Brundage's gripping new book represents an essential contribution.";
    const cover = "/api/content/asset?source_id=local-book:book:0&path=cover";
    const view = renderHub("sentence", {
      sentence: {
        dueCount: 1,
        items: [
          {
            id: 1,
            sentence_text: sentence,
            source_title: "A Book",
            chapter_title: "It's Crazy at Work",
            cover_url: cover,
          },
        ],
      },
    });
    expect(screen.queryByRole("heading", { name: sentence })).toBeNull();
    expect(screen.getByTitle("It's Crazy at Work")).toBeVisible();
    expect(
      view.container.querySelector("[data-review-cover] img"),
    ).toHaveAttribute("src", new URL(cover, document.baseURI).href);
  });

  it("keeps a sentence preview out of the side heading when artwork is absent", () => {
    const sentence =
      "A sentence preview belongs on the cover, not in the side heading.";
    renderHub("sentence", {
      sentence: { dueCount: 1, items: [{ id: 1, sentence_text: sentence }] },
    });
    expect(screen.getByText(sentence)).toBeVisible();
    expect(screen.queryByRole("heading", { name: sentence })).toBeNull();
  });

  it("shows one all-caught-up panel when every queue is empty", () => {
    renderHub("reading");
    expect(
      screen.getByRole("heading", { name: "No review items right now" }),
    ).toBeVisible();
    expectModes();
  });

  it.each([
    ["reading", "Article queue is clear", "Open library", "/library"],
    ["podcast", "Podcast queue is clear", "Open podcasts", "/podcast"],
  ])(
    "keeps the %s empty mode inside the workspace",
    (tab, heading, action, href) => {
      renderHub(tab, {
        sentence: { dueCount: 2, items: [] },
        reading: {
          dueCount: tab === "reading" ? 0 : 1,
          totalCount: 4,
          items: [],
        },
        podcast: {
          dueCount: tab === "podcast" ? 0 : 1,
          totalCount: 3,
          items: [],
        },
      });
      expect(screen.getByRole("heading", { name: heading })).toBeVisible();
      expect(screen.getByText("Nothing due for this mode")).toBeVisible();
      expect(screen.getByRole("link", { name: action })).toHaveAttribute(
        "href",
        href,
      );
      expectModes();
    },
  );
});
