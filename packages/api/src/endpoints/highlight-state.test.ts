import { beforeEach, describe, expect, it, vi } from "vitest";

const { authFetchMock, runtime } = vi.hoisted(() => ({
  authFetchMock: vi.fn(),
  runtime: { epoch: 0 },
}));
vi.mock("../auth", () => ({
  authFetch: authFetchMock,
  authService: {
    captureRuntimeGuard() {
      const epoch = runtime.epoch;
      return () => runtime.epoch === epoch;
    },
  },
}));

import {
  getHighlightState,
  parseHighlightStateResponse,
} from "./highlight-state";

const digest = "a".repeat(64);
const etag = `W/"highlight-state-v3-${digest}"`;
const snapshot = {
  schema_version: 3,
  learning_language: "en",
  revision: `v3:sha256:${digest}`,
  generated_at: "2026-07-14T00:00:00Z",
  wordbook: { words: ["book"], phrases: [] },
  unfamiliar: { words: ["learn"], phrases: [] },
  mastered: { words: ["known"], phrases: [] },
};
const full = () =>
  new Response(JSON.stringify(snapshot), { headers: { ETag: etag } });
const unchanged = () =>
  new Response(null, { status: 304, headers: { ETag: etag } });

beforeEach(() => {
  authFetchMock.mockReset();
});

describe("highlightStateApi", () => {
  it("reuses only a complete v3 response from the same account and language", async () => {
    authFetchMock
      .mockResolvedValueOnce(full())
      .mockResolvedValueOnce(unchanged());
    const cached = await getHighlightState("en");
    expect(cached).toEqual({ notModified: false, etag, snapshot });
    await expect(getHighlightState("en", cached)).resolves.toEqual({
      notModified: true,
      etag,
      snapshot,
    });
    expect(authFetchMock).toHaveBeenLastCalledWith(
      "/api/learning/highlight-state?learning_language=en",
      { headers: { "If-None-Match": etag } },
    );
    runtime.epoch++;
    authFetchMock
      .mockResolvedValueOnce(unchanged())
      .mockResolvedValueOnce(full());
    await expect(getHighlightState("en", cached)).resolves.toMatchObject({
      notModified: false,
      snapshot,
    });
    expect(authFetchMock.mock.calls[2][1].headers).toBeUndefined();
    expect(authFetchMock.mock.calls[3][1].cache).toBe("no-store");
  });
  it("reacquires an incomplete snapshot if its entries were evicted in flight", async () => {
    authFetchMock.mockResolvedValueOnce(full());
    const cached = await getHighlightState("en");
    authFetchMock
      .mockImplementationOnce(async () => {
        Reflect.deleteProperty(cached.snapshot.mastered, "phrases");
        return unchanged();
      })
      .mockResolvedValueOnce(full());
    await expect(getHighlightState("en", cached)).resolves.toEqual({
      notModified: false,
      etag,
      snapshot,
    });
    expect(authFetchMock.mock.calls[2][1]).toMatchObject({ cache: "no-store" });
  });
  it.each([
    { schema_version: 2, revision: `v2:sha256:${digest}` },
    { learning_language: undefined },
    { learning_language: "fr" },
    { revision: "v3:sha256:short" },
    { mastered: { words: [] } },
  ])("rejects incomplete or incompatible snapshots (%o)", (change) => {
    expect(() =>
      parseHighlightStateResponse({ ...snapshot, ...change }, "en"),
    ).toThrow();
  });
  it("rejects a response that crossed account admission during decoding", async () => {
    authFetchMock.mockResolvedValueOnce({
      ok: true,
      json() {
        runtime.epoch++;
        return snapshot;
      },
    });
    await expect(getHighlightState("en")).rejects.toThrow(
      "highlight_runtime_retired",
    );
  });
});
