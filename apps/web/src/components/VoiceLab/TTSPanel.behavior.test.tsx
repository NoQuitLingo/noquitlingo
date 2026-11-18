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

const { addToastMock, requestAudioMock } = vi.hoisted(() => ({
  addToastMock: vi.fn(),
  requestAudioMock: vi.fn(),
}));

vi.mock("../../utils/ttsAudio", () => ({
  requestAuthenticatedTtsAudio: requestAudioMock,
}));

vi.mock("../ui", () => ({
  Card: ({ children, title }: { children: ReactNode; title?: string }) => (
    <section aria-label={title}>{children}</section>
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
  useToast: () => ({ addToast: addToastMock }),
}));

vi.mock("lucide-react", () => ({
  Download: () => null,
  Play: () => null,
  Volume2: () => null,
}));

import TTSPanel from "./TTSPanel";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((fulfill) => {
    resolve = fulfill;
  });
  return { promise, resolve };
}

describe("TTSPanel behavior", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    requestAudioMock.mockReset();
    vi.useRealTimers();
    Object.defineProperty(globalThis.URL, "createObjectURL", {
      configurable: true,
      value: vi
        .fn()
        .mockReturnValueOnce("blob:first")
        .mockReturnValueOnce("blob:second"),
    });
    Object.defineProperty(globalThis.URL, "revokeObjectURL", {
      configurable: true,
      value: vi.fn(),
    });
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
    vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
  });

  it("keeps the current request alive and autoplays after generating twice", async () => {
    const second = deferred<Blob>();
    requestAudioMock
      .mockResolvedValueOnce(new Blob(["first"], { type: "audio/wav" }))
      .mockReturnValueOnce(second.promise);
    const { getByRole } = render(<TTSPanel />);

    fireEvent.click(getByRole("button", { name: "Generate speech" }));
    await waitFor(() => expect(URL.createObjectURL).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(1),
    );

    fireEvent.click(getByRole("button", { name: "Generate speech" }));
    await waitFor(() => expect(requestAudioMock).toHaveBeenCalledTimes(2));
    const secondSignal = requestAudioMock.mock.calls[1]?.[2] as AbortSignal;
    expect(secondSignal.aborted).toBe(false);

    await act(async () => {
      second.resolve(new Blob(["second"], { type: "audio/wav" }));
      await second.promise;
    });
    await waitFor(() => expect(URL.createObjectURL).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(2),
    );

    expect(secondSignal.aborted).toBe(false);
    expect(HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(2);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:first");
  });

  it("keeps a generated download name stable across edits and replaces it for new audio", async () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(1000);
    requestAudioMock.mockResolvedValue(
      new Blob(["audio"], { type: "audio/wav" }),
    );
    const { getByRole } = render(<TTSPanel />);
    fireEvent.click(getByRole("button", { name: "Generate speech" }));
    await waitFor(() =>
      expect(getByRole("link", { name: /download/i })).toHaveAttribute(
        "download",
        "speech-1000",
      ),
    );
    clock.mockReturnValue(2000);
    fireEvent.change(getByRole("textbox"), {
      target: { value: "Changed text" },
    });
    expect(getByRole("link", { name: /download/i })).toHaveAttribute(
      "download",
      "speech-1000",
    );
    fireEvent.click(getByRole("button", { name: "Generate speech" }));
    await waitFor(() =>
      expect(getByRole("link", { name: /download/i })).toHaveAttribute(
        "download",
        "speech-2000",
      ),
    );
  });

  it("preserves existing audio after a denied replacement request", async () => {
    requestAudioMock
      .mockResolvedValueOnce(new Blob(["audio"], { type: "audio/wav" }))
      .mockRejectedValueOnce(
        Object.assign(new Error("AI unavailable"), {
          code: "usage.quota_exhausted",
          status: 429,
        }),
      );
    const { getByRole } = render(<TTSPanel />);
    fireEvent.click(getByRole("button", { name: "Generate speech" }));
    await waitFor(() =>
      expect(getByRole("link", { name: /download/i })).toHaveAttribute(
        "href",
        "blob:first",
      ),
    );
    fireEvent.click(getByRole("button", { name: "Generate speech" }));
    await waitFor(() => expect(addToastMock).toHaveBeenCalledTimes(1));
    expect(getByRole("link", { name: /download/i })).toHaveAttribute(
      "href",
      "blob:first",
    );
    expect(URL.revokeObjectURL).not.toHaveBeenCalledWith("blob:first");
    fireEvent.click(getByRole("button", { name: "Replay" }));
    expect(HTMLMediaElement.prototype.play).toHaveBeenCalled();
    expect(requestAudioMock).toHaveBeenCalledTimes(2);
  });

  it("aborts an in-flight request when unmounted", async () => {
    const pending = deferred<Blob>();
    requestAudioMock.mockReturnValue(pending.promise);
    const { getByRole, unmount } = render(<TTSPanel />);

    fireEvent.click(getByRole("button", { name: "Generate speech" }));
    await waitFor(() => expect(requestAudioMock).toHaveBeenCalledTimes(1));
    const signal = requestAudioMock.mock.calls[0]?.[2] as AbortSignal;

    unmount();

    expect(signal.aborted).toBe(true);
  });
});
