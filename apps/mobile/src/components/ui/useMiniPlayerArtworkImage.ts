import { useMemo } from "react";
import { Skia, useImage } from "@shopify/react-native-skia";
import type { MiniPlayerEdgeArtwork } from "./miniPlayerEdgeArtwork";

/** Decode only a live display lease. Memory-only bytes never enter a URI loader. */
export function useMiniPlayerArtworkImage(artwork?: MiniPlayerEdgeArtwork) {
  const fileImage = useImage(
    artwork?.kind === "retained-file" && artwork.uri.startsWith("file://")
      ? artwork.uri
      : null,
  );
  const encoded = artwork?.kind === "display-bytes" ? artwork.base64 : null;
  const memoryImage = useMemo(() => {
    if (!encoded) return null;
    try {
      return Skia.Image.MakeImageFromEncoded(Skia.Data.fromBase64(encoded));
    } catch {
      return null;
    }
  }, [encoded]);
  return memoryImage ?? fileImage;
}
