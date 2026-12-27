import { authService, type FetchImplementation } from "@noquitlingo/api";
import {
  readPageOcr,
  type PageOcrReadOptions,
} from "@noquitlingo/shared/client-cache";
import { getMobileClientCache } from "./mobileClientCache";

export type PageOcrRequestOptions = RequestInit & PageOcrReadOptions;
const streamingFetch: FetchImplementation = async (url, init) => {
  const { fetch } = await import("expo/fetch");
  return (fetch as FetchImplementation)(url, init);
};

export function readMobilePageOcr(
  sourceId: string,
  pageIndex: number,
  documentRevision: string,
  options: PageOcrRequestOptions = {},
) {
  const { onCached, onLive, onExpired, signal, ...init } = options;
  return readPageOcr(
    getMobileClientCache(),
    (path, request) => {
      const headers = new Headers(init.headers);
      for (const [name, value] of Object.entries(request.headers))
        headers.set(name, value);
      return authService.authFetch(
        path,
        { ...init, ...request, headers },
        streamingFetch,
      );
    },
    { sourceId, pageIndex, documentRevision },
    { signal, onCached, onLive, onExpired },
  );
}
