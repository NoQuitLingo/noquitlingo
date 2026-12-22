import { lstat, readFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import {
  isMediaFileId,
  MEDIA_CACHE_LIMITS,
  sniffCachedImage,
} from "@noquitlingo/shared/client-cache";

export const CACHED_COVER_PROTOCOL_SCHEME = "lumoralingo-cover";
export const cachedCoverUrl = (id: string) => {
  if (!isMediaFileId(id)) throw new Error("Media cache unavailable");
  return `${CACHED_COVER_PROTOCOL_SCHEME}://image/${id}`;
};

/** Opaque capabilities point only into the private cover directory. This handler
 * cannot read audio, documents, arbitrary approved roots, or caller-given paths. */
export async function respondWithCachedCover(
  request: Request,
  filesRoot: string,
  rendererOrigin?: string,
): Promise<Response> {
  const unavailable = () =>
    new Response(null, {
      status: 404,
      headers: { "Cache-Control": "no-store" },
    });
  try {
    const url = new URL(request.url);
    const id = url.pathname.slice(1);
    if (
      !isAbsolute(filesRoot) ||
      url.protocol !== `${CACHED_COVER_PROTOCOL_SCHEME}:` ||
      url.host !== "image" ||
      url.search ||
      url.hash ||
      !isMediaFileId(id) ||
      !["GET", "HEAD"].includes(request.method)
    )
      return unavailable();
    const root = await lstat(filesRoot);
    if (!root.isDirectory()) return unavailable();
    const path = join(filesRoot, id);
    const info = await lstat(path);
    if (
      !info.isFile() ||
      info.size < 12 ||
      info.size > MEDIA_CACHE_LIMITS.maxEntryBytes
    )
      return unavailable();
    const bytes = new Uint8Array(await readFile(path));
    const mime = sniffCachedImage(bytes);
    if (!mime) return unavailable();
    return new Response(request.method === "HEAD" ? null : bytes, {
      headers: {
        "Content-Type": mime,
        "Content-Length": String(bytes.byteLength),
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        // Permit pixel sampling only by our Web renderer. Other origins may
        // still display an opaque capability but cannot read its image bytes.
        ...(rendererOrigin &&
        rendererOrigin !== "null" &&
        request.headers.get("Origin") === rendererOrigin
          ? { "Access-Control-Allow-Origin": rendererOrigin, Vary: "Origin" }
          : {}),
      },
    });
  } catch {
    return unavailable();
  }
}
