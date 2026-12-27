import {
  PAGE_PROGRESS_PREFIX,
  parsePageBookmark,
  type PageProgressStore,
} from "@noquitlingo/shared/page-progress";

const DATABASE = "noquitlingo-page-progress";
const STORE = "bookmarks";
/** Durable business data, not the disposable client-read-cache database.
 * IndexedDB transactions serialize CAS across tabs, including HTTP origins
 * where Web Locks are unavailable. Cache clearing has no handle to this owner. */
export function createIndexedDbPageProgressStore(): PageProgressStore {
  let connection: Promise<IDBDatabase> | undefined;
  const open = () => {
    if (connection) return connection;
    const pending = new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(DATABASE, 1);
      let expired = false;
      const fail = () => {
        clearTimeout(timer);
        expired = true;
        reject(new Error("Bookmark storage unavailable"));
      };
      const timer = setTimeout(fail, 1_500);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains(STORE))
          request.result.createObjectStore(STORE);
      };
      request.onerror = fail;
      request.onblocked = fail;
      request.onsuccess = () => {
        clearTimeout(timer);
        const db = request.result;
        if (expired) {
          db.close();
          return;
        }
        db.onversionchange = () => {
          db.close();
          if (connection === pending) connection = undefined;
        };
        resolve(db);
      };
    });
    connection = pending;
    void pending.catch(() => {
      if (connection === pending) connection = undefined;
    });
    return pending;
  };
  const transaction = async <T>(
    mode: IDBTransactionMode,
    action: (store: IDBObjectStore, result: (value: T) => void) => void,
  ): Promise<T> => {
    const expiresAt = Date.now() + 1_500;
    const db = await open();
    return new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, mode, { durability: "strict" });
      let result: T;
      const timer = setTimeout(
        () => {
          try {
            tx.abort();
          } catch {
            /* Already finished. */
          }
        },
        Math.max(0, expiresAt - Date.now()),
      );
      tx.oncomplete = () => {
        clearTimeout(timer);
        resolve(result);
      };
      tx.onerror = tx.onabort = () => {
        clearTimeout(timer);
        reject(new Error("Bookmark storage unavailable"));
      };
      try {
        action(tx.objectStore(STORE), (value) => {
          result = value;
        });
      } catch {
        tx.abort();
      }
    });
  };
  const validKey = (key: string) => {
    if (!key.startsWith(PAGE_PROGRESS_PREFIX) || key.length > 8192)
      throw new Error("Invalid bookmark key");
  };
  return {
    async read(key) {
      validKey(key);
      return transaction<string | null>("readonly", (store, result) => {
        const request = store.get(key);
        request.onsuccess = () => result(request.result ?? null);
      });
    },
    async compareAndSet(key, expected, next) {
      validKey(key);
      if (next.length > 16_384 || !parsePageBookmark(key, next))
        throw new Error("Invalid bookmark");
      return transaction<boolean>("readwrite", (store, result) => {
        const request = store.get(key);
        request.onsuccess = () => {
          if ((request.result ?? null) !== expected) {
            result(false);
            return;
          }
          try {
            store.put(next, key);
            result(true);
          } catch {
            store.transaction.abort();
          }
        };
      });
    },
    keys: () =>
      transaction<string[]>("readonly", (store, result) => {
        const request = store.getAllKeys();
        request.onsuccess = () =>
          result(
            request.result.filter(
              (key): key is string =>
                typeof key === "string" && key.startsWith(PAGE_PROGRESS_PREFIX),
            ),
          );
      }),
  };
}
