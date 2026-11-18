// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AudiobookBook } from "@lumoralingo/api";

const mocks = vi.hoisted(() => ({
  scope: "account-a",
  epoch: 1,
  admission: { scope: "cache-a", epoch: 1 },
  origin: "remote" as "remote" | "local",
  getBook: vi.fn(),
  replaceBook: vi.fn(),
  refreshScope: vi.fn(),
  sameBackend: vi.fn(),
}));
vi.mock("@lumoralingo/api", () => ({
  audiobookApi: { getBookDetails: mocks.getBook },
  authService: {
    getSessionScope: () => mocks.scope,
    captureRuntimeGuard: () => {
      const epoch = mocks.epoch;
      return () => epoch === mocks.epoch;
    },
  },
  runWithRequestDeadline: (
    operation: (signal: AbortSignal) => unknown,
    _ms: number,
    signal: AbortSignal,
  ) => operation(signal),
}));
vi.mock("@lumoralingo/shared", () => ({
  useCacheAdmission: () => mocks.admission,
}));
vi.mock("../api/auth", () => ({
  getAuthSessionScope: () => mocks.scope,
  subscribeAuthSessionScope: () => () => {},
}));
vi.mock("../context/AudiobookPlaybackContext", () => ({
  useAudiobookPlayback: () => ({
    book: null,
    chapter: null,
    contentOrigin: mocks.origin,
    replaceBook: mocks.replaceBook,
  }),
}));
vi.mock("../lib/webClientCache", () => {
  const cache = {
    getAdmission: () => mocks.admission,
    refreshScope: mocks.refreshScope,
  };
  return { getWebClientCache: () => cache };
});
vi.mock("../api/audiobookLocalContent", () => ({
  desktopLocalAudiobookSharesActiveBackend: mocks.sameBackend,
}));
vi.mock("@lumoralingo/shared/current-activity", async (load) => ({
  ...(await load<object>()),
  useActivitySource: vi.fn(),
}));

import {
  getAudiobookBackgroundTasks,
  resetAudiobookBackgroundTasks,
} from "@lumoralingo/shared/current-activity";
import { registerAudiobookTranscriptionTask } from "../utils/audiobookBackgroundTasks";
import { WebAudiobookActivityBridge } from "./WebAudiobookActivityBridge";

function book(
  status: "missing" | "queued" | "ready" | "failed",
  id = "book",
): AudiobookBook {
  return {
    id,
    title: "Managed book",
    source_kind: "managed",
    chapters: [
      {
        track_id: "track-two",
        track_index: 1,
        display_order: 1,
        title: "Chapter two",
        duration_seconds: 60,
        file_size_bytes: null,
        mime_type: null,
        availability: "available",
        transcript_status: status,
        media_revision: "a".repeat(64),
      },
    ],
  };
}
function accept(id = "book") {
  const value = book("missing", id);
  registerAudiobookTranscriptionTask({
    book: value,
    chapter: value.chapters[0],
  });
}
function Harness() {
  return (
    <>
      <button onClick={() => accept()}>Accept transcription</button>
      <WebAudiobookActivityBridge />
    </>
  );
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  resetAudiobookBackgroundTasks();
  mocks.scope = "account-a";
  mocks.epoch = 1;
  mocks.admission = { scope: "cache-a", epoch: 1 };
  mocks.origin = "remote";
  mocks.refreshScope.mockResolvedValue(undefined);
  mocks.sameBackend.mockResolvedValue(false);
});
afterEach(() => {
  cleanup();
  resetAudiobookBackgroundTasks();
  vi.useRealTimers();
});

