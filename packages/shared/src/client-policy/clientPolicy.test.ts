// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import {
  ApiError,
  authService,
  type ClientCapabilities,
} from "@lumoralingo/api";
import { focusManager, onlineManager } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ClientReadCache } from "../clientCache/clientReadCache";
import { createMemoryCacheStorage } from "../clientCache/memoryStorage";
import {
  bindClientPolicyAdmission,
  ensureClientCapabilities,
  ensurePodcastAudioRelayAllowed,
  refreshCapabilitiesOnRejection,
  refreshClientCapabilities,
  setVerificationOnlyClientScope,
  useBetaOptInAvailable,
  useClientCapabilities,
  useClientPolicyReady,
  usePodcastAudioRelayAllowed,
} from "./index";

const available: ClientCapabilities = {
  schema_version: 1,
  backend_version: "dev",
  features: {
    podcast_audio_relay: { state: "available" },
    beta_opt_in: { state: "available" },
  },
};
const request = vi.fn<typeof authService.authFetch>();
let cache: ClientReadCache;
let unbind: () => void;

function admit(scope: string) {
  authService.setSessionScope(scope);
  cache.setScope(scope);
}

beforeEach(() => {
  cache = new ClientReadCache(createMemoryCacheStorage());
  unbind = bindClientPolicyAdmission(cache);
  request.mockReset().mockImplementation(async () => Response.json(available));
  vi.spyOn(authService, "authFetch").mockImplementation(request);
});

