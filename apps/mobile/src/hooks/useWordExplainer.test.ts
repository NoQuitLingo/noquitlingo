import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@lumoralingo/api", () => ({
  authFetch: vi.fn(),
}));

vi.mock("@lumoralingo/shared", () => ({
  useWordExplainer: vi.fn(),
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

import { createBufferedMobileChunkDispatcher } from "./useWordExplainer";

afterEach(() => {
  vi.useRealTimers();
});

describe("createBufferedMobileChunkDispatcher", () => {
  it("coalesces rapid chunks into one UI update", () => {
    vi.useFakeTimers();
    const onChunk = vi.fn();

    const dispatcher = createBufferedMobileChunkDispatcher(
      {
        isCurrent: () => true,
        onChunk,
      },
      50,
    );

    dispatcher.push("hello ");
    dispatcher.push("world");

    expect(onChunk).not.toHaveBeenCalled();

    vi.advanceTimersByTime(49);
    expect(onChunk).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(onChunk).toHaveBeenCalledTimes(1);
    expect(onChunk).toHaveBeenCalledWith("hello world");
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
