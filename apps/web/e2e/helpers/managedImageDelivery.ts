import { expect, type APIRequestContext } from "@playwright/test";

export async function fetchSafe(
  request: APIRequestContext,
  url: string,
  options: Parameters<APIRequestContext["fetch"]>[1] = {},
) {
  try {
    return await request.fetch(url, {
      timeout: 15_000,
      maxRedirects: 0,
      ...options,
    });
  } catch {
    // Playwright's raw network call log can include Authorization. Never retain it.
    throw new Error("Owned backend request did not complete");
  }
}

export async function useServerPronunciation(
  request: APIRequestContext,
  headers: Record<string, string>,
) {
  // Keep unrelated speech-model downloads and signed CDN redirects out of the
  // browser trace. All credential and cross-origin checks stay enabled.
  const response = await fetchSafe(request, "/api/settings/preferences", {
    method: "PATCH",
    headers,
    data: { changes: { lookupPronunciationSource: "server" } },
  });
  expect(response.status()).toBe(200);
}

// Browser evidence must never contain raw request URLs, validators or headers.
export function matchesImageRetention(
  url: URL,
  headers: Record<string, string>,
  status: number,
) {
  const policy = headers["cache-control"];
  const retention = headers["x-noquitlingo-local-retention"];
  const key = headers["x-noquitlingo-content-key"];
  const revision = headers["x-noquitlingo-content-revision"];
  if (status !== 200 && status !== 304) {
    return (
      policy === "private, no-store" &&
      retention === undefined &&
      key === undefined &&
      revision === undefined
    );
  }

  const match = /^\/api\/content\/delivery\/(cover|image)\/(\d+)\/(.+)$/.exec(
    url.pathname,
  );
  if (!match) return false;
  const [, route, item, variant] = match;
  const cover = route === "cover";
  return (
    policy === "private, max-age=0" &&
    retention === "v1" &&
    key === `${cover ? "book-cover" : "original-image"}/${item}/${variant}` &&
    Boolean(revision) &&
    revision === url.searchParams.get(cover ? "v" : "revision")
  );
}
