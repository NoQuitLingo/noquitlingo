import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { AppState, StyleSheet, View } from "react-native";
import { Image, type ImageProps } from "expo-image";
import { authService } from "@lumoralingo/api";
import { useCacheAdmission } from "@lumoralingo/shared";
import { getMobileClientCache } from "../lib/mobileClientCache";
import { loadFreshProtectedImageAuthToken } from "../hooks/useProtectedImageAuthToken";
import { resolveAssetUrl } from "../utils/navHelpers";

const avatarPathPattern =
  /^\/api\/auth\/avatars\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function canonicalAvatarPath(value: string | null | undefined) {
  // Do not trim/normalize or accept origins, query credentials, or old uploads.
  return typeof value === "string" &&
    value.length === "/api/auth/avatars/".length + 36 &&
    avatarPathPattern.test(value)
    ? value
    : null;
}

type AvatarSnapshot = {
  admission: ReturnType<typeof useCacheAdmission>;
  path: string;
  identity: string;
  source: { uri: string; headers: { Authorization: string } };
  isCurrent: () => boolean;
  onError: () => void;
};

/** Private, live-only profile bytes. Never route these through the cover cache. */
export function ProtectedAvatarImage({
  avatarUrl,
  fallback,
  style,
  testID,
}: {
  avatarUrl?: string | null;
  fallback: ReactNode;
  style?: ImageProps["style"];
  testID?: string;
}) {
  const cache = getMobileClientCache();
  const admission = useCacheAdmission(cache);
  const path = canonicalAvatarPath(avatarUrl);
  const sequence = useRef(0);
  const [snapshot, setSnapshot] = useState<AvatarSnapshot | null>(null);
  const [displayedIdentity, setDisplayedIdentity] = useState<string | null>(
    null,
  );

  useLayoutEffect(() => {
    if (!admission.scope || !path || cache.getAdmission() !== admission) {
      setSnapshot(null);
      return;
    }
    const runtimeCurrent = authService.captureRuntimeGuard();
    let alive = true;
    let active = AppState.currentState === "active";
    let terminal = false;
    // One renewal per foreground visit, including proactive expiry renewal.
    // Native decode failures do not expose a reliable HTTP status.
    let refreshAttempted = false;
    const ownerCurrent = () =>
      alive && runtimeCurrent() && cache.getAdmission() === admission;
    const withdraw = () => {
      sequence.current += 1;
      setSnapshot(null);
    };

    const load = async (forceRefresh = false) => {
      if (!ownerCurrent() || !active || terminal) return;
      const request = ++sequence.current;
      setSnapshot(null);
      const isCurrent = () =>
        ownerCurrent() && active && request === sequence.current;
      const checked = async <T,>(operation: () => Promise<T>): Promise<T> => {
        if (!isCurrent()) throw new Error("Avatar owner retired");
        const result = await operation();
        if (!isCurrent()) throw new Error("Avatar owner retired");
        return result;
      };
      try {
        // Fence *every* helper operation, not just its eventual returned token:
        // an old token read must never start a refresh with the next account.
        const token = await loadFreshProtectedImageAuthToken(
          {
            getAccessToken: () => checked(() => authService.getAccessToken()),
            isTokenExpired: () => checked(() => authService.isTokenExpired()),
            refreshAccessToken: () =>
              checked(() => {
                if (refreshAttempted)
                  throw new Error("Avatar renewal exhausted");
                refreshAttempted = true;
                return authService.refreshAccessToken();
              }),
          },
          { forceRefresh },
        );
        if (!isCurrent()) return;
        if (!token) {
          terminal = true;
          return;
        }
        const uri = resolveAssetUrl(path);
        if (!uri || !isCurrent()) return;
        setSnapshot({
          admission,
          path,
          identity: `${admission.epoch}:${request}:${path}`,
          source: { uri, headers: { Authorization: `Bearer ${token}` } },
          isCurrent,
          onError: () => {
            if (!isCurrent()) return;
            withdraw();
            if (refreshAttempted) {
              terminal = true;
            } else {
              void load(true);
            }
          },
        });
      } catch {
        if (!isCurrent()) return;
        terminal = true;
        withdraw();
      }
    };

    const unsubscribeCache = cache.subscribe(() => {
      if (alive && !ownerCurrent()) withdraw();
    });
    const unsubscribeToken = authService.subscribeAccessToken(() => {
      if (!alive) return;
      if (!ownerCurrent()) {
        withdraw();
        return;
      }
      // A notification is not a bearer lease. Re-read under this exact owner.
      void load();
    });
    const appState = AppState.addEventListener("change", (state) => {
      if (!alive) return;
      const nextActive = state === "active";
      if (active === nextActive) return;
      active = nextActive;
      withdraw();
      if (active) {
        // Settings is retained across visits. A spent retry or transient failure
        // must not disable its avatar until the screen happens to remount.
        terminal = false;
        refreshAttempted = false;
        void load();
      }
    });
    void load();
    return () => {
      alive = false;
      sequence.current += 1;
      unsubscribeCache();
      unsubscribeToken();
      appState.remove();
    };
  }, [admission, cache, path]);

  if (
    !snapshot ||
    snapshot.admission !== admission ||
    snapshot.path !== path ||
    !snapshot.isCurrent()
  ) {
    return <>{fallback}</>;
  }
  return (
    <View style={style}>
      <Image
        key={snapshot.identity}
        recyclingKey={snapshot.identity}
        cachePolicy="none"
        contentFit="cover"
        source={snapshot.source}
        style={StyleSheet.absoluteFill}
        testID={testID}
        onError={snapshot.onError}
        onDisplay={() => {
          if (snapshot.isCurrent()) setDisplayedIdentity(snapshot.identity);
        }}
      />
      {displayedIdentity !== snapshot.identity ? (
        <View
          pointerEvents="none"
          style={[StyleSheet.absoluteFill, styles.fallback]}
        >
          {fallback}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  fallback: {
    alignItems: "center",
    justifyContent: "center",
  },
});
