import { getContinueDisplayText } from "@noquitlingo/shared";

const getDisplayText = (record: Parameters<typeof getContinueDisplayText>[0]) =>
  getContinueDisplayText(record, {
    continueLearning: "Continue learning",
    untitled: "Untitled",
    pdf: "PDF",
  });

describe("getContinueDisplayText under Jest", () => {
  it.each([
    ["pdf", "92d075ae-482e-466b-bf8d-8c437f828df4", "PDF"],
    [
      "pdf",
      "92d075ae-482e-466b-bf8d-8c437f828df4 — Notes",
      "92d075ae-482e-466b-bf8d-8c437f828df4 — Notes",
    ],
    [
      "podcast",
      "92d075ae-482e-466b-bf8d-8c437f828df4",
      "92d075ae-482e-466b-bf8d-8c437f828df4",
    ],
  ])(
    "displays the title of %s with legacy PDF fallback only",
    (source_type, title, expected) => {
      expect(
        getDisplayText({
          source_type,
          title,
          native_progress_label: "Page 2/392",
        }).title,
      ).toBe(expected);
    },
  );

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
