import { useCallback, useEffect, useRef, useState } from "react";
import { authService } from "@lumoralingo/api";

export type ComicImageAuthService = Pick<
  typeof authService,
  "getAccessToken" | "isTokenExpired" | "refreshAccessToken"
>;

export type ComicImageAuthTokenLoadOptions = {
  forceRefresh?: boolean;
};

export async function loadFreshComicImageAuthToken(
  service: ComicImageAuthService,
  options: ComicImageAuthTokenLoadOptions = {},
) {
  let token = await service.getAccessToken();
  const shouldRefresh =
    options.forceRefresh || (token ? await service.isTokenExpired() : false);

  if (shouldRefresh) {
    try {
      await service.refreshAccessToken();
      token = await service.getAccessToken();
    } catch {
      token = null;
    }
  }

  return token;
}

export function createComicImageAuthTokenLoader(
  service: ComicImageAuthService,
) {
  let forceRefreshInFlight: Promise<string | null> | null = null;

  return {
    load(options: ComicImageAuthTokenLoadOptions = {}) {
      if (options.forceRefresh) {
        if (!forceRefreshInFlight) {
          forceRefreshInFlight = loadFreshComicImageAuthToken(service, options).finally(
            () => {
              forceRefreshInFlight = null;
            },
          );
        }
        return forceRefreshInFlight;
      }

      return loadFreshComicImageAuthToken(service, options);
    },
  };
}

export function useComicImageAuthToken() {
  const [accessToken, setAccessToken] = useState<string | null>(null);
  const loaderRef = useRef(createComicImageAuthTokenLoader(authService));

  const loadToken = useCallback(
    async (options: ComicImageAuthTokenLoadOptions = {}) => {
      const token = await loaderRef.current.load(options);
      setAccessToken(token);
      return token;
    },
    [],
  );

  useEffect(() => {
    let mounted = true;
    void (async () => {
      const token = await loaderRef.current.load();
      if (mounted) {
        setAccessToken(token);
      }
    })();

    return () => {
      mounted = false;
    };
  }, []);

  return {
    accessToken,
    refreshAccessToken: () => loadToken({ forceRefresh: true }),
  };
}
