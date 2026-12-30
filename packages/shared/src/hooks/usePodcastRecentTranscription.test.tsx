// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  authService,
  podcastApi,
  type PodcastRecentTranscriptionResponse,
} from "@noquitlingo/api";
import { usePodcastRecentTranscription } from "./usePodcastRecentTranscription";

const capabilities = vi.hoisted(() => vi.fn());
vi.mock("../client-policy", async (original) => ({
  ...(await original<typeof import("../client-policy")>()),
  useClientCapabilities: capabilities,
}));

const recent = {
  state: "available",
  window_seconds: 15,
  prepared_audio: true,
  tempo_restoration: true,
};
const response: PodcastRecentTranscriptionResponse = {
  content_language: "en-US",
  text: "I'd listen again.",
  media_start_seconds: 100,
  media_end_seconds: 115,
};
function options() {
  return {
    episodeId: 1,
    identity: "source-a",
    snapshot: vi.fn(async () => ({
      pcmBase64: "actual-playback",
      mediaStartSeconds: 100,
      mediaEndSeconds: 115,
      isCurrent: () => true,
      isSameSource: () => true,
    })),
  };
}
beforeEach(() => {
  authService.setSessionScope("recent-account-a");
  capabilities.mockReturnValue({
    features: { podcast_recent_transcription: recent },
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  authService.setSessionScope(null);
});

it.each([
  { ...recent, state: "locked" },
  null,
  { ...recent, prepared_audio: false },
])(
  "does not capture, pause, or upload when prepared Clip is unsupported",
  async (feature) => {
    capabilities.mockReturnValue({
      features: { podcast_recent_transcription: feature },
    });
    const input = {
      ...options(),
      pause: vi.fn(),
      prepareAudio: true,
      waitForCapture: true,
    };
    const post = vi.spyOn(podcastApi, "transcribeRecent");
    const { result } = renderHook(() => usePodcastRecentTranscription(input));
    expect(result.current.available).toBe(false);
    await act(() => result.current.transcribe());
    expect(input.snapshot).not.toHaveBeenCalled();
    expect(input.pause).not.toHaveBeenCalled();
    expect(post).not.toHaveBeenCalled();
  },
);

it("retires a pending capture if Clip is withdrawn while permission is being checked", async () => {
  const input = options();
  let approve!: (value: boolean) => void;
  const confirmUpload = () =>
    new Promise<boolean>((resolve) => {
      approve = resolve;
    });
  const pause = vi.fn();
  const post = vi.spyOn(podcastApi, "transcribeRecent");
  const { result, rerender } = renderHook(() =>
    usePodcastRecentTranscription({
      ...input,
      confirmUpload,
      pause,
      waitForCapture: true,
    }),
  );
  let pending!: Promise<void>;
  act(() => {
    pending = result.current.transcribe();
  });
  expect(input.snapshot).toHaveBeenCalledWith(15);
  capabilities.mockReturnValue(null);
  rerender();
  await act(async () => {
    approve(true);
    await pending;
  });
  expect(pause).not.toHaveBeenCalled();
  expect(post).not.toHaveBeenCalled();
});

it("reports unsupported native binaries and unreadable sources without submitting ASR", async () => {
  const input = options();
  input.snapshot.mockRejectedValue(new Error("capture_unavailable"));
  const post = vi.spyOn(podcastApi, "transcribeRecent");
  const { result } = renderHook(() => usePodcastRecentTranscription(input));
  await waitFor(() => expect(result.current.available).toBe(true));
  await act(() => result.current.transcribe());
  expect(result.current.state).toEqual({ status: "unavailable" });
  expect(post).not.toHaveBeenCalled();
});

it("keeps empty prepared recognition unsaveable", async () => {
  const input = options();
  const window = await input.snapshot();
  vi.spyOn(podcastApi, "transcribeRecent").mockResolvedValue({
    ...response,
    text: " ",
    prepared_audio: {
      pcm_base64: "prepared",
      duration_seconds: 15,
      sample_rate_hz: 16000,
      channels: 1,
      encoding: "pcm_s16le",
    },
  });
  const { result } = renderHook(() =>
    usePodcastRecentTranscription({
      ...input,
      prepareAudio: true,
      snapshot: async () => ({
        ...window,
        captureStage: "pre_speed",
        playbackRate: 1,
      }),
    }),
  );
  await waitFor(() => expect(result.current.available).toBe(true));
  await act(() => result.current.transcribe());
  expect(result.current.state.status).toBe("empty");
  expect(result.current.state.segment).toBeUndefined();
});

it("transcribes one frozen 15-second window without requiring an existing transcript", async () => {
  const input = options();
  const post = vi
    .spyOn(podcastApi, "transcribeRecent")
    .mockResolvedValue(response);
  const { result } = renderHook(() => usePodcastRecentTranscription(input));
  await waitFor(() => expect(result.current.available).toBe(true));
  await act(() => result.current.transcribe());
  expect(input.snapshot).toHaveBeenCalledWith(15);
  expect(post).toHaveBeenCalledWith(
    1,
    {
      pcm_base64: "actual-playback",
      media_start_seconds: 100,
      media_end_seconds: 115,
    },
    expect.objectContaining({ signal: expect.any(AbortSignal) }),
  );
  expect(result.current.state).toEqual({ status: "ready", result: response });
});

it("retries preparation against the same capture and pauses only when taking the snapshot", async () => {
  const input = options();
  const window = await input.snapshot();
  const replayAudio = {
    pcm16Base64: "local-replay-only",
    sampleRate: 48000,
    channelCount: 2,
  };
  const snapshot = vi.fn(async () => ({
    ...window,
    captureStage: "pre_speed" as const,
    playbackRate: 1.5,
    replayAudio,
  }));
  const pause = vi.fn();
  const post = vi
    .spyOn(podcastApi, "transcribeRecent")
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce({
      ...response,
      prepared_audio: {
        pcm_base64: "prepared",
        duration_seconds: 15,
        sample_rate_hz: 16000,
        channels: 1,
        encoding: "pcm_s16le",
      },
    });
  const { result } = renderHook(() =>
    usePodcastRecentTranscription({
      ...input,
      snapshot,
      pause,
      prepareAudio: true,
    }),
  );
  await waitFor(() => expect(result.current.available).toBe(true));
  await act(() => result.current.transcribe());
  await act(() => result.current.transcribe());
  expect(snapshot).toHaveBeenCalledTimes(1);
  expect(pause).toHaveBeenCalledTimes(1);
  expect(post.mock.calls[0][1]).toEqual(post.mock.calls[1][1]);
  expect(post.mock.calls[1][1]).toEqual({
    pcm_base64: "actual-playback",
    media_start_seconds: 100,
    media_end_seconds: 115,
    prepare_audio: true,
    capture_stage: "pre_speed",
    capture_playback_rate: 1.5,
  });
  expect(result.current.state.segment).toMatchObject({
    captureId: post.mock.calls[0][2].captureId,
    episodeId: 1,
    startSeconds: 100,
    endSeconds: 115,
    transcript: response.text,
    audio: { pcm_base64: "prepared" },
    replayAudio,
  });
});

it("does not retry a frozen sped-up clip after tempo restoration is withdrawn", async () => {
  const input = options();
  const window = await input.snapshot();
  const snapshot = vi.fn(async () => ({
    ...window,
    captureStage: "post_speed" as const,
    playbackRate: 1.5,
  }));
  const post = vi
    .spyOn(podcastApi, "transcribeRecent")
    .mockRejectedValue(new Error("offline"));
  const { result, rerender } = renderHook(() =>
    usePodcastRecentTranscription({
      ...input,
      snapshot,
      prepareAudio: true,
    }),
  );
  await act(() => result.current.transcribe());
  expect(result.current.state.status).toBe("error");
  capabilities.mockReturnValue({
    features: {
      podcast_recent_transcription: { ...recent, tempo_restoration: false },
    },
  });
  rerender();
  await act(() => result.current.transcribe());
  expect(result.current.state.status).toBe("unavailable");
  expect(post).toHaveBeenCalledOnce();
  expect(snapshot).toHaveBeenCalledOnce();
});

it("does not reuse a frozen window for upload when a retry discovers permission is Off", async () => {
  const input = options();
  const confirmUpload = vi
    .fn()
    .mockResolvedValueOnce(true)
    .mockResolvedValueOnce(false);
  const post = vi
    .spyOn(podcastApi, "transcribeRecent")
    .mockRejectedValueOnce(new Error("fixture failure"));
  const { result } = renderHook(() =>
    usePodcastRecentTranscription({ ...input, confirmUpload }),
  );
  await waitFor(() => expect(result.current.available).toBe(true));
  await act(() => result.current.transcribe());
  expect(result.current.state.status).toBe("error");
  await act(() => result.current.transcribe());
  expect(confirmUpload).toHaveBeenCalledTimes(2);
  expect(post).toHaveBeenCalledTimes(1);
  expect(input.snapshot).toHaveBeenCalledTimes(1);
});

it("does not upload incomplete history and lets the user retry after more playback", async () => {
  const input = options();
  input.snapshot.mockResolvedValueOnce(null as never);
  const post = vi
    .spyOn(podcastApi, "transcribeRecent")
    .mockResolvedValue({ ...response, text: "" });
  const pause = vi.fn();
  const onCaptured = vi.fn();
  const { result } = renderHook(() =>
    usePodcastRecentTranscription({ ...input, waitForCapture: true, pause }),
  );
  await waitFor(() => expect(result.current.available).toBe(true));
  await act(() => result.current.transcribe({ onCaptured }));
  expect(result.current.state.status).toBe("notReady");
  expect(post).not.toHaveBeenCalled();
  expect(pause).not.toHaveBeenCalled();
  expect(onCaptured).not.toHaveBeenCalled();
  await act(() => result.current.transcribe({ onCaptured }));
  expect(onCaptured).toHaveBeenCalledOnce();
  expect(pause).toHaveBeenCalledOnce();
  expect(result.current.state.status).toBe("empty");
});

it.each(["close", "source", "account"])(
  "rejects late text after %s and prevents duplicate uploads",
  async (reason) => {
    let finish!: (value: PodcastRecentTranscriptionResponse) => void;
    const post = vi.spyOn(podcastApi, "transcribeRecent").mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const input = options();
    const { result, rerender } = renderHook(
      (props) => usePodcastRecentTranscription(props),
      { initialProps: input },
    );
    await waitFor(() => expect(result.current.available).toBe(true));
    let pending!: Promise<void>;
    act(() => {
      pending = result.current.transcribe();
    });
    await waitFor(() => expect(post).toHaveBeenCalledOnce());
    await act(() => result.current.transcribe());
    expect(post).toHaveBeenCalledOnce();
    act(() => {
      if (reason === "close") result.current.clear();
      if (reason === "source") rerender({ ...input, identity: "source-b" });
      if (reason === "account") {
        authService.setSessionScope("b");
        authService.setSessionScope("recent-account-a");
      }
      finish(response);
    });
    await act(async () => {
      await pending;
    });
    expect(result.current.state.result).toBeUndefined();
    expect(result.current.busy).toBe(false);
  },
);

it("retains a safe quota error and reuses the key only for the same capture", async () => {
  const post = vi
    .spyOn(authService, "authFetch")
    .mockResolvedValueOnce(
      Response.json({ error: "usage.quota_exhausted" }, { status: 429 }),
    )
    .mockImplementation(async () => Response.json(response));
  const key = (index: number) =>
    new Headers(post.mock.calls[index][1]?.headers).get("Idempotency-Key");
  const { result } = renderHook(() => usePodcastRecentTranscription(options()));
  await waitFor(() => expect(result.current.available).toBe(true));
  await act(() => result.current.transcribe());
  expect(result.current.state).toEqual({
    status: "error",
    message: { id: "errors:usage.quotaExhausted" },
  });
  expect(post).toHaveBeenCalledOnce();
  expect(key(0)).toBeTruthy();
  await act(() => result.current.transcribe());
  expect(post).toHaveBeenCalledTimes(2);
  expect(key(1)).toBe(key(0));
  expect(result.current.state.status).toBe("ready");

  act(() => result.current.clear());
  await act(() => result.current.transcribe());
  expect(key(2)).toBeTruthy();
  expect(key(2)).not.toBe(key(0));
});
