import {
  sniffCachedImage,
  type CachedImageMime,
  type MediaFile,
} from "@lumoralingo/shared/client-cache";

const MAX_ACTIVE_IMAGES = 64;
const MAX_ACTIVE_BYTES = 16 * 1024 * 1024;
let activeImages = 0;
let activeBytes = 0;

/** Display-only lease for an already fetched cover, including no-store responses.
 * Never retain in the warm cache or write to disk. Shared media owns last release. */
export function createWebTransientCover(
  bytes: Uint8Array,
  mime: CachedImageMime,
): MediaFile | null {
  // Budget both the response buffer and the Blob's owned copy.
  const cost = bytes.byteLength * 2;
  if (
    activeImages >= MAX_ACTIVE_IMAGES ||
    activeBytes + cost > MAX_ACTIVE_BYTES ||
    sniffCachedImage(bytes) !== mime
  )
    return null;
  let uri: string;
  try {
    uri = URL.createObjectURL(
      new Blob([new Uint8Array(bytes)], { type: mime }),
    );
  } catch {
    return null;
  }
  activeImages++;
  activeBytes += cost;
  let released = false;
  return {
    uri,
    bytes: bytes.byteLength,
    release() {
      if (released) return;
      released = true;
      URL.revokeObjectURL(uri);
      activeImages--;
      activeBytes -= cost;
    },
  };
}
