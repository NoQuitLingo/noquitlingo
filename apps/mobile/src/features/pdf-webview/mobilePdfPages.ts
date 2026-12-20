import {
  PAGE_IMAGE_CACHE_LIMITS,
  PDF_PAGE_PART_BYTES,
  type PdfPagePart,
} from "@lumoralingo/shared/client-cache";
import type { PdfReaderSession } from "@lumoralingo/shared/pdf-reader";
import { getMobilePageImageCache } from "../../lib/mobileClientCache";
import { createMobileImageResource } from "../../lib/mobileImageResource";
import { buildMobileContentAssetUrl } from "../visual-reading/comicAssetUrl";

export function mobilePdfPageResource(
  session: Pick<PdfReaderSession, "sourceId" | "baseUrl">,
  revision: string,
  pageIndex: number,
) {
  return createMobileImageResource(
    buildMobileContentAssetUrl(session.sourceId, `pages/${pageIndex}`, {
      documentRevision: revision,
    }),
    session.baseUrl,
    "pages",
  );
}

/** No remote fallbacks: only the app-owned file returned by this cache lease. */
export async function readMobilePdfPagePart(
  session: PdfReaderSession,
  revision: string,
  pageIndex: number,
  offset: number,
): Promise<PdfPagePart | null> {
  const images = getMobilePageImageCache();
  const admission = images.getAdmission();
  if (admission.scope !== session.scope) return null;
  const resource = await mobilePdfPageResource(session, revision, pageIndex);
  if (!resource || images.getAdmission() !== admission) return null;
  let valid = true;
  const stop = images.subscribe((event) => {
    if (
      event.kind === "scope" ||
      (event.scope === session.scope &&
        (!event.key || event.key === resource.key))
    )
      valid = false;
  });
  try {
    const { file } = await images.read(resource, { cacheOnly: true });
    if (!file) return null;
    try {
      const size = file.bytes;
      if (
        !valid ||
        size <= offset ||
        size > PAGE_IMAGE_CACHE_LIMITS.maxEntryBytes
      )
        return null;
      const fs = await import("expo-file-system/legacy");
      const data = await fs.readAsStringAsync(file.uri, {
        encoding: fs.EncodingType.Base64,
        position: offset,
        length: Math.min(size - offset, PDF_PAGE_PART_BYTES),
      });
      return valid && images.getAdmission() === admission
        ? { size, data }
        : null;
    } finally {
      file.release();
    }
  } finally {
    stop();
  }
}
