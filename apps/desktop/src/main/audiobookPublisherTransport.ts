import { net, session } from "electron";
import { isIP } from "node:net";
import type { Readable } from "node:stream";
import {
  createPublisherDnsCheck,
  isPublicOutboundAddress,
  normalizeDesktopNetworkSettings,
  type DesktopNetworkSettings,
} from "./outboundNetworkPolicy";

export const PUBLIC_AUDIO_SESSION_PARTITION = "noquitlingo-public-audio";
const WAIT_TIMEOUT_MS = 30_000;
const BODY_HIGH_WATER_MARK = 64 * 1024;
const AUDIOBOOK_MAX_REDIRECTS = 5;
const PODCAST_MAX_REDIRECTS = 10;
let audioSession: Electron.Session | undefined;
// ClientRequest's Writable close can precede headers. Native errors can still
// arrive later; this terminal guard holds no transfer state or resources.
const ignoreLateRequestError = (): void => {};

/** Transport failures may relay; URL-policy and completed-file failures may not. */
export class AudiobookPublisherError extends Error {
  constructor(
    readonly kind: "network" | "unsafe_url" | "insecure_audio_source",
    readonly status?: number,
  ) {
    super("Audiobook publisher transfer failed");
  }
}

function publisherUrl(value: string, base?: URL): URL {
  let url: URL;
  try {
    url = new URL(value, base);
  } catch {
    throw new AudiobookPublisherError("unsafe_url");
  }
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password
  )
    throw new AudiobookPublisherError("unsafe_url");
  const hostname = url.hostname
    .replace(/^\[|\]$/g, "")
    .replace(/\.$/, "")
    .toLowerCase();
  if (
    /(^|\.)(localhost|localdomain|local|internal|lan)$/.test(hostname) ||
    (isIP(hostname)
      ? !isPublicOutboundAddress(hostname)
      : !hostname.includes("."))
  )
    throw new AudiobookPublisherError("unsafe_url");
  url.hash = "";
  return url;
}

/** System routing, without publisher cookies or application credentials. */
export async function fetchAudiobookPublisher(
  value: string,
  signal: AbortSignal,
  network?: DesktopNetworkSettings,
): Promise<Response> {
  return (await fetchPublicAudio(value, signal, network)).response;
}

/** Public publisher transport for a scoped podcast playback capability. */
export async function fetchPodcastPublisher(
  value: string,
  signal: AbortSignal,
  network: DesktopNetworkSettings | undefined,
  range: string | null,
): Promise<{ response: Response; resolvedUrl: string }> {
  if (range && !/^bytes=(?:\d+-\d*|-\d+)$/.test(range))
    throw new AudiobookPublisherError("unsafe_url");
  return fetchPublicAudio(value, signal, network, range, true);
}

/** Resolver work cannot be cancelled by Electron; stop waiting and ignore late results. */
function boundedWait<T>(
  work: () => Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    let finished = false;
    const finish = (error?: unknown, value?: T) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      if (error !== undefined) reject(error);
      else resolve(value as T);
    };
    const onAbort = () => finish(signal.reason);
    const timer = setTimeout(
      () => finish(new AudiobookPublisherError("network")),
      WAIT_TIMEOUT_MS,
    );
    signal.addEventListener("abort", onAbort, { once: true });
    Promise.resolve()
      .then(() => {
        signal.throwIfAborted();
        return work();
      })
      .then(
        (value) => finish(undefined, value),
        () => finish(new AudiobookPublisherError("network")),
      );
  });
}

async function screenRoute(
  url: URL,
  signal: AbortSignal,
  ses: Electron.Session,
  allowsDnsAnswer: (address: string) => boolean,
): Promise<void> {
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  if (isIP(hostname)) return; // Literals have already passed the stricter URL guard.
  const route = await boundedWait(() => ses.resolveProxy(url.href), signal);
  const routes = route.split(";").map((entry) => entry.trim());
  if (
    !routes.every((entry) =>
      /^(?:DIRECT|(?:PROXY|HTTPS|SOCKS|SOCKS4|SOCKS5)\s+\S+)$/i.test(entry),
    )
  )
    throw new AudiobookPublisherError("network");
  // A proxy selected ahead of DIRECT owns DNS, including proxy-only hostnames.
  // Chromium and the trusted system route own proxy fallback decisions.
  if (routes[0].toUpperCase() !== "DIRECT") return;
  const { endpoints } = await boundedWait(
    () => ses.resolveHost(hostname),
    signal,
  );
  if (
    !endpoints.length ||
    endpoints.some(({ address }) => !allowsDnsAnswer(address))
  )
    throw new AudiobookPublisherError("unsafe_url");
}

