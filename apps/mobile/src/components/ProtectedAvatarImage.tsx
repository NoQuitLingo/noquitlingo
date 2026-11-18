import { useCallback, useSyncExternalStore, type ReactNode } from "react";
import { AppState, type StyleProp, type ViewStyle } from "react-native";
import { Canvas, Image, Skia, type SkImage } from "@shopify/react-native-skia";
import { fetch as nativeFetch } from "expo/fetch";
import { authService, runWithRequestDeadline } from "@lumoralingo/api";
import { useCacheAdmission } from "@lumoralingo/shared";
import { getMobileClientCache } from "../lib/mobileClientCache";
import { loadFreshProtectedImageAuthToken } from "../hooks/useProtectedImageAuthToken";
import { resolveAssetUrl } from "../utils/navHelpers";

type Cache = ReturnType<typeof getMobileClientCache>;
type Admission = ReturnType<Cache["getAdmission"]>;
type AvatarEntry = {
  admission: Admission;
  path: string;
  read: () => SkImage | null;
  current: () => boolean;
  retire: () => void;
  subscribe: (listener: () => void) => () => void;
};

// Retain at most one completed, decoded avatar per admitted runtime. No bearer,
// file, native URI cache or persisted private bytes survive the display request.
const avatars = new WeakMap<Cache, AvatarEntry>();
const maxAvatarBytes = 2 * 1024 * 1024;
const avatarPathPattern =
  /^\/api\/auth\/avatars\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function canonicalAvatarPath(value: string | null | undefined) {
  return typeof value === "string" &&
    value.length === "/api/auth/avatars/".length + 36 &&
    avatarPathPattern.test(value)
    ? value
    : null;
}

