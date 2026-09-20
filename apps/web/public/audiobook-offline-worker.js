/* Explicit audiobook downloads are served from account-scoped Cache Storage.
 * The active owner binding is persisted by this worker, so an expired network
 * token does not revoke local files while an account switch still fails closed. */
(() => {
  const prefix = "/__lumora_offline_audio/";
  const cachePrefix = "audiobook-audio-v1-";
  const databaseName = "lumoralingo-audiobook-worker-v1";
  const storeName = "state";
  const activeOwnerKey = "active-owner";
  let activeScopeHash = null;
  let activeScopePromise = null;

  const openDatabase = () =>
    new Promise((resolve, reject) => {
      const request = indexedDB.open(databaseName, 1);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains(storeName)) {
          request.result.createObjectStore(storeName);
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });

  const readActiveScope = async () => {
    if (activeScopeHash) return activeScopeHash;
    if (activeScopePromise) return activeScopePromise;
    activeScopePromise = (async () => {
      const database = await openDatabase();
      try {
        return await new Promise((resolve, reject) => {
          const transaction = database.transaction(storeName, "readonly");
          const request = transaction
            .objectStore(storeName)
            .get(activeOwnerKey);
          request.onsuccess = () => resolve(request.result || null);
          request.onerror = () => reject(request.error);
        });
      } finally {
        database.close();
      }
    })();
    try {
      activeScopeHash = await activeScopePromise;
      return activeScopeHash;
    } finally {
      activeScopePromise = null;
    }
  };

  const writeActiveScope = async (scopeHash) => {
    const database = await openDatabase();
    try {
      await new Promise((resolve, reject) => {
        const transaction = database.transaction(storeName, "readwrite");
        const store = transaction.objectStore(storeName);
        if (scopeHash) store.put(scopeHash, activeOwnerKey);
        else store.delete(activeOwnerKey);
        transaction.oncomplete = resolve;
        transaction.onerror = () => reject(transaction.error);
        transaction.onabort = () => reject(transaction.error);
      });
      activeScopeHash = scopeHash;
    } finally {
      database.close();
    }
  };

  self.addEventListener("message", (event) => {
    const type = event.data?.type;
    if (
      type !== "LUMORA_AUDIOBOOK_OWNER" &&
      type !== "LUMORA_AUDIOBOOK_OWNER_REVOKE"
    )
      return;
    const scopeHash = event.data.scopeHash;
    if (!/^[a-f\d]{24}$/.test(scopeHash || "")) return;
    const work = (async () => {
      if (type === "LUMORA_AUDIOBOOK_OWNER") {
        await writeActiveScope(scopeHash);
      } else if ((await readActiveScope().catch(() => null)) === scopeHash) {
        await writeActiveScope(null);
      }
    })().finally(() => {
      event.ports?.[0]?.postMessage({ ok: true });
    });
    event.waitUntil(work);
  });

  const parseRange = (header, size) => {
    const match = /^bytes=(\d*)-(\d*)$/.exec(header || "");
    if (!match || header.includes(",")) return null;
    const rawStart = match[1];
    const rawEnd = match[2];
    let start;
    let end;
    if (!rawStart) {
      const suffix = Number(rawEnd);
      if (!Number.isSafeInteger(suffix) || suffix <= 0) return null;
      start = Math.max(0, size - suffix);
      end = size - 1;
    } else {
      start = Number(rawStart);
      end = rawEnd ? Number(rawEnd) : size - 1;
    }
    if (
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) ||
      start < 0 ||
      end < start ||
      start >= size
    )
      return null;
    return { start, end: Math.min(end, size - 1) };
  };

  self.addEventListener("fetch", (event) => {
    const url = new URL(event.request.url);
    if (
      url.origin !== self.location.origin ||
      !url.pathname.startsWith(prefix)
    ) {
      return;
    }
    event.respondWith(
      (async () => {
        const relative = url.pathname.slice(prefix.length);
        const scopeHash = relative.split("/", 1)[0];
        if (!/^[a-f\d]{24}$/.test(scopeHash)) {
          return new Response(null, { status: 404 });
        }
        const admittedScope = await readActiveScope().catch(() => null);
        if (admittedScope !== scopeHash) {
          return new Response(null, { status: 404 });
        }
        const cache = await caches.open(`${cachePrefix}${scopeHash}`);
        const cached = await cache.match(url.pathname);
        if (!cached) return new Response(null, { status: 404 });
        const rangeHeader = event.request.headers.get("range");
        if (!rangeHeader) {
          if (event.request.method === "HEAD") {
            return new Response(null, {
              status: 200,
              headers: cached.headers,
            });
          }
          return cached;
        }
        const blob = await cached.blob();
        const range = parseRange(rangeHeader, blob.size);
        if (!range) {
          return new Response(null, {
            status: 416,
            headers: { "Content-Range": `bytes */${blob.size}` },
          });
        }
        const body = blob.slice(range.start, range.end + 1, blob.type);
        const headers = new Headers(cached.headers);
        headers.set("Accept-Ranges", "bytes");
        headers.set("Content-Length", String(body.size));
        headers.set(
          "Content-Range",
          `bytes ${range.start}-${range.end}/${blob.size}`,
        );
        return new Response(event.request.method === "HEAD" ? null : body, {
          status: 206,
          headers,
        });
      })(),
    );
  });
})();