describe("audiobook completion observation", () => {
  it("keeps accepted work until ready, replaces metadata and refreshes only its catalog", async () => {
    mocks.getBook
      .mockResolvedValueOnce(book("queued"))
      .mockResolvedValue(book("ready"));
    render(<Harness />);
    await act(async () =>
      fireEvent.click(
        screen.getByRole("button", { name: "Accept transcription" }),
      ),
    );
    expect(getAudiobookBackgroundTasks()).toHaveLength(1);
    expect(mocks.replaceBook).toHaveBeenLastCalledWith(
      book("queued"),
      "remote",
    );
    expect(mocks.refreshScope).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4_000);
    });
    expect(getAudiobookBackgroundTasks()).toHaveLength(0);
    expect(mocks.replaceBook).toHaveBeenLastCalledWith(book("ready"), "remote");
    expect(mocks.refreshScope).toHaveBeenCalledExactlyOnceWith("cache-a", [
      "navigation",
    ]);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(12_000);
    });
    expect(mocks.getBook).toHaveBeenCalledTimes(2);
  });

  it("retains work on authority failure, but never treats a failed job as ready", async () => {
    mocks.getBook
      .mockRejectedValueOnce(new Error("unavailable"))
      .mockResolvedValue(book("failed"));
    accept();
    render(<WebAudiobookActivityBridge />);
    await act(async () => {});
    expect(getAudiobookBackgroundTasks()).toHaveLength(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4_000);
    });
    expect(getAudiobookBackgroundTasks()).toHaveLength(0);
    expect(mocks.refreshScope).not.toHaveBeenCalled();
  });

  it("does not overlap slow reads across ticks or task-set restarts", async () => {
    const pending = deferred<AudiobookBook>();
    mocks.getBook
      .mockReturnValueOnce(pending.promise)
      .mockImplementation(async (id: string) => book("queued", id));
    accept();
    render(<WebAudiobookActivityBridge />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(12_000);
      accept("second");
    });
    expect(mocks.getBook).toHaveBeenCalledTimes(1);
    await act(async () => pending.resolve(book("ready")));
    expect(mocks.replaceBook).not.toHaveBeenCalled();
    expect(mocks.refreshScope).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4_000);
    });
    expect(mocks.getBook).toHaveBeenCalledTimes(3);
    expect(getAudiobookBackgroundTasks()).toHaveLength(2);
  });

  it("rejects old A-to-B-to-A results even when the scope string returns", async () => {
    const pending = deferred<AudiobookBook>();
    mocks.getBook
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValue(book("queued"));
    accept();
    const view = render(<WebAudiobookActivityBridge />);
    mocks.epoch = 3;
    mocks.admission = { scope: "cache-a", epoch: 3 };
    view.rerender(<WebAudiobookActivityBridge />);
    await act(async () => pending.resolve(book("ready")));
    expect(mocks.replaceBook).not.toHaveBeenCalled();
    expect(mocks.refreshScope).not.toHaveBeenCalled();
    expect(getAudiobookBackgroundTasks()).toHaveLength(1);
  });

  it("never replaces a same-ID book on a different Desktop local plane", async () => {
    mocks.origin = "local";
    mocks.getBook.mockResolvedValue(book("ready"));
    accept();
    render(<WebAudiobookActivityBridge />);
    await act(async () => {});
    expect(mocks.sameBackend).toHaveBeenCalledOnce();
    expect(mocks.replaceBook).not.toHaveBeenCalled();
    expect(mocks.refreshScope).toHaveBeenCalledExactlyOnceWith("cache-a", [
      "navigation",
    ]);
  });

  it("aborts observation and refuses late completion after unmount", async () => {
    const pending = deferred<AudiobookBook>();
    mocks.getBook.mockReturnValue(pending.promise);
    accept();
    const view = render(<WebAudiobookActivityBridge />);
    const signal = mocks.getBook.mock.calls[0][1].signal as AbortSignal;
    view.unmount();
    expect(signal.aborted).toBe(true);
    await act(async () => pending.resolve(book("ready")));
    expect(mocks.replaceBook).not.toHaveBeenCalled();
    expect(mocks.refreshScope).not.toHaveBeenCalled();
    expect(getAudiobookBackgroundTasks()).toHaveLength(1);
  });
});
