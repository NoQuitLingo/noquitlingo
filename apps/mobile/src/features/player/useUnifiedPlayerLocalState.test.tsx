import React from "react";
import { act, render, waitFor } from "@testing-library/react-native/pure";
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
      return React.createElement("TestHarness");
    }

    render(<Harness />);

    await waitFor(() => {
      expect(localState.unclearMarks).toEqual([
        { id: "unclear-1", text: "Hard sentence", markTime: 12.5 },
      ]);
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

  it("clears previous collections while a new scope is loading", async () => {
    let localState!: UnifiedPlayerLocalState;

    asyncStorage.getItem.mockImplementation(async (key: string) => {
      if (key.includes("podcast:42") && key.includes(":unclear:")) {
        return JSON.stringify([
          { id: "unclear-1", text: "Old sentence", markTime: 9 },
        ]);
      }
      if (key.includes("podcast:42") && key.includes(":basket:")) {
        return JSON.stringify([
          {
            id: "segment-1",
            text: "Old basket",
            startTime: 1,
            endTime: 2,
            segmentIndex: 1,
          },
        ]);
      }
      if (key.includes("podcast:42") && key.includes(":bookmarks:")) {
        return JSON.stringify([
          {
            id: "segment-2",
            text: "Old bookmark",
            startTime: 3,
            endTime: 4,
            segmentIndex: 2,
          },
        ]);
      }
      return new Promise<string | null>(() => undefined);
    });

    function Harness({ contentId }: { contentId: string }) {
      localState = useUnifiedPlayerLocalState({
        sourceType: "podcast",
        contentId,
      });
      return React.createElement("TestHarness");
    }

    let tree!: ReturnType<typeof render>;
    tree = render(<Harness contentId="42" />);

    await waitFor(() => {
      expect(localState.unclearMarks).toHaveLength(1);
    });
    expect(localState.unclearMarks).toHaveLength(1);
    expect(localState.studyBasket).toHaveLength(1);
    expect(localState.bookmarkedSentences).toHaveLength(1);

    asyncStorage.setItem.mockClear();

    await act(async () => {
      tree.rerender(<Harness contentId="43" />);
      await Promise.resolve();
    });

    expect(localState.unclearMarks).toEqual([]);
    expect(localState.studyBasket).toEqual([]);
    expect(localState.bookmarkedSentences).toEqual([]);
    expect(asyncStorage.setItem).not.toHaveBeenCalled();
  });
});
