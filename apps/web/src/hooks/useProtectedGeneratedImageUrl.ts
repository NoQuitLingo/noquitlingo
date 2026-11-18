import { useCallback, useEffect, useState } from "react";
import {
  authService,
  canonicalGeneratedImagePath,
  fetchProtectedGeneratedImage,
  GENERATED_IMAGE_MAX_BYTES,
  GENERATED_IMAGE_READ_DEADLINE_MS,
  runWithRequestDeadline,
} from "@lumoralingo/api";
import { useCacheAdmission } from "@lumoralingo/shared";
import { getWebClientCache } from "../lib/webClientCache";

async function readGeneratedImage(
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
    const mime = response.headers.get("content-type")?.trim().toLowerCase();
    if (
      response.status !== 200 ||
      response.redirected ||
      !mime ||
      !["image/png", "image/jpeg", "image/webp"].includes(mime) ||
      !response.body
    )
      throw new Error("Invalid generated image response");
    const rawLength = response.headers.get("content-length");
    const expected = rawLength === null ? null : Number(rawLength);
    if (
      rawLength !== null &&
      (!/^\d+$/.test(rawLength) ||
        !Number.isSafeInteger(expected) ||
        expected! <= 0 ||
        expected! > GENERATED_IMAGE_MAX_BYTES)
    )
      throw new Error("Invalid generated image size");

    reader = response.body.getReader();
    // One bounded buffer avoids an unbounded collection of small stream chunks.
    const bytes = new Uint8Array(expected ?? GENERATED_IMAGE_MAX_BYTES);
    let length = 0;
    while (true) {
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) break;
      if (value.byteLength > bytes.byteLength - length) {
        throw new Error("Invalid generated image size");
      }
      bytes.set(value, length);
      length += value.byteLength;
    }
    if (!length || (expected !== null && expected !== length)) {
      throw new Error("Incomplete generated image body");
    }
    return new Blob([bytes.subarray(0, length)], { type: mime });
  } finally {
    signal.removeEventListener("abort", cancel);
    cancel();
    reader?.releaseLock();
  }
}

/** One mounted view owns these immutable raster bytes; nothing is persisted. */
export function useProtectedGeneratedImageUrl(imagePath?: string | null) {
  const cache = getWebClientCache();
  const admission = useCacheAdmission(cache);
  const path = canonicalGeneratedImagePath(imagePath);
  const [runtimeCurrent, setRuntimeCurrent] = useState(() =>
    authService.captureRuntimeGuard(),
  );
  if (!runtimeCurrent())
    setRuntimeCurrent(() => authService.captureRuntimeGuard());
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((value) => value + 1), []);
  const [display, setDisplay] = useState<{
    path: string;
    admission: typeof admission;
    runtimeCurrent: () => boolean;
    attempt: number;
    url: string | null;
    pending: boolean;
    isCurrent: () => boolean;
    fail: () => void;
  } | null>(null);

  useEffect(() => {
    if (
      !path ||
      !admission.scope ||
      !runtimeCurrent() ||
      cache.getAdmission() !== admission
    )
      return;
    const lifetime = new AbortController();
    let retired = false;
    let objectUrl: string | null = null;
    const isCurrent = () =>
      !retired && runtimeCurrent() && cache.getAdmission() === admission;
    const revoke = () => {
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      objectUrl = null;
    };
    const retire = () => {
      retired = true;
      lifetime.abort();
      revoke();
    };
    const fail = () => {
      if (!isCurrent()) return;
      revoke();
      setDisplay({
        path,
        admission,
        runtimeCurrent,
        attempt,
        url: null,
        pending: false,
        isCurrent,
        fail,
      });
    };
    setDisplay({
      path,
      admission,
      runtimeCurrent,
      attempt,
      url: null,
      pending: true,
      isCurrent,
      fail,
    });
    const unsubscribe = cache.subscribe(() => {
      if (!isCurrent()) retire();
    });
    const unsubscribeToken = authService.subscribeAccessToken(() => {
      if (!isCurrent()) {
        retire();
        setDisplay(null);
      }
    });
    void runWithRequestDeadline(
      async (signal) => {
        // Separate transport cancellation from display admission: abort the request
        // even on success, but keep the completed Blob until its view retires.
        const transport = new AbortController();
        const abort = () => transport.abort();
        signal.addEventListener("abort", abort, { once: true });
        try {
          signal.throwIfAborted();
          const response = await fetchProtectedGeneratedImage(path, {
            signal: transport.signal,
          });
          if (!isCurrent() || signal.aborted) {
            void response.body?.cancel().catch(() => {});
            return null;
          }
          return await readGeneratedImage(response, transport.signal);
        } finally {
          signal.removeEventListener("abort", abort);
          transport.abort();
        }
      },
      GENERATED_IMAGE_READ_DEADLINE_MS,
      lifetime.signal,
    )
      .then((blob) => {
        if (!blob || !isCurrent()) return;
        objectUrl = URL.createObjectURL(blob);
        setDisplay({
          path,
          admission,
          runtimeCurrent,
          attempt,
          url: objectUrl,
          pending: false,
          isCurrent,
          fail,
        });
      })
      .catch(fail);
    return () => {
      unsubscribe();
      unsubscribeToken();
      retire();
    };
  }, [path, admission, cache, runtimeCurrent, attempt]);

  // No resource mutations in render: an abandoned render cannot revoke a still
  // committed image. Admission fences the first replacement paint, before effects.
  const current =
    display &&
    display.path === path &&
    display.admission === admission &&
    display.runtimeCurrent === runtimeCurrent &&
    display.attempt === attempt &&
    display.isCurrent();
  return {
    url: current ? display.url : null,
    isLoading: Boolean(
      path &&
      admission.scope &&
      runtimeCurrent() &&
      (!current || display.pending),
    ),
    retry,
    onError: current ? display.fail : undefined,
  };
}
