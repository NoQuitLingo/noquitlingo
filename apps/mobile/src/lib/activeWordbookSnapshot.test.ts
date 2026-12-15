import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  getLocalDataRuntime,
  type LocalChange,
} from "@lumoralingo/shared/local-data";
const mocks = vi.hoisted(() => ({
  read: vi.fn(),
  synchronize: vi.fn(),
  setWords: vi.fn(),
  setPhrases: vi.fn(),
  epoch: 1,
  admitted: true,
  subscribe: vi.fn(),
}));
vi.mock("@lumoralingo/store", () => ({
  useSettingsStore: {
    getState: () => ({
      setActiveWordbookWords: mocks.setWords,
      setActiveWordbookPhrases: mocks.setPhrases,
    }),
  },
}));
vi.mock("@lumoralingo/shared/local-data", async (importOriginal) => {
  const { canChangeHighlightSnapshot, highlightsLocalResource } =
    await importOriginal<typeof import("@lumoralingo/shared/local-data")>();
  return {
    canChangeHighlightSnapshot,
    getLocalDataRuntime: () => ({
      getAdmission: () =>
        mocks.admitted ? { scope: "account-a", epoch: mocks.epoch } : null,
      context: async () => ({}),
      synchronize: mocks.synchronize,
      subscribe: mocks.subscribe,
    }),
    highlightsLocalResource: () => ({
      ...highlightsLocalResource(),
      read: mocks.read,
    }),
  };
});
import {
  bindActiveWordbookSnapshot,
  detachActiveWordbookSnapshot,
  getEffectiveHighlightSetsSnapshot,
  getHighlightStateSnapshot,
  refreshActiveWordbookSnapshot,
} from "./activeWordbookSnapshot";
const lifetime = "11111111-1111-4111-8111-111111111111";
const highlightsCheckpoint = "vocabulary:highlights:v3:en";
const activeBookCheckpoint = `wordbook:active:en:1:${lifetime}`;
const snapshot = {
  learning_language: "en",
  schema_version: 3,
  revision: "v3:sha256:local",
  generated_at: "2026-10-04T00:00:00Z",
  wordbook: { words: ["book"], phrases: [] },
  unfamiliar: { words: ["study"], phrases: [] },
  mastered: { words: ["known"], phrases: [] },
};
describe("mobile local highlight subscriber", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.epoch = 1;
    mocks.admitted = true;
    mocks.read.mockReset();
    mocks.subscribe.mockReset().mockReturnValue(() => undefined);
    detachActiveWordbookSnapshot();
    mocks.synchronize.mockReset().mockResolvedValue(undefined);
  });
  it("publishes committed highlights while independent refresh fails", async () => {
    mocks.read.mockResolvedValue({ data: snapshot, complete: true });
    mocks.synchronize.mockRejectedValue(new TypeError("offline"));
    expect(await refreshActiveWordbookSnapshot()).toBe(true);
    expect(getHighlightStateSnapshot()).toEqual(snapshot);
    expect(getEffectiveHighlightSetsSnapshot().studyWordSet.has("study")).toBe(
      true,
    );
  });
  it("does not erase retained highlights or reread for ordinary sync-state notifications", async () => {
    mocks.read.mockResolvedValue({ data: snapshot, complete: true });
    await refreshActiveWordbookSnapshot();
    bindActiveWordbookSnapshot(getLocalDataRuntime()!);
    const notify = mocks.subscribe.mock.calls[0]![0] as (
      event?: LocalChange,
    ) => void;
    const reads = mocks.read.mock.calls.length;
    mocks.setWords.mockClear();
    mocks.setPhrases.mockClear();
    mocks.read.mockRejectedValue(new Error("read must not start"));
    notify();
    notify();
    await Promise.resolve();
    expect(mocks.read).toHaveBeenCalledTimes(reads);
    expect(getHighlightStateSnapshot()).toBe(snapshot);
    expect(mocks.setWords).not.toHaveBeenCalled();
    expect(mocks.setPhrases).not.toHaveBeenCalled();
  });

  it.each(["vocabulary", "wordbook"] as const)(
    "does not reread or dirty a publication read for private %s pages",
    async (kind) => {
      mocks.read.mockResolvedValue({ data: snapshot, complete: true });
      await refreshActiveWordbookSnapshot();
      const unbind = bindActiveWordbookSnapshot(getLocalDataRuntime()!);
      const notify = mocks.subscribe.mock.calls[0]![0] as (
        event?: LocalChange,
      ) => void;
      const reads = mocks.read.mock.calls.length;
      const staged: LocalChange = {
        scope: "account-a",
        generation: 1,
        kind: "commit",
        ...(kind === "vocabulary"
          ? {
              collections: ["vocabulary" as const],
              records: [
                {
                  collection: "vocabulary" as const,
                  id: "highlights:en:process:7:mastered:words:0",
                },
              ],
            }
          : {
              collections: ["wordbooks" as const],
              records: [
                {
                  collection: "wordbooks" as const,
                  id: `wordbook:en:1:${lifetime}:process:7:0`,
                },
              ],
              checkpoints: [`wordbook:pending:en:1:${lifetime}`],
            }),
      };
      notify(staged);
      await Promise.resolve();
      expect(mocks.read).toHaveBeenCalledTimes(reads);
      let release!: (value: unknown) => void;
      mocks.read.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            release = resolve;
          }),
      );
      notify({
        ...staged,
        collections: [],
        records: [],
        checkpoints: [highlightsCheckpoint],
      });
      await vi.waitFor(() => expect(release).toBeDefined());
      notify(staged);
      notify({ ...staged, checkpoints: [] }); // Superseded-page cleanup.
      const replacement = { ...snapshot, revision: "v3:published" };
      release({ data: replacement, complete: true });
      await vi.waitFor(() =>
        expect(getHighlightStateSnapshot()).toBe(replacement),
      );
      expect(mocks.read).toHaveBeenCalledTimes(reads + 1);
      unbind();
    },
  );

  it.each(["mastery", "legacy"] as const)(
    "still observes %s vocabulary changes",
    async (kind) => {
      mocks.read.mockResolvedValue({ data: snapshot, complete: true });
      await refreshActiveWordbookSnapshot();
      const unbind = bindActiveWordbookSnapshot(getLocalDataRuntime()!);
      const notify = mocks.subscribe.mock.calls[0]![0] as (
        event?: LocalChange,
      ) => void;
      const replacement = { ...snapshot, revision: `v3:${kind}` };
      mocks.read.mockResolvedValue({ data: replacement, complete: true });
      notify({
        scope: "account-a",
        generation: 1,
        kind: "commit",
        collections: ["vocabulary"],
        ...(kind === "mastery"
          ? {
              records: [
                { collection: "vocabulary" as const, id: "mastery:en:known" },
              ],
            }
          : {}),
      });
      await vi.waitFor(() =>
        expect(getHighlightStateSnapshot()).toBe(replacement),
      );
      unbind();
    },
  );

  it("keeps admitted highlights during a held commit reread and publishes its replacement", async () => {
    mocks.read.mockResolvedValue({ data: snapshot, complete: true });
    await refreshActiveWordbookSnapshot();
    bindActiveWordbookSnapshot(getLocalDataRuntime()!);
    const notify = mocks.subscribe.mock.calls[0]![0] as (
      event?: LocalChange,
    ) => void;
    let release!: (value: unknown) => void;
    mocks.read.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    notify({
      scope: "account-a",
      generation: 1,
      kind: "commit",
      collections: ["wordbooks"],
    });
    await vi.waitFor(() => expect(release).toBeDefined());
    expect(getHighlightStateSnapshot()).toBe(snapshot);
    const replacement = {
      ...snapshot,
      revision: "v3:replacement",
      wordbook: { words: ["new"], phrases: [] },
    };
    release({ data: replacement, complete: true });
    await vi.waitFor(() =>
      expect(getHighlightStateSnapshot()).toBe(replacement),
    );
  });

  it("refreshes a held read on active-entry publication without relying on cleanup", async () => {
    mocks.read.mockResolvedValue({ data: snapshot, complete: true });
    await refreshActiveWordbookSnapshot();
    const unbind = bindActiveWordbookSnapshot(getLocalDataRuntime()!);
    const notify = mocks.subscribe.mock.calls[0]![0] as (
      event?: LocalChange,
    ) => void;
    const reads = mocks.read.mock.calls.length;
    let release!: (value: unknown) => void;
    const replacement = {
      ...snapshot,
      revision: "v3:latest",
      wordbook: { words: ["latest"], phrases: [] },
    };
    mocks.read
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            release = resolve;
          }),
      )
      .mockResolvedValue({ data: replacement, complete: true });
    const commit: LocalChange = {
      scope: "account-a",
      generation: 1,
      kind: "commit",
      collections: ["wordbooks"],
      records: [{ collection: "wordbooks", id: "book:en:1" }],
    };
    notify(commit);
    await vi.waitFor(() => expect(release).toBeDefined());
    notify({
      ...commit,
      collections: [],
      records: [],
      checkpoints: [activeBookCheckpoint],
    });
    expect(mocks.read).toHaveBeenCalledTimes(reads + 1);
    expect(getHighlightStateSnapshot()).toBe(snapshot);
    const publish = mocks.setWords.mock.calls.length;
    release({ data: { ...snapshot, revision: "v3:stale" }, complete: true });
    await vi.waitFor(() =>
      expect(getHighlightStateSnapshot()).toBe(replacement),
    );
    expect(mocks.read).toHaveBeenCalledTimes(reads + 2);
    expect(mocks.setWords).toHaveBeenCalledTimes(publish + 1);
    notify({
      ...commit,
      records: [
        {
          collection: "wordbooks",
          id: `wordbook:en:1:${lifetime}:process:old:0`,
        },
      ],
      checkpoints: [],
    });
    await Promise.resolve();
    expect(mocks.read).toHaveBeenCalledTimes(reads + 2);
    unbind();
  });

  it("invalidates a held manual restore on active-entry publication", async () => {
    const unbind = bindActiveWordbookSnapshot(getLocalDataRuntime()!);
    expect(mocks.read).not.toHaveBeenCalled();
    const notify = mocks.subscribe.mock.calls[0]![0] as (
      event: LocalChange,
    ) => void;
    let release!: (value: unknown) => void;
    const replacement = {
      ...snapshot,
      revision: "v3:publication",
      wordbook: { words: ["published"], phrases: [] },
    };
    mocks.read
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            release = resolve;
          }),
      )
      .mockResolvedValue({ data: replacement, complete: true });
    const refreshing = refreshActiveWordbookSnapshot();
    await vi.waitFor(() => expect(release).toBeDefined());
    notify({
      scope: "account-a",
      generation: 1,
      kind: "commit",
      collections: [],
      records: [],
      checkpoints: [activeBookCheckpoint],
    });
    await vi.waitFor(() =>
      expect(getHighlightStateSnapshot()).toBe(replacement),
    );
    release({ data: snapshot, complete: true });
    await refreshing;
    expect(getHighlightStateSnapshot()).toBe(replacement);
    expect(mocks.setWords).not.toHaveBeenCalledWith(snapshot.wordbook.words);
    unbind();
  });

  it("does not lose a publication queued at the end of a completed read", async () => {
    const unbind = bindActiveWordbookSnapshot(getLocalDataRuntime()!);
    const notify = mocks.subscribe.mock.calls[0]![0] as (
      event: LocalChange,
    ) => void;
    const publication: LocalChange = {
      scope: "account-a",
      generation: 1,
      kind: "commit",
      collections: [],
      records: [],
      checkpoints: [highlightsCheckpoint],
    };
    let release!: (value: unknown) => void;
    const replacement = { ...snapshot, revision: "v3:queued-publication" };
    mocks.read
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            release = resolve;
          }),
      )
      .mockResolvedValue({ data: replacement, complete: true });
    notify(publication);
    await vi.waitFor(() => expect(release).toBeDefined());
    release({ data: snapshot, complete: true });
    // Interleave after restore, catch, and drain continuations. Chained cleanup
    // used to leave an owner present even though its drain had already ended.
    queueMicrotask(() =>
      queueMicrotask(() => queueMicrotask(() => notify(publication))),
    );
    await vi.waitFor(() =>
      expect(getHighlightStateSnapshot()).toBe(replacement),
    );
    unbind();
  });

  it("does not make a new admission wait for a retired publication read", async () => {
    mocks.read.mockResolvedValue({ data: snapshot, complete: true });
    await refreshActiveWordbookSnapshot();
    const unbind = bindActiveWordbookSnapshot(getLocalDataRuntime()!);
    const notify = mocks.subscribe.mock.calls[0]![0] as (
      event?: LocalChange,
    ) => void;
    let release!: (value: unknown) => void;
    const replacement = {
      ...snapshot,
      revision: "v3:new-admission",
      wordbook: { words: ["new account"], phrases: [] },
    };
    mocks.read
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            release = resolve;
          }),
      )
      .mockResolvedValue({ data: replacement, complete: true });
    notify({
      scope: "account-a",
      generation: 1,
      kind: "commit",
      collections: ["wordbooks"],
    });
    await vi.waitFor(() => expect(release).toBeDefined());
    mocks.epoch = 3;
    notify();
    expect(getHighlightStateSnapshot().wordbook.words).toEqual([]);
    await vi.waitFor(() =>
      expect(getHighlightStateSnapshot()).toBe(replacement),
    );
    release({ data: snapshot, complete: true });
    await Promise.resolve();
    await Promise.resolve();
    expect(getHighlightStateSnapshot()).toBe(replacement);
    unbind();
  });

  it("does not mistake missing preparation data for an empty highlight publication", async () => {
    mocks.read.mockResolvedValue({ data: snapshot, complete: true });
    await refreshActiveWordbookSnapshot();
    bindActiveWordbookSnapshot(getLocalDataRuntime()!);
    const notify = mocks.subscribe.mock.calls[0]![0] as (
      event?: LocalChange,
    ) => void;
    const reads = mocks.read.mock.calls.length;
    mocks.read.mockResolvedValue({ complete: false });
    notify({
      scope: "account-a",
      generation: 1,
      kind: "commit",
      collections: ["wordbooks"],
    });
    await vi.waitFor(() => expect(mocks.read).toHaveBeenCalledTimes(reads + 1));
    expect(getHighlightStateSnapshot()).toBe(snapshot);
  });

  it.each([highlightsCheckpoint, activeBookCheckpoint])(
    "observes checkpoint-only %s without prior dependency learning",
    async (checkpoint) => {
      mocks.read.mockResolvedValue({ data: snapshot, complete: true });
      await refreshActiveWordbookSnapshot();
      bindActiveWordbookSnapshot(getLocalDataRuntime()!);
      const notify = mocks.subscribe.mock.calls[0]![0] as (
        event?: LocalChange,
      ) => void;
      const replacement = {
        ...snapshot,
        revision: "v3:empty-publication",
        wordbook: { words: [], phrases: [] },
      };
      mocks.read.mockResolvedValue({ data: replacement, complete: true });
      const publication: LocalChange = {
        scope: "account-a",
        generation: 1,
        kind: "commit",
        collections: [],
        records: [],
        checkpoints: [checkpoint],
      };
      const reads = mocks.read.mock.calls.length;
      notify({ ...publication, scope: "another-account" });
      await Promise.resolve();
      expect(mocks.read).toHaveBeenCalledTimes(reads);
      notify(publication);
      await vi.waitFor(() =>
        expect(getHighlightStateSnapshot()).toBe(replacement),
      );
    },
  );

  it("withdraws once on admission loss and ignores further idle notifications", async () => {
    mocks.read.mockResolvedValue({ data: snapshot, complete: true });
    await refreshActiveWordbookSnapshot();
    bindActiveWordbookSnapshot(getLocalDataRuntime()!);
    const notify = mocks.subscribe.mock.calls[0]![0] as (
      event?: LocalChange,
    ) => void;
    const reads = mocks.read.mock.calls.length;
    mocks.setWords.mockClear();
    mocks.admitted = false;
    notify();
    expect(getHighlightStateSnapshot().wordbook.words).toEqual([]);
    expect(mocks.setWords).toHaveBeenCalledTimes(1);
    notify();
    expect(mocks.read).toHaveBeenCalledTimes(reads);
    expect(mocks.setWords).toHaveBeenCalledTimes(1);
  });

  it("rejects an old observation after A to B to A", async () => {
    let release!: (value: unknown) => void;
    mocks.read.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    const restoring = refreshActiveWordbookSnapshot();
    await vi.waitFor(() => expect(release).toBeDefined());
    mocks.epoch = 3;
    detachActiveWordbookSnapshot();
    release({ data: snapshot, complete: true });
    mocks.read.mockResolvedValue({ complete: false });
    await restoring;
    expect(getHighlightStateSnapshot().mastered.words).toEqual([]);
  });
});