afterEach(() => {
  cleanup();
  unbind();
  cache.dispose();
  authService.setSessionScope(null);
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("client capabilities admission", () => {
  it("shares one private read across hooks and imperative readers and publishes a downgrade", async () => {
    await expect(ensurePodcastAudioRelayAllowed()).resolves.toBe(false);
    expect(request).not.toHaveBeenCalled();
    admit("server-a:account-1");
    const { result } = renderHook(() => ({
      capabilities: useClientCapabilities(),
      ready: useClientPolicyReady(),
      beta: useBetaOptInAvailable(),
      relay: usePodcastAudioRelayAllowed(),
    }));
    expect(result.current).toEqual({
      capabilities: undefined,
      ready: false,
      beta: false,
      relay: false,
    });
    await act(async () => {
      await expect(ensurePodcastAudioRelayAllowed()).resolves.toBe(true);
    });
    expect(result.current).toEqual({
      capabilities: available,
      ready: true,
      beta: true,
      relay: true,
    });
    await expect(ensureClientCapabilities()).resolves.toBe(
      result.current.capabilities,
    );
    expect(request).toHaveBeenCalledExactlyOnceWith(
      "/api/client-capabilities",
      {
        method: "GET",
        cache: "no-store",
        signal: expect.any(AbortSignal),
      },
    );

    request.mockResolvedValueOnce(
      Response.json({
        ...available,
        features: { beta_opt_in: { state: "locked" } },
      }),
    );
    await act(async () => {
      await Promise.all([
        refreshClientCapabilities(),
        refreshClientCapabilities(),
      ]);
    });
    expect(request).toHaveBeenCalledTimes(2);
    expect(result.current).toMatchObject({
      ready: true,
      beta: false,
      relay: false,
    });
    act(() => authService.invalidateRuntime());
    expect(result.current.capabilities).toBeNull();
    await expect(ensureClientCapabilities()).resolves.toBeNull();
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("retires the old request even when the same scope is re-admitted", async () => {
    admit("server-a:account-1");
    let complete!: (response: Response) => void;
    request.mockReturnValueOnce(
      new Promise((resolve) => {
        complete = resolve;
      }),
    );
    const pending = ensurePodcastAudioRelayAllowed();
    const oldSignal = request.mock.calls[0][1]?.signal;
    admit("server-b:account-2");
    admit("server-a:account-1");
    expect(oldSignal?.aborted).toBe(true);
    request.mockResolvedValueOnce(
      Response.json({ ...available, features: {} }),
    );
    await expect(ensurePodcastAudioRelayAllowed()).resolves.toBe(false);
    complete(Response.json(available));
    await expect(pending).resolves.toBe(false);
    await expect(ensurePodcastAudioRelayAllowed()).resolves.toBe(false);
  });

  it("restricts a verification-only session to feedback until learning is admitted", async () => {
    const scope = "server-a:unverified";
    authService.setSessionScope(scope);
    const feedback = { state: "available" };
    request.mockResolvedValueOnce(
      Response.json({
        ...available,
        features: { ...available.features, feedback },
      }),
    );
    setVerificationOnlyClientScope(scope);
    expect((await ensureClientCapabilities())?.features).toEqual({ feedback });
    expect(cache.getScope()).toBeNull();

    request.mockReturnValueOnce(new Promise(() => {}));
    const pending = refreshClientCapabilities();
    cache.setScope(scope);
    setVerificationOnlyClientScope(null);
    await expect(pending).resolves.toBeNull();
    await expect(ensurePodcastAudioRelayAllowed()).resolves.toBe(true);
    expect(request).toHaveBeenCalledTimes(3);
  });

  it("refreshes a rejected OCR offer once and still surfaces the original failure", async () => {
    admit("server-a:account-1");
    request.mockResolvedValueOnce(
      Response.json({
        ...available,
        features: { ocr: { state: "available", comic_item_jobs: true } },
      }),
    );
    await ensureClientCapabilities();
    const error = new ApiError(503, "Unavailable", undefined, {
      code: "content.ocr.unavailable",
      params: {},
      retryable: true,
    });
    await expect(
      refreshCapabilitiesOnRejection(Promise.reject(error)),
    ).rejects.toBe(error);
    expect((await ensureClientCapabilities())?.features.ocr).toBeUndefined();
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("shares a post-rejection refresh instead of publishing an older background answer", async () => {
    vi.useFakeTimers();
    admit("server-a:account-1");
    await expect(ensurePodcastAudioRelayAllowed()).resolves.toBe(true);
    vi.advanceTimersByTime(60_000);
    request.mockReturnValueOnce(new Promise(() => {}));
    const background = ensurePodcastAudioRelayAllowed();
    const locked = { ...available, features: {} };
    request.mockResolvedValueOnce(Response.json(locked));
    await expect(
      Promise.all([
        background,
        refreshClientCapabilities(),
        refreshClientCapabilities(),
      ]),
    ).resolves.toEqual([false, locked, locked]);
    expect(request).toHaveBeenCalledTimes(3);
  });

  it("replaces a request started before credentials were ready and fences expiry", async () => {
    const tokens = vi.spyOn(authService, "subscribeAccessToken");
    const retirements = vi.spyOn(authService, "subscribeRuntimeRetirement");
    unbind = bindClientPolicyAdmission(cache);
    admit("server-a:account-1");
    request.mockReturnValueOnce(new Promise(() => {}));
    const pending = ensurePodcastAudioRelayAllowed();
    tokens.mock.calls[0][0]("ready");
    await expect(pending).resolves.toBe(true);
    retirements.mock.calls[0][0]();
    expect(cache.getScope()).toBe("server-a:account-1");
    await expect(refreshClientCapabilities()).resolves.toBeNull();
    expect(request).toHaveBeenCalledTimes(2);
    tokens.mock.calls[0][0]("renewed");
    await expect(ensurePodcastAudioRelayAllowed()).resolves.toBe(true);
  });

  it("shares a four-second deadline across a mid-read credential change", async () => {
    vi.useFakeTimers();
    const tokens = vi.spyOn(authService, "subscribeAccessToken");
    unbind = bindClientPolicyAdmission(cache);
    admit("server-a:account-1");
    request.mockImplementation(() => new Promise(() => {}));
    const pending = ensureClientCapabilities();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(request.mock.calls[0][1]?.signal?.aborted).toBe(false);

    tokens.mock.calls[0][0]("renewed");
    await vi.advanceTimersByTimeAsync(999);
    const replacement = request.mock.calls[1][1]?.signal;
    expect(replacement?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(replacement?.aborted).toBe(true);
    await expect(pending).resolves.toBeNull();
  });

  it("does not keep restarting discovery when only token renewal succeeds", async () => {
    vi.mocked(authService.authFetch).mockRestore();
    admit("server-a:account-1");
    await authService.setAccessToken("initial", 900);
    let reads = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
      if (String(url).endsWith("/refresh")) {
        return Response.json({
          access_token: `renewed-${reads}`,
          expires_in: 900,
        });
      }
      // A third read would incorrectly turn this failed discovery into a success.
      return ++reads <= 2
        ? new Response(null, { status: 401 })
        : Response.json(available);
    });
    try {
      await expect(ensureClientCapabilities()).resolves.toBeNull();
      expect(reads).toBe(2);
    } finally {
      localStorage.clear();
    }
  });

  it("revalidates stale mounted offers on focus and reconnect, not on a timer", async () => {
    vi.useFakeTimers();
    admit("server-a:account-1");
    const view = renderHook(() => usePodcastAudioRelayAllowed());
    await act(async () => {
      await ensureClientCapabilities();
    });
    expect(view.result.current).toBe(true);
    try {
      focusManager.setFocused(false);
      vi.advanceTimersByTime(60_000);
      expect(request).toHaveBeenCalledTimes(1);
      request.mockRejectedValueOnce(new Error("offline"));
      await act(async () => {
        focusManager.setFocused(true);
      });
      expect(view.result.current).toBe(false);
      // Reconnect before the five-second failure backoff expires.
      onlineManager.setOnline(false);
      await act(async () => {
        onlineManager.setOnline(true);
      });
      expect(view.result.current).toBe(true);
      expect(request).toHaveBeenCalledTimes(3);
    } finally {
      view.unmount();
      focusManager.setFocused(undefined);
      onlineManager.setOnline(true);
    }
  });

  it("fails closed on unknown response versions and retries failures sooner than valid answers", async () => {
    vi.useFakeTimers();
    admit("server-a:account-1");
    request.mockResolvedValueOnce(
      Response.json({ ...available, schema_version: 2 }),
    );
    await expect(ensureClientCapabilities()).resolves.toBeNull();
    await expect(ensurePodcastAudioRelayAllowed()).resolves.toBe(false);
    expect(request).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(5_000);
    await expect(ensurePodcastAudioRelayAllowed()).resolves.toBe(true);
    vi.advanceTimersByTime(5_000);
    await expect(ensurePodcastAudioRelayAllowed()).resolves.toBe(true);
    expect(request).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(55_000);
    request.mockRejectedValueOnce(new Error("offline"));
    await expect(ensurePodcastAudioRelayAllowed()).resolves.toBe(false);
    await expect(refreshClientCapabilities()).resolves.toEqual(available);
  });
});
