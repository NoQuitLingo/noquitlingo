import { isProtectedAssetUrl } from "../../utils/navHelpers";

type SourceCoverImageSource = {
  uri: string;
  headers?: {
    Authorization: string;
  };
};

type SourceCoverImageOptions = {
  deferProtectedUntilToken?: boolean;
  /** Cache-owned images keep a token-free identity and use headers for fallback. */
  accessTokenQueryFallback?: boolean;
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

export const buildSourceCoverImageSource = (
  uri?: string,
  accessToken?: string | null,
  options: SourceCoverImageOptions = {},
): SourceCoverImageSource | undefined => {
  if (!uri) {
    return undefined;
  }

  if (!isProtectedAssetUrl(uri)) {
    return { uri };
  }

  if (!accessToken) {
    return options.deferProtectedUntilToken ? undefined : { uri };
  }

  return {
    uri:
      options.accessTokenQueryFallback === false
        ? uri
        : appendAssetToken(uri, accessToken),
    headers: {
      Authorization: `Bearer ${accessToken}`,
    },
  };
};
