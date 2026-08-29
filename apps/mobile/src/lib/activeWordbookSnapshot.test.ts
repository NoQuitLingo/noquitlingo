import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getHighlightState: vi.fn(),
  getItem: vi.fn(),
  setItem: vi.fn(),
  removeItem: vi.fn(),
  setWords: vi.fn(),
  setPhrases: vi.fn(),
}));

vi.mock("@lumoralingo/api", () => ({
  highlightStateApi: { get: mocks.getHighlightState },
}));

vi.mock("@lumoralingo/store", () => ({
  useSettingsStore: {
    getState: () => ({
      setActiveWordbookWords: mocks.setWords,
      setActiveWordbookPhrases: mocks.setPhrases,
    }),
  },
}));

vi.mock("./mmkvStorage", () => ({
  mobileStorageAsync: {
    getItem: mocks.getItem,
    setItem: mocks.setItem,
    removeItem: mocks.removeItem,
  },
}));

vi.mock("./persistenceScope", () => ({
  getActiveMobilePersistenceScope: async () => ({ scopeId: "account-1" }),
  resolveScopedPersistenceKey: async (key: string) => `account-1:${key}`,
}));

import {
  detachActiveWordbookSnapshot,
  getEffectiveHighlightSetsSnapshot,
  getHighlightStateSnapshot,
  refreshActiveWordbookSnapshot,
} from "./activeWordbookSnapshot";

describe("mobile highlight state snapshot", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getItem.mockResolvedValue(null);
    mocks.setItem.mockResolvedValue(undefined);
    mocks.removeItem.mockResolvedValue(undefined);
    detachActiveWordbookSnapshot();
  });

  it("publishes and persists the complete account-scoped snapshot", async () => {
    const snapshot = {
      schema_version: 2,
      revision: "v2:sha256:state-1",
      generated_at: "2026-07-14T00:00:00Z",
      wordbook: { words: ["book"], phrases: ["book phrase"] },
      unfamiliar: { words: ["study"], phrases: [] },
      mastered: { words: ["known"], phrases: [] },
    };
    mocks.getHighlightState.mockResolvedValueOnce({
      notModified: false,
      etag: 'W/"state-1"',
      snapshot,
    });

    await refreshActiveWordbookSnapshot();

    expect(getHighlightStateSnapshot()).toEqual(snapshot);
    expect(getEffectiveHighlightSetsSnapshot().studyWordSet).toEqual(
      new Set(["study"]),
    );
    expect(getEffectiveHighlightSetsSnapshot().masteredWordSet).toEqual(
      new Set(["known"]),
    );
    expect(mocks.setWords).toHaveBeenLastCalledWith(["book"]);
    expect(mocks.setPhrases).toHaveBeenLastCalledWith(["book phrase"]);
    expect(mocks.removeItem).toHaveBeenCalledWith(
      "account-1:highlight-state-v1",
    );
    expect(mocks.setItem).toHaveBeenCalledWith(
      "account-1:highlight-state-v2",
      JSON.stringify({ etag: 'W/"state-1"', snapshot }),
    );
  });

  it("coalesces concurrent refreshes for the active account", async () => {
    let resolveRequest!: (value: {
      notModified: boolean;
      etag: string | null;
    }) => void;
    mocks.getHighlightState.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveRequest = resolve;
      }),
    );

    const first = refreshActiveWordbookSnapshot();
    const second = refreshActiveWordbookSnapshot();
    await vi.waitFor(() => {
      expect(mocks.getHighlightState).toHaveBeenCalledTimes(1);
    });
    resolveRequest({ notModified: true, etag: null });

    await Promise.all([first, second]);
    expect(mocks.getHighlightState).toHaveBeenCalledTimes(1);
  });
});
