import { describe, expect, it, vi } from "vitest";
import {
  PreferenceJournal,
  type PreferencesApiLike,
} from "./preferenceJournal";
import { buildSyncedPreferencesStorageKey } from "./syncedPreferences";

const account = { backendOrigin: "https://preferences.test", userId: "a" };
const snapshot = (revision: number, preferences: Record<string, unknown>) => ({
  schema_version: 1,
  revision,
  preferences,
  field_updated_at: {},
  updated_at: null,
});
function fixture() {
  const values = new Map<string, string>();
  const storage = {
    getItem: async (key: string) => values.get(key) ?? null,
    setItem: async (key: string, value: string) => {
      values.set(key, value);
    },
    removeItem: async (key: string) => {
      values.delete(key);
    },
  };
  const journal = new PreferenceJournal(storage, account);
  journal.activate();
  return { values, storage, journal };
}
describe("lookup pronunciation preference synchronization", () => {
  it("retains offline source/provider choices across restart without leaking them to another account", async () => {
    const { journal, storage } = fixture();
    await journal.update({
      lookupPronunciationSource: "server",
      lookupPronunciationServerProvider: "worker",
    });
    journal.retire();
    const restarted = new PreferenceJournal({ ...storage }, account);
    restarted.activate();
    await restarted.hydrate();
    expect(restarted.getSnapshot().preferences).toMatchObject({
      lookupPronunciationSource: "server",
      lookupPronunciationServerProvider: "worker",
    });
    const other = new PreferenceJournal(storage, { ...account, userId: "b" });
    other.activate();
    await other.hydrate();
    expect(other.getSnapshot().preferences).toMatchObject({
      lookupPronunciationSource: "client",
      lookupPronunciationServerProvider: "default",
    });
    restarted.retire();
    other.retire();
  });
});

it("distinguishes a cold Assistant preference from a confirmed empty choice", async () => {
  const { journal } = fixture();
  await journal.hydrate();
  expect(journal.getSnapshot().preferences.liveAssistantModel).toBeUndefined();
  await journal.refresh({
    getPreferences: async () => snapshot(0, { liveAssistantModel: null }),
    patchPreferences: vi.fn(),
  });
  expect(journal.getSnapshot().preferences.liveAssistantModel).toBeNull();
  journal.retire();
});

describe("Beta preference synchronization", () => {
  it("restores an offline toggle after restart without applying it to another account", async () => {
    const { journal, storage } = fixture();
    await journal.update({ betaFeaturesEnabled: true });
    journal.retire();
    const restarted = new PreferenceJournal({ ...storage }, account);
    restarted.activate();
    await restarted.hydrate();
    expect(restarted.getSnapshot().preferences.betaFeaturesEnabled).toBe(true);
    const other = new PreferenceJournal(storage, { ...account, userId: "b" });
    other.activate();
    await other.hydrate();
    expect(other.getSnapshot().preferences.betaFeaturesEnabled).toBe(false);
    const api: PreferencesApiLike = {
      getPreferences: async () => snapshot(0, { betaFeaturesEnabled: false }),
      patchPreferences: vi.fn(async () =>
        snapshot(1, { betaFeaturesEnabled: true }),
      ),
    };
    await restarted.refresh(api);
    expect(api.patchPreferences).toHaveBeenCalledWith(
      expect.objectContaining({ changes: { betaFeaturesEnabled: true } }),
      expect.anything(),
    );
    expect(restarted.getSnapshot().preferences.betaFeaturesEnabled).toBe(true);
    expect(restarted.getSnapshot().syncStatus).toBe("synced");
    restarted.retire();
    other.retire();
  });
});

