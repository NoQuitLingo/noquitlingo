import React from "react";
import { act, cleanupAsync, render } from "@testing-library/react-native/pure";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AudiobookBook } from "@lumoralingo/api";

const mocks = vi.hoisted(() => ({
  epoch: 1,
  admission: { scope: "cache-a", epoch: 1 },
  getBook: vi.fn(),
  refreshScope: vi.fn(),
}));
vi.mock("@lumoralingo/api", () => ({
  audiobookApi: { getBookDetails: mocks.getBook },
  authService: {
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
vi.mock("../features/audiobook/useAudiobookPlayback", () => ({
  useAudiobookPlayback: () => ({ activeBookId: null }),
}));
vi.mock("../lib/useActiveMobilePersistenceScopeKey", () => ({
  useActiveMobilePersistenceScopeKey: () => "account-a",
}));
vi.mock("../lib/persistenceScope", () => ({
  getActiveMobilePersistenceScope: async () => ({ scopeId: "account-a" }),
}));
vi.mock("../lib/mobileClientCache", () => {
  const cache = {
    getAdmission: () => mocks.admission,
    refreshScope: mocks.refreshScope,
  };
  return { getMobileClientCache: () => cache };
});
vi.mock("@lumoralingo/shared/current-activity", async (load) => ({
  ...(await load<object>()),
  useActivitySource: vi.fn(),
}));

import {
  getAudiobookBackgroundTasks,
  resetAudiobookBackgroundTasks,
} from "@lumoralingo/shared/current-activity";
import { registerMobileAudiobookTranscriptionTask } from "../services/AudiobookBackgroundTaskService";
import { MobileAudiobookActivityBridge } from "./MobileAudiobookActivityBridge";

function book(
  status: "missing" | "queued" | "ready" | "failed",
  id = "rss-book",
): AudiobookBook {
  return {
    id,
    title: "Book",
    source_kind: "rss",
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
async function accept(id = "rss-book") {
  const value = book("missing", id);
  await registerMobileAudiobookTranscriptionTask(
    "account-a",
    value,
    value.chapters[0],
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
  mocks.epoch = 1;
  mocks.admission = { scope: "cache-a", epoch: 1 };
  mocks.refreshScope.mockResolvedValue(undefined);
});
afterEach(async () => {
  await cleanupAsync();
  resetAudiobookBackgroundTasks();
  vi.useRealTimers();
});

describe("Mobile audiobook completion observation", () => {
  it("refreshes scoped navigation only when accepted work becomes ready", async () => {
    mocks.getBook
      .mockResolvedValueOnce(book("queued"))
      .mockResolvedValue(book("ready"));
    await accept();
    render(<MobileAudiobookActivityBridge />);
    await act(async () => {});
    expect(getAudiobookBackgroundTasks()).toHaveLength(1);
    expect(mocks.refreshScope).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4_000);
    });
    expect(getAudiobookBackgroundTasks()).toHaveLength(0);
    expect(mocks.refreshScope).toHaveBeenCalledExactlyOnceWith("cache-a", [
      "navigation",
    ]);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(8_000);
    });
    expect(mocks.getBook).toHaveBeenCalledTimes(2);
  });

  it("retains tasks on transient failure and does not turn terminal failure into readiness", async () => {
    mocks.getBook
      .mockRejectedValueOnce(new Error("unavailable"))
      .mockResolvedValue(book("failed"));
    await accept();
    render(<MobileAudiobookActivityBridge />);
    await act(async () => {});
    expect(getAudiobookBackgroundTasks()).toHaveLength(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4_000);
    });
    expect(getAudiobookBackgroundTasks()).toHaveLength(0);
    expect(mocks.refreshScope).not.toHaveBeenCalled();
  });

  it("keeps one cycle through slow requests and task-set restarts", async () => {
    const pending = deferred<AudiobookBook>();
    mocks.getBook
      .mockReturnValueOnce(pending.promise)
      .mockImplementation(async (id: string) => book("queued", id));
    await accept();
    render(<MobileAudiobookActivityBridge />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(12_000);
      await accept("another");
    });
    expect(mocks.getBook).toHaveBeenCalledTimes(1);
    await act(async () => pending.resolve(book("ready")));
    expect(mocks.refreshScope).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4_000);
    });
    expect(mocks.getBook).toHaveBeenCalledTimes(3);
    expect(getAudiobookBackgroundTasks()).toHaveLength(2);
  });

  it("fences batched A-to-B-to-A and unmounted completions", async () => {
    const pending = deferred<AudiobookBook>();
    mocks.getBook.mockReturnValue(pending.promise);
    await accept();
    const view = render(<MobileAudiobookActivityBridge />);
    mocks.epoch = 3;
    mocks.admission = { scope: "cache-a", epoch: 3 };
    view.rerender(<MobileAudiobookActivityBridge />);
    view.unmount();
    await act(async () => pending.resolve(book("ready")));
    expect(mocks.refreshScope).not.toHaveBeenCalled();
    expect(getAudiobookBackgroundTasks()).toHaveLength(1);
  });
});
