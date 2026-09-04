import { describe, expect, it } from "vitest";

import { classifyPodcastSearchInput } from "./podcastSearchInput";

describe("classifyPodcastSearchInput", () => {
  it("keeps ordinary terms in podcast discovery", () => {
    expect(classifyPodcastSearchInput("  science daily  ")).toEqual({
      kind: "query",
      query: "science daily",
    });
    expect(classifyPodcastSearchInput("feeds.example.com/show.xml")).toEqual({
      kind: "query",
      query: "feeds.example.com/show.xml",
    });
  });

  it.each([
    "https://feeds.example.com/show.xml",
    "http://feeds.example.com/podcast?format=rss",
  ])("recognizes an absolute publisher feed URL: %s", (rssUrl) => {
    expect(classifyPodcastSearchInput(`  ${rssUrl}  `)).toEqual({
      kind: "feed-url",
      rssUrl,
    });
  });

  it.each([
    "https://",
    "feed://feeds.example.com/show.xml",
    "https://user:secret@feeds.example.com/show.xml",
  ])("does not send invalid URL-shaped input to discovery: %s", (value) => {
    expect(classifyPodcastSearchInput(value)).toEqual({
      kind: "invalid-feed-url",
    });
  });

  it("classifies whitespace-only input as empty", () => {
    expect(classifyPodcastSearchInput("   ")).toEqual({ kind: "empty" });
  });
});
