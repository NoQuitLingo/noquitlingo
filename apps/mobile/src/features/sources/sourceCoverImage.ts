import { isProtectedAssetUrl } from "../../utils/navHelpers";

type SourceCoverImageSource = {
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

export const buildSourceCoverImageSource = (
  uri?: string,
  accessToken?: string | null,
): SourceCoverImageSource | undefined => {
  if (!uri) {
    return undefined;
  }

  if (!isProtectedAssetUrl(uri) || !accessToken) {
    return { uri };
  }

  return {
    uri: appendAssetToken(uri, accessToken),
    headers: {
      Authorization: `Bearer ${accessToken}`,
    },
  };
};
