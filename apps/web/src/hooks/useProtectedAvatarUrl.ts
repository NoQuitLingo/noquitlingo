import { useCallback, useState, useSyncExternalStore } from "react";
import { authService, runWithRequestDeadline } from "@lumoralingo/api";
import { useCacheAdmission } from "@lumoralingo/shared";
import { fetchProtectedAvatar } from "../api/auth";
import { getWebClientCache } from "../lib/webClientCache";

const MAX_AVATAR_BYTES = 2 * 1024 * 1024;
const AVATAR_DEADLINE_MS = 8_000;

async function readAvatar(
  response: Response,
  signal: AbortSignal,
): Promise<Blob> {
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  const cancel = () => {
    void (reader ? reader.cancel() : response.body?.cancel())?.catch(() => {});
  };
  signal.addEventListener("abort", cancel, { once: true });
  try {
    signal.throwIfAborted();
    if (
      response.status !== 200 ||
      response.redirected ||
      response.headers.get("content-type")?.trim().toLowerCase() !==
        "image/webp" ||
      !response.body
    ) {
      throw new Error("Invalid avatar response");
    }
    const rawLength = response.headers.get("content-length");
    const expectedLength = rawLength === null ? null : Number(rawLength);
    if (
      rawLength !== null &&
      (!/^\d+$/.test(rawLength) ||
        !Number.isSafeInteger(expectedLength) ||
        expectedLength! <= 0 ||
        expectedLength! > MAX_AVATAR_BYTES)
    ) {
      throw new Error("Invalid avatar size");
    }
    reader = response.body.getReader();
    const bytes = new Uint8Array(expectedLength ?? MAX_AVATAR_BYTES);
    let length = 0;
    while (true) {
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) break;
      if (value.byteLength > bytes.byteLength - length) {
        throw new Error("Invalid avatar size");
      }
      bytes.set(value, length);
      length += value.byteLength;
    }
    if (
      length === 0 ||
      (expectedLength !== null && length !== expectedLength)
    ) {
      throw new Error("Incomplete avatar body");
    }
    return new Blob([bytes.subarray(0, length)], { type: "image/webp" });
  } finally {
    signal.removeEventListener("abort", cancel);
    cancel();
    reader?.releaseLock();
  }
}

type AvatarCache = ReturnType<typeof getWebClientCache>;
type AvatarAdmission = ReturnType<AvatarCache["getAdmission"]>;
interface AvatarEntry {
  path: string;
  admission: AvatarAdmission;
  url: string | null;
  listeners: Set<() => void>;
  isCurrent(): boolean;
  retire(): void;
}

// One bounded, memory-only private image per admitted cache/runtime. Completed
// images survive route remounts; logout, account ABA, replacement and disposal
// revoke them. Neither bytes nor URLs enter the persistent read/media caches.
const avatars = new WeakMap<AvatarCache, AvatarEntry>();

