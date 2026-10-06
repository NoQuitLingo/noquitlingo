import { describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { renderToString } from "react-dom/server";

import ReviewHub from "./ReviewHub";
// SSR presentation only; durable queue acquisition is covered by behavior tests.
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

const classForCoverBadge = (html: string, badge: string) => {
  const match = html.match(
    new RegExp(`class="([^"]+)" data-review-cover-badge="${badge}"`),
  );
  return match?.[1] || "";
};

const textForCoverBadge = (html: string, badge: string) => {
  const match = html.match(
    new RegExp(`data-review-cover-badge="${badge}"[^>]*>([^<]+)<`),
  );
  return match?.[1] || "";
};

describe("ReviewHub", () => {
  it("keeps the sentence text out of the side title in sentence mode", () => {
    const longSentence =
      "Fitzhugh Brundage's gripping new book represents an essential contribution to this rethinking in its account of suffering.";
    const html = renderToString(
      <MemoryRouter initialEntries={["/review?tab=sentence"]}>
        <ReviewHub
          showTopNav={false}
          initialData={{
            sentence: {
              dueCount: 1,
              items: [{ id: 1, sentence_text: longSentence }],
            },
          }}
        />
      </MemoryRouter>,
    );
    const escapedSentence = longSentence.replace("'", "&#x27;");

    expect(html).toContain("Sentence Review");
    expect(html).toContain(escapedSentence);
    expect(html).not.toContain(
      `<h1 class="mt-4 text-2xl font-semibold leading-tight tracking-tight text-text-primary md:text-4xl">${escapedSentence}</h1>`,
    );
  });

  it("uses sentence source cover artwork when it is available", () => {
    const html = renderToString(
      <MemoryRouter initialEntries={["/review?tab=sentence"]}>
        <ReviewHub
          showTopNav={false}
          initialData={{
            sentence: {
              dueCount: 1,
              items: [
                {
                  id: 1,
                  sentence_text: "There are two primary reasons.",
                  source_title: "It Doesn't Have to Be Crazy at Work",
                  chapter_title: "It's Crazy at Work",
                  cover_url:
                    "/api/content/asset?source_id=local-book:book:0&path=cover",
                },
              ],
            },
          }}
        />
      </MemoryRouter>,
    );

    expect(html).toContain(
      "/api/content/asset?source_id=local-book:book:0&amp;path=cover",
    );
    expect(html).not.toContain("Mock review cover");
  });

  it("honors the reading tab and renders the workspace navigator", () => {
    const html = renderToString(
      <MemoryRouter initialEntries={["/review?tab=reading"]}>
        <ReviewHub
          showTopNav={false}
          initialData={{
            sentence: { dueCount: 2, items: [] },
            reading: {
              dueCount: 1,
              totalCount: 2,
              items: [
                {
                  id: 12,
                  title: "Chapter 1",
                  subtitle: "Book",
                  unit_source_id: "epub:book:0",
                  due_at: "2026-04-18T12:00:00Z",
                  metadata_json: {
                    thumbnail_url: "https://example.com/chapter-thumb.jpg",
                  },
                },
              ],
            },
            podcast: { dueCount: 0, totalCount: 0, items: [] },
          }}
        />
      </MemoryRouter>,
    );

    expect(html).not.toContain("Review Workspace");
    expect(html).toContain("Sentence Review");
    expect(html).toContain("Article Review");
    expect(html).toContain("Podcast Review");
    expect(html).toContain("Continue article review");
    expect(html).toContain("Cover first review item");
    expect(html).toContain("data-review-cover");
    expect(html).toContain("https://example.com/chapter-thumb.jpg");
    expect(html).not.toContain(">Status</p>");
    expect(html).not.toContain(">Focus</p>");
    expect(html).not.toContain("Keep learning");
    expect(html).not.toContain("Continue reading");
    expect(html).not.toContain("Browse podcasts");
    expect(html).not.toContain("View progress");
    expect(html).not.toContain("Review settings");
    expect(html).toContain("1 due");
    expect(html).toContain("/review?tab=sentence");
    expect(html).toContain("/review?tab=reading");
    expect(html).toContain(
      "/reading?source_id=epub%3Abook%3A0&amp;review_item_id=12&amp;review_mode=content_review",
    );
    expect(html).not.toContain("Choose a review mode");
    expect(html).not.toContain("Start sentence review");
    expect(html).not.toContain("Random Review");
  });

  it("uses unified badge styling on the review cover", () => {
    const html = renderToString(
      <MemoryRouter initialEntries={["/review?tab=reading"]}>
        <ReviewHub
          showTopNav={false}
          initialData={{
            sentence: { dueCount: 0, items: [] },
            reading: {
              dueCount: 1,
              totalCount: 1,
              items: [
                {
                  id: 12,
                  title: "Chapter 1",
                  subtitle: "Book",
                  unit_source_id: "epub:book:0",
                  due_at: "2026-04-18T12:00:00Z",
                  metadata_json: { source_title: "Book" },
                },
              ],
            },
            podcast: { dueCount: 0, totalCount: 0, items: [] },
          }}
        />
      </MemoryRouter>,
    );

    expect(classForCoverBadge(html, "eyebrow")).toBe(
      classForCoverBadge(html, "status"),
    );
    expect(classForCoverBadge(html, "eyebrow")).toContain("text-text-primary");
    expect(textForCoverBadge(html, "caption")).toBe("Book");
    expect(classForCoverBadge(html, "caption")).toContain("max-w-[12rem]");
    expect(classForCoverBadge(html, "caption")).toContain(
      "hover:max-w-[calc(100%-2rem)]",
    );
  });

  it("keeps internal book ids out of the article cover caption", () => {
    const html = renderToString(
      <MemoryRouter initialEntries={["/review?tab=reading"]}>
        <ReviewHub
          showTopNav={false}
          initialData={{
            sentence: { dueCount: 0, items: [] },
            reading: {
              dueCount: 1,
              totalCount: 1,
              items: [
                {
                  id: 77,
                  title: "Your Company Is a Product",
                  subtitle: "50e4830c9f80152e",
                  unit_source_id: "epub:50e4830c9f80152e@u2:4",
                  due_at: "2026-04-18T12:00:00Z",
                  metadata: {
                    source_title: "It Doesn't Have to Be Crazy at Work",
                    thumbnail_url: "https://example.com/book-cover.jpg",
                  },
                },
              ],
            },
            podcast: { dueCount: 0, totalCount: 0, items: [] },
          }}
        />
      </MemoryRouter>,
    );

    expect(html).toContain("https://example.com/book-cover.jpg");
    expect(html).toContain("It Doesn&#x27;t Have to Be Crazy at Work");
    expect(html).not.toContain(">50e4830c9f80152e</span>");
  });

  it("puts the source name in the article cover caption while the side title names the chapter", () => {
    const html = renderToString(
      <MemoryRouter initialEntries={["/review?tab=reading"]}>
        <ReviewHub
          showTopNav={false}
          initialData={{
            sentence: { dueCount: 0, items: [] },
            reading: {
              dueCount: 1,
              totalCount: 1,
              items: [
                {
                  id: 79,
                  title: "Chapter 1",
                  subtitle: "Book",
                  unit_source_id: "epub:book:0",
                  due_at: "2026-04-18T12:00:00Z",
                  metadata: {
                    source_title: "It Doesn't Have to Be Crazy at Work",
                    thumbnail_url: "https://example.com/book-cover.jpg",
                  },
                },
              ],
            },
            podcast: { dueCount: 0, totalCount: 0, items: [] },
          }}
        />
      </MemoryRouter>,
    );

    expect(textForCoverBadge(html, "caption")).toBe(
      "It Doesn&#x27;t Have to Be Crazy at Work",
    );
    expect(html).toContain(">Chapter 1</h1>");
    expect(html).toContain("It Doesn&#x27;t Have to Be Crazy at Work");
  });

  it("keeps a sentence cover caption for chapter context", () => {
    const html = renderToString(
      <MemoryRouter initialEntries={["/review?tab=sentence"]}>
        <ReviewHub
          showTopNav={false}
          initialData={{
            sentence: {
              dueCount: 1,
              items: [
                {
                  id: 1,
                  sentence_text: "There are two primary reasons.",
                  source_title: "It Doesn't Have to Be Crazy at Work",
                  chapter_title: "It's Crazy at Work",
                  cover_url:
                    "/api/content/asset?source_id=local-book:book:0&path=cover",
                },
              ],
            },
          }}
        />
      </MemoryRouter>,
    );

    expect(textForCoverBadge(html, "caption")).toBe("It&#x27;s Crazy at Work");
  });

  it("uses full-size metadata artwork for the large article cover", () => {
    const html = renderToString(
      <MemoryRouter initialEntries={["/review?tab=reading"]}>
        <ReviewHub
          showTopNav={false}
          initialData={{
            sentence: { dueCount: 0, items: [] },
            reading: {
              dueCount: 1,
              totalCount: 1,
              items: [
                {
                  id: 78,
                  title: "Chapter 2",
                  subtitle: "Book",
                  unit_source_id: "epub:book:1",
                  due_at: "2026-04-18T12:00:00Z",
                  metadata: {
                    thumbnail_url:
                      "/api/content/asset?source_id=local-book:book:0&path=cover-thumb",
                    image_url:
                      "/api/content/asset?source_id=local-book:book:0&path=cover",
                  },
                },
              ],
            },
            podcast: { dueCount: 0, totalCount: 0, items: [] },
          }}
        />
      </MemoryRouter>,
    );

    expect(html).toContain(
      "/api/content/asset?source_id=local-book:book:0&amp;path=cover",
    );
    expect(html).not.toContain("path=cover-thumb");
  });

  it("shows one unified empty panel when all queues are empty", () => {
    const html = renderToString(
      <MemoryRouter initialEntries={["/review?tab=reading"]}>
        <ReviewHub showTopNav={false} initialData={{}} />
      </MemoryRouter>,
    );

    expect(html).toContain("No review items right now");
    expect(html).toContain("All caught up");
    expect(html).toContain("data-review-cover");
    expect(html).toContain("Mock review cover");
    expect(html).not.toContain("Keep learning");
    expect(html).not.toContain("Continue reading");
    expect(html).not.toContain("Browse podcasts");
    expect(html).not.toContain("View progress");
    expect(html).toContain("Sentence Review");
    expect(html).toContain("Article Review");
    expect(html).toContain("Podcast Review");
    expect(html).not.toContain("Continue article review");
    expect(html).not.toContain("Random Review");
  });

  it("keeps an empty article active panel inside the review workspace", () => {
    const html = renderToString(
      <MemoryRouter initialEntries={["/review?tab=reading"]}>
        <ReviewHub
          showTopNav={false}
          initialData={{
            sentence: { dueCount: 2, items: [] },
            reading: { dueCount: 0, totalCount: 4, items: [] },
            podcast: { dueCount: 1, totalCount: 1, items: [] },
          }}
        />
      </MemoryRouter>,
    );

    expect(html).toContain("Article queue is clear");
    expect(html).toContain("No article review item is due");
    expect(html).toContain(
      "The next article will appear when its schedule is ready.",
    );
    expect(html).toContain("Nothing due for this mode");
    expect(html).toContain("Cover first review item");
    expect(html).toContain("Mock review cover");
    expect(html).not.toContain(">Status</p>");
    expect(html).not.toContain(">Focus</p>");
    expect(html).toContain("Open library");
    expect(html).toContain('href="/library"');
    expect(html).not.toContain("Keep learning");
    expect(html).not.toContain("Continue reading");
    expect(html).not.toContain("Browse podcasts");
    expect(html).not.toContain("View progress");
    expect(html).not.toContain("Stay in Article review");
    expect(html).not.toContain("Review settings");
  });

  it("keeps an empty podcast active panel inside the review workspace", () => {
    const html = renderToString(
      <MemoryRouter initialEntries={["/review?tab=podcast"]}>
        <ReviewHub
          showTopNav={false}
          initialData={{
            sentence: { dueCount: 2, items: [] },
            reading: { dueCount: 1, totalCount: 1, items: [] },
            podcast: { dueCount: 0, totalCount: 3, items: [] },
          }}
        />
      </MemoryRouter>,
    );

    expect(html).toContain("Podcast queue is clear");
    expect(html).toContain("No Podcast Clips are ready right now.");
    expect(html).toContain("Open podcasts");
    expect(html).toContain('href="/podcast"');
    expect(html).toContain("Nothing due for this mode");
    expect(html).toContain("Cover first review item");
    expect(html).toContain("Mock review cover");
    expect(html).not.toContain("Keep learning");
    expect(html).not.toContain("Continue reading");
    expect(html).not.toContain("Browse podcasts");
    expect(html).not.toContain("View progress");
    expect(html).not.toContain("Stay in Podcast review");
    expect(html).not.toContain("Review settings");
  });
});
