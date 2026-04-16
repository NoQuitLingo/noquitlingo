import { resolveAssetUrl } from "../../utils/navHelpers";

export const resolveSourceCoverUrl = (value?: string | null) => {
  const trimmed = (value || "").trim();
  if (!trimmed) {
    return undefined;
  }

  return resolveAssetUrl(trimmed);
};
