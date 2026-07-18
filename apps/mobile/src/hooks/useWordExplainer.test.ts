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
const eventSourceMockState = vi.hoisted(() => ({
  instances: [] as any[],
}));

vi.mock("@lumoralingo/store", () => ({
  useSettingsStore: (selector: (state: any) => unknown) =>
    selector({
      enabledDictionarySourceIds: storeMockState.enabledDictionarySourceIds,
    }),
}));

vi.mock("react-native-sse", () => ({
  default: class MockEventSource {
    private listeners = new Map<string, Array<(event: any) => void>>();

    constructor() {
      eventSourceMockState.instances.push(this);
    }

    addEventListener(type: string, listener: (event: any) => void) {
      const listeners = this.listeners.get(type) || [];
      listeners.push(listener);
      this.listeners.set(type, listeners);
    }

    removeAllEventListeners() {
      this.listeners.clear();
    }

    close() {}

    emit(type: string, event: any) {
      this.listeners.get(type)?.forEach((listener) => listener(event));
    }
  },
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
import { buildCachedAuthenticatedSseOptions } from "../lib/authenticatedSse";

beforeEach(() => {
  vi.clearAllMocks();
  storeMockState.enabledDictionarySourceIds = ["local_ldoce"];
  eventSourceMockState.instances = [];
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

  it("paces SSE chunks that all arrive before the completion event", async () => {
    vi.useFakeTimers();
    vi.mocked(buildCachedAuthenticatedSseOptions).mockImplementation(
      (options: any) => options,
    );
    const onChunk = vi.fn();
    const onDone = vi.fn();

    useWordExplainer({ logLookups: false });
    const streamExplanation = vi.mocked(useSharedWordExplainer).mock.calls[0][0]
      .streamExplanation!;
    await streamExplanation(
      {
        text: "cached phrase",
        sentence: "This cached phrase has already been explained.",
        style: "default",
      },
      {
        isCurrent: () => true,
        onChunk,
        onDone,
        onError: vi.fn(),
        onImagePrompt: vi.fn(),
      },
    );

    const eventSource = eventSourceMockState.instances[0];
    eventSource.emit("message", {
      data: JSON.stringify({ type: "chunk", content: "a".repeat(70) }),
    });
    eventSource.emit("message", {
      data: JSON.stringify({ type: "chunk", content: "b".repeat(70) }),
    });
    eventSource.emit("message", {
      data: JSON.stringify({ type: "done" }),
    });

    expect(onChunk).not.toHaveBeenCalled();
    expect(onDone).not.toHaveBeenCalled();

    vi.advanceTimersByTime(30);
    expect(onChunk).toHaveBeenCalledTimes(1);
    expect(onDone).not.toHaveBeenCalled();

    vi.advanceTimersByTime(60);
    expect(onChunk).toHaveBeenCalledTimes(3);
    expect(onDone).toHaveBeenCalledTimes(1);
  });
});

describe("createBufferedMobileChunkDispatcher", () => {
  it("keeps a fast completed response progressive instead of merging it into one UI update", () => {
    vi.useFakeTimers();
    const onChunk = vi.fn();
    const onDrained = vi.fn();

    const dispatcher = createBufferedMobileChunkDispatcher(
      {
        isCurrent: () => true,
        onChunk,
      },
      30,
    );

    dispatcher.push("a".repeat(70));
    dispatcher.push("b".repeat(70));
    dispatcher.finish(onDrained);

    expect(onChunk).not.toHaveBeenCalled();
    expect(onDrained).not.toHaveBeenCalled();

    vi.advanceTimersByTime(30);
    expect(onChunk).toHaveBeenCalledTimes(1);
    expect(onChunk).toHaveBeenLastCalledWith("a".repeat(64));
    expect(onDrained).not.toHaveBeenCalled();

    vi.advanceTimersByTime(30);
    expect(onChunk).toHaveBeenCalledTimes(2);
    expect(onChunk).toHaveBeenLastCalledWith(
      "a".repeat(6) + "b".repeat(58),
    );
    expect(onDrained).not.toHaveBeenCalled();

    vi.advanceTimersByTime(30);
    expect(onChunk).toHaveBeenCalledTimes(3);
    expect(onChunk).toHaveBeenLastCalledWith("b".repeat(12));
    expect(onDrained).toHaveBeenCalledTimes(1);
  });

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
