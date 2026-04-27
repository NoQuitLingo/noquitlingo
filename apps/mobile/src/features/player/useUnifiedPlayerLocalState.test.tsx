import React from "react";
import { act, create } from "react-test-renderer";
import { beforeEach, describe, expect, it, vi } from "vitest";

const asyncStorage = vi.hoisted(() => ({
  getItem: vi.fn(),
  setItem: vi.fn(),
}));

const persistenceScope = vi.hoisted(() => ({
  migrateLegacyStorageKey: vi.fn(),
  resolveScopedPersistenceKey: vi.fn(),
}));

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: asyncStorage,
}));

vi.mock("react-native", () => ({
  Text: ({ children }: { children?: React.ReactNode }) => children,
}));

vi.mock("../../lib/persistenceScope", () => persistenceScope);

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

import { useUnifiedPlayerLocalState } from "./useUnifiedPlayerLocalState";
import type { UnifiedPlayerLocalState } from "./useUnifiedPlayerLocalState";

const flushPromises = async () => {
  await Promise.resolve();
  await Promise.resolve();
};

describe("useUnifiedPlayerLocalState", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    persistenceScope.resolveScopedPersistenceKey.mockImplementation(
      async (baseKey: string, scopeKey: string) => `scoped:${baseKey}:${scopeKey}`,
    );
    persistenceScope.migrateLegacyStorageKey.mockResolvedValue(undefined);
    asyncStorage.getItem.mockImplementation(async (key: string) => {
      if (key.includes(":unclear:")) {
        return JSON.stringify([
          { id: "unclear-1", text: "Hard sentence", markTime: 12.5 },
        ]);
      }
      if (key.includes(":basket:")) {
        return JSON.stringify([
          {
            id: "segment-1",
            text: "Saved sentence",
            startTime: 1,
            endTime: 2,
            segmentIndex: 1,
          },
        ]);
      }
      if (key.includes(":bookmarks:")) {
        return JSON.stringify([
          {
            id: "segment-2",
            text: "Bookmarked sentence",
            startTime: 3,
            endTime: 4,
            segmentIndex: 2,
          },
        ]);
      }
      return null;
    });
    asyncStorage.setItem.mockResolvedValue(undefined);
  });

  it("loads scoped persisted player collections before saving updates", async () => {
    let localState!: UnifiedPlayerLocalState;

    function Harness() {
      localState = useUnifiedPlayerLocalState({
        sourceType: "podcast",
        contentId: "42",
      });
      return null;
    }

    await act(async () => {
      create(<Harness />);
      await flushPromises();
    });

    expect(localState.unclearMarks).toEqual([
      { id: "unclear-1", text: "Hard sentence", markTime: 12.5 },
    ]);
    expect(localState.studyBasket).toEqual([
      {
        id: "segment-1",
        text: "Saved sentence",
        startTime: 1,
        endTime: 2,
        segmentIndex: 1,
      },
    ]);
    expect(localState.bookmarkedSentences).toEqual([
      {
        id: "segment-2",
        text: "Bookmarked sentence",
        startTime: 3,
        endTime: 4,
        segmentIndex: 2,
      },
    ]);

    const savedPayloads = asyncStorage.setItem.mock.calls.map(
      ([, value]) => value,
    );
    expect(savedPayloads).not.toContain("[]");

    await act(async () => {
      localState.setStudyBasket([]);
      await flushPromises();
    });

    expect(asyncStorage.setItem).toHaveBeenCalledWith(
      "scoped:mobile:unified-player:basket:podcast:42",
      "[]",
    );
  });
});
