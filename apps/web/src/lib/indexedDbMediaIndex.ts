import {
  MEDIA_CACHE_LIMITS,
  hasRevisionRetention,
  isMediaEntry,
  type MediaEntry,
  type MediaIndex,
} from "@lumoralingo/shared/client-cache";

export const WEB_MEDIA_DATABASE = "lumoralingo-client-media-index";
const req = <T>(request: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(new Error("Media cache unavailable"));
  });

export async function createIndexedDbMediaIndex(): Promise<
  MediaIndex & { close(): void }
> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(WEB_MEDIA_DATABASE, 2);
    let expired = false;
    const timeout = setTimeout(() => {
      expired = true;
      reject(new Error("Media cache unavailable"));
    }, 2_000);
    request.onupgradeneeded = () => {
      const database = request.result;
      // Rebuild only this application's disposable cache on schema changes.
      if (database.objectStoreNames.contains("entries"))
        database.deleteObjectStore("entries");
      database.createObjectStore("entries", { keyPath: ["scope", "key"] });
      if (database.objectStoreNames.contains("resources"))
        database.deleteObjectStore("resources");
      database.createObjectStore("resources", { keyPath: ["scope", "key"] });
      if (!database.objectStoreNames.contains("scopes"))
        database.createObjectStore("scopes", { keyPath: "scope" });
      else {
        const cursor = request.transaction!.objectStore("scopes").openCursor();
        cursor.onsuccess = () => {
          if (!cursor.result) return;
          const row = cursor.result.value;
          const next = Math.max(row.generation, row.sequence ?? 0) + 1;
          cursor.result.update({
            scope: row.scope,
            generation: next,
            sequence: next,
          });
          cursor.result.continue();
        };
      }
    };
    request.onsuccess = () => {
      clearTimeout(timeout);
      if (expired) {
        request.result.close();
        return;
      }
      request.result.onversionchange = () => request.result.close();
      resolve(request.result);
    };
    request.onerror = () => {
      clearTimeout(timeout);
      reject(new Error("Media cache unavailable"));
    };
  });
  const transaction = <T>(
    work: (tx: IDBTransaction) => Promise<T>,
  ): Promise<T> =>
    new Promise((resolve, reject) => {
      const tx = db.transaction(
        ["entries", "scopes", "resources"],
        "readwrite",
      );
      let result: T;
      tx.oncomplete = () => resolve(result);
      tx.onabort = tx.onerror = () =>
        reject(new Error("Media cache unavailable"));
      work(tx).then(
        (value) => {
          result = value;
        },
        () => {
          try {
            tx.abort();
          } catch {
            reject(new Error("Media cache unavailable"));
          }
        },
      );
    });
  const scopeState = async (tx: IDBTransaction, scope: string) => {
    const store = tx.objectStore("scopes");
    const row = (await req(store.get(scope))) as
      { scope: string; generation: number; sequence: number } | undefined;
    const state = row ?? { scope, generation: 0, sequence: 0 };
    if (!row) store.put(state);
    return state;
  };
  const generation = async (tx: IDBTransaction, scope: string, key: string) => {
    const account = await scopeState(tx, scope);
    const resource = (await req(
      tx.objectStore("resources").get([scope, key]),
    )) as { generation: number } | undefined;
    return Math.max(account.generation, resource?.generation ?? 0);
  };
  const rows = (tx: IDBTransaction) =>
    req(tx.objectStore("entries").getAll()) as Promise<MediaEntry[]>;
  return {
    close: () => db.close(),
    read: (scope, key, now) =>
      transaction(async (tx) => {
        const store = tx.objectStore("entries");
        const value = (await req(store.get([scope, key]))) as
          MediaEntry | undefined;
        const entry =
          value &&
          isMediaEntry(value) &&
          value.validatedAt <= now &&
          (hasRevisionRetention(value) || value.retainUntil > now)
            ? { ...value, accessedAt: now }
            : null;
        if (entry) store.put(entry);
        else if (value) store.delete([scope, key]);
        return { generation: await generation(tx, scope, key), entry };
      }),
    commit: (entry, expected, now) =>
      transaction(async (tx) => {
        if ((await generation(tx, entry.scope, entry.key)) !== expected)
          return "obsolete";
        if (
          !isMediaEntry(entry) ||
          entry.validatedAt > now ||
          (!hasRevisionRetention(entry) && entry.retainUntil <= now)
        )
          return "rejected";
        const store = tx.objectStore("entries");
        store.put(entry);
        const entries = (await rows(tx))
          .filter((row) => {
            if (
              (hasRevisionRetention(row) || row.retainUntil > now) &&
              isMediaEntry(row)
            )
              return true;
            store.delete([row.scope, row.key]);
            return false;
          })
          .sort(
            (a, b) =>
              b.accessedAt - a.accessedAt ||
              (a.scope < b.scope ? -1 : a.scope > b.scope ? 1 : 0) ||
              (a.key < b.key ? -1 : a.key > b.key ? 1 : 0),
          );
        let bytes = 0;
        let stored = false;
        entries.forEach((row, i) => {
          bytes += row.bytes;
          if (
            i >= MEDIA_CACHE_LIMITS.maxEntries ||
            bytes > MEDIA_CACHE_LIMITS.maxBytes
          )
            store.delete([row.scope, row.key]);
          else if (row.scope === entry.scope && row.key === entry.key)
            stored = true;
        });
        return stored ? "stored" : "rejected";
      }),
    invalidate: (scope, key) =>
      transaction(async (tx) => {
        const current = await scopeState(tx, scope);
        const sequence = current.sequence + 1;
        tx.objectStore("scopes").put({
          scope,
          sequence,
          generation: key === undefined ? sequence : current.generation,
        });
        const store = tx.objectStore("entries");
        const resources = tx.objectStore("resources");
        if (key !== undefined) {
          resources.put({ scope, key, generation: sequence });
          store.delete([scope, key]);
          return;
        }
        // The newer account fence subsumes these resource tombstones.
        const cursor = resources.openCursor();
        cursor.onsuccess = () => {
          const row = cursor.result;
          if (!row) return;
          if (row.value.scope === scope) row.delete();
          row.continue();
        };
        for (const row of await rows(tx))
          if (row.scope === scope) store.delete([row.scope, row.key]);
      }),
    references: (now) =>
      transaction(async (tx) => {
        const ids: string[] = [];
        for (const row of await rows(tx)) {
          if (
            (hasRevisionRetention(row) || row.retainUntil > now) &&
            isMediaEntry(row)
          )
            ids.push(row.fileId);
          else tx.objectStore("entries").delete([row.scope, row.key]);
        }
        return ids;
      }),
    usage: (scope) =>
      transaction(async (tx) =>
        (await rows(tx)).reduce(
          (sum, row) =>
            scope === undefined || row.scope === scope
              ? { entries: sum.entries + 1, bytes: sum.bytes + row.bytes }
              : sum,
          { entries: 0, bytes: 0 },
        ),
      ),
  };
}
