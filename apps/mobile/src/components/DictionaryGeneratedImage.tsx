import React, { useLayoutEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  AppState,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import {
  authService,
  canonicalGeneratedImagePath,
  GENERATED_IMAGE_ACCEPT,
  GENERATED_IMAGE_MAX_BYTES,
  GENERATED_IMAGE_READ_DEADLINE_MS,
} from "@lumoralingo/api";
import { useCacheAdmission } from "@lumoralingo/shared";
import { useI18n } from "@lumoralingo/i18n/react";
import { getMobileClientCache } from "../lib/mobileClientCache";
import { loadFreshProtectedImageAuthToken } from "../hooks/useProtectedImageAuthToken";
import { resolveAssetUrl } from "../utils/navHelpers";
import {
  DictionaryGeneratedImageView,
  generatedImageStyles,
} from "./DictionaryGeneratedImageView";

interface DictionaryGeneratedImageProps {
  imageUrl: string;
  altText: string;
}

type ImageSnapshot = {
  admission: ReturnType<typeof useCacheAdmission>;
  path: string;
  identity: string;
  source: { uri: string; headers: Record<string, string> };
  isCurrent: () => boolean;
  onError: () => void;
  onLoad: () => void;
  onProgress: (event: { loaded: number; total: number }) => void;
};

/** Live, uncached backend artwork. Native owns decoding, never a saved media lease. */
export function DictionaryGeneratedImage({
  imageUrl,
  altText,
}: DictionaryGeneratedImageProps) {
  const { t } = useI18n();
  const cache = getMobileClientCache();
  const admission = useCacheAdmission(cache);
  const path = canonicalGeneratedImagePath(imageUrl);
  const sequence = useRef(0);
  const [attempt, setAttempt] = useState(0);
  const [snapshot, setSnapshot] = useState<ImageSnapshot | null>(null);
  const [failure, setFailure] = useState<{
    path: string;
    admission: typeof admission;
    attempt: number;
  } | null>(null);
  useLayoutEffect(() => {
    if (!path || !admission.scope || cache.getAdmission() !== admission) return;
    const runtimeCurrent = authService.captureRuntimeGuard();
    let alive = true;
    let active = AppState.currentState === "active";
    let terminal = false;
    let refreshAttempted = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const clearDeadline = () => {
      clearTimeout(timer);
      timer = undefined;
    };
    const ownerCurrent = () =>
      alive && runtimeCurrent() && cache.getAdmission() === admission;
    const withdraw = () => {
      sequence.current += 1;
      clearDeadline();
      setSnapshot(null);
    };
    const fail = () => {
      terminal = true;
      withdraw();
      setFailure({ path, admission, attempt });
    };
    const load = async (forceRefresh = false) => {
      if (!ownerCurrent() || !active || terminal) return;
      withdraw();
      setFailure(null);
      const request = sequence.current;
      const isCurrent = () =>
        ownerCurrent() && active && request === sequence.current;
      // Bounds token waits and native loading; retiring the keyed Image drops its
      // native request. Backend enforces MIME/byte bounds before serving bytes.
      timer = setTimeout(() => {
        if (isCurrent()) fail();
      }, GENERATED_IMAGE_READ_DEADLINE_MS);
      const checked = async <T,>(operation: () => Promise<T>): Promise<T> => {
        if (!isCurrent()) throw new Error("Generated image owner retired");
        const value = await operation();
        if (!isCurrent()) throw new Error("Generated image owner retired");
        return value;
      };
      try {
        const token = await loadFreshProtectedImageAuthToken(
          {
            getAccessToken: () => checked(() => authService.getAccessToken()),
            isTokenExpired: () => checked(() => authService.isTokenExpired()),
            refreshAccessToken: () =>
              checked(() => {
                if (refreshAttempted)
                  throw new Error("Generated image renewal exhausted");
                refreshAttempted = true;
                return authService.refreshAccessToken();
              }),
          },
          { forceRefresh },
        );
        if (!isCurrent()) return;
        if (!token) {
          fail();
          return;
        }
        const uri = resolveAssetUrl(path);
        if (!isCurrent()) return;
        if (!uri) {
          fail();
          return;
        }
        setSnapshot({
          admission,
          path,
          identity: `${admission.epoch}:${request}:${path}`,
          source: {
            uri,
            headers: {
              Authorization: `Bearer ${token}`,
              Accept: GENERATED_IMAGE_ACCEPT,
              "Cache-Control": "no-store",
            },
          },
          isCurrent,
          onLoad: () => {
            if (isCurrent()) clearDeadline();
          },
          onProgress: ({ loaded, total }) => {
            if (
              isCurrent() &&
              (loaded > GENERATED_IMAGE_MAX_BYTES ||
                total > GENERATED_IMAGE_MAX_BYTES)
            )
              fail();
          },
          onError: () => {
            if (!isCurrent()) return;
            // Native decoders don't reliably expose HTTP status. At most one
            // renewal, shared with proactive expiry handling; never retry bare.
            if (refreshAttempted) fail();
            else void load(true);
          },
        });
      } catch {
        if (isCurrent()) fail();
      }
    };
    const unsubscribeCache = cache.subscribe(() => {
      if (alive && !ownerCurrent()) withdraw();
    });
    const unsubscribeToken = authService.subscribeAccessToken(() => {
      if (!alive) return;
      if (!ownerCurrent()) withdraw();
      else void load(); // Notification payloads are not bearer leases.
    });
    const appState = AppState.addEventListener("change", (state) => {
      if (!alive) return;
      const nextActive = state === "active";
      if (active === nextActive) return;
      active = nextActive;
      withdraw();
      if (active) void load();
    });
    void load();
    return () => {
      alive = false;
      sequence.current += 1;
      clearDeadline();
      unsubscribeCache();
      unsubscribeToken();
      appState.remove();
    };
  }, [admission, cache, path, attempt]);

  if (
    !snapshot ||
    snapshot.admission !== admission ||
    snapshot.path !== path ||
    !snapshot.isCurrent()
  ) {
    const failed =
      failure?.path === path &&
      failure?.admission === admission &&
      failure?.attempt === attempt;
    return (
      <View style={[generatedImageStyles.image, styles.placeholder]}>
        {path && admission.scope ? (
          failed ? (
            <Pressable
              accessibilityRole="button"
              onPress={() => setAttempt((value) => value + 1)}
              style={styles.retry}
            >
              <Text className="text-text-secondary">
                {t("common:actions.retry")}
              </Text>
            </Pressable>
          ) : (
            <ActivityIndicator
              accessibilityLabel={t("common:status.loading")}
            />
          )
        ) : null}
      </View>
    );
  }
  return (
    <DictionaryGeneratedImageView
      key={snapshot.identity}
      recyclingKey={snapshot.identity}
      source={snapshot.source}
      accessibilityLabel={altText}
      onError={snapshot.onError}
      onLoad={snapshot.onLoad}
      onProgress={snapshot.onProgress}
    />
  );
}

const styles = StyleSheet.create({
  placeholder: { alignItems: "center", justifyContent: "center" },
  retry: {
    minHeight: 44,
    minWidth: 44,
    alignItems: "center",
    justifyContent: "center",
  },
});
