import { useCallback, useEffect, useRef, useState } from "react";
import { AppState, type AppStateStatus } from "react-native";
import { authService } from "@lumoralingo/api";

export type ProtectedImageAuthService = Pick<
  typeof authService,
  "getAccessToken" | "isTokenExpired" | "refreshAccessToken"
>;

export type ProtectedImageAuthTokenLoadOptions = {
  forceRefresh?: boolean;
};

export async function loadFreshProtectedImageAuthToken(
  service: ProtectedImageAuthService,
  options: ProtectedImageAuthTokenLoadOptions = {},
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

export function createProtectedImageAuthTokenLoader(
  service: ProtectedImageAuthService,
) {
  let forceRefreshInFlight: Promise<string | null> | null = null;

  return {
    load(options: ProtectedImageAuthTokenLoadOptions = {}) {
      if (forceRefreshInFlight) {
        return forceRefreshInFlight;
      }

      if (options.forceRefresh) {
        forceRefreshInFlight = loadFreshProtectedImageAuthToken(
          service,
          options,
        ).finally(() => {
          forceRefreshInFlight = null;
        });
        return forceRefreshInFlight;
      }

      return loadFreshProtectedImageAuthToken(service, options);
    },
  };
}

export function useProtectedImageAuthToken() {
  const [accessToken, setAccessToken] = useState<string | null>(null);
  const loaderRef = useRef(createProtectedImageAuthTokenLoader(authService));
  const mountedRef = useRef(false);
  const appIsActiveRef = useRef(AppState.currentState === "active");
  const requestIdRef = useRef(0);

  const loadToken = useCallback(
    async (options: ProtectedImageAuthTokenLoadOptions = {}) => {
      const requestId = ++requestIdRef.current;
      const token = await loaderRef.current.load(options);
      if (
        mountedRef.current &&
        appIsActiveRef.current &&
        requestId === requestIdRef.current
      ) {
        setAccessToken((current) => (current === token ? current : token));
      }
      return token;
    },
    [],
  );

  useEffect(() => {
    mountedRef.current = true;

    const unsubscribeAccessToken = authService.subscribeAccessToken((token) => {
      if (!mountedRef.current || !appIsActiveRef.current) return;
      requestIdRef.current += 1;
      setAccessToken((current) => (current === token ? current : token));
    });

    const handleAppStateChange = (state: AppStateStatus) => {
      const isActive = state === "active";
      appIsActiveRef.current = isActive;
      requestIdRef.current += 1;

      if (!isActive) {
        // Never leave a protected image tree holding a token across a long
        // background interval. It may be expired when the app is resumed.
        setAccessToken(null);
        return;
      }

      void loadToken();
    };

    const appStateSubscription = AppState.addEventListener(
      "change",
      handleAppStateChange,
    );

    if (appIsActiveRef.current) {
      void loadToken();
    }

    return () => {
      mountedRef.current = false;
      requestIdRef.current += 1;
      unsubscribeAccessToken();
      appStateSubscription.remove();
    };
  }, [loadToken]);

  const syncAccessToken = useCallback(() => loadToken(), [loadToken]);
  const refreshAccessToken = useCallback(
    () => loadToken({ forceRefresh: true }),
    [loadToken],
  );

  return {
    accessToken,
    syncAccessToken,
    refreshAccessToken,
  };
}
