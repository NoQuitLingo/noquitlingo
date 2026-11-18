import { dictionaryMediaInfo } from "./media";

export const INLINE_DICTIONARY_ASSET_BYTES = 256 * 1024;
/** Only bounded base64 raster images/fonts are admitted. They are served through
 * the normal capability URL and MIME gate; data: never enters the WebView CSP. */
export function decodeDictionaryInlineAsset(
  data: unknown,
): Uint8Array | undefined {
  if (
    typeof data !== "string" ||
    !data ||
    data.length > Math.ceil(INLINE_DICTIONARY_ASSET_BYTES / 3) * 4 ||
    data.length % 4 !== 0 ||
    !/^[A-Za-z0-9+/]*={0,2}$/.test(data)
  )
    return;
  try {
    const bytes = Uint8Array.from(atob(data), (character) =>
      character.charCodeAt(0),
    );
    return bytes.length <= INLINE_DICTIONARY_ASSET_BYTES ? bytes : undefined;
  } catch {
    return;
  }
}

export function dictionaryInlineAsset(raw: string, id: string) {
  const match =
    /^data:([^;,]+)(?:;charset=utf-8)?;base64,([A-Za-z0-9+/=]+)$/i.exec(raw);
  if (!match) return;
  const extensions: Record<string, string> = {
    "image/png": "png",
    "image/jpeg": "jpg",
    "image/gif": "gif",
    "image/webp": "webp",
    "font/woff": "woff",
    "font/woff2": "woff2",
    "font/ttf": "ttf",
    "font/truetype": "ttf",
    "application/x-font-ttf": "ttf",
    "font/otf": "otf",
    "font/opentype": "otf",
  };
  const extension = extensions[match[1].toLowerCase()];
  if (!extension) return;
  const path = `embedded/${id}.${extension}`;
  const bytes = decodeDictionaryInlineAsset(match[2]);
  const info = bytes && dictionaryMediaInfo(path, bytes);
  if (!info || (info.kind !== "image" && info.kind !== "font")) return;
  return { id, path, data: match[2] };
}
