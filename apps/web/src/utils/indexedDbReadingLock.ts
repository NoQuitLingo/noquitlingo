/** A cross-tab mutex for the existing Reading business journal on HTTP origins.
 * Transactions contain only short journal operations, never network work. The
 * journal's confirmation-before-delete protocol, not IDB rollback, provides crash
 * recovery. An expired transaction fences every later operation from its job. */
export function createIndexedDbReadingLock() {
  let database: Promise<IDBDatabase> | undefined;
  let tail: Promise<unknown> = Promise.resolve();
  let active: { valid: boolean } | undefined;
  const failure = () => new Error("Reading progress storage unavailable");
  const open = () => {
    if (database) return database;
    const pending = new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("lumoralingo-reading-business-lock", 1);
      let expired = false;
      const fail = () => {
        expired = true;
        clearTimeout(timer);
        reject(failure());
      };
      const timer = setTimeout(fail, 1_500);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains("mutex"))
          request.result.createObjectStore("mutex");
      };
      request.onerror = request.onblocked = fail;
      request.onsuccess = () => {
        clearTimeout(timer);
        const db = request.result;
        if (expired) {
          db.close();
          return;
        }
        db.onversionchange = () => {
          db.close();
          if (database === pending) database = undefined;
        };
        resolve(db);
      };
    });
    database = pending;
    void pending.catch(() => {
      if (database === pending) database = undefined;
    });
    return pending;
  };
  const execute = async <T>(work: () => Promise<T>): Promise<T> => {
    const db = await open();
    const guard = { valid: true };
    let job: Promise<void> | undefined;
    try {
      return await new Promise<T>((resolve, reject) => {
        const transaction = db.transaction("mutex", "readwrite");
        const store = transaction.objectStore("mutex");
        let settled = false,
          started = false,
          result: T;
        const expire = () => {
          guard.valid = false;
          try {
            transaction.abort();
          } catch {
            /* Already retired. */
          }
          reject(failure());
        };
        const timer = setTimeout(expire, 5_000);
        transaction.onabort = transaction.onerror = () => {
          clearTimeout(timer);
          guard.valid = false;
          reject(failure());
        };
        transaction.oncomplete = () => {
          clearTimeout(timer);
          guard.valid = false;
          if (settled) resolve(result);
          else reject(failure());
        };
        const pump = () => {
          if (!guard.valid || settled) return;
          const request = store.get("lock");
          request.onsuccess = () => {
            if (!guard.valid) return;
            if (!started) {
              started = true;
              active = guard;
              job = Promise.resolve()
                .then(work)
                .then((value) => {
                  result = value;
                  settled = true;
                }, expire);
            }
            pump();
          };
        };
        pump();
      });
    } finally {
      // Do not let an expired job resume under the next job's authority (ABA).
      // Callers have their own bounded storage deadlines; this queue stays fenced
      // until the old storage-only callback has actually unwound.
      await job;
      if (active === guard) active = undefined;
    }
  };
  return {
    assertActive() {
      if (active && !active.valid) throw failure();
    },
    run<T>(work: () => Promise<T>): Promise<T> {
      const next = tail.catch(() => undefined).then(() => execute(work));
      tail = next;
      return next;
    },
  };
}
