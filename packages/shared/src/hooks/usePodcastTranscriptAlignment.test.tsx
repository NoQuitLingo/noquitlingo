// @vitest-environment jsdom
import { QueryClient } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  aiConsentApi,
  authService,
  podcastApi,
  type PodcastAlignmentResponse,
} from "@noquitlingo/api";
import { ClientReadCache } from "../clientCache/clientReadCache";
import { createMemoryCacheStorage } from "../clientCache/memoryStorage";
import { useAiFeaturePermission } from "./useAiPermissions";
import {
  usePodcastAlignmentOffset,
  usePodcastTranscriptAlignment,
} from "./usePodcastTranscriptAlignment";

const capabilities = vi.hoisted(() => vi.fn());
vi.mock("../client-policy", async (original) => ({
  ...(await original<typeof import("../client-policy")>()),
  useClientCapabilities: capabilities,
}));

const response = (
  status: PodcastAlignmentResponse["status"] = "matched",
): PodcastAlignmentResponse => ({
  status,
  transcript_revision: "r1",
  offset_seconds: status === "matched" ? 37 : null,
  media_start_seconds: 100,
  media_end_seconds: 115,
});

function options() {
  return {
    episodeId: 1,
    identity: "source-a:r1",
    transcriptRevision: "r1",
    currentOffset: 0,
    permission: {
      allowed: true,
      canUse: vi.fn(() => true),
      confirm: vi.fn(async () => true),
      request: vi.fn(async () => true),
    },
    snapshot: vi.fn(async (seconds: 15 | 30) => ({
      pcmBase64: `window-${seconds}`,
      mediaStartSeconds: 115 - seconds,
      mediaEndSeconds: 115,
      isCurrent: (): boolean => true,
    })),
    onAligned: vi.fn(),
  };
}

