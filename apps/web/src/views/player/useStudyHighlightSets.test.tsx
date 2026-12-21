// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  highlightStateApi,
  type HighlightStateResponse,
} from "@lumoralingo/api";
import {
  ClientReadCache,
  createCacheScope,
  createMemoryCacheStorage,
} from "@lumoralingo/shared/client-cache";
import { highlightsLocalResource } from "@lumoralingo/shared/local-data";
import {
  createWebLocalFixture,
  type WebLocalFixture,
} from "../../test/localDataFixture";
import { useStudyHighlightSets } from "./useStudyHighlightSets";

const scope = createCacheScope("https://backend.test", "user-1");
const snapshot = (
  wordbook: string[],
  unfamiliar: string[] = [],
  mastered: string[] = [],
): HighlightStateResponse => ({
  schema_version: 3,
  learning_language: "en",
  revision: `v3:sha256:${"a".repeat(64)}`,
  generated_at: "2026-07-14T00:00:00Z",
  wordbook: { words: wordbook, phrases: [] },
  unfamiliar: { words: unfamiliar, phrases: [] },
  mastered: { words: mastered, phrases: [] },
});
let business: WebLocalFixture;
let cache: ClientReadCache;
const acquire = async (value: HighlightStateResponse) => {
  vi.mocked(highlightStateApi.fetchRemote).mockResolvedValue({
    notModified: false,
    etag: null,
    snapshot: value,
  });
  await highlightsLocalResource().synchronize!(
    await business.runtime.context(),
  );
};

beforeEach(async () => {
  cache = new ClientReadCache(createMemoryCacheStorage());
  cache.setScope(scope);
  business = await createWebLocalFixture(cache);
  business.runtime.setAvailable(false);
  vi.spyOn(highlightStateApi, "fetchRemote");
});
afterEach(() => {
  business.dispose();
  cache.dispose();
  vi.restoreAllMocks();
});

describe("useStudyHighlightSets", () => {
  it("uses saved Wordbook fallback then applies the committed shared snapshot precedence", async () => {
    await acquire(snapshot(["fallback"]));
    const { result } = renderHook(() => useStudyHighlightSets("podcast", "7"), {
      wrapper: business.wrapper,
    });
    await waitFor(() =>
      expect(result.current.globalWordbookWordSet.has("fallback")).toBe(true),
    );
    await act(async () =>
      acquire(
        snapshot(
          ["known", "overlap", "wordbook"],
          ["overlap", "study"],
          ["known"],
        ),
      ),
    );
    await waitFor(() =>
      expect(result.current.globalStudyWordSet.has("study")).toBe(true),
    );
    expect([...result.current.globalStudyWordSet]).toEqual([
      "overlap",
      "study",
    ]);
    expect([...result.current.globalWordbookWordSet]).toEqual(["wordbook"]);
    expect(highlightStateApi.fetchRemote).toHaveBeenLastCalledWith(
      "en",
      expect.any(AbortSignal),
    );
  });

  it("restores the same committed precedence after SQLite close/reopen with a new cache offline", async () => {
    await acquire(
      snapshot(
        ["known", "overlap", "wordbook"],
        ["overlap", "study"],
        ["known"],
      ),
    );
    const first = renderHook(() => useStudyHighlightSets("podcast", "7"), {
      wrapper: business.wrapper,
    });
    await waitFor(() =>
      expect(first.result.current.globalStudyWordSet.has("study")).toBe(true),
    );
    first.unmount();
    cache.dispose();
    cache = new ClientReadCache(createMemoryCacheStorage());
    cache.setScope(scope);
    await business.reopen(cache, false);
    vi.mocked(highlightStateApi.fetchRemote).mockClear();
    const restored = renderHook(() => useStudyHighlightSets("podcast", "8"), {
      wrapper: business.wrapper,
    });
    await waitFor(() =>
      expect([...restored.result.current.globalStudyWordSet]).toEqual([
        "overlap",
        "study",
      ]),
    );
    expect([...restored.result.current.globalWordbookWordSet]).toEqual([
      "wordbook",
    ]);
    expect(highlightStateApi.fetchRemote).not.toHaveBeenCalled();
  });
});
