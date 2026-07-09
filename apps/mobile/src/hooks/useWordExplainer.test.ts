import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@lumoralingo/api", () => ({
  authFetch: vi.fn(),
}));

vi.mock("@lumoralingo/shared", () => ({
  useWordExplainer: vi.fn(),
}));

const storeMockState = vi.hoisted(() => ({
  enabledDictionarySourceIds: ["local_ldoce"],
}));

vi.mock("@lumoralingo/store", () => ({
  useSettingsStore: (selector: (state: any) => unknown) =>
    selector({
      enabledDictionarySourceIds: storeMockState.enabledDictionarySourceIds,
    }),
}));

vi.mock("react-native-sse", () => ({
  default: class MockEventSource {},
}));

vi.mock("../lib/authenticatedSse", () => ({
  buildAuthenticatedSseOptions: vi.fn(),
  buildCachedAuthenticatedSseOptions: vi.fn(),
}));

vi.mock("../lib/platform-init", () => ({
  getApiBaseUrl: () => "http://127.0.0.1:8000",
}));

import {
  buildExplanationSseOptions,
  createBufferedMobileChunkDispatcher,
  useWordExplainer,
} from "./useWordExplainer";
import { useWordExplainer as useSharedWordExplainer } from "@lumoralingo/shared";

beforeEach(() => {
  vi.clearAllMocks();
  storeMockState.enabledDictionarySourceIds = ["local_ldoce"];
});

afterEach(() => {
  vi.useRealTimers();
});

describe("mobile useWordExplainer wrapper", () => {
  it("passes the account settings dictionary source selection", () => {
    useWordExplainer({ logLookups: false });

    expect(useSharedWordExplainer).toHaveBeenCalledWith(
      expect.objectContaining({
        logLookups: false,
        deferDictionaryLookup: true,
        dictionarySourceIds: ["local_ldoce"],
      }),
    );
  });

  it("passes an empty account selection so shared lookup can use default sources", () => {
    storeMockState.enabledDictionarySourceIds = [];

    useWordExplainer({ logLookups: false });

    expect(useSharedWordExplainer).toHaveBeenCalledWith(
      expect.objectContaining({
        dictionarySourceIds: [],
      }),
    );
  });
});

describe("createBufferedMobileChunkDispatcher", () => {
  it("drains large pending chunks over repeated UI updates", () => {
    vi.useFakeTimers();
    const onChunk = vi.fn();

    const dispatcher = createBufferedMobileChunkDispatcher(
      {
        isCurrent: () => true,
        onChunk,
      },
      50,
    );

    dispatcher.push("a".repeat(70));
    dispatcher.push("b".repeat(10));

    expect(onChunk).not.toHaveBeenCalled();

    vi.advanceTimersByTime(49);
    expect(onChunk).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(onChunk).toHaveBeenCalledTimes(1);
    expect(onChunk).toHaveBeenLastCalledWith("a".repeat(64));

    vi.advanceTimersByTime(49);
    expect(onChunk).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(1);
    expect(onChunk).toHaveBeenCalledTimes(2);
    expect(onChunk).toHaveBeenLastCalledWith("a".repeat(6) + "b".repeat(10));
  });

  it("flushes pending chunks before stream completion", () => {
    vi.useFakeTimers();
    const onChunk = vi.fn();

    const dispatcher = createBufferedMobileChunkDispatcher(
      {
        isCurrent: () => true,
        onChunk,
      },
      50,
    );

    dispatcher.push("final chunk");
    dispatcher.flushNow();

    expect(onChunk).toHaveBeenCalledTimes(1);
    expect(onChunk).toHaveBeenCalledWith("final chunk");

    vi.advanceTimersByTime(50);
    expect(onChunk).toHaveBeenCalledTimes(1);
  });
});

describe("buildExplanationSseOptions", () => {
  it("starts the native SSE connection without react-native-sse's default delay", () => {
    const options = buildExplanationSseOptions({
      text: "phrase",
      sentence: "A sentence with the phrase.",
      style: "default",
    });

    expect(options.pollingInterval).toBe(0);
    expect(options.timeoutBeforeConnection).toBe(0);
  });
});
