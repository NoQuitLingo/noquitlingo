import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  read: vi.fn(),
  synchronize: vi.fn(),
  setWords: vi.fn(),
  setPhrases: vi.fn(),
  epoch: 1,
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
    getAdmission: () => ({ scope: "account-a", epoch: mocks.epoch }),
    context: async () => ({}),
    synchronize: mocks.synchronize,
  }),
  highlightsLocalResource: () => ({ read: mocks.read }),
}));
import {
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
    detachActiveWordbookSnapshot();
    mocks.synchronize.mockResolvedValue(undefined);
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
