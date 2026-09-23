import { CryptoDigestAlgorithm, digestStringAsync } from "expo-crypto";
import { createMobileTransientCover } from "./mobileTransientCover";
import { authService, type FetchImplementation } from "@lumoralingo/api";
import {
  createMediaDescriptor,
  createPageImageDescriptor,
  fetchConditionalImage,
  MEDIA_CACHE_LIMITS,
  PAGE_IMAGE_CACHE_LIMITS,
  type MediaResource,
} from "@lumoralingo/shared/client-cache";

const streamingFetch: FetchImplementation = async (url, options) => {
  const { fetch } = await import("expo/fetch");
  return (fetch as FetchImplementation)(url, options);
};

export async function createMobileImageResource(
  uri: string,
  backend: string,
  kind: "covers" | "pages" = "covers",
  version?: string | number,
): Promise<MediaResource | null> {
  const descriptor =
    kind === "pages"
      ? createPageImageDescriptor(uri, backend)
      : createMediaDescriptor(uri, backend, version);
  if (!descriptor) return null;
  const key = await digestStringAsync(CryptoDigestAlgorithm.SHA256, descriptor);
  const url = new URL(uri, backend);
  const base = new URL(backend);
  const own =
    url.origin === base.origin &&
    url.pathname.startsWith(`${base.pathname.replace(/\/+$/, "")}/`);
  if (own) {
    url.searchParams.delete("token");
    url.searchParams.delete("access_token");
  }
  return {
    key,
    ...(kind === "covers"
      ? { createTransientFile: createMobileTransientCover }
      : {}),
    fetch: ({ signal, validators }) =>
      fetchConditionalImage({
        signal,
        validators,
        limits: kind === "pages" ? PAGE_IMAGE_CACHE_LIMITS : MEDIA_CACHE_LIMITS,
        request: (init) =>
          own
            ? authService.authFetch(url.href, init, streamingFetch)
            : streamingFetch(url.href, { ...init, credentials: "omit" }),
      }),
  };
}
