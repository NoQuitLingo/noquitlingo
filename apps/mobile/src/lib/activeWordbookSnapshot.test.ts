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
vi.mock("@lumoralingo/shared/local-data", () => ({
  getLocalDataRuntime: () => ({
    getAdmission: () =>
      mocks.admitted ? { scope: "account-a", epoch: mocks.epoch } : null,
    context: async () => ({}),
    synchronize: mocks.synchronize,
    subscribe: mocks.subscribe,
  }),
  highlightsLocalResource: () => ({
    id: "vocabulary:highlights",
    read: mocks.read,
  }),
}));
import {
  bindActiveWordbookSnapshot,
  detachActiveWordbookSnapshot,
  getEffectiveHighlightSetsSnapshot,
  getHighlightStateSnapshot,
  refreshActiveWordbookSnapshot,
} from "./activeWordbookSnapshot";
const snapshot = {
  schema_version: 2,
  revision: "v2:sha256:local",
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
      revision: "v2:replacement",
      wordbook: { words: ["new"], phrases: [] },
    };
    release({ data: replacement, complete: true });
    await vi.waitFor(() =>
      expect(getHighlightStateSnapshot()).toBe(replacement),
    );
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

  it("observes checkpoint-only publication without treating it as retirement", async () => {
    mocks.read.mockResolvedValue({ data: snapshot, complete: true });
    await refreshActiveWordbookSnapshot();
    bindActiveWordbookSnapshot(getLocalDataRuntime()!);
    const notify = mocks.subscribe.mock.calls[0]![0] as (
      event?: LocalChange,
    ) => void;
    const replacement = {
      ...snapshot,
      revision: "v2:empty-publication",
      wordbook: { words: [], phrases: [] },
    };
    mocks.read.mockResolvedValue({ data: replacement, complete: true });
    notify({
      scope: "account-a",
      generation: 1,
      kind: "commit",
      collections: [],
      checkpoints: ["vocabulary:highlights"],
    });
    await vi.waitFor(() =>
      expect(getHighlightStateSnapshot()).toBe(replacement),
    );
  });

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
