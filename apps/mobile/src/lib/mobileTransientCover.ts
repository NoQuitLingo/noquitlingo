import { Buffer } from "buffer";
import {
  sniffCachedImage,
  type CachedImageMime,
  type MediaFile,
} from "@noquitlingo/shared/client-cache";

const MAX_ACTIVE_IMAGES = 64;
const MAX_ACTIVE_BYTES = 16 * 1024 * 1024;
let activeImages = 0;
let activeBytes = 0;

/** Display-only handoff, not another cache. Small validated cover/original responses can
 * reach Expo Image without a second HTTP request or a temporary file on disk.
 * The coordinator shares one lease across concurrent views. Native caching and
 * detached warm reuse must remain disabled for these sources. Encoded URIs cannot
 * be revoked: previews must stay under the same subscribed display owner, never
 * copy a URI to a longer-lived route/lightbox state. */
export function createMobileTransientCover(
  bytes: Uint8Array,
  mime: CachedImageMime,
): MediaFile | null {
  // Include the encoded string's conservative UTF-16 size in the byte budget.
  const cost = bytes.byteLength + Math.ceil(bytes.byteLength / 3) * 8;
  if (
    activeImages >= MAX_ACTIVE_IMAGES ||
    activeBytes + cost > MAX_ACTIVE_BYTES ||
    sniffCachedImage(bytes) !== mime
  ) {
    return null;
  }
  activeImages++;
  activeBytes += cost;
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    activeImages--;
    activeBytes -= cost;
  };
  try {
    return {
      uri: `data:${mime};base64,${Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64")}`,
      bytes: bytes.byteLength,
      release,
    };
  } catch {
    release();
    return null;
  }
}
