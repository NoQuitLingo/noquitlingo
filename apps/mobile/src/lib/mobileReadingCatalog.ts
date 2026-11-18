import { authFetch } from "@lumoralingo/api";
import { epubStudyCatalogResource } from "@lumoralingo/shared/client-cache";
import {
  getLocalDataRuntime,
  readLocalResource,
  snapshotLocalResource,
} from "@lumoralingo/shared/local-data";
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
