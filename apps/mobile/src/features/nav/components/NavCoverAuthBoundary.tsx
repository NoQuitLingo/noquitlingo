import { authService } from "@lumoralingo/api";
import { useFocusEffect } from "expo-router";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useActiveMobilePersistenceScopeKey } from "../../../lib/useActiveMobilePersistenceScopeKey";
import { loadFreshProtectedImageAuthToken } from "../../../hooks/useProtectedImageAuthToken";
import { NavCoverAuthContext } from "./NavCoverImage";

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