describe("preference journal receipts", () => {
  it("syncs known settings when server snapshots include new preference keys", async () => {
    const { journal } = fixture();
    const serverSnapshot = (revision: number, theme: string) => ({
      ...snapshot(revision, { theme, futureSetting: true }),
      field_updated_at: {
        theme: "2026-10-09T12:00:00Z",
        futureSetting: "2026-10-09T12:00:00Z",
      },
    });
    const api = {
      getPreferences: async () => serverSnapshot(1, "dark"),
      patchPreferences: vi.fn(async () => serverSnapshot(2, "light")),
    };

    await journal.refresh(api);
    expect(journal.getSnapshot().preferences.theme).toBe("dark");
    await journal.update({ theme: "light" });
    await journal.flush(api);

    expect(api.patchPreferences).toHaveBeenCalledWith(
      expect.objectContaining({ changes: { theme: "light" } }),
      expect.anything(),
    );
    expect(journal.getSnapshot()).toMatchObject({
      preferences: { theme: "light" },
      configuredKeys: ["theme"],
      revision: 2,
      syncStatus: "synced",
    });
    expect(journal.getSnapshot().preferences).not.toHaveProperty(
      "futureSetting",
    );
    await expect(journal.update({ futureSetting: true })).rejects.toThrow(
      "Unsupported synced preference key: futureSetting",
    );
  });

  it("rejects invalid values for known preferences in server snapshots", async () => {
    const { journal } = fixture();
    await expect(
      journal.refresh({
        getPreferences: async () =>
          snapshot(1, { podcastClipShakeEnabled: "false" }),
        patchPreferences: vi.fn(),
      }),
    ).rejects.toThrow("Invalid podcastClipShakeEnabled");
  });

  it("keeps legacy default-empty selection unset but restores explicit empty intent from existing timestamps", async () => {
    const { journal, storage } = fixture();
    const key = buildSyncedPreferencesStorageKey(account);
    await storage.setItem(
      key,
      JSON.stringify(snapshot(1, { enabledDictionarySourceIds: [] })),
    );
    await journal.hydrate();
    expect(journal.getSnapshot().configuredKeys).not.toContain(
      "enabledDictionarySourceIds",
    );
    journal.retire();
    await storage.setItem(
      key,
      JSON.stringify({
        ...snapshot(2, { enabledDictionarySourceIds: [] }),
        field_updated_at: {
          enabledDictionarySourceIds: "2026-10-09T12:00:00Z",
        },
      }),
    );
    const restarted = new PreferenceJournal(storage, account);
    restarted.activate();
    await restarted.hydrate();
    expect(restarted.getSnapshot().configuredKeys).toContain(
      "enabledDictionarySourceIds",
    );
    expect(
      restarted.getSnapshot().preferences.enabledDictionarySourceIds,
    ).toEqual([]);
  });
  it("restores explicit empty offline pending values without rewriting frozen sending batches", async () => {
    const { journal, storage } = fixture();
    const key = buildSyncedPreferencesStorageKey({ ...account, pending: true });
    const pending = {
      version: 2,
      changes: { enabledDictionarySourceIds: { id: "owned", value: [] } },
      sending: {
        operation_id: "frozen",
        base_revision: 1,
        changes: { enabledDictionarySourceIds: [] },
        ids: { enabledDictionarySourceIds: "owned" },
      },
    };
    await storage.setItem(key, JSON.stringify(pending));
    await journal.hydrate();
    expect(journal.getSnapshot().configuredKeys).toContain(
      "enabledDictionarySourceIds",
    );
    expect(
      journal.getSnapshot().preferences.enabledDictionarySourceIds,
    ).toEqual([]);
    expect(JSON.parse((await storage.getItem(key))!)).toEqual(pending);
  });
  it("restores schema-default preferences without discarding pending edits", async () => {
    const { journal, storage } = fixture();
    await storage.setItem(
      buildSyncedPreferencesStorageKey(account),
      JSON.stringify({ schema_version: 1, revision: 4 }),
    );
    await journal.update({ autoPronounce: false });
    expect(journal.getSnapshot()).toMatchObject({
      revision: 4,
      hydrated: true,
      preferences: { autoPronounce: false },
    });
    journal.retire();
  });
  it("preserves a newer edit while an older batch is acknowledged", async () => {
    const { journal, values } = fixture();
    let release!: (value: ReturnType<typeof snapshot>) => void;
    const patch = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            release = resolve;
          }),
      )
      .mockRejectedValueOnce(new TypeError("offline"));
    const api: PreferencesApiLike = {
      getPreferences: async () => snapshot(0, {}),
      patchPreferences: patch,
    };
    await journal.update({ autoPronounce: false });
    const flushing = journal.flush(api);
    await vi.waitFor(() => expect(patch).toHaveBeenCalledTimes(1));
    await journal.update({ autoPronounce: true });
    release(snapshot(1, { autoPronounce: false }));
    await expect(flushing).rejects.toThrow("offline");
    expect(journal.getSnapshot().preferences.autoPronounce).toBe(true);
    const pending = JSON.parse(
      values.get(
        buildSyncedPreferencesStorageKey({ ...account, pending: true }),
      )!,
    );
    expect(pending.changes.autoPronounce.value).toBe(true);
    expect(pending.sending.changes.autoPronounce).toBe(true);
  });
  it("retries the same frozen batch after response loss and process restart", async () => {
    const { journal, storage } = fixture();
    const patch = vi.fn().mockRejectedValueOnce(new TypeError("reply lost"));
    const api: PreferencesApiLike = {
      getPreferences: async () => snapshot(0, {}),
      patchPreferences: patch,
    };
    await journal.update({ podcastSpeed: 1.5 });
    await expect(journal.flush(api)).rejects.toThrow();
    const sent = patch.mock.calls[0][0];
    journal.retire();
    const restarted = new PreferenceJournal(storage, account);
    restarted.activate();
    patch.mockResolvedValueOnce(snapshot(1, { podcastSpeed: 1.5 }));
    await restarted.flush(api);
    expect(patch.mock.calls[1][0]).toEqual(sent);
    expect(restarted.getSnapshot().syncStatus).toBe("synced");
  });
  it("restores legacy pending values without waiting for the network", async () => {
    const { journal, storage } = fixture();
    await storage.setItem(
      buildSyncedPreferencesStorageKey({ ...account, pending: true }),
      JSON.stringify({ autoPronounce: false }),
    );
    await journal.hydrate();
    expect(journal.getSnapshot().preferences.autoPronounce).toBe(false);
    expect(journal.getSnapshot().hydrated).toBe(true);
  });
  it("does not publish a saved edit when persistence fails", async () => {
    const { journal, storage } = fixture();
    vi.spyOn(storage, "setItem").mockRejectedValueOnce(new Error("disk full"));
    await expect(journal.update({ autoPronounce: false })).rejects.toThrow(
      "disk full",
    );
    expect(journal.getSnapshot().preferences.autoPronounce).toBeUndefined();
    expect(journal.getSnapshot().syncStatus).toBe("error");
  });
});
