import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  LocalPodcastClipAccess,
  PodcastReviewSessionResponse,
} from "@noquitlingo/api";
import { LocalDataError } from "../localData/contracts";
import { usePodcastReview } from "./usePodcastReview";

const mocks = vi.hoisted(() => ({
  epoch: 0,
  saved: null as PodcastReviewSessionResponse | null,
  listeners: new Set<(change: "scope" | "commit") => void>(),
  inventory: vi.fn(),
  localInventory: vi.fn(),
  resume: vi.fn(),
  session: vi.fn(),
  retry: vi.fn(),
  start: vi.fn(),
  answer: vi.fn(),
}));
vi.mock("@noquitlingo/api", () => ({
  authService: {
    captureRuntimeGuard() {
      const epoch = mocks.epoch;
      return () => epoch === mocks.epoch;
    },
    captureLocalAdmissionGuard() {
      const epoch = mocks.epoch;
      return () => epoch === mocks.epoch;
    },
  },
  podcastReviewApi: {
    getInventory: mocks.inventory,
    getSession: mocks.session,
    startSession: mocks.start,
    answer: mocks.answer,
  },
  getLocalPodcastClipAccess: () => ({
    inventory: mocks.localInventory,
    resume: mocks.resume,
    session: mocks.session,
    retry: mocks.retry,
    subscribe(listener: Parameters<LocalPodcastClipAccess["subscribe"]>[0]) {
      mocks.listeners.add(listener);
      return () => {
        mocks.listeners.delete(listener);
      };
    },
  }),
}));
(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const emptyInventory = {
  new_count: 0,
  due_count: 0,
  pending_sync_count: 0,
  upload_failed_count: 0,
};
function makeSession(
  id = "local:a",
  completed = false,
): PodcastReviewSessionResponse {
  return {
    id,
    queue_kind: "new",
    status: completed ? "completed" : "active",
    started_at: "2026-10-04T00:00:00Z",
    total_count: 1,
    current_position: completed ? 1 : 0,
    items: [
      {
        id: 4,
        position: 0,
        status: completed ? "answered" : "pending",
        clip: {
          id: 4,
          episode_id: 3,
          learning_language: "en",
          candidate_key: "clip",
          title: "Saved Clip",
          start_seconds: 0,
          end_seconds: 10,
          duration_seconds: 10,
          transcript: "A saved phrase.",
          reasons: [],
          is_manual: true,
          status: "ready_new",
          asset_id: 2,
          asset_sha256: "a".repeat(64),
        },
      },
    ],
  };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
let latest: ReturnType<typeof usePodcastReview>;
let tree: ReactTestRenderer | undefined;
function Harness() {
  latest = usePodcastReview({ queueKind: "new", autoStart: true });
  return null;
}
async function mount(strict = false) {
  await act(async () => {
    tree = create(
      strict ? (
        <React.StrictMode>
          <Harness />
        </React.StrictMode>
      ) : (
        <Harness />
      ),
    );
  });
}
function emit(change: "scope" | "commit" = "commit") {
  for (const listener of [...mocks.listeners]) listener(change);
}
beforeEach(() => {
  mocks.epoch = 0;
  mocks.saved = makeSession();
  mocks.listeners.clear();
  for (const mock of [
    mocks.inventory,
    mocks.localInventory,
    mocks.resume,
    mocks.session,
    mocks.retry,
    mocks.start,
    mocks.answer,
  ])
    mock.mockReset();
  mocks.inventory.mockResolvedValue(emptyInventory);
  mocks.localInventory.mockResolvedValue(emptyInventory);
  mocks.resume.mockImplementation(async () => mocks.saved);
  mocks.session.mockImplementation(async () => mocks.saved);
  mocks.retry.mockResolvedValue(undefined);
});
afterEach(async () => {
  await act(async () => {
    tree?.unmount();
  });
  tree = undefined;
  expect(mocks.listeners.size).toBe(0);
});

describe("usePodcastReview local lifecycle", () => {
  it("restores a saved session even when inventory cannot be loaded", async () => {
    mocks.inventory.mockRejectedValue(new Error("offline"));
    mocks.localInventory.mockRejectedValue(
      new Error("storage temporarily unavailable"),
    );
    await mount();
    expect(latest.data.session?.id).toBe("local:a");
    expect(latest.data.currentItem?.id).toBe(4);
    expect(latest.data.loading).toBe(false);
    expect(latest.data.error).toBeNull();
    expect(mocks.start).not.toHaveBeenCalled();
  });

  it("revalidates an explicitly retried restriction before restoring the session", async () => {
    mocks.resume.mockRejectedValueOnce(new LocalDataError("restricted"));
    await mount();
    expect(latest.data.error).toMatchObject({ code: "restricted" });
    await act(async () => {
      await latest.actions.load(true);
    });
    expect(mocks.retry).toHaveBeenCalledWith("new");
    expect(latest.data.session?.id).toBe("local:a");
    expect(latest.data.error).toBeNull();
  });

  it("accepts one answer while inventory refresh fails and duplicate clicks arrive", async () => {
    await mount();
    const result = deferred<{ session: PodcastReviewSessionResponse }>();
    mocks.answer.mockReturnValue(result.promise);
    mocks.inventory.mockRejectedValue(new Error("offline"));
    let saving!: ReturnType<typeof latest.actions.answer>;
    await act(async () => {
      saving = latest.actions.answer("understood");
      expect(await latest.actions.answer("still_unclear")).toBeNull();
    });
    expect(mocks.answer).toHaveBeenCalledTimes(1);
    expect(latest.data.submitting).toBe(true);
    await act(async () => {
      mocks.saved = makeSession("local:a", true);
      result.resolve({ session: mocks.saved });
      await saving;
    });
    expect(latest.data.completed).toBe(true);
    expect(latest.data.submitting).toBe(false);
    expect(latest.data.error).toBeNull();
  });

  it("discards an observation that began before a successful answer", async () => {
    await mount();
    const previous = deferred<PodcastReviewSessionResponse>();
    mocks.session.mockReturnValueOnce(previous.promise);
    await act(async () => {
      emit();
    });
    await act(async () => {
      mocks.saved = makeSession("local:a", true);
      mocks.answer.mockResolvedValue({ session: mocks.saved });
      await latest.actions.answer("understood");
      previous.resolve(makeSession());
    });
    expect(latest.data.completed).toBe(true);
    expect(latest.data.currentItem).toBeNull();
  });

  it("keeps only the latest observation and reads the session independently of inventory", async () => {
    await mount();
    const older = deferred<PodcastReviewSessionResponse>();
    const newer = deferred<PodcastReviewSessionResponse>();
    mocks.localInventory.mockRejectedValue(
      new Error("temporary inventory failure"),
    );
    mocks.session
      .mockReturnValueOnce(older.promise)
      .mockReturnValueOnce(newer.promise);
    await act(async () => {
      emit();
      emit();
    });
    await act(async () => {
      newer.resolve(makeSession("local:a", true));
    });
    await act(async () => {
      older.resolve(makeSession());
    });
    expect(latest.data.completed).toBe(true);
    expect(latest.data.error).toBeNull();
  });

  it("preserves a session on temporary read failure and withdraws it on confirmed conflict", async () => {
    await mount();
    mocks.session.mockRejectedValueOnce(new Error("disk temporarily busy"));
    await act(async () => {
      emit();
    });
    expect(latest.data.currentItem?.id).toBe(4);
    expect(latest.data.error).toBeNull();
    mocks.session.mockRejectedValueOnce(new LocalDataError("conflict"));
    await act(async () => {
      emit();
    });
    expect(latest.data.error).toMatchObject({ code: "conflict" });
  });

  it("retires a pending answer on account change and restores the new account", async () => {
    await mount();
    const oldAnswer = deferred<{ session: PodcastReviewSessionResponse }>();
    mocks.answer.mockReturnValueOnce(oldAnswer.promise);
    let saving!: ReturnType<typeof latest.actions.answer>;
    await act(async () => {
      saving = latest.actions.answer("understood");
    });
    await act(async () => {
      mocks.epoch++;
      mocks.saved = makeSession("local:b");
      emit("scope");
    });
    expect(latest.data.session?.id).toBe("local:b");
    expect(latest.data.submitting).toBe(false);
    await act(async () => {
      oldAnswer.resolve({ session: makeSession("local:a", true) });
      await saving;
    });
    expect(latest.data.session?.id).toBe("local:b");
    expect(latest.data.completed).toBe(false);
    await act(async () => {
      mocks.saved = makeSession("local:b", true);
      mocks.answer.mockResolvedValueOnce({ session: mocks.saved });
      await latest.actions.answer("understood");
    });
    expect(latest.data.completed).toBe(true);
  });

  it("ignores a retired StrictMode load and removes observers on unmount", async () => {
    const oldLoad = deferred<PodcastReviewSessionResponse>();
    mocks.resume.mockReturnValueOnce(oldLoad.promise);
    mocks.saved = makeSession("local:current");
    await mount(true);
    await act(async () => {
      oldLoad.resolve(makeSession("local:old"));
    });
    expect(latest.data.session?.id).toBe("local:current");
    const detached = [...mocks.listeners];
    await act(async () => {
      tree?.unmount();
    });
    tree = undefined;
    const reads = mocks.session.mock.calls.length;
    await act(async () => {
      detached.forEach((listener) => listener("commit"));
    });
    expect(mocks.session.mock.calls.length).toBe(reads);
  });
});
