// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import {
  ApiError,
  AuthRuntimeChangedError,
  authService,
  feedbackApi,
  nextCapabilityRequestId,
  type ClientCapabilities,
  type VerifiedUserAdmission,
} from "@noquitlingo/api";
import { focusManager, onlineManager } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useFeedbackCapability } from "../hooks/useFeedbackCapability";
import { usePodcastRecentTranscription } from "../hooks/usePodcastRecentTranscription";
import { usePodcastTranscriptAlignment } from "../hooks/usePodcastTranscriptAlignment";
import { ClientReadCache } from "../clientCache/clientReadCache";
import { createMemoryCacheStorage } from "../clientCache/memoryStorage";
import {
  adoptProfileCapabilities,
  bindClientPolicyAdmission,
  ensureClientCapabilities,
  ensurePodcastAudioRelayAllowed,
  refreshCapabilitiesOnRejection,
  refreshClientCapabilities,
  setVerificationOnlyClientScope,
  useBetaOptInAvailable,
  useClientCapabilities,
  useContinuingClientOffer,
  useClientPolicyReady,
  useInitialClientPolicyOutage,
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

function profile(value: unknown): VerifiedUserAdmission {
  return {
    user: {
      id: "1",
      email: "user@example.com",
      username: null,
      avatar_url: null,
      role: "user",
      is_active: true,
      created_at: "2026-01-01",
    },
    scope: authService.getSessionScope(),
    reboundFrom: null,
    capabilities: { value, requestId: nextCapabilityRequestId() },
    isCurrent: authService.captureRuntimeGuard(),
  };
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
  onlineManager.setOnline(true);
  focusManager.setFocused(undefined);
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

  it("does not restart a timed-out discovery when its token renewal finishes late", async () => {
    vi.useFakeTimers();
    admit("server-a:account-1");
    vi.mocked(authService.authFetch).mockRestore();
    await authService.setAccessToken("initial", 900);
    let reads = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
      if (String(url).endsWith("/refresh")) {
        await new Promise((resolve) => setTimeout(resolve, 5_000));
        return Response.json({ access_token: "renewed", expires_in: 900 });
      }
      return ++reads === 1
        ? new Response(null, { status: 401 })
        : Response.json(available);
    });
    try {
      const view = renderHook(() => useClientCapabilities());
      await act(() => vi.advanceTimersByTimeAsync(5_200));
      expect(await authService.getAccessToken()).toBe("renewed");
      expect(reads).toBe(1);
      await act(() => vi.advanceTimersByTimeAsync(1_100));
      expect(view.result.current).toEqual(available);
      expect(reads).toBe(2);
    } finally {
      localStorage.clear();
    }
  });

  it("seeds only the current profile and rejects late, invalid, and ABA responses", async () => {
    vi.useFakeTimers();
    admit("server-a:account-1");
    const original = profile(available);
    adoptProfileCapabilities(original);
    expect(await ensureClientCapabilities()).toEqual(available);
    expect(request).not.toHaveBeenCalled();
    const late = profile(available);
    const restricted = { ...available, features: {} };
    request.mockResolvedValueOnce(Response.json(restricted));
    await refreshClientCapabilities();
    adoptProfileCapabilities(late);
    adoptProfileCapabilities(profile({ ...available, schema_version: 2 }));
    expect(await ensureClientCapabilities()).toEqual(restricted);
    admit("server-b:account-2");
    admit("server-a:account-1");
    adoptProfileCapabilities(original);
    request.mockResolvedValueOnce(Response.json(restricted));
    expect(await ensureClientCapabilities()).toEqual(restricted);
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("accepts a verified fallback during discovery without letting an older flight overwrite it", async () => {
    vi.useFakeTimers();
    const scope = "server-a:account-1";
    authService.setSessionScope(scope);
    setVerificationOnlyClientScope(scope);
    let complete!: (value: Response) => void;
    request.mockReturnValueOnce(
      new Promise((resolve) => {
        complete = resolve;
      }),
    );
    const pending = ensureClientCapabilities();
    const feedback = { state: "available" };
    adoptProfileCapabilities(
      profile({ ...available, features: { ...available.features, feedback } }),
    );
    const view = renderHook(() => useClientCapabilities());
    expect(view.result.current?.features).toEqual({ feedback });
    complete(Response.json(available));
    expect((await pending)?.features).toEqual({ feedback });
  });

  it("shares three silent retries and waits for a fresh trigger after the budget", async () => {
    vi.useFakeTimers();
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    admit("server-a:account-1");
    request.mockImplementation(async () => new Response(null, { status: 503 }));
    const view = renderHook(() => [
      useClientCapabilities(),
      useClientPolicyReady(),
    ]);
    await act(async () => {
      await ensureClientCapabilities();
    });
    for (const [i, delay] of [2_000, 5_000, 15_000].entries()) {
      await act(() => vi.advanceTimersByTimeAsync(delay - 1));
      expect(request).toHaveBeenCalledTimes(i + 1);
      await act(() => vi.advanceTimersByTimeAsync(1));
      expect(view.result.current).toEqual([null, true]);
    }
    await act(() => vi.advanceTimersByTimeAsync(120_000));
    expect(request).toHaveBeenCalledTimes(4);
    request.mockResolvedValueOnce(Response.json(available));
    focusManager.setFocused(false);
    await act(async () => {
      focusManager.setFocused(true);
    });
    expect(view.result.current).toEqual([available, true]);
    expect(request).toHaveBeenCalledTimes(5);
  });

  it("does not lose a retry when a native timer fires just before its deadline", async () => {
    vi.useFakeTimers();
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    admit("server-a:account-1");
    request.mockResolvedValueOnce(new Response(null, { status: 503 }));
    const view = renderHook(() => useClientCapabilities());
    await act(async () => {
      await ensureClientCapabilities();
    });
    // The wall clock crosses the deadline while the early callback runs.
    const justBeforeDeadline = Date.now() + 1_999;
    vi.spyOn(Date, "now").mockReturnValueOnce(justBeforeDeadline);
    await act(() => vi.advanceTimersByTimeAsync(2_001));
    expect(view.result.current).toEqual(available);
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("counts a mount that beats an overdue timer against the same retry budget", async () => {
    vi.useFakeTimers();
    admit("server-a:account-1");
    request.mockImplementation(async () => new Response(null, { status: 503 }));
    renderHook(() => useClientCapabilities());
    await act(async () => {
      await ensureClientCapabilities();
    });
    vi.setSystemTime(Date.now() + 3_000);
    renderHook(() => useClientCapabilities());
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(request).toHaveBeenCalledTimes(4);
  });

  it("distinguishes cold transport loss from a feature offer or a denied read", async () => {
    admit("server-a:account-1");
    request.mockRejectedValueOnce(new TypeError("offline"));
    const view = renderHook(() => ({
      outage: useInitialClientPolicyOutage(),
      beta: useBetaOptInAvailable(),
    }));
    await act(async () => {
      await ensureClientCapabilities();
    });
    expect(view.result.current).toEqual({ outage: true, beta: false });
    request.mockResolvedValueOnce(new Response(null, { status: 403 }));
    await act(async () => {
      await refreshClientCapabilities();
    });
    expect(view.result.current).toEqual({ outage: false, beta: false });
    request.mockRejectedValueOnce(new TypeError("offline again"));
    await act(async () => {
      await refreshClientCapabilities();
    });
    expect(view.result.current).toEqual({ outage: false, beta: false });
    request.mockResolvedValueOnce(
      Response.json({ ...available, features: {} }),
    );
    await act(async () => {
      await refreshClientCapabilities();
    });
    expect(view.result.current).toEqual({ outage: false, beta: false });
  });

  it("waits offline, honors Retry-After across refresh and reconnect, then recovers", async () => {
    vi.useFakeTimers();
    onlineManager.setOnline(false);
    admit("server-a:account-1");
    request.mockResolvedValueOnce(
      new Response(null, { status: 429, headers: { "Retry-After": "30" } }),
    );
    const view = renderHook(() => useClientCapabilities());
    expect(request).not.toHaveBeenCalled();
    await act(async () => {
      onlineManager.setOnline(true);
    });
    onlineManager.setOnline(false);
    await act(async () => {
      onlineManager.setOnline(true);
      await refreshClientCapabilities();
      await vi.advanceTimersByTimeAsync(29_999);
    });
    expect(request).toHaveBeenCalledTimes(1);
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(view.result.current).toEqual(available);
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("expires failed hints at five minutes but keeps only the admitted workflow until withdrawal", async () => {
    vi.useFakeTimers();
    admit("server-a:account-1");
    await ensureClientCapabilities();
    const view = renderHook(
      (id: string) => {
        const offered = useBetaOptInAvailable();
        return { offered, continued: useContinuingClientOffer(offered, id) };
      },
      { initialProps: "book:1" },
    );
    request.mockRejectedValue(new TypeError("offline"));
    await act(async () => {
      adoptProfileCapabilities(profile(available));
      await vi.advanceTimersByTimeAsync(60_000);
      expect(await ensureClientCapabilities()).toEqual(available);
      await vi.advanceTimersByTimeAsync(239_999);
    });
    expect(view.result.current).toEqual({ offered: true, continued: true });
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(view.result.current).toEqual({ offered: false, continued: true });
    view.rerender("book:2");
    expect(view.result.current.continued).toBe(false);
    request.mockResolvedValueOnce(Response.json(available));
    await act(async () => {
      await refreshClientCapabilities();
    });
    expect(view.result.current.continued).toBe(true);
    request.mockResolvedValueOnce(
      Response.json({ ...available, features: {} }),
    );
    await act(async () => {
      await refreshClientCapabilities();
    });
    expect(view.result.current.continued).toBe(false);
  });

  it.each(["credentials", "response"])(
    "expires upload offers while waiting for %s without replaying work",
    async (phase) => {
      vi.useFakeTimers();
      vi.mocked(authService.authFetch).mockRestore();
      const scope = "server-a:account-1";
      admit(scope);
      adoptProfileCapabilities(
        profile({
          ...available,
          features: {
            feedback: { state: "available" },
            podcast_alignment: {
              state: "available",
              window_seconds: 15,
              max_window_seconds: 30,
            },
            podcast_recent_transcription: {
              state: "available",
              window_seconds: 15,
              prepared_audio: true,
              tempo_restoration: true,
            },
          },
        }),
      );
      let release!: () => void;
      const wait = new Promise<void>((resolve) => {
        release = resolve;
      });
      const token = vi
        .spyOn(authService, "getAccessToken")
        .mockImplementation(async () => {
          if (phase === "credentials") await wait;
          return null;
        });
      const receipt = {
        received: true,
        id: "11111111-1111-4111-8111-111111111111",
      };
      const send = vi
        .spyOn(globalThis, "fetch")
        .mockImplementation(async (url) => {
          await wait;
          if (String(url).endsWith("/feedback")) return Response.json(receipt);
          return Response.json(
            String(url).endsWith("/align-transcript")
              ? {
                  status: "matched",
                  transcript_revision: "r1",
                  offset_seconds: 3,
                }
              : { text: "clip" },
          );
        });
      const input = {
        episodeId: 1,
        identity: "episode",
        snapshot: async () => ({
          pcmBase64: "sample",
          mediaStartSeconds: 0,
          mediaEndSeconds: 15,
          isCurrent: () => true,
        }),
      };
      const { result, rerender } = renderHook(() => ({
        clip: usePodcastRecentTranscription(input),
        alignment: usePodcastTranscriptAlignment({
          ...input,
          transcriptRevision: "r1",
          currentOffset: 0,
          onAligned: vi.fn(),
          permission: {
            allowed: true,
            canUse: () => true,
            confirm: async () => true,
            request: async () => true,
          },
        }),
        feedback: useFeedbackCapability(scope, true),
      }));
      const sent = phase === "response";
      await act(async () => {
        const { clip, alignment, feedback } = result.current;
        const pending = Promise.all([
          clip.transcribe(),
          alignment.align(),
          feedbackApi
            .submit(new FormData(), receipt.id, {
              isCurrent: feedback.canSubmit,
            })
            .catch((error) => error),
        ]);
        await vi.advanceTimersByTimeAsync(0);
        expect(token).toHaveBeenCalledTimes(3);
        expect(send).toHaveBeenCalledTimes(sent ? 3 : 0);
        // A suspended renderer may not have published timer expiry at dispatch.
        vi.setSystemTime(Date.now() + 300_000);
        if (sent) rerender();
        release();
        const [, aligned, feedbackResult] = await pending;
        expect(aligned).toBe(sent ? "aligned" : null);
        if (sent) expect(feedbackResult).toEqual(receipt);
        else expect(feedbackResult).toBeInstanceOf(AuthRuntimeChangedError);
      });
      expect(send).toHaveBeenCalledTimes(sent ? 3 : 0);
      expect(result.current.clip.state.status).toBe(sent ? "ready" : "idle");
      expect(result.current.alignment.busy).toBe(false);
    },
  );

  it("re-arms the remaining delay when the first subscriber arrives during backoff", async () => {
    vi.useFakeTimers();
    admit("server-a:account-1");
    request.mockResolvedValueOnce(
      new Response(null, { status: 503, headers: { "Retry-After": "10" } }),
    );
    expect(await ensureClientCapabilities()).toBeNull();
    vi.advanceTimersByTime(7_000);
    const view = renderHook(() => useClientCapabilities());
    await act(() => vi.advanceTimersByTimeAsync(2_999));
    expect(request).toHaveBeenCalledTimes(1);
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(view.result.current).toEqual(available);
  });

  it("keeps a blocked discovery path distinct from confirmed account denial", async () => {
    admit("server-a:account-1");
    const view = renderHook(() => useBetaOptInAvailable("book:1"));
    await act(async () => {
      await ensureClientCapabilities();
    });
    request.mockResolvedValueOnce(new Response(null, { status: 403 }));
    await act(async () => {
      await refreshClientCapabilities();
    });
    expect(view.result.current).toBe(true);
    const earlier = profile(available);
    request.mockResolvedValueOnce(
      Response.json({ error: "auth.account.deleted" }, { status: 403 }),
    );
    await act(async () => {
      await refreshClientCapabilities();
    });
    act(() => adoptProfileCapabilities(earlier));
    expect(view.result.current).toBe(false);
  });

  it("keeps the host-bound Local-Only sidecar reachable offline and ignores account offers", async () => {
    onlineManager.setOnline(false);
    authService.setTokenRefreshOwner("host");
    try {
      admit("desktop:local");
      authService.bindHostLocalSubject("desktop:local", "local:reader");
      adoptProfileCapabilities(profile(available));
      request.mockResolvedValueOnce(
        Response.json({ ...available, features: {} }),
      );
      expect(await ensurePodcastAudioRelayAllowed()).toBe(false);
      expect(request).toHaveBeenCalledOnce();
    } finally {
      authService.setTokenRefreshOwner("client");
    }
  });

  it("retires retry timers when the admission is withdrawn", async () => {
    vi.useFakeTimers();
    admit("server-a:account-1");
    request.mockRejectedValueOnce(new Error("blocked"));
    renderHook(() => useClientCapabilities());
    await act(async () => {
      await ensureClientCapabilities();
    });
    act(() => authService.invalidateRuntime());
    await vi.advanceTimersByTimeAsync(30_000);
    expect(request).toHaveBeenCalledTimes(1);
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
      expect(view.result.current).toBe(true);
      // Reconnect before the automatic retry, keeping the last valid offer.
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

  it.each([401, 403, 404, 200])(
    "does not loop on rejected or invalid discovery (%i)",
    async (status) => {
      vi.useFakeTimers();
      admit("server-a:account-1");
      request.mockResolvedValueOnce(
        Response.json({ ...available, schema_version: 2 }, { status }),
      );
      const view = renderHook(() => useClientCapabilities());
      await act(async () => {
        await ensureClientCapabilities();
      });
      expect(view.result.current).toBeNull();
      await act(() => vi.advanceTimersByTimeAsync(60_000));
      expect(request).toHaveBeenCalledTimes(1);
      await act(async () => {
        await ensureClientCapabilities();
      });
      expect(view.result.current).toEqual(available);
    },
  );
});
