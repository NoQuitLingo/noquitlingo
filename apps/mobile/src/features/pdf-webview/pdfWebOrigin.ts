const normalizeOrigin = (value: string) => value.trim().replace(/\/+$/, "");

export type ResolveMobilePdfWebOriginOptions = {
  apiBaseUrl: string;
  configuredWebBaseUrl?: string | null;
  expoHostUri?: string | null;
  isDev?: boolean;
};

export const resolveMobilePdfWebOrigin = ({
  apiBaseUrl,
  configuredWebBaseUrl,
  expoHostUri,
  isDev = false,
}: ResolveMobilePdfWebOriginOptions) => {
  if (configuredWebBaseUrl?.trim()) {
    return normalizeOrigin(configuredWebBaseUrl);
  }

  if (isDev) {
    try {
      const parsed = new URL(apiBaseUrl);
      if (parsed.hostname && parsed.port === "8000") {
        parsed.port = "5173";
        return normalizeOrigin(parsed.toString());
      }
      if (parsed.hostname) {
        return normalizeOrigin(parsed.toString());
      }
    } catch {
      // Fall through to Expo host detection.
    }

    const host = expoHostUri?.split(":")[0];
    if (host) return `http://${host}:5173`;
    return "http://localhost:5173";
  }

  return normalizeOrigin(apiBaseUrl);
};
