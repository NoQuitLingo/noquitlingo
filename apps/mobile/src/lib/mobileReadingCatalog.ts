import { authFetch } from "@lumoralingo/api";
import { epubStudyCatalogResource } from "@lumoralingo/shared/client-cache";
import {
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

/** A Books tab that has never mounted can still have a shelf acquired mid-batch. */
export function markMobileBooksForRefresh(scope: string) {
  const runtime = getLocalDataRuntime(getMobileClientCache());
  if (!runtime || runtime.getAdmission()?.scope !== scope) return;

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
