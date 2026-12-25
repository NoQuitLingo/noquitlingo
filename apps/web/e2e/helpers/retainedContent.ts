import type { Page } from "@playwright/test";

/** Trusted backend response fields. These fixtures exercise normal acquisition,
 * never manufacture an admitted record in either application database. */
export function retainedContentHeaders(
  key: string,
  revision: string,
  reading = false,
) {
  if (!/^(?:sha256:)?[a-f0-9]{64}$/.test(revision))
    throw new Error(`Invalid fixture content revision: ${revision}`);
  return {
    "Cache-Control": "private, max-age=0",
    "X-NoQuitLingo-Local-Retention": "v1",
    "X-NoQuitLingo-Content-Key": key,
    "X-NoQuitLingo-Content-Revision": revision,
    ETag: `"${reading ? "reading-core-v1-" : ""}${revision.replace(/^sha256:/, "")}"`,
  };
}

export const retainedManifestHeaders = (sourceId: string, revision: string) =>
  retainedContentHeaders(
    `visual-manifest/${encodeURIComponent(sourceId)}/v1`,
    revision,
  );
export const retainedPlayerHeaders = (id: string, revision: string) =>
  retainedContentHeaders(`player-core/${encodeURIComponent(id)}/v1`, revision);
export const retainedReadingHeaders = (
  sourceId: string,
  revision: string,
  sentences: boolean,
) =>
  retainedContentHeaders(
    `chapter-core/${encodeURIComponent(sourceId)}/${sentences ? "core-sentences" : "core"}`,
    revision,
    true,
  );

export interface CommittedLocalRecord {
  scope: string;
  collection: string;
  id: string;
  parent?: string;
  revision?: string;
  value: Record<string, any>;
}
export interface CommittedLocalCheckpoint {
  scope: string;
  id: string;
  synchronizedAt: number;
  coverage: string;
  snapshot: string | null;
  cursor: any;
}

/** Read-only inspection of the actual committed business owner. Do not open a
 * missing database, since doing so would create a fake restart precondition. */
export async function readCommittedLocalData(page: Page) {
  return page.evaluate(async () => {
    const name = "noquitlingo-client-data";
    if (
      !(await indexedDB.databases()).some((database) => database.name === name)
    )
      return { records: [], checkpoints: [] };
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const opening = indexedDB.open(name);
      opening.onsuccess = () => resolve(opening.result);
      opening.onerror = () => reject(opening.error);
    });
    try {
      const transaction = db.transaction(
        ["records", "checkpoints"],
        "readonly",
      );
      const read = <T>(store: string) =>
        new Promise<T[]>((resolve, reject) => {
          const request = transaction.objectStore(store).getAll();
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
      const [records, checkpoints] = await Promise.all([
        read<CommittedLocalRecord>("records"),
        read<CommittedLocalCheckpoint>("checkpoints"),
      ]);
      return { records, checkpoints };
    } finally {
      db.close();
    }
  });
}

/** Versioned bytes/text remain with their registered content owner, independently
 * of normalized business records. Require backend-approved revision retention. */
export async function readRetainedContent(page: Page, domain: string) {
  return page.evaluate(async (domain) => {
    const name = "noquitlingo-client-read-cache";
    if (
      !(await indexedDB.databases()).some((database) => database.name === name)
    )
      return [];
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const opening = indexedDB.open(name);
      opening.onsuccess = () => resolve(opening.result);
      opening.onerror = () => reject(opening.error);
    });
    try {
      const request = db
        .transaction("entries", "readonly")
        .objectStore("entries")
        .getAll();
      const rows = await new Promise<any[]>((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      return rows
        .filter(
          (row) => row.domain === domain && row.retention?.kind === "revision",
        )
        .map((row) => ({
          key: row.key as string,
          retention: row.retention,
          validatedAt: row.validatedAt as number,
          value: JSON.parse(row.payload) as Record<string, any>,
        }));
    } finally {
      db.close();
    }
  }, domain);
}
