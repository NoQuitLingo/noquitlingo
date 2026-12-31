import { useEffect, useReducer, useState, useSyncExternalStore } from "react";
import type { DesktopApi } from "./desktopBridge";

export type DeviceComicOcr = NonNullable<DesktopApi["comicOcr"]>;
type ModelStatus = Awaited<ReturnType<DeviceComicOcr["status"]>>;
type Provider = "device" | "server";

const storageKey = (scope: string) => `noquitlingo.comic.ocr.v1:${scope}`;
const listeners = new Set<() => void>();

// A single scoped resume locator, not a capability or a second OCR cache.
// The ::scope suffix participates in delegated account erasure.
export const comicResumeKey = (scope: string) =>
  `noquitlingo.comic.resume.v1::${encodeURIComponent(scope)}`;

export function rememberDeviceComicPage(
  scope: string,
  page: { sourceId: string; pageIndex: number } | null,
) {
  try {
    if (page)
      window.localStorage.setItem(comicResumeKey(scope), JSON.stringify(page));
    else window.localStorage.removeItem(comicResumeKey(scope));
  } catch {
    // Optional navigation must not turn a successful native scan into a failure.
  }
}

// Preserve a private choice even if the native bridge is subsequently missing.
export function comicOcrProvider(scope: string | null): Provider {
  if (!scope || typeof window === "undefined" || !window.noQuitLingoDesktop)
    return "server";
  try {
    const raw = window.localStorage.getItem(storageKey(scope));
    return raw === null || raw === "server" ? "server" : "device";
  } catch {
    return "device";
  }
}

export function setComicOcrProvider(scope: string, provider: Provider) {
  window.localStorage.setItem(storageKey(scope), provider);
  listeners.forEach((listener) => listener());
}

export function subscribeComicOcrProvider(listener: () => void) {
  listeners.add(listener);
  window.addEventListener("storage", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}

export function useComicOcrProvider(scope: string | null) {
  return useSyncExternalStore(
    subscribeComicOcrProvider,
    () => comicOcrProvider(scope),
    () => "server" as const,
  );
}

// Main owns the download even when Settings is closed.
export function useComicOcrModel(api?: DeviceComicOcr) {
  const [version, refresh] = useReducer((value: number) => value + 1, 0);
  const [state, setState] = useState<{
    api: DeviceComicOcr;
    status: ModelStatus | null;
  }>();
  useEffect(() => {
    if (!api) return;
    let waiting = true;
    const unsubscribe = api.subscribe((status) => {
      waiting = false;
      setState((previous) => ({
        api,
        status: {
          ...status,
          hasResults:
            status.hasResults ??
            (previous?.api === api ? previous.status?.hasResults : undefined),
        },
      }));
    });
    void api.status().then(
      (status) => {
        if (waiting) setState({ api, status });
      },
      () => {
        if (waiting) setState({ api, status: null });
      },
    );
    return () => {
      waiting = false;
      unsubscribe();
    };
  }, [api, version]);
  return { status: state?.api === api ? state?.status : undefined, refresh };
}
