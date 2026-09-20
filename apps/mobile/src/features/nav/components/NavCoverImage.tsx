import { authService } from "@lumoralingo/api";
import { useFocusEffect } from "expo-router";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import { CachedCoverImage } from "../../../components/CachedCoverImage";
import { useActiveMobilePersistenceScopeKey } from "../../../lib/useActiveMobilePersistenceScopeKey";
import { loadFreshProtectedImageAuthToken } from "../../../hooks/useProtectedImageAuthToken";
import { buildSourceCoverImageSource } from "../../sources/sourceCoverImage";

const NavCoverAuthContext = createContext<string | null | undefined>(undefined);

/** Keep token refreshes below the dashboard/list render boundary. Cache admission
 * still owns image visibility; this token is only for the live image fallback. */
export function NavCoverAuthBoundary({ children }: { children: ReactNode }) {
  const scope = useActiveMobilePersistenceScopeKey();
  const [snapshot, setSnapshot] = useState<{
    scope: string;
    token: string | null;
    isCurrent: () => boolean;
  } | null>(null);
  const request = useRef(0);

  useEffect(() => {
    if (!scope) return;
    const isCurrent = authService.captureRuntimeGuard();
    return authService.subscribeAccessToken((token) => {
      if (!isCurrent()) return;
      request.current += 1;
      setSnapshot({ scope, token, isCurrent });
    });
  }, [scope]);

  useFocusEffect(
    useCallback(() => {
      if (!scope) return;
      const id = ++request.current;
      const isCurrent = authService.captureRuntimeGuard();
      void loadFreshProtectedImageAuthToken(authService)
        .then((token) => {
          if (id === request.current && isCurrent()) {
            setSnapshot({ scope, token, isCurrent });
          }
        })
        .catch(() => {
          if (id === request.current && isCurrent()) setSnapshot(null);
        });
      return () => {
        request.current += 1;
      };
    }, [scope]),
  );

  const token =
    scope && snapshot?.scope === scope && snapshot.isCurrent()
      ? snapshot.token
      : null;
  return (
    <NavCoverAuthContext.Provider value={token}>
      {children}
    </NavCoverAuthContext.Provider>
  );
}

type Props = Omit<ComponentProps<typeof CachedCoverImage>, "source"> & {
  source: { uri: string; headers?: Record<string, string> };
};

export function NavCoverImage({ source, ...props }: Props) {
  const token = useContext(NavCoverAuthContext);
  return (
    <CachedCoverImage
      {...props}
      source={
        token === undefined
          ? source
          : buildSourceCoverImageSource(source.uri, token, {
              accessTokenQueryFallback: false,
            })
      }
    />
  );
}
