import { getContinueDisplayText } from "@lumoralingo/shared";

const getDisplayText = (record: Parameters<typeof getContinueDisplayText>[0]) =>
  getContinueDisplayText(record, {
    continueLearning: "Continue learning",
    untitled: "Untitled",
  });

describe("getContinueDisplayText under Jest", () => {
  it("promotes an EPUB chapter title from continue payload", () => {
    expect(
      getDisplayText({
        source_type: "epub",
        title: "The Source Book",
        chapter_title: "A Night at Sea",
        subtitle: "Continue in Reading - Chapter 12",
      }),
    ).toEqual({ title: "A Night at Sea", subtitle: "The Source Book" });
  });

  it("promotes an EPUB chapter title from legacy subtitle when available", () => {
    expect(
      getDisplayText({
        source_type: "epub",
        title: "The Source Book",
        subtitle: "Continue in Reading - Chapter 12: A Night at Sea",
      }),
    ).toEqual({ title: "A Night at Sea", subtitle: "The Source Book" });
  });

  it("does not promote a bare EPUB chapter number as the title", () => {
    expect(
      getDisplayText({
        source_type: "epub",
        title: "The Source Book",
        subtitle: "Continue in Reading - Chapter 12",
      }),
    ).toEqual({
      title: "The Source Book",
      subtitle: "Continue in Reading - Chapter 12",
    });
  });

  it("leaves non-EPUB continue items unchanged", () => {
    expect(
      getDisplayText({
        source_type: "podcast",
        title: "Episode Title",
        subtitle: "Resume in Podcast",
      }),
    ).toEqual({ title: "Episode Title", subtitle: "Resume in Podcast" });
  });
});
