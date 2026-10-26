import { lookup } from "node:dns/promises";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import { Readable } from "node:stream";
import {
  createOutboundDnsPolicy,
  isPublicOutboundAddress,
  type DesktopNetworkSettings,
} from "./outboundNetworkPolicy";

/** Transport failures may relay; URL-policy and completed-file failures may not. */
export class AudiobookPublisherError extends Error {
  constructor(
    readonly kind: "network" | "unsafe_url",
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

/** No Electron cookie jar, renderer headers, ambient proxy, or app credentials. */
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
  if (range && !/^bytes=\d*-\d*$/.test(range))
    throw new AudiobookPublisherError("unsafe_url");
  return fetchPublicAudio(value, signal, network, range);
}

async function fetchPublicAudio(
  value: string,
  signal: AbortSignal,
  network?: DesktopNetworkSettings,
  range?: string | null,
): Promise<{ response: Response; resolvedUrl: string }> {
  let policy;
  try {
    policy = createOutboundDnsPolicy(network);
  } catch {
    throw new AudiobookPublisherError("unsafe_url");
  }
  let url = publisherUrl(value);
  for (let redirect = 0; redirect <= 5; redirect += 1) {
    signal.throwIfAborted();
    const hostname = url.hostname.replace(/^\[|\]$/g, "");
    let addresses;
    try {
      addresses = await lookup(hostname, { all: true, verbatim: true });
    } catch {
      signal.throwIfAborted();
      throw new AudiobookPublisherError("network");
    }
    signal.throwIfAborted();
    if (
      !addresses.length ||
      addresses.some(({ address }) => !policy.allowsResolvedAddress(address))
    )
      throw new AudiobookPublisherError("unsafe_url");
    const selected = addresses[0];
    const upstream = await new Promise<import("node:http").IncomingMessage>(
      (resolve, reject) => {
        const request = (
          url.protocol === "https:" ? httpsRequest : httpRequest
        )(
          url,
          {
            method: "GET",
            agent: false,
            signal,
            family: selected.family,
            // Validate once and connect to the approved address; a second DNS lookup
            // must not turn a public source into a private/loopback request.
            lookup: (_hostname, _options, callback) =>
              callback(null, selected.address, selected.family),
            headers: {
              "Accept-Encoding": "identity",
              "User-Agent": "LumoraLingo-Audiobook",
              ...(range ? { Range: range } : {}),
            },
          },
          resolve,
        );
        request.setTimeout(30_000, () =>
          request.destroy(new Error("Audio transport timeout")),
        );
        request.on("error", () =>
          reject(
            signal.aborted
              ? signal.reason
              : new AudiobookPublisherError("network"),
          ),
        );
        request.end();
      },
    );
    const status = upstream.statusCode ?? 502;
    if ([301, 302, 303, 307, 308].includes(status)) {
      const location = upstream.headers.location;
      upstream.destroy();
      if (!location || redirect === 5)
        throw new AudiobookPublisherError("unsafe_url");
      const next = publisherUrl(location, url);
      if (url.protocol === "https:" && next.protocol !== "https:")
        throw new AudiobookPublisherError("unsafe_url");
      url = next;
      continue;
    }
    if (
      status !== 200 &&
      !(range !== undefined && [206, 416].includes(status))
    ) {
      upstream.destroy();
      throw new AudiobookPublisherError("network", status);
    }
    const headers = new Headers();
    for (const [name, values] of Object.entries(upstream.headers)) {
      if (values !== undefined)
        headers.set(name, Array.isArray(values) ? values.join(", ") : values);
    }
    return {
      resolvedUrl: url.href,
      response: new Response(
        Readable.toWeb(upstream) as ReadableStream<Uint8Array>,
        { status, headers },
      ),
    };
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
