// @vitest-environment jsdom
import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock("@noquitlingo/shared", async (original) => ({
  ...(await original<typeof import("@noquitlingo/shared")>()),
  useLocalHighlights: mocks.read,
}));
import { useHighlightState } from "./useHighlightState";

describe("shared local highlight observation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
  });
  it("reflects local mastery changes and never restores an unrelated settings fallback", () => {
    const data = {
      schema_version: 3,
      learning_language: "en",
      revision: "v3:sha256:local",
      generated_at: "2026-10-04T00:00:00Z",
      wordbook: { words: ["known", "overlap", "book"], phrases: [] },
      unfamiliar: { words: ["overlap"], phrases: [] },
      mastered: { words: ["known"], phrases: [] },
    };
    mocks.read.mockReturnValue({ data });
    const { result, rerender } = renderHook(() => useHighlightState());
    expect([...result.current.wordbookWordSet]).toEqual(["book"]);
    expect([...result.current.studyWordSet]).toEqual(["overlap"]);
    mocks.read.mockReturnValue({
      data: { ...data, mastered: { words: ["known", "overlap"], phrases: [] } },
    });
    rerender();
    expect([...result.current.studyWordSet]).toEqual([]);
    mocks.read.mockReturnValue({ data: { ...data, learning_language: "es" } });
    rerender();
    expect([...result.current.wordbookWordSet]).toEqual([]);
    // Scope retirement clears the shared read; no screen cache revives it.
    mocks.read.mockReturnValue({ data: undefined });
    rerender();
    expect([...result.current.masteredWordSet]).toEqual([]);
    expect(localStorage.length).toBe(0);
  });
});
