// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { authFetchMock, mediaRecorderConstructedMock, requestAudioMock } =
  vi.hoisted(() => ({
    authFetchMock: vi.fn(),
    mediaRecorderConstructedMock: vi.fn(),
    requestAudioMock: vi.fn(),
  }));

vi.mock("../../api/auth", () => ({ authFetch: authFetchMock }));
vi.mock("../../utils/ttsAudio", () => ({
  requestAuthenticatedTtsAudio: requestAudioMock,
}));
vi.mock("../ui", () => ({
  Card: ({ children }: { children: ReactNode }) => (
    <section>{children}</section>
  ),
  Button: ({
    children,
    disabled,
    onClick,
  }: {
    children: ReactNode;
    disabled?: boolean;
    onClick?: () => void;
  }) => (
    <button disabled={disabled} onClick={onClick} type="button">
      {children}
    </button>
  ),
}));
vi.mock("lucide-react", () => ({
  ArrowRight: () => null,
  Bot: () => null,
  Loader2: () => null,
  MessageSquare: () => null,
  Mic: () => null,
  RefreshCw: () => null,
  Square: () => null,
  Volume2: () => null,
}));

import ConversationLoop from "./ConversationLoop";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((fulfill) => {
    resolve = fulfill;
  });
  return { promise, resolve };
}

function createStream() {
  const stop = vi.fn();
  return {
    stream: { getTracks: () => [{ stop }] } as unknown as MediaStream,
    stop,
  };
}

describe("ConversationLoop cancellation behavior", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
    vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("stops a microphone stream that resolves after unmount", async () => {
    const media = createStream();
    const pendingStream = deferred<MediaStream>();
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: { getUserMedia: vi.fn(() => pendingStream.promise) },
    });
    Object.defineProperty(globalThis, "MediaRecorder", {
      configurable: true,
      value: class {
        constructor() {
          mediaRecorderConstructedMock();
        }
      },
    });
    const { getByRole, unmount } = render(<ConversationLoop />);

    fireEvent.click(getByRole("button", { name: "START CONVERSATION" }));
    unmount();
    await act(async () => pendingStream.resolve(media.stream));

    await waitFor(() => expect(media.stop).toHaveBeenCalledTimes(1));
    expect(mediaRecorderConstructedMock).not.toHaveBeenCalled();
  });

  it("aborts STT and prevents later pipeline stages after unmount", async () => {
    const media = createStream();
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: { getUserMedia: vi.fn(async () => media.stream) },
    });

    let recorder: {
      ondataavailable: ((event: BlobEvent) => void) | null;
      onstop: (() => void) | null;
      state: RecordingState;
    } | null = null;
    Object.defineProperty(globalThis, "MediaRecorder", {
      configurable: true,
      value: class MockMediaRecorder {
        ondataavailable: ((event: BlobEvent) => void) | null = null;
        onstop: (() => void) | null = null;
        state: RecordingState = "inactive";

        constructor(public stream: MediaStream) {
          recorder = this;
        }

        start() {
          this.state = "recording";
        }

        stop() {
          this.state = "inactive";
          this.ondataavailable?.({ data: new Blob(["voice"]) } as BlobEvent);
          this.onstop?.();
        }
      },
    });
    let sttSignal: AbortSignal | undefined;
    authFetchMock.mockImplementation(
      (_url: string, options: RequestInit) =>
        new Promise((_resolve, reject) => {
          sttSignal = options.signal as AbortSignal;
          sttSignal.addEventListener("abort", () => {
            const error = new Error("cancelled");
            error.name = "AbortError";
            reject(error);
          });
        }),
    );
    const { getByRole, unmount } = render(<ConversationLoop />);

    fireEvent.click(getByRole("button", { name: "START CONVERSATION" }));
    await waitFor(() =>
      expect(getByRole("button", { name: "STOP RECORDING" })).toBeTruthy(),
    );
    fireEvent.click(getByRole("button", { name: "STOP RECORDING" }));
    await waitFor(() => expect(authFetchMock).toHaveBeenCalledTimes(1));

    unmount();

    expect(recorder).not.toBeNull();
    expect(sttSignal?.aborted).toBe(true);
    expect(requestAudioMock).not.toHaveBeenCalled();
  });
});