type Hop = { nextUrl: string } | { response: Response };

function requestHop(
  url: URL,
  signal: AbortSignal,
  ses: Electron.Session,
  range?: string | null,
): Promise<Hop> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const request = net.request({
      url: url.href,
      session: ses,
      method: "GET",
      credentials: "omit",
      useSessionCookies: false,
      redirect: "manual",
      cache: "no-store",
      referrerPolicy: "no-referrer",
      headers: {
        "Accept-Encoding": "identity",
        "User-Agent": "NoQuitLingo-Audiobook",
        ...(range ? { Range: range } : {}),
      },
    });
    let settled = false;
    let finished = false;
    let upstream: Readable | undefined;
    let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
    let received = 0;
    let expected: number | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const waitForNetwork = () => {
      clearTimeout(timer);
      timer = setTimeout(
        () => fail(new AudiobookPublisherError("network")),
        WAIT_TIMEOUT_MS,
      );
    };
    const cleanup = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      upstream?.off("data", onData);
      upstream?.off("end", onEnd);
      // URLLoader may destroy the response before synchronously emitting a
      // request error. Keep the guarded response error listener until its close.
      request.off("redirect", onRedirect);
      request.off("response", onResponse);
      request.off("error", onError);
      request.on("error", ignoreLateRequestError);
    };
    const stop = () => {
      cleanup();
      upstream?.destroy();
      request.abort();
    };
    const fail = (error: unknown) => {
      if (finished) return;
      finished = true;
      if (!settled) {
        settled = true;
        reject(error);
      } else controller?.error(error);
      stop();
    };
    const onAbort = () => fail(signal.reason);
    const onError = () => fail(new AudiobookPublisherError("network"));
    const onResponseClose = () => {
      if (!finished) onError();
      upstream?.off("error", onError);
      upstream?.off("close", onResponseClose);
    };
    const onRedirect = (_status: number, _method: string, nextUrl: string) => {
      if (settled) return;
      settled = finished = true;
      // Electron requires followRedirect synchronously. Abort instead; the outer
      // loop screens the next URL before creating a fresh request.
      stop();
      resolve({ nextUrl });
    };
    const onData = (chunk: Buffer) => {
      received += chunk.byteLength;
      if (expected !== undefined && received > expected) {
        onError();
        return;
      }
      controller!.enqueue(chunk);
      if (controller!.desiredSize! <= 0) {
        upstream!.pause();
        clearTimeout(timer); // Backpressure is not a stalled network read.
      } else waitForNetwork();
    };
    const onEnd = () => {
      if (finished) return;
      if (expected !== undefined && received !== expected) {
        onError();
        return;
      }
      finished = true;
      cleanup();
      controller!.close();
    };
    const onResponse = (message: Electron.IncomingMessage) => {
      // Electron 44.7.0 net-client-request.ts implements IncomingMessage as a Node
      // Readable, despite the generated declaration exposing only its events.
      upstream = message as unknown as Readable;
      upstream.pause();
      upstream.on("error", onError);
      upstream.on("close", onResponseClose);
      try {
        const status = message.statusCode;
        // A redirect without a usable Location may arrive as a response instead.
        if ([301, 302, 303, 307, 308].includes(status)) {
          fail(new AudiobookPublisherError("unsafe_url"));
          return;
        }
        if (
          status !== 200 &&
          !(range !== undefined && [206, 416].includes(status))
        ) {
          fail(new AudiobookPublisherError("network", status));
          return;
        }
        const headers = new Headers();
        for (const [name, values] of Object.entries(message.headers)) {
          if (values !== undefined)
            headers.set(
              name,
              Array.isArray(values) ? values.join(", ") : values,
            );
        }
        const encoding = headers.get("content-encoding");
        if (encoding && encoding.toLowerCase() !== "identity") {
          onError();
          return;
        }
        const length = headers.get("content-length");
        if (length !== null) {
          if (!/^\d+$/.test(length) || !Number.isSafeInteger(Number(length))) {
            onError();
            return;
          }
          expected = Number(length);
        }
        const body = new ReadableStream<Uint8Array>(
          {
            start(value) {
              controller = value;
              upstream!.on("data", onData);
              upstream!.on("end", onEnd);
            },
            pull() {
              if (!finished) {
                waitForNetwork();
                upstream!.resume();
              }
            },
            cancel() {
              if (finished) return;
              finished = true;
              stop();
            },
          },
          {
            highWaterMark: BODY_HIGH_WATER_MARK,
            size: (chunk) => chunk.byteLength,
          },
        );
        const response = new Response(body, { status, headers });
        settled = true;
        clearTimeout(timer); // Subsequent deadlines apply only while pulling bytes.
        resolve({ response });
      } catch {
        onError();
      }
    };
    // Writable completion/close says nothing about the URLLoader response.
    request.on("error", onError);
    request.on("redirect", onRedirect);
    request.once("response", onResponse);
    signal.addEventListener("abort", onAbort, { once: true });
    waitForNetwork();
    if (signal.aborted) onAbort();
    else {
      try {
        request.end();
      } catch {
        onError();
      }
    }
  });
}

