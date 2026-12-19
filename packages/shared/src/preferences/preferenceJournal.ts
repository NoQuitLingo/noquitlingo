import {
  authService,
  type SyncedPreferencesPatch,
  type SyncedPreferencesSnapshot,
} from "@lumoralingo/api";
import type { StorageAdapter } from "../platform/adapter";
import {
  buildSyncedPreferencesStorageKey,
  DEFAULT_PODCAST_CLIP_SHAKE_STRENGTH,
  extractSyncableSettings,
  normalizeSyncedPreferencePatch,
} from "./syncedPreferences";
import { newReadingProgressWriteId } from "../utils/readingProgressOutbox";
import { DEFAULT_NANO_VOICE } from "../speech/nano/catalog";

export interface PreferencesApiLike {
  getPreferences(options?: RequestInit): Promise<SyncedPreferencesSnapshot>;
  patchPreferences(
    payload: SyncedPreferencesPatch & { operation_id?: string },
    options?: RequestInit,
  ): Promise<SyncedPreferencesSnapshot>;
}
interface Change {
  id: string;
  value: unknown;
}
interface Pending {
  version: 2;
  changes: Record<string, Change>;
  sending?: {
    operation_id: string;
    base_revision: number;
    changes: Record<string, unknown>;
    ids: Record<string, string>;
  };
}
export interface PreferenceState {
  preferences: Record<string, unknown>;
  /** Existing field timestamps and durable pending edits distinguish defaults
   * from explicit empty selections without changing server preference schemas. */
  configuredKeys?: string[];
  revision: number;
  hydrated: boolean;
  syncStatus:
    "local" | "applying" | "synced" | "saving" | "offline-pending" | "error";
  lastError: string | null;
}
type PreferenceSnapshot = Required<SyncedPreferencesSnapshot>;
const empty = (): PreferenceSnapshot => ({
  schema_version: 1,
  revision: 0,
  preferences: {},
  field_updated_at: {},
  updated_at: null,
});
function parseSnapshot(raw: string | null): PreferenceSnapshot {
  if (!raw) return empty();
  const value = JSON.parse(raw) as SyncedPreferencesSnapshot;
  if (
    value.schema_version !== 1 ||
    !Number.isSafeInteger(value.revision) ||
    value.revision < 0
  )
    throw new Error("preferences_invalid");
  // Account snapshots can include preferences introduced by newer clients.
  const preferences = extractSyncableSettings(value.preferences ?? {});
  return {
    schema_version: 1,
    revision: value.revision,
    preferences,
    field_updated_at: Object.fromEntries(
      Object.entries(value.field_updated_at ?? {}).filter(([key]) =>
        Object.hasOwn(preferences, key),
      ),
    ),
    updated_at: value.updated_at ?? null,
  };
}
function parsePending(raw: string | null): Pending {
  if (!raw) return { version: 2, changes: {} };
  const value = JSON.parse(raw);
  if (value.version === 2) {
    normalizeSyncedPreferencePatch(
      Object.fromEntries(
        Object.entries(value.changes).map(([key, row]) => [
          key,
          (row as Change).value,
        ]),
      ),
    );
    for (const row of Object.values(value.changes) as Change[])
      if (typeof row.id !== "string" || !row.id)
        throw new Error("preferences_invalid");
    if (value.sending) {
      normalizeSyncedPreferencePatch(value.sending.changes);
      if (
        typeof value.sending.operation_id !== "string" ||
        !Number.isSafeInteger(value.sending.base_revision)
      )
        throw new Error("preferences_invalid");
    }
    return value;
  }
  // Existing pending keys retain ownership. Migrate their values only when the
  // next atomic pending write commits; never discard an older offline edit.
  return {
    version: 2,
    changes: Object.fromEntries(
      Object.entries(normalizeSyncedPreferencePatch(value)).map(
        ([key, value]) => [key, { id: newReadingProgressWriteId(), value }],
      ),
    ),
  };
}

/** One journal per storage/account. Storage mutations serialize, HTTP does not
 * hold the local writer. The frozen sending batch is retried after lost replies. */
