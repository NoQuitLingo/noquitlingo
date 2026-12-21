// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { authService } from "@lumoralingo/api";
import {
  bindClientPolicyAdmission,
  refreshClientCapabilities,
} from "../client-policy";
import { ClientReadCache } from "../clientCache/clientReadCache";
import { createMemoryCacheStorage } from "../clientCache/memoryStorage";
import type { LookupPronunciationServerProvider } from "../preferences/syncedPreferences";
import { useSpeechSynthesisProviders } from "./useSpeechSynthesisProviders";

let cache: ClientReadCache;
let unbind: () => void;
const metadata = {
  state: "available",
  default_provider: "edge",
  providers: ["edge", "deepgram"],
};
const offer = vi.fn();
beforeEach(() => {
  cache = new ClientReadCache(createMemoryCacheStorage());
  cache.setScope("account-a");
  authService.setSessionScope("account-a");
  offer.mockReset().mockResolvedValue(metadata);
  vi.spyOn(authService, "authFetch").mockImplementation(async () =>
    Response.json({
      schema_version: 1,
      backend_version: null,
      features: { speech_synthesis: await offer() },
    }),
  );
  unbind = bindClientPolicyAdmission(cache);
});
afterEach(() => {
  cleanup();
  unbind();
  cache.dispose();
  authService.setSessionScope(null);
  vi.restoreAllMocks();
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
    expect(offer).not.toHaveBeenCalled();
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
    expect(offer).toHaveBeenCalledTimes(1);
  });

  it("retires even captured provider actions when the feature becomes locked", async () => {
    const { result } = mount();
    await waitFor(() => expect(result.current.status).toBe("ready"));
    const { isSelectable } = result.current;
    offer.mockResolvedValueOnce({ ...metadata, state: "locked" });
    await act(async () => {
      await refreshClientCapabilities();
    });
    expect(isSelectable("edge")).toBe(false);
    expect(result.current.providers).toEqual([]);
    expect(result.current.status).toBe("ready");
  });

  it("rejects unsafe provider IDs and distinguishes a missing offer after refresh", async () => {
    offer.mockResolvedValueOnce({
      ...metadata,
      providers: ["edge", "https://private.worker"],
    });
    const { result } = mount();
    await waitFor(() => expect(result.current.status).toBe("error"));
    expect(result.current.providers).toEqual([]);
    offer.mockResolvedValueOnce(null);
    await act(async () => {
      await refreshClientCapabilities();
    });
    await waitFor(() => expect(result.current.status).toBe("ready"));
    expect(result.current.selectedProvider).toBeNull();
    expect(result.current.unavailableSelection).toBe(false);
  });

  it("refreshes when credentials become ready without a new account admission", async () => {
    const subscribe = vi.spyOn(authService, "subscribeAccessToken");
    unbind = bindClientPolicyAdmission(cache);
    offer.mockRejectedValueOnce(new Error("credentials not ready"));
    const { result } = mount();
    await waitFor(() => expect(result.current.status).toBe("error"));
    act(() => subscribe.mock.calls[0][0]("ready"));
    await waitFor(() => expect(result.current.selectedProvider).toBe("edge"));
    expect(offer).toHaveBeenCalledTimes(2);
  });
});
