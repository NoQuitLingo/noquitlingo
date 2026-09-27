import { apiDelete } from "../auth";
import type { components } from "../schema";

export type LibraryEntryRemoval =
  components["schemas"]["LibraryEntryRemovalResponse"];
export type ImportedLibraryKind = LibraryEntryRemoval["kind"];

/** Current-account membership only. Never pass a shared object/asset identifier. */
export const libraryEntriesApi = Object.freeze({
  remove(
    kind: ImportedLibraryKind,
    itemId: string,
    options: { signal?: AbortSignal } = {},
  ): Promise<LibraryEntryRemoval> {
    return apiDelete(
      `/api/content/library-entries/${encodeURIComponent(kind)}/${encodeURIComponent(itemId)}`,
      { signal: options.signal },
    ) as Promise<LibraryEntryRemoval>;
  },
});