async function readAvatarBytes(response: Response, current: () => boolean) {
  const length = response.headers.get("content-length");
  const expected = length === null ? null : Number(length);
  if (
    response.status !== 200 ||
    response.redirected ||
    response.headers.get("content-type")?.split(";", 1)[0]?.trim() !==
      "image/webp" ||
    (length !== null &&
      (!/^\d+$/.test(length) || !expected || expected > maxAvatarBytes)) ||
    !response.body
  ) {
    await response.body?.cancel().catch(() => {});
    throw new Error("Avatar response rejected");
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (!current()) throw new Error("Avatar owner retired");
      if (done) break;
      size += value.byteLength;
      if (size > maxAvatarBytes)
        throw new Error("Avatar exceeds display limit");
      chunks.push(value);
    }
    if (!size || (expected !== null && size !== expected))
      throw new Error("Incomplete avatar");
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return bytes;
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function createAvatar(cache: Cache, admission: Admission, path: string) {
  avatars.get(cache)?.retire();
  const runtimeCurrent = authService.captureRuntimeGuard();
  const listeners = new Set<() => void>();
  let alive = true;
  let active = AppState.currentState === "active";
  let terminal = false;
  let refreshAttempted = false;
  let image: SkImage | null = null;
  let request: AbortController | null = null;
  const current = () =>
    alive && runtimeCurrent() && cache.getAdmission() === admission;
  const emit = () => {
    for (const listener of listeners) listener();
  };
  const cancel = () => {
    request?.abort();
    request = null;
  };
  const retire = () => {
    if (!alive) return;
    alive = false;
    cancel();
    image = null;
    if (avatars.get(cache) === entry) avatars.delete(cache);
    unsubscribeCache();
    unsubscribeToken();
    appState.remove();
    emit();
  };
  const load = async () => {
    if (!current() || !active || terminal) return;
    cancel();
    const controller = new AbortController();
    request = controller;
    const isCurrent = () =>
      current() &&
      active &&
      request === controller &&
      !controller.signal.aborted;
    try {
      await runWithRequestDeadline(
        async (signal) => {
          const checked = async <T,>(
            operation: () => Promise<T>,
          ): Promise<T> => {
            if (!isCurrent() || signal.aborted)
              throw new Error("Avatar owner retired");
            const value = await operation();
            if (!isCurrent() || signal.aborted)
              throw new Error("Avatar owner retired");
            return value;
          };
          const tokenService = {
            getAccessToken: () => checked(() => authService.getAccessToken()),
            isTokenExpired: () => checked(() => authService.isTokenExpired()),
            refreshAccessToken: () =>
              checked(() => {
                if (refreshAttempted)
                  throw new Error("Avatar renewal exhausted");
                refreshAttempted = true;
                return authService.refreshAccessToken();
              }),
          };
          let token = await loadFreshProtectedImageAuthToken(tokenService);
          if (!token) throw new Error("Avatar credentials unavailable");
          // Revalidate credentials on route reentry without replacing pixels.
          if (image) return;
          const uri = resolveAssetUrl(path);
          if (!uri) throw new Error("Avatar URL unavailable");
          const fetchImage = () =>
            checked(() =>
              nativeFetch(uri, {
                headers: {
                  Authorization: `Bearer ${token}`,
                  Accept: "image/webp",
                  "Cache-Control": "no-store",
                },
                credentials: "omit",
                redirect: "error",
                signal,
              }),
            );
          let response = await fetchImage();
          // Unlike a native image error, HTTP status distinguishes auth renewal
          // from a broken connection or invalid image. One renewal per foreground.
          if (response.status === 401 && !refreshAttempted) {
            await response.body?.cancel();
            token = await loadFreshProtectedImageAuthToken(tokenService, {
              forceRefresh: true,
            });
            if (!token) throw new Error("Avatar credentials unavailable");
            response = await fetchImage();
          }
          const bytes = await checked(() =>
            readAvatarBytes(response, () => isCurrent() && !signal.aborted),
          );
          const decoded = Skia.Image.MakeImageFromEncoded(
            Skia.Data.fromBytes(bytes),
          );
          if (
            !decoded ||
            decoded.width() < 1 ||
            decoded.height() < 1 ||
            decoded.width() > 512 ||
            decoded.height() > 512
          ) {
            decoded?.dispose();
            throw new Error("Invalid avatar image");
          }
          image = decoded;
          emit();
        },
        8_000,
        controller.signal,
      );
    } catch {
      if (!isCurrent()) return;
      terminal = true;
      image = null;
      emit();
      if (!listeners.size) retire();
    } finally {
      if (request === controller) request = null;
    }
  };
  const unsubscribeCache = cache.subscribe(() => {
    if (!current()) retire();
  });
  const unsubscribeToken = authService.subscribeAccessToken(() => {
    if (!current()) retire();
    else void load();
  });
  const appState = AppState.addEventListener("change", (state) => {
    const nextActive = state === "active";
    if (!alive || active === nextActive) return;
    active = nextActive;
    cancel();
    image = null;
    emit();
    if (!listeners.size) {
      retire();
    } else if (active) {
      terminal = false;
      refreshAttempted = false;
      void load();
    }
  });
  const entry: AvatarEntry = {
    admission,
    path,
    current,
    read: () => (current() && active ? image : null),
    retire,
    subscribe: (listener) => {
      listeners.add(listener);
      if (listeners.size === 1) void load();
      return () => {
        listeners.delete(listener);
        if (!listeners.size) {
          cancel();
          // A finished native image survives real route unmounts; pending work
          // has no owner and must not finish into a future Settings instance.
          if (!image) retire();
        }
      };
    },
  };
  avatars.set(cache, entry);
  return entry;
}

/** Private avatar pixels stay in admitted memory across Settings route mounts. */
export function ProtectedAvatarImage({
  avatarUrl,
  fallback,
  size,
  style,
  testID,
}: {
  avatarUrl?: string | null;
  fallback: ReactNode;
  size: number;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}) {
  const cache = getMobileClientCache();
  const admission = useCacheAdmission(cache);
  const path = canonicalAvatarPath(avatarUrl);
  const read = useCallback(() => {
    const entry = avatars.get(cache);
    return entry?.admission === admission && entry.path === path
      ? entry.read()
      : null;
  }, [admission, cache, path]);
  const subscribe = useCallback(
    (listener: () => void) => {
      let entry = avatars.get(cache);
      if (!admission.scope || !path || cache.getAdmission() !== admission) {
        entry?.retire();
        return () => {};
      }
      if (
        !entry?.current() ||
        entry.admission !== admission ||
        entry.path !== path
      ) {
        entry = createAvatar(cache, admission, path);
      }
      return entry.subscribe(listener);
    },
    [admission, cache, path],
  );
  const image = useSyncExternalStore(subscribe, read, () => null);
  if (!image) return <>{fallback}</>;
  return (
    <Canvas
      pointerEvents="none"
      style={[style, { width: size, height: size }]}
      testID={testID}
    >
      <Image image={image} x={0} y={0} width={size} height={size} fit="cover" />
    </Canvas>
  );
}
