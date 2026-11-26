import { authFetch, type ContentUploadKind } from "@lumoralingo/api";
import { epubStudyCatalogResource } from "@lumoralingo/shared/client-cache";
import {
  audiobookShelfLocalResource,
  comicDisplayStateLocalResource,
  comicShelfLocalResource,
  getLocalDataRuntime,
  libraryDirectoryLocalResource,
  libraryPageLocalResource,
  readLocalResource,
  snapshotLocalResource,
} from "@lumoralingo/shared/local-data";
import {
  BOOKS_LIBRARY_SOURCE_ID,
  LOCAL_LIBRARY_PAGE_SIZE,
} from "../features/sources/booksLibraryQuery";
import { getResolvedMobileUiLocale } from "../i18n/mobileI18n";
import { getMobileClientCache } from "./mobileClientCache";

/** Reading entry must share the acquired catalog's account-bound owner. */
export async function getMobileReadingCatalog(options?: { refresh?: boolean }) {
  const runtime = getLocalDataRuntime(getMobileClientCache());
  if (!runtime) throw new Error("Local data unavailable");
  return readLocalResource(
    runtime,
    snapshotLocalResource("library", epubStudyCatalogResource(authFetch)),
    options,
  );
}

/** Invalidate exact account-owned shelves even if they have not mounted. Fence
 * any pre-upload acquisition before notifying the currently mounted readers. */
export function markMobileUploadShelvesForRefresh(
  scope: string,
  kinds: ReadonlySet<ContentUploadKind>,
) {
  const runtime = getLocalDataRuntime(getMobileClientCache());
  if (!runtime || runtime.getAdmission()?.scope !== scope) return;

  if (kinds.has("audiobook"))
    runtime.requestResourceRefresh(audiobookShelfLocalResource(authFetch));
  if (kinds.has("comic")) {
    runtime.requestResourceRefresh(comicShelfLocalResource(authFetch));
    runtime.requestResourceRefresh(comicDisplayStateLocalResource(authFetch));
  }
  if (kinds.has("reading")) {
    const locale = getResolvedMobileUiLocale();
    runtime.requestResourceRefresh(
      libraryDirectoryLocalResource(authFetch, locale),
    );
    runtime.requestResourceRefresh(
      libraryPageLocalResource(authFetch, {
        sourceId: BOOKS_LIBRARY_SOURCE_ID,
        locale,
        limit: LOCAL_LIBRARY_PAGE_SIZE,
      }),
    );
  }
}
