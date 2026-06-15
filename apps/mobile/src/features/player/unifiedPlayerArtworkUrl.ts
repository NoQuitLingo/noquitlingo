import { resolveAssetUrl } from "../../utils/navHelpers";
import type { UnifiedSourceType } from "./unifiedPlayerTypes";

export function resolveUnifiedPlayerArtworkUrl({
  sourceType,
  contentId,
}: {
  sourceType: UnifiedSourceType;
  contentId?: string | null;
}) {
  if (sourceType !== "podcast") return null;
  const episodeId = Number(contentId);
  if (!Number.isFinite(episodeId) || episodeId <= 0) return null;

  return resolveAssetUrl(`/api/podcast/episode/${episodeId}/artwork?variant=thumb`);
}