beforeEach(() => {
  authService.setSessionScope("alignment-account-a");
  capabilities.mockReturnValue({
    features: {
      podcast_alignment: {
        state: "available",
        window_seconds: 15,
        max_window_seconds: 30,
      },
    },
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  authService.setSessionScope(null);
});

describe("podcast transcript alignment action", () => {
  it("aligns with the saved Live CC permission and applies the absolute offset", async () => {
    const input = options();
    const post = vi
      .spyOn(podcastApi, "alignTranscript")
      .mockResolvedValue(response());
    const save = vi
      .spyOn(aiConsentApi, "update")
      .mockRejectedValue(new Error("Unexpected consent write"));
    vi.spyOn(aiConsentApi, "read").mockResolvedValue({
      choices: [
        {
          feature: "live_cc",
          enabled: true,
          disclosure_version: "saved-live-cc",
          recipients: ["LumoraLingo"],
          alignment_recipients: ["Alibaba Cloud"],
          alignment_enabled: true,
        },
      ],
    });
    const { createAiConsentStore } = await import("./aiConsentStore");
    const store = createAiConsentStore({
      getItem: () => null,
      subscribe: () => () => {},
      randomUUID: () => "fixture",
      setItem: vi.fn(),
      removeItem: vi.fn(),
    });
    const client = new QueryClient();
    const cache = new ClientReadCache(createMemoryCacheStorage());
    cache.setScope("alignment-fixture");
    const { result, unmount } = renderHook(() => {
      const permission = useAiFeaturePermission(
        cache,
        "podcast_alignment",
        true,
        { store, prompt: vi.fn(), notify: vi.fn() },
        client,
      );
      return usePodcastTranscriptAlignment({ ...input, permission });
    });
    try {
      await waitFor(() => expect(result.current.available).toBe(true));
      await act(async () => {
        expect(await result.current.align()).toBe("aligned");
      });
      expect(save).not.toHaveBeenCalled();
    } finally {
      unmount();
      client.clear();
      cache.dispose();
    }
    expect(post).toHaveBeenCalledOnce();
    expect(post.mock.calls[0][1]).toMatchObject({
      pcm_base64: "window-15",
      media_start_seconds: 100,
      transcript_revision: "r1",
    });
    expect(input.onAligned).toHaveBeenCalledWith(
      37,
      expect.objectContaining({ pcmBase64: "window-15" }),
    );
  });

  it("does not offer alignment on a locked server even with permission", async () => {
    const input = options();
    const { result, rerender } = renderHook(() =>
      usePodcastTranscriptAlignment(input),
    );
    const align = result.current.align;
    capabilities.mockReturnValue({
      features: {
        podcast_alignment: {
          state: "locked",
          window_seconds: 15,
          max_window_seconds: 30,
        },
      },
    });
    rerender();
    expect(result.current.available).toBe(false);
    expect(await align()).toBeNull();
    expect(input.permission.request).not.toHaveBeenCalled();
    expect(input.snapshot).not.toHaveBeenCalled();
  });

  it("never snapshots or uploads when the grant cannot be confirmed", async () => {
    const input = options();
    input.permission.request.mockResolvedValue(false);
    const post = vi.spyOn(podcastApi, "alignTranscript");
    const { result } = renderHook(() => usePodcastTranscriptAlignment(input));
    await waitFor(() => expect(result.current.available).toBe(true));
    await act(async () => {
      expect(await result.current.align()).toBeNull();
    });
    expect(input.snapshot).not.toHaveBeenCalled();
    expect(post).not.toHaveBeenCalled();
  });

  it("returns the quota reason without changing the offset or trying a longer window", async () => {
    const input = options();
    const post = vi
      .spyOn(podcastApi, "alignTranscript")
      .mockRejectedValue({ code: "usage.quota_exhausted" });
    const { result } = renderHook(() => usePodcastTranscriptAlignment(input));
    await waitFor(() => expect(result.current.available).toBe(true));
    await act(async () => {
      expect(await result.current.align()).toEqual({
        message: { id: "errors:usage.quotaExhausted" },
      });
    });
    expect(input.onAligned).not.toHaveBeenCalled();
    expect(post).toHaveBeenCalledTimes(1);
    expect(result.current.busy).toBe(false);
  });

  it("uses a longer frozen window only after an eligible refusal", async () => {
    const input = options();
    const post = vi
      .spyOn(podcastApi, "alignTranscript")
      .mockResolvedValueOnce(response("insufficient_timing_anchors"))
      .mockResolvedValueOnce(response());
    const { result } = renderHook(() => usePodcastTranscriptAlignment(input));
    await waitFor(() => expect(result.current.available).toBe(true));
    await act(async () => {
      expect(await result.current.align()).toBe("aligned");
    });
    expect(post.mock.calls.map((call) => call[1].pcm_base64)).toEqual([
      "window-15",
      "window-30",
    ]);
  });

  it("never applies a diagnostic offset from contradictory timing", async () => {
    const input = options();
    const post = vi.spyOn(podcastApi, "alignTranscript").mockResolvedValue({
      ...response("inconsistent_timing"),
      offset_seconds: 5,
    });
    const { result } = renderHook(() => usePodcastTranscriptAlignment(input));
    await waitFor(() => expect(result.current.available).toBe(true));
    await act(async () => {
      expect(await result.current.align()).toBe("noMatch");
    });
    expect(post).toHaveBeenCalledOnce();
    expect(input.onAligned).not.toHaveBeenCalled();
  });

  it.each([
    "seek",
    "manual",
    "account",
    "revision",
    "permission",
    "capability",
  ])(
    "discards an in-flight result after %s and prevents duplicate requests",
    async (reason) => {
      const input = options();
      let current = true;
      input.snapshot.mockImplementation(async (seconds) => ({
        pcmBase64: `window-${seconds}`,
        mediaStartSeconds: 115 - seconds,
        mediaEndSeconds: 115,
        isCurrent: () => current,
      }));
      let finish!: (value: PodcastAlignmentResponse) => void;
      const post = vi.spyOn(podcastApi, "alignTranscript").mockImplementation(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      );
      const { result, rerender } = renderHook(
        (props) => usePodcastTranscriptAlignment(props),
        { initialProps: input },
      );
      await waitFor(() => expect(result.current.available).toBe(true));
      let pending!: Promise<unknown>;
      act(() => {
        pending = result.current.align();
      });
      await waitFor(() => expect(post).toHaveBeenCalledOnce());
      expect(await result.current.align()).toBeNull();
      act(() => {
        if (reason === "seek") current = false;
        if (reason === "manual") result.current.cancel();
        if (reason === "account") {
          authService.setSessionScope("b");
          authService.setSessionScope("alignment-account-a");
        }
        if (reason === "revision")
          rerender({ ...input, transcriptRevision: "r2" });
        if (reason === "capability") {
          capabilities.mockReturnValue({ features: {} });
          rerender(input);
        }
        if (reason === "permission") {
          input.permission.canUse.mockReturnValue(false);
          rerender({
            ...input,
            permission: { ...input.permission, allowed: false },
          });
        }
        finish(response());
      });
      await act(async () => {
        expect(await pending).toBeNull();
      });
      expect(input.onAligned).not.toHaveBeenCalled();
    },
  );
});

it("keeps automatic offsets scoped to the played source/revision without changing manual preferences", () => {
  const { result, rerender } = renderHook(
    ({ identity }) => usePodcastAlignmentOffset(identity, 2),
    { initialProps: { identity: "a:r1" } },
  );
  act(() => result.current.apply(37));
  expect(result.current.seconds).toBe(37);
  act(() => result.current.adjust(0.1));
  expect(result.current.seconds).toBe(37.1);
  rerender({ identity: "a:r2" });
  expect(result.current.seconds).toBe(2);
  expect(result.current.isAutomatic).toBe(false);
  rerender({ identity: "a:r1" });
  expect(result.current.seconds).toBe(2);
  let sameSource = true;
  act(() => result.current.apply(23, () => sameSource));
  sameSource = false;
  rerender({ identity: "a:r1" });
  expect(result.current.seconds).toBe(2);
});
