import { net } from "electron";
import {
  AudiobookPublisherError,
  fetchPodcastPublisher,
} from "./audiobookPublisherTransport";

/** Main supplies backend authority; renderer URLs never grant backend trust. */
export async function fetchPodcastDownload(
  request: { url: string; headers?: Record<string, string> },
  signal: AbortSignal,
  backendBaseUrl: string,
): Promise<Response> {
  signal.throwIfAborted();
  const url = new URL(request.url);
  const backend = new URL(backendBaseUrl);
  if (
    !["http:", "https:"].includes(backend.protocol) ||
    backend.username ||
    backend.password ||
    backend.search ||
    backend.hash
  ) {
    throw new Error("Invalid download backend.");
  }

  if (url.origin !== backend.origin) {
    if (request.headers !== undefined) {
      throw new Error("Publisher download headers are not allowed.");
    }
    return (await fetchPodcastPublisher(request.url, signal, undefined, null))
      .response;
  }

  const basePath = backend.pathname.replace(/\/+$/, "");
  const endpoint = url.pathname.slice(basePath.length);
  if (
    !url.pathname.startsWith(`${basePath}/`) ||
    !/^\/api\/podcast\/episode\/[1-9]\d*\/download$/.test(endpoint) ||
    url.username ||
    url.password ||
    request.url.includes("?") ||
    request.url.includes("#")
  ) {
    throw new Error("Invalid backend download endpoint.");
  }

  const headers: Record<string, string> = {};
  if (request.headers !== undefined) {
    if (
      !request.headers ||
      typeof request.headers !== "object" ||
      Array.isArray(request.headers)
    ) {
      throw new Error("Invalid download headers.");
    }
    for (const [name, value] of Object.entries(request.headers)) {
      const key = name.toLowerCase();
      if (
        (key !== "authorization" && key !== "x-noquitlingo-local-profile-id") ||
        key in headers ||
        typeof value !== "string" ||
        !value.trim() ||
        !/^[\t\x20-\x7e\x80-\xff]+$/.test(value)
      ) {
        throw new Error("Invalid download headers.");
      }
      headers[key] = value;
    }
  }

  const response = await net.fetch(url.href, {
    method: "GET",
    headers,
    signal,
    credentials: "omit",
    cache: "no-store",
    redirect: "error",
  });
  if (
    !response.ok &&
    response.headers.get("X-Podcast-Error-Code") === "insecure_audio_source"
  ) {
    await response.body?.cancel();
    throw new AudiobookPublisherError("insecure_audio_source");
  }
  return response;
}
