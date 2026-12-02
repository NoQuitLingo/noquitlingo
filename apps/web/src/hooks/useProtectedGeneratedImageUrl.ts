import { useCallback, useEffect, useMemo, useState } from "react";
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
import { getDesktopLocalAuthRuntime } from "../utils/desktopLocalAuthRuntime";

type LocalSavedImageLookup = { word: string; sentence: string };

async function localSavedImagePath({ word, sentence }: LocalSavedImageLookup) {
  // Match the stored word/context identity, not a word-only fallback. This is
  // a local read of bytes already retained, never an image-generation request.
  const text = sentence
    .replace(
      /^[\p{White_Space}\u001c-\u001f]+|[\p{White_Space}\u001c-\u001f]+$/gu,
      "",
    )
    .toLowerCase();
  if (!text) return null;
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  const hash = Array.from(new Uint8Array(digest, 0, 8), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  const encoded = encodeURIComponent(word).replace(/[!'()*]/g, (character) =>
    `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return canonicalGeneratedImagePath(
    `/api/generated-images/${encoded}?context_hash=${hash}`,
  );
}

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
export function useProtectedGeneratedImageUrl(
  imagePath?: string | null,
  localLookup?: LocalSavedImageLookup | null,
) {
  const cache = getWebClientCache();
  const admission = useCacheAdmission(cache);
  const path = canonicalGeneratedImagePath(imagePath);
  const runtime = localLookup ? getDesktopLocalAuthRuntime() : null;
  const word = localLookup?.word;
  const sentence = localLookup?.sentence;
  const local = useMemo(
    () => (runtime && word && sentence ? { runtime, word, sentence } : null),
    [runtime, word, sentence],
  );
  const lookup = localLookup ? local : path;
  const [runtimeCurrent, setRuntimeCurrent] = useState(() =>
    authService.captureRuntimeGuard(),
  );
  if (!runtimeCurrent())
    setRuntimeCurrent(() => authService.captureRuntimeGuard());
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((value) => value + 1), []);
  const [display, setDisplay] = useState<{
    lookup: NonNullable<typeof lookup>;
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
      !lookup ||
      !admission.scope ||
      !runtimeCurrent() ||
      cache.getAdmission() !== admission
    )
      return;
    const lifetime = new AbortController();
    let retired = false;
    let objectUrl: string | null = null;
    const isCurrent = () =>
      !retired &&
      runtimeCurrent() &&
      cache.getAdmission() === admission &&
      (!local || getDesktopLocalAuthRuntime() === local.runtime);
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
        lookup,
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
      lookup,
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
          const requestPath = local ? await localSavedImagePath(local) : path;
          if (!requestPath || !isCurrent()) return null;
          const response = await fetchProtectedGeneratedImage(requestPath, {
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
        if (!isCurrent()) return;
        if (!blob) return fail();
        objectUrl = URL.createObjectURL(blob);
        setDisplay({
          lookup,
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
  }, [lookup, path, local, admission, cache, runtimeCurrent, attempt]);

  // No resource mutations in render: an abandoned render cannot revoke a still
  // committed image. Admission fences the first replacement paint, before effects.
  const current =
    display &&
    display.lookup === lookup &&
    display.admission === admission &&
    display.runtimeCurrent === runtimeCurrent &&
    display.attempt === attempt &&
    display.isCurrent();
  return {
    url: current ? display.url : null,
    isLoading: Boolean(
      lookup &&
      admission.scope &&
      runtimeCurrent() &&
      (!current || display.pending),
    ),
    retry,
    onError: current ? display.fail : undefined,
  };
}
