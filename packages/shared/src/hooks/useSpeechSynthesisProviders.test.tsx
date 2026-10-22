// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { authService, speechSynthesisApi } from "@lumoralingo/api";
import { ClientReadCache } from "../clientCache/clientReadCache";
import { createMemoryCacheStorage } from "../clientCache/memoryStorage";
import type { LookupPronunciationServerProvider } from "../preferences/syncedPreferences";
import { useSpeechSynthesisProviders } from "./useSpeechSynthesisProviders";

let cache: ClientReadCache;
const metadata = {
  default_provider: "edge" as const,
  providers: ["edge", "deepgram"] as ("edge" | "deepgram")[],
};
const list = vi.spyOn(speechSynthesisApi, "listProviders");
beforeEach(() => {
  cache = new ClientReadCache(createMemoryCacheStorage());
  cache.setScope("account-a");
  list.mockReset().mockResolvedValue(metadata);
});
afterEach(() => {
  cleanup();
  cache.dispose();
});
const initial = {
  enabled: true,
  savedProvider: "default" as LookupPronunciationServerProvider,
};
const mount = (props = initial) =>
  renderHook((options) => useSpeechSynthesisProviders({ cache, ...options }), {
    initialProps: props,
  });

describe("connection-local speech provider choices", () => {
  it("loads only in server mode and resolves the default without replacing explicit choices", async () => {
    const { result, rerender } = mount({ ...initial, enabled: false });
    expect(list).not.toHaveBeenCalled();
    rerender(initial);
    await waitFor(() => expect(result.current.status).toBe("ready"));
    expect(result.current.providers).toEqual(["edge", "deepgram"]);
    expect(result.current.selectedProvider).toBe("edge");
    rerender({ ...initial, savedProvider: "deepgram" });
    expect(result.current.selectedProvider).toBe("deepgram");
    rerender({ ...initial, savedProvider: "worker" });
    expect(result.current.selectedProvider).toBeNull();
    expect(result.current.unavailableSelection).toBe(true);
    expect(result.current.isSelectable("worker")).toBe(false);
    expect(result.current.isSelectable("edge")).toBe(true);
    expect(list).toHaveBeenCalledTimes(1);
  });

  it("retires choices and late responses across A to B to A account changes", async () => {
    let resolve!: (data: typeof metadata) => void;
    list.mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    const { result } = mount();
    const obsoleteSignal = list.mock.calls[0][0]?.signal;
    act(() => {
      cache.setScope("account-b");
      cache.setScope("account-a");
    });
    expect(obsoleteSignal?.aborted).toBe(true);
    await waitFor(() => expect(result.current.status).toBe("ready"));
    await act(async () =>
      resolve({ default_provider: "edge", providers: ["edge"] }),
    );
    expect(result.current.providers).toEqual(["edge", "deepgram"]);
  });

  it("provides an explicit retry for failures and distinguishes a disabled server", async () => {
    list.mockRejectedValueOnce(new Error("private provider detail"));
    const { result } = mount();
    await waitFor(() => expect(result.current.status).toBe("error"));
    expect(result.current.providers).toEqual([]);
    list.mockResolvedValueOnce({ default_provider: null, providers: [] });
    act(() => result.current.retry());
    await waitFor(() => expect(result.current.status).toBe("ready"));
    expect(result.current.selectedProvider).toBeNull();
    expect(result.current.unavailableSelection).toBe(false);
  });

  it("refreshes when credentials become ready without a new account admission", async () => {
    let notify: (() => void) | undefined;
    const subscribe = vi
      .spyOn(authService, "subscribeAccessToken")
      .mockImplementation((listener) => {
        notify = () => listener("ready");
        return () => {
          notify = undefined;
        };
      });
    list.mockRejectedValueOnce(new Error("credentials not ready"));
    try {
      const { result, unmount } = mount();
      await waitFor(() => expect(result.current.status).toBe("error"));
      act(() => notify?.());
      await waitFor(() => expect(result.current.selectedProvider).toBe("edge"));
      expect(list).toHaveBeenCalledTimes(2);
      unmount();
      expect(notify).toBeUndefined();
    } finally {
      subscribe.mockRestore();
    }
  });
});