export class PreferenceJournal {
  private tail: Promise<unknown> = Promise.resolve();
  private snapshot = empty();
  private pending: Pending = { version: 2, changes: {} };
  private loaded = false;
  private epoch = 0;
  private observers = 0;
  private controller = new AbortController();
  private flight?: Promise<void>;
  private listeners = new Set<() => void>();
  private state: PreferenceState = {
    preferences: {},
    revision: 0,
    hydrated: false,
    syncStatus: "applying",
    lastError: null,
  };
  private keys: { cache: string; pending: string };
  constructor(
    private storage: StorageAdapter,
    account: { backendOrigin: string; userId: string },
  ) {
    this.keys = {
      cache: buildSyncedPreferencesStorageKey(account),
      pending: buildSyncedPreferencesStorageKey({ ...account, pending: true }),
    };
  }
  getSnapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  private publish(
    status: PreferenceState["syncStatus"],
    lastError: string | null = null,
  ) {
    this.state = {
      preferences: {
        // Start these preferences at account defaults when no snapshot exists.
        betaFeaturesEnabled: false,
        // Do not synthesize liveAssistantModel: only an account snapshot or
        // explicit edit can say the learner has no saved recipient (null).
        podcastClipShakeEnabled: true,
        podcastClipShakeStrength: DEFAULT_PODCAST_CLIP_SHAKE_STRENGTH,
        lookupPronunciationSource: "client",
        lookupPronunciationServerProvider: "default",
        lookupPronunciationClientVoice: DEFAULT_NANO_VOICE,
        ...this.snapshot.preferences,
        ...Object.fromEntries(
          Object.entries(this.pending.changes).map(([key, row]) => [
            key,
            row.value,
          ]),
        ),
      },
      configuredKeys: [
        ...new Set([
          ...Object.keys(this.snapshot.field_updated_at),
          ...Object.keys(this.pending.changes),
        ]),
      ],
      revision: this.snapshot.revision,
      hydrated: this.loaded,
      syncStatus: status,
      lastError,
    };
    this.listeners.forEach((listener) => listener());
  }
  private serialize<T>(action: () => Promise<T>): Promise<T> {
    const work = this.tail.catch(() => undefined).then(action);
    this.tail = work;
    return work;
  }
  private async load() {
    if (this.loaded) return;
    this.snapshot = parseSnapshot(await this.storage.getItem(this.keys.cache));
    this.pending = parsePending(await this.storage.getItem(this.keys.pending));
    this.loaded = true;
  }
  activate() {
    if (this.observers++ > 0) return;
    this.controller.abort();
    this.controller = new AbortController();
    this.epoch++;
    this.flight = undefined;
  }
  retire() {
    this.observers = Math.max(0, this.observers - 1);
    if (!this.observers) {
      this.controller.abort();
      this.epoch++;
    }
  }
  private guard() {
    const epoch = this.epoch,
      runtime = authService.captureRuntimeGuard();
    return () =>
      epoch === this.epoch && !this.controller.signal.aborted && runtime();
  }
  async hydrate() {
    const current = this.guard();
    await this.serialize(async () => {
      await this.load();
      if (current())
        this.publish(
          Object.keys(this.pending.changes).length
            ? "offline-pending"
            : "local",
        );
    });
  }
  async update(patch: Record<string, unknown>) {
    const changes = normalizeSyncedPreferencePatch(patch),
      current = this.guard();
    await this.serialize(async () => {
      await this.load();
      if (!current()) throw new Error("preferences_retired");
      const pending: Pending = {
        ...this.pending,
        changes: { ...this.pending.changes },
      };
      for (const [key, value] of Object.entries(changes))
        pending.changes[key] = { id: newReadingProgressWriteId(), value };
      try {
        await this.storage.setItem(this.keys.pending, JSON.stringify(pending));
        this.pending = pending;
        if (current()) this.publish("offline-pending");
      } catch (error) {
        if (current())
          this.publish(
            "error",
            "We couldn't save this setting on this device. Try again.",
          );
        throw error;
      }
    });
  }
  async refresh(api: PreferencesApiLike) {
    const current = this.guard(),
      signal = this.controller.signal;
    await this.hydrate();
    try {
      if (!current()) return;
      const capturedRevision = this.snapshot.revision;
      const response = parseSnapshot(
        JSON.stringify(await api.getPreferences({ signal })),
      );
      await this.serialize(async () => {
        if (
          !current() ||
          response.revision < this.snapshot.revision ||
          capturedRevision > response.revision
        )
          return;
        await this.storage.setItem(this.keys.cache, JSON.stringify(response));
        this.snapshot = response;
        if (current())
          this.publish(
            Object.keys(this.pending.changes).length
              ? "offline-pending"
              : "synced",
          );
      });
      if (current()) await this.flush(api);
    } catch (error) {
      if (current())
        this.publish(
          "offline-pending",
          "We couldn't sync your settings. Using the copy saved on this device.",
        );
      throw error;
    }
  }
  flush(api: PreferencesApiLike): Promise<void> {
    if (this.flight) return this.flight;
    const current = this.guard(),
      signal = this.controller.signal;
    const work = (async () => {
      try {
        // Bound a reconnect burst; additional work remains in the same journal.
        for (let count = 0; count < 20 && current(); count++) {
          const sending = await this.serialize(async () => {
            await this.load();
            if (!current()) return;
            if (!this.pending.sending) {
              const entries = Object.entries(this.pending.changes);
              if (!entries.length) {
                this.publish("synced");
                return;
              }
              const sending = {
                operation_id: newReadingProgressWriteId(),
                base_revision: this.snapshot.revision,
                changes: Object.fromEntries(
                  entries.map(([key, row]) => [key, row.value]),
                ),
                ids: Object.fromEntries(
                  entries.map(([key, row]) => [key, row.id]),
                ),
              };
              const next = { ...this.pending, sending };
              await this.storage.setItem(
                this.keys.pending,
                JSON.stringify(next),
              );
              this.pending = next;
            }
            if (current()) this.publish("saving");
            return this.pending.sending;
          });
          if (!sending || !current()) return;
          const { ids, ...payload } = sending;
          const response = parseSnapshot(
            JSON.stringify(await api.patchPreferences(payload, { signal })),
          );
          await this.serialize(async () => {
            if (
              !current() ||
              this.pending.sending?.operation_id !== payload.operation_id
            )
              return;
            // Save the server basis first. A crash before removing the sending
            // batch retries its receipt, never a newly manufactured operation.
            const snapshot =
              response.revision >= this.snapshot.revision
                ? response
                : this.snapshot;
            await this.storage.setItem(
              this.keys.cache,
              JSON.stringify(snapshot),
            );
            this.snapshot = snapshot;
            const next: Pending = {
              version: 2,
              changes: { ...this.pending.changes },
            };
            for (const [key, id] of Object.entries(ids))
              if (next.changes[key]?.id === id) delete next.changes[key];
            if (Object.keys(next.changes).length)
              await this.storage.setItem(
                this.keys.pending,
                JSON.stringify(next),
              );
            else await this.storage.removeItem(this.keys.pending);
            this.pending = next;
            if (current())
              this.publish(
                Object.keys(next.changes).length ? "offline-pending" : "synced",
              );
          });
        }
      } catch (error) {
        if (current())
          this.publish(
            "offline-pending",
            "We couldn't sync your settings. Your changes remain saved on this device.",
          );
        throw error;
      }
    })().finally(() => {
      if (this.flight === work) this.flight = undefined;
    });
    this.flight = work;
    return work;
  }
}
const journals = new WeakMap<StorageAdapter, Map<string, PreferenceJournal>>();
export function preferenceJournal(
  storage: StorageAdapter,
  account: { backendOrigin: string; userId: string },
) {
  const key = buildSyncedPreferencesStorageKey(account),
    map = journals.get(storage) ?? new Map<string, PreferenceJournal>();
  journals.set(storage, map);
  let journal = map.get(key);
  if (!journal) {
    journal = new PreferenceJournal(storage, account);
    map.set(key, journal);
  }
  return journal;
}
