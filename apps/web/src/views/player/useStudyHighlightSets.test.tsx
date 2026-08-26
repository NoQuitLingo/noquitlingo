// @vitest-environment jsdom

import { renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getHighlightState: vi.fn(),
}));

vi.mock("@lumoralingo/api", () => ({
  getHighlightState: mocks.getHighlightState,
}));

vi.mock("../../auth/accountProfiles", () => ({
  getActiveAccountProfile: () => ({
    id: "user-1",
    backendBaseUrl: "https://backend.test",
  }),
}));

vi.mock("../../context/GlobalContext", () => ({
  useGlobalState: () => ({
    state: {
      settings: {
        activeWordbookWords: ["fallback"],
        activeWordbookPhrases: [],
      },
    },
  }),
}));

import { useStudyHighlightSets } from "./useStudyHighlightSets";

describe("useStudyHighlightSets", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
  });

  it("uses cached Wordbook fallback then applies the shared snapshot precedence", async () => {
    mocks.getHighlightState.mockResolvedValueOnce({
      notModified: false,
      etag: 'W/"state-1"',
      snapshot: {
        schema_version: 2,
        revision: "v2:sha256:state-1",
        generated_at: "2026-07-14T00:00:00Z",
        wordbook: { words: ["known", "overlap", "wordbook"], phrases: [] },
        unfamiliar: { words: ["overlap", "study"], phrases: [] },
        mastered: { words: ["known"], phrases: [] },
      },
    });

    const { result } = renderHook(() =>
      useStudyHighlightSets("podcast", "7"),
    );

    expect(result.current.globalWordbookWordSet.has("fallback")).toBe(true);
    await waitFor(() =>
      expect(result.current.globalStudyWordSet.has("study")).toBe(true),
    );
    expect([...result.current.globalStudyWordSet]).toEqual(["overlap", "study"]);
    expect([...result.current.globalWordbookWordSet]).toEqual(["wordbook"]);
    expect(mocks.getHighlightState).toHaveBeenCalledWith(undefined);
  });
});
