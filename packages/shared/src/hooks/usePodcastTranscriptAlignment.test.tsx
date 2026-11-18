// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  authService,
  podcastApi,
  type PodcastAlignmentResponse,
} from "@lumoralingo/api";
import {
  usePodcastAlignmentOffset,
  usePodcastTranscriptAlignment,
} from "./usePodcastTranscriptAlignment";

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
  vi.spyOn(podcastApi, "alignmentCapability").mockResolvedValue({
    available: true,
    window_seconds: 15,
    max_window_seconds: 30,
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  authService.setSessionScope(null);
});

describe("podcast transcript alignment action", () => {
  it("sends the short played window first and applies the absolute offset without a manual-control clamp", async () => {
    const input = options();
    const post = vi
      .spyOn(podcastApi, "alignTranscript")
      .mockResolvedValue(response());
    const { result } = renderHook(() => usePodcastTranscriptAlignment(input));
    await waitFor(() => expect(result.current.available).toBe(true));
    await act(async () => {
      expect(await result.current.align()).toBe("aligned");
    });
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
    expect(result.current.busy).toBe(false);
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

  it.each(["seek", "manual", "account", "revision"])(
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
