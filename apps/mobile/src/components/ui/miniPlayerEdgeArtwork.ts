/** Material belongs to the mounted playback display lease, not a warm cache. */
export type MiniPlayerEdgeArtwork =
  | { kind: "retained-file"; identity: string; uri: string }
  | { kind: "display-bytes"; identity: string; base64: string };

/** Remote capabilities must be resolved by their existing cache owner first. */
export function miniPlayerArtworkFromLease(
  uri: string | null | undefined,
  identity: string,
): MiniPlayerEdgeArtwork | undefined {
  if (uri?.startsWith("file://"))
    return { kind: "retained-file", uri, identity };
  if (uri?.startsWith("data:image/")) {
    const marker = uri.indexOf(";base64,");
    if (marker !== -1)
      return { kind: "display-bytes", base64: uri.slice(marker + 8), identity };
  }
  return undefined;
}
