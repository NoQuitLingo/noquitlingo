const isAbsoluteUrl = (value: string): boolean =>
  /^[a-z][a-z\d+.-]*:\/\//i.test(value);

const shouldAppendAssetToken = (value: string): boolean => {
  try {
    const parsed = new URL(value);
    return parsed.pathname.endsWith("/api/content/asset");
  } catch {
    return false;
  }
};

const appendAssetToken = (
  value: string,
  accessToken?: string | null,
): string => {
  if (!accessToken || !shouldAppendAssetToken(value)) {
    return value;
  }

  try {
    const parsed = new URL(value);
    if (
      parsed.searchParams.has("token") ||
      parsed.searchParams.has("access_token")
    ) {
      return parsed.toString();
    }
    parsed.searchParams.set("token", accessToken);
    return parsed.toString();
  } catch {
    return value;
  }
};

export const buildReadingAssetUrl = ({
  baseUrl,
  sourceId,
  assetPath,
  accessToken,
  documentRevision,
}: {
  baseUrl: string;
  sourceId?: string | null;
  assetPath?: string | null;
  accessToken?: string | null;
  documentRevision?: string | null;
}): string => {
  const trimmedPath = (assetPath || "").trim();
  if (!trimmedPath) {
    return "";
  }

  if (isAbsoluteUrl(trimmedPath)) {
    return appendAssetToken(trimmedPath, accessToken);
  }

  const normalizedBase = baseUrl.trim().replace(/\/$/, "");
  const normalizedSourceId = (sourceId || "").trim();
  const revision = documentRevision?.trim();
  const rawPath = `/api/content/asset?source_id=${encodeURIComponent(normalizedSourceId)}&path=${encodeURIComponent(trimmedPath)}${revision ? `&document_revision=${encodeURIComponent(revision)}` : ""}`;
  const resolved = normalizedBase ? `${normalizedBase}${rawPath}` : rawPath;
  return appendAssetToken(resolved, accessToken);
};
