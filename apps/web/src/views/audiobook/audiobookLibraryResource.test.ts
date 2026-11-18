import { describe, expect, it } from "vitest";
import { webAudiobookLibraryResource } from "./audiobookLibraryResource";
describe("Web audiobook backend-only core", () => {
  it("retains mirror/transcript card semantics but excludes credentials, local paths and jobs", async () => {
    const resource = webAudiobookLibraryResource(
      async () =>
        Response.json([
          {
            id: "one",
            title: "Book",
            author: "Author",
            canonical_id: "edition1",
            track_count: 3,
            has_subtitles: true,
            transcript_status: "completed",
            track_statuses: { 0: "processing" },
            file_path: "C:/private/book",
            availability: ["local"],
            origin: "local",
            audio_url: "https://cdn.test/?token=secret",
            cover_image_url: "https://cdn.test/?signature=secret",
            progress: 42,
          },
        ]),
      "en-US",
    );
    const result = await resource.fetch({
      signal: new AbortController().signal,
      validators: {},
    });
    if (result.status !== "modified") throw new Error("Expected data");
    expect(resource.validate(result.data)).toBe(true);
    expect(result.data[0]).toEqual({
      id: "one",
      title: "Book",
      author: "Author",
      canonical_id: "edition1",
      track_count: 3,
      has_subtitles: true,
      transcript_status: "completed",
    });
    expect(JSON.stringify(result.data)).not.toMatch(
      /secret|private|processing|progress|availability|origin/,
    );
  });
});
