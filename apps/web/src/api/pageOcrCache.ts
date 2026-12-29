import {
  readPageOcr,
  type PageOcrReadOptions,
} from "@noquitlingo/shared/client-cache";
import { authFetch } from "./auth";
import { getWebClientCache } from "../lib/webClientCache";
import { authService, AuthRuntimeChangedError } from "@noquitlingo/api";

export function captureWebOcrRuntime() {
  const isCurrent = authService.captureRuntimeGuard();
  return {
    isCurrent,
    assert(signal?: AbortSignal | null) {
      if (!isCurrent() || signal?.aborted) throw new AuthRuntimeChangedError();
    },
  };
}

export function invalidateWebOcrResults() {
  void getWebClientCache().invalidate(["ocr-result"]);
}

export type PageOcrRequestOptions = RequestInit &
  PageOcrReadOptions & { languageHint?: string };

export async function readWebPageOcr(
  sourceId: string,
  pageIndex: number,
  documentRevision: string,
  options: PageOcrRequestOptions = {},
) {
  const runtime = captureWebOcrRuntime();
  const { onCached, onLive, onExpired, signal, languageHint, ...init } =
    options;
  const result = await readPageOcr(
    getWebClientCache(),
    (path, request) => {
      runtime.assert(signal);
      const headers = new Headers(init.headers);
      for (const [name, value] of Object.entries(request.headers))
        headers.set(name, value);
      return authFetch(path, { ...init, ...request, headers });
    },
    { sourceId, pageIndex, documentRevision, languageHint },
    {
      signal,
      onCached: (response) => {
        runtime.assert(signal);
        onCached?.(response);
      },
      onLive: (response) => {
        runtime.assert(signal);
        onLive?.(response);
      },
      onExpired: onExpired
        ? () => {
            if (runtime.isCurrent()) onExpired();
          }
        : undefined,
    },
  );
  runtime.assert(signal);
  return result;
}
