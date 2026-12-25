import { expect, type Page } from "@playwright/test";
import type { CacheEntry } from "@noquitlingo/shared/client-cache";

/** Observe optional persistence, without creating or changing the app's cache. */
export async function readPersistedClientCacheEntries(
  page: Page,
): Promise<CacheEntry[]> {
  return page.evaluate(async () => {
    const name = "noquitlingo-client-read-cache";
    if (!(await indexedDB.databases()).some((db) => db.name === name))
      return [];
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const opening = indexedDB.open(name);
      opening.onsuccess = () => resolve(opening.result);
      opening.onerror = () => reject(new Error("Cannot inspect test cache"));
    });
    try {
      return await new Promise<CacheEntry[]>((resolve, reject) => {
        // Queue behind the app's atomic entry/metadata/generation writes. A
        // request success alone is not the transaction-completion barrier.
        const transaction = db.transaction(
          ["entries", "metadata", "scopes"],
          "readonly",
        );
        const request = transaction.objectStore("entries").getAll();
        transaction.oncomplete = () => resolve(request.result);
        transaction.onabort = transaction.onerror = () =>
          reject(new Error("Cannot inspect test cache"));
      });
    } finally {
      db.close();
    }
  });
}

// Playwright routing disables the browser HTTP cache. Every document must
// load the unbundled route graph before its first view or live read can appear.
export const cacheRouteReady = { timeout: 10_000 };

/** Exercise the fast-restoration/conditional branch, not a host-speed race.
 * Late restoration legitimately starts unconditional HTTP after 100 ms; the
 * cache owner's controlled deadline tests qualify that separate branch.
 * Scheduler ticks must also allow React's lazy-route fallback timer to run.
 * The assertion's real-time budget is independent of the cache deadline.
 */
export async function reloadWithControlledCacheRestoration<T>(
  page: Page,
  observe: () => T | Promise<T>,
  expected: T,
  { restartUrl }: { restartUrl?: string } = {},
) {
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1_000);
  try {
    if (restartUrl)
      await page.goto(restartUrl, { waitUntil: "domcontentloaded" });
    else await page.reload({ waitUntil: "domcontentloaded" });
    await expect
      .poll(
        async () => {
          await page.clock.runFor(5);
          return observe();
        },
        { intervals: [25], ...cacheRouteReady },
      )
      .toEqual(expected);
  } finally {
    await page.clock.resume();
  }
}
