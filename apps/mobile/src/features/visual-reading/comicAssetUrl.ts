import {
  isOriginalImageDeliveryCandidate,
  projectOriginalImageDeliveryUrls,
} from "@noquitlingo/shared/client-cache";
import { isProtectedAssetUrl, resolveAssetUrl } from "../../utils/navHelpers";

export type ComicImageSource = {
  uri: string;
  headers?: {
    Authorization: string;
  };
};

const appendAssetToken = (uri: string, accessToken: string) => {
  try {
    const parsed = new URL(uri);
    if (
      parsed.searchParams.has("token") ||
      parsed.searchParams.has("access_token")
    ) {
      return parsed.toString();
    }
    parsed.searchParams.set("token", accessToken);
    return parsed.toString();
  } catch {
    return uri;
  }
};

export const buildMobileContentAssetUrl = (
  sourceId: string,
  assetPath: string,
  optionsOrResolver:
    | { documentRevision?: string | null; imageDeliveryUrls?: unknown }
    | ((value: string) => string | undefined) = resolveAssetUrl,
) => {
  const assetUrlResolver =
    typeof optionsOrResolver === "function"
      ? optionsOrResolver
      : resolveAssetUrl;
  const documentRevision =
    typeof optionsOrResolver === "function"
      ? undefined
      : optionsOrResolver.documentRevision;
  const deliveryUrl =
    typeof optionsOrResolver !== "function" && sourceId.startsWith("comic:")
      ? projectOriginalImageDeliveryUrls(optionsOrResolver.imageDeliveryUrls, {
          kind: "comic",
          revision: documentRevision,
          referencedPaths: [assetPath],
        })?.[assetPath]
      : undefined;
  if (deliveryUrl) return deliveryUrl;
  const query = new URLSearchParams({
    source_id: sourceId,
    path: assetPath,
  });
  if (documentRevision) query.set("document_revision", documentRevision);
  return assetUrlResolver(`/api/content/asset?${query.toString()}`) || "";
};

export const appendComicAssetRetryParam = (uri: string, retryKey: number) => {
  if (!uri || retryKey <= 0 || isOriginalImageDeliveryCandidate(uri))
    return uri;
  try {
    const parsed = new URL(uri);
    parsed.searchParams.set("retry", String(retryKey));
    return parsed.toString();
  } catch {
    const separator = uri.includes("?") ? "&" : "?";
    return `${uri}${separator}retry=${retryKey}`;
  }
};

export const buildComicImageSource = (
  uri?: string,
  accessToken?: string | null,
): ComicImageSource | undefined => {
  if (!uri) return undefined;
  // The scoped delivery owner supplies fresh authentication, never native images.
  if (isOriginalImageDeliveryCandidate(uri)) return { uri };
  if (!isProtectedAssetUrl(uri)) return { uri };
  if (!accessToken) return undefined;

  return {
    uri: appendAssetToken(uri, accessToken),
    headers: {
      Authorization: `Bearer ${accessToken}`,
    },
  };
};

/** A cache-eligible page can be resolved locally while token refresh is pending.
 * CachedPageImage separately gates direct protected-network fallback; its scoped
 * cache transport obtains current credentials through AuthService. */
export const buildCachedPageImageSource = (
  uri?: string,
  accessToken?: string | null,
): ComicImageSource | undefined =>
  uri ? (buildComicImageSource(uri, accessToken) ?? { uri }) : undefined;
