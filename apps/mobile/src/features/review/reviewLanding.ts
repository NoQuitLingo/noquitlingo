import { parseReviewBrowseLocation } from "@noquitlingo/shared";
import {
  getLocalDataRuntime,
  reviewWorkspaceResource,
} from "@noquitlingo/shared/local-data";
import { getMobileClientCache } from "../../lib/mobileClientCache";

// Page size is part of the workspace identity. Use the same sizes for the
// first focus and the screen, including the directory behind the letter rail.
export const REVIEW_DIRECTORY_SIZE = 32;
export const REVIEW_BOOKS_PAGE_SIZE = 6;

/** Called only on the first accepted, parameter-free Android Review focus. */
export function startDefaultReviewLanding() {
  const cache = getMobileClientCache();
  const runtime = getLocalDataRuntime(cache);
  if (
    !runtime?.canSynchronize() ||
    runtime.getAdmission()?.scope !== cache.getScope()
  )
    return;

  const scope = { category: parseReviewBrowseLocation({}).category };
  // The mounted readers join by resource ID and verify their own window.
  // Do not pass transient/no-store data or take over retries from the screen.
  for (const [view, size] of [
    ["sources", REVIEW_DIRECTORY_SIZE],
    ["books", REVIEW_BOOKS_PAGE_SIZE],
  ] as const) {
    const resource = reviewWorkspaceResource(
      undefined,
      view,
      scope,
      size,
      size,
    );
    void runtime.synchronize(resource).catch(() => undefined);
  }
}
