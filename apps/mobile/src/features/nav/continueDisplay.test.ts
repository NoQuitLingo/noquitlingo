import { describe, expect, it } from "vitest";
import { getContinueDisplayText } from "@lumoralingo/shared";

describe("getContinueDisplayText", () => {
  it("promotes an EPUB chapter title from continue payload", () => {
    expect(
      getContinueDisplayText({
        source_type: "epub",
        title: "The Source Book",
        chapter_title: "A Night at Sea",
        subtitle: "Continue in Reading - Chapter 12",
      }),
    ).toEqual({ title: "A Night at Sea", subtitle: "The Source Book" });
  });

  it("promotes an EPUB chapter title from legacy subtitle when available", () => {
    expect(
      getContinueDisplayText({
        source_type: "epub",
        title: "The Source Book",
        subtitle: "Continue in Reading - Chapter 12: A Night at Sea",
      }),
    ).toEqual({ title: "A Night at Sea", subtitle: "The Source Book" });
  });

  it("does not promote a bare EPUB chapter number as the title", () => {
    expect(
      getContinueDisplayText({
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
      getContinueDisplayText({
        source_type: "podcast",
        title: "Episode Title",
        subtitle: "Resume in Podcast",
      }),
    ).toEqual({ title: "Episode Title", subtitle: "Resume in Podcast" });
  });
});
