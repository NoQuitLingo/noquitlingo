import type { Page } from "@playwright/test";

/** Inspect the durable business owner without creating a fixture-owned database. */
export async function readPageBookmark(page: Page, sourceId: string) {
  return page.evaluate(async (id) => {
    if (
      !(await indexedDB.databases()).some(
        (db) => db.name === "noquitlingo-page-progress",
      )
    )
      return null;
    return new Promise<{ pageIndex: number; pending: boolean } | null>(
      (resolve, reject) => {
        const open = indexedDB.open("noquitlingo-page-progress", 1);
        open.onupgradeneeded = () => open.transaction!.abort();
        open.onerror = () => reject(new Error("Bookmark database unavailable"));
        open.onsuccess = () => {
          const db = open.result;
          const tx = db.transaction("bookmarks", "readonly");
          const read = tx.objectStore("bookmarks").getAll();
          read.onsuccess = () =>
            resolve(
              read.result
                .map((raw: string) => JSON.parse(raw))
                .find((row) => row.sourceId === id) ?? null,
            );
          tx.oncomplete = () => db.close();
          tx.onabort = () => {
            db.close();
            reject(new Error("Bookmark read failed"));
          };
        };
      },
    );
  }, sourceId);
}