async function fetchPublicAudio(
  value: string,
  signal: AbortSignal,
  network?: DesktopNetworkSettings,
  range?: string | null,
  requireSecurePodcast = false,
): Promise<{ response: Response; resolvedUrl: string }> {
  // Keep legacy validation, but these Python trust settings do not restrict
  // Chromium's automatic fake-IP support or select its system route.
  try {
    if (network !== undefined) normalizeDesktopNetworkSettings(network);
  } catch {
    throw new AudiobookPublisherError("unsafe_url");
  }
  let url = publisherUrl(value);
  if (requireSecurePodcast && url.protocol !== "https:")
    throw new AudiobookPublisherError("insecure_audio_source");
  signal.throwIfAborted();
  try {
    // Launch configuration is local to main; neither the renderer nor a URL
    // grants fake-IPv6 trust. Keep one policy across redirects of this transfer.
    const allowsDnsAnswer = createPublisherDnsCheck(
      process.env.NOQUITLINGO_DESKTOP_TRUSTED_FAKE_IPV6_CIDR,
    );
    audioSession ??= session.fromPartition(PUBLIC_AUDIO_SESSION_PARTITION, {
      cache: false,
    });
    const maxRedirects = requireSecurePodcast
      ? PODCAST_MAX_REDIRECTS
      : AUDIOBOOK_MAX_REDIRECTS;
    for (let redirect = 0; redirect <= maxRedirects; redirect += 1) {
      await screenRoute(url, signal, audioSession, allowsDnsAnswer);
      signal.throwIfAborted();
      const result = await requestHop(url, signal, audioSession, range);
      if ("response" in result)
        return { response: result.response, resolvedUrl: url.href };
      if (redirect === maxRedirects)
        throw new AudiobookPublisherError("unsafe_url");
      const next = publisherUrl(result.nextUrl, url);
      if (url.protocol === "https:" && next.protocol !== "https:")
        throw new AudiobookPublisherError(
          requireSecurePodcast ? "insecure_audio_source" : "unsafe_url",
        );
      url = next;
    }
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof AudiobookPublisherError) throw error;
    throw new AudiobookPublisherError("network");
  }
  throw new AudiobookPublisherError("unsafe_url");
}

export function canRelayAudiobookPublisherError(error: unknown): boolean {
  if (!(error instanceof AudiobookPublisherError) || error.kind !== "network")
    return false;
  return (
    error.status === undefined ||
    [401, 403, 408, 429].includes(error.status) ||
    (error.status >= 500 && error.status <= 599)
  );
}