function acquireAvatar(
  cache: AvatarCache,
  path: string,
  admission: AvatarAdmission,
  runtimeCurrent: () => boolean,
): AvatarEntry {
  const previous = avatars.get(cache);
  if (
    previous?.path === path &&
    previous.admission === admission &&
    previous.isCurrent()
  )
    return previous;
  previous?.retire();

  let controller: AbortController | null = null;
  let retired = false;
  let failed = false;
  let visiting = !document.hidden && document.hasFocus();
  let objectUrl: string | null = null;
  let image: HTMLImageElement | null = null;
  let unsubscribe = () => {};
  const releaseImage = () => {
    image?.removeAttribute("src");
    image = null;
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    objectUrl = null;
  };
  const leaveVisit = () => {
    visiting = false;
  };
  const enterVisit = () => {
    if (document.hidden || visiting) return;
    visiting = true;
    // Visibility and window focus often arrive together. They authorize one
    // retry for this admitted entry, not one request per mounted avatar.
    if (failed && entry.listeners.size && entry.isCurrent()) start();
  };
  const visibility = () => {
    if (document.hidden) leaveVisit();
    else enterVisit();
  };
  const stopWatchingVisits = () => {
    window.removeEventListener("focus", enterVisit);
    window.removeEventListener("blur", leaveVisit);
    document.removeEventListener("visibilitychange", visibility);
  };
  const entry: AvatarEntry = {
    path,
    admission,
    url: null,
    listeners: new Set(),
    isCurrent: () =>
      !retired && runtimeCurrent() && cache.getAdmission() === admission,
    retire() {
      if (retired) return;
      retired = true;
      controller?.abort();
      controller = null;
      unsubscribe();
      stopWatchingVisits();
      releaseImage();
      entry.url = null;
      if (avatars.get(cache) === entry) avatars.delete(cache);
      for (const listener of entry.listeners) listener();
    },
  };
  const start = () => {
    if (controller || !entry.isCurrent()) return;
    const attempt = new AbortController();
    controller = attempt;
    failed = false;
    const current = () => controller === attempt && entry.isCurrent();
    void runWithRequestDeadline(
      async (signal) => {
        const response = await fetchProtectedAvatar(path, { signal });
        if (!current() || signal.aborted) {
          void response.body?.cancel().catch(() => {});
          return null;
        }
        const blob = await readAvatar(response, signal);
        if (!current() || signal.aborted) return null;
        const url = URL.createObjectURL(blob);
        objectUrl = url;
        // A valid authenticated response does not guarantee usable image bytes.
        // Keep initials visible until this admission's image actually decodes.
        image = new Image();
        image.src = url;
        await image.decode();
        signal.throwIfAborted();
        return url;
      },
      AVATAR_DEADLINE_MS,
      attempt.signal,
    )
      .then((url) => {
        if (!url || !current()) {
          entry.retire();
          return;
        }
        controller = null;
        entry.url = url;
        stopWatchingVisits();
        for (const listener of entry.listeners) listener();
      })
      .catch(() => {
        if (!current()) {
          entry.retire();
          return;
        }
        controller = null;
        releaseImage();
        failed = true;
      });
  };
  avatars.set(cache, entry);
  unsubscribe = cache.subscribe(() => {
    if (!entry.isCurrent()) entry.retire();
  });
  window.addEventListener("focus", enterVisit);
  window.addEventListener("blur", leaveVisit);
  document.addEventListener("visibilitychange", visibility);
  start();
  return entry;
}

export function useProtectedAvatarUrl(
  avatarUrl?: string | null,
): string | null {
  const cache = getWebClientCache();
  const admission = useCacheAdmission(cache);
  // Render fences allocate no resources, including abandoned Suspense renders.
  const [runtimeCurrent, setRuntimeCurrent] = useState(() =>
    authService.captureRuntimeGuard(),
  );
  if (!runtimeCurrent())
    setRuntimeCurrent(() => authService.captureRuntimeGuard());

  const subscribe = useCallback(
    (listener: () => void) => {
      if (
        !avatarUrl ||
        !admission.scope ||
        !runtimeCurrent() ||
        cache.getAdmission() !== admission
      ) {
        avatars.get(cache)?.retire();
        return () => {};
      }
      const entry = acquireAvatar(cache, avatarUrl, admission, runtimeCurrent);
      entry.listeners.add(listener);
      return () => {
        entry.listeners.delete(listener);
        // In-flight work still belongs to mounted consumers. Keep only completed
        // artwork between routes; a retired transport cannot publish later.
        if (!entry.url && entry.listeners.size === 0) entry.retire();
      };
    },
    [avatarUrl, admission, cache, runtimeCurrent],
  );

  const snapshot = useCallback(() => {
    const entry = avatars.get(cache);
    return entry &&
      runtimeCurrent() &&
      entry.path === avatarUrl &&
      entry.admission === admission &&
      entry.isCurrent()
      ? entry.url
      : null;
  }, [avatarUrl, admission, cache, runtimeCurrent]);

  return useSyncExternalStore(subscribe, snapshot, () => null);
}
