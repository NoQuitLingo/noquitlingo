import { describe, expect, it, vi } from "vitest";

const { authFetchMock } = vi.hoisted(() => ({
  authFetchMock: vi.fn(),
}));

vi.mock("../auth", () => ({ authFetch: authFetchMock }));

import {
  getHighlightState,
  parseHighlightStateResponse,
} from "./highlight-state";

describe("highlightStateApi", () => {
  it("sends the cached ETag and handles 304", async () => {
    authFetchMock.mockResolvedValueOnce(
      new Response(null, { status: 304, headers: { ETag: 'W/"state-1"' } }),
    );

    await expect(getHighlightState('W/"state-0"')).resolves.toEqual({
      notModified: true,
      etag: 'W/"state-1"',
    });
    expect(authFetchMock).toHaveBeenCalledWith(
      "/api/learning/highlight-state",
      { headers: { "If-None-Match": 'W/"state-0"' } },
    );
  });

  it("returns the typed snapshot and response ETag", async () => {
    const snapshot = {
      schema_version: 2,
      revision: "v2:sha256:1",
      generated_at: "2026-07-14T00:00:00Z",
      wordbook: { words: ["book"], phrases: [] },
      unfamiliar: { words: ["learn"], phrases: [] },
      mastered: { words: ["known"], phrases: [] },
    };
    authFetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify(snapshot), {
        status: 200,
        headers: { "Content-Type": "application/json", ETag: 'W/"state-1"' },
      }),
    );

    await expect(getHighlightState()).resolves.toEqual({
      notModified: false,
      etag: 'W/"state-1"',
      snapshot,
    });
  });

  it("rejects a non-sha256 v2 revision", () => {
    expect(() =>
      parseHighlightStateResponse({
        schema_version: 2,
        revision: "v2:legacy-revision",
        generated_at: "2026-07-14T00:00:00Z",
        wordbook: { words: [], phrases: [] },
        unfamiliar: { words: [], phrases: [] },
        mastered: { words: [], phrases: [] },
      }),
    ).toThrow("Highlight state schema version is unsupported.");
  });

  it("rejects a v1 snapshot instead of reusing it as fallback", async () => {
    authFetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          schema_version: 1,
          revision: "sha256:old",
          generated_at: "2026-07-14T00:00:00Z",
          wordbook: { words: [], phrases: [] },
          unfamiliar: { words: [], phrases: [] },
          mastered: { words: [], phrases: [] },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    await expect(getHighlightState()).rejects.toThrow(
      "Highlight state schema version is unsupported.",
    );
  });
});
