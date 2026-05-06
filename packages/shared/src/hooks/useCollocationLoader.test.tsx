import React from "react";
import { act, create } from "react-test-renderer";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const apiMocks = vi.hoisted(() => ({
  detectCollocationsBatch: vi.fn(),
  prefetchCollocations: vi.fn(),
}));

vi.mock("@lumoralingo/api", () => ({
  sentenceStudyApi: {
    detectCollocationsBatch: apiMocks.detectCollocationsBatch,
    prefetchCollocations: apiMocks.prefetchCollocations,
  },
}));

import { useCollocationLoader, type UseCollocationLoaderReturn } from "./useCollocationLoader";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const originalConsoleError = console.error;
const consoleErrorSpy = vi
  .spyOn(console, "error")
  .mockImplementation((...args: Parameters<typeof console.error>) => {
    if (
      typeof args[0] === "string" &&
      args[0].includes("react-test-renderer is deprecated")
    ) {
      return;
    }

    originalConsoleError(...args);
  });

afterAll(() => {
  consoleErrorSpy.mockRestore();
});

function HookHarness({
  onValue,
}: {
  onValue: (value: UseCollocationLoaderReturn) => void;
}) {
  const value = useCollocationLoader({ enabled: true, prefetchAhead: 5 });
  onValue(value);
  return null;
}

describe("useCollocationLoader", () => {
  beforeEach(() => {
    apiMocks.detectCollocationsBatch.mockReset();
    apiMocks.prefetchCollocations.mockReset();
  });

  it("does not prefetch sentences already pending in a foreground load", () => {
    let loader!: UseCollocationLoaderReturn;
    apiMocks.detectCollocationsBatch.mockReturnValue(new Promise(() => {}));

    act(() => {
      create(<HookHarness onValue={(value) => (loader = value)} />);
    });

    act(() => {
      void loader.loadCollocations(["First pending sentence.", "Second pending sentence."]);
      loader.prefetchCollocations([
        "First pending sentence.",
        "Second pending sentence.",
        "Fresh upcoming sentence.",
      ]);
    });

    expect(apiMocks.prefetchCollocations).toHaveBeenCalledTimes(1);
    expect(apiMocks.prefetchCollocations).toHaveBeenCalledWith([
      "Fresh upcoming sentence.",
    ]);
  });
});
