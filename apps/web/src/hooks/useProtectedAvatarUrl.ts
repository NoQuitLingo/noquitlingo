import { useEffect, useState } from "react";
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

/** A view-owned, revocable avatar, never a persistent/rebuildable media cache entry. */
export function useProtectedAvatarUrl(
  avatarUrl?: string | null,
): string | null {
  const cache = getWebClientCache();
  const admission = useCacheAdmission(cache);
  // This immutable render fence owns no resources. Controllers/Blob URLs belong
  // only to committed effects, including StrictMode's replacement setup.
  const [runtimeCurrent, setRuntimeCurrent] = useState(() =>
    authService.captureRuntimeGuard(),
  );
  if (!runtimeCurrent()) {
    setRuntimeCurrent(() => authService.captureRuntimeGuard());
  }
  const [display, setDisplay] = useState<{
    path: string;
    admission: typeof admission;
    url: string;
    isCurrent: () => boolean;
  } | null>(null);

  useEffect(() => {
    if (
      !avatarUrl ||
      !admission.scope ||
      !runtimeCurrent() ||
      cache.getAdmission() !== admission
    )
      return;
    const controller = new AbortController();
    let retired = false;
    let objectUrl: string | null = null;
    const isCurrent = () =>
      !retired &&
      !controller.signal.aborted &&
      runtimeCurrent() &&
      cache.getAdmission() === admission;
    const retire = () => {
      retired = true;
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      objectUrl = null;
    };
    const unsubscribe = cache.subscribe(() => {
      if (!isCurrent()) retire();
    });
    void runWithRequestDeadline(
      async (signal) => {
        const response = await fetchProtectedAvatar(avatarUrl, { signal });
        // Also retire bodies returned by an adapter that ignored cancellation.
        if (!isCurrent() || signal.aborted) {
          void response.body?.cancel().catch(() => {});
          return null;
        }
        return readAvatar(response, signal);
      },
      AVATAR_DEADLINE_MS,
      controller.signal,
    )
      .then((blob) => {
        if (!blob || !isCurrent()) return;
        objectUrl = URL.createObjectURL(blob);
        setDisplay({ path: avatarUrl, admission, url: objectUrl, isCurrent });
      })
      .catch(() => {
        // Optional private artwork fails closed to the existing initials/icon.
        retire();
      });
    return () => {
      unsubscribe();
      retire();
    };
  }, [avatarUrl, admission, cache, runtimeCurrent]);

  // Render admission suppresses the old source before effect cleanup runs.
  return display &&
    display.path === avatarUrl &&
    display.admission === admission &&
    display.isCurrent()
    ? display.url
    : null;
}
