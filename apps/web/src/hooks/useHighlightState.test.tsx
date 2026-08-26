// @vitest-environment jsdom

import { renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getHighlightState: vi.fn(),
}));

vi.mock("@lumoralingo/api", () => ({
  getHighlightState: mocks.getHighlightState,
}));

vi.mock("../auth/accountProfiles", () => ({
  getActiveAccountProfile: () => ({
    id: "user-1",
    backendBaseUrl: "https://backend.test",
  }),
}));

vi.mock("../context/GlobalContext", () => ({
  useGlobalState: () => ({
    state: {
      settings: {
        activeWordbookWords: ["fallback"],
        activeWordbookPhrases: [],
      },
    },
  }),
}));

import { useHighlightState } from "./useHighlightState";

describe("useHighlightState", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
  });

  it("revalidates the account snapshot and applies unfamiliar/mastered precedence", async () => {
    mocks.getHighlightState.mockResolvedValueOnce({
      notModified: false,
      etag: 'W/"state-1"',
      snapshot: {
        schema_version: 2,
        revision: "v2:sha256:state-1",
        generated_at: "2026-07-14T00:00:00Z",
        wordbook: { words: ["known", "overlap", "wordbook"], phrases: [] },
        unfamiliar: { words: ["overlap", "government"], phrases: [] },
        mastered: { words: ["known"], phrases: [] },
      },
    });

    const legacyKey =
      "highlight-state-v1:https%3A%2F%2Fbackend.test:user-1";
    localStorage.setItem(legacyKey, JSON.stringify({ stale: true }));

    const { result } = renderHook(() => useHighlightState());

    expect(result.current.wordbookWordSet.has("fallback")).toBe(true);
    await waitFor(() =>
      expect(result.current.studyWordSet.has("government")).toBe(true),
    );
    expect([...result.current.studyWordSet]).toEqual(["overlap", "government"]);
    expect([...result.current.wordbookWordSet]).toEqual(["wordbook"]);
    expect(result.current.masteredWordSet.has("known")).toBe(true);
    expect(localStorage.getItem(legacyKey)).toBeNull();
    expect(mocks.getHighlightState).toHaveBeenCalledWith(undefined);
  });
});
