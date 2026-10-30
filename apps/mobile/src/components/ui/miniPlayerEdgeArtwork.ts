/** Material belongs to the mounted playback display lease, not a warm cache. */
export type MiniPlayerEdgeArtwork =
  | { kind: "retained-file"; identity: string; uri: string }
  | { kind: "display-bytes"; identity: string; base64: string };
