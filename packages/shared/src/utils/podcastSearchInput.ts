export const PODCAST_FEED_URL_INVALID_MESSAGE =
  "Enter a complete podcast feed link that starts with http:// or https://.";

export type PodcastSearchInput =
  | { kind: "empty" }
  | { kind: "query"; query: string }
  | { kind: "feed-url"; rssUrl: string }
  | { kind: "invalid-feed-url" };

const ABSOLUTE_URL_SCHEME_PATTERN = /^[a-z][a-z\d+.-]*:\/\//i;

/**
 * Keeps normal discovery terms separate from direct publisher-feed URLs.
 * URL-shaped input never falls through to a discovery provider, which also
 * prevents credential-bearing or malformed feed URLs from becoming queries.
 */
export function classifyPodcastSearchInput(value: string): PodcastSearchInput {
  const input = value.trim();
  if (!input) {
    return { kind: "empty" };
  }

  if (!ABSOLUTE_URL_SCHEME_PATTERN.test(input)) {
    return { kind: "query", query: input };
  }

  try {
    const url = new URL(input);
    if (
      (url.protocol !== "http:" && url.protocol !== "https:") ||
      !url.hostname ||
      url.username ||
      url.password
    ) {
      return { kind: "invalid-feed-url" };
    }
  } catch {
    return { kind: "invalid-feed-url" };
  }

  return { kind: "feed-url", rssUrl: input };
}
