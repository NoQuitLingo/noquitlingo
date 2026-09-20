import { lookup } from "node:dns/promises";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import { Readable } from "node:stream";

/** Transport failures may relay; URL-policy and completed-file failures may not. */
export class AudiobookPublisherError extends Error {
  constructor(
    readonly kind: "network" | "unsafe_url",
    readonly status?: number,
  ) {
    super("Audiobook publisher transfer failed");
  }
}

export function isPublicAudiobookAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) {
    const [a, b, c] = address.split(".").map(Number);
    return !(
      a === 0 ||
      a === 10 ||
      a === 127 ||
      a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && (b === 168 || b === 0)) ||
      (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
      (a === 203 && b === 0 && c === 113)
    );
  }
  if (family !== 6) return false;
  // Positive global-unicast policy also excludes mapped IPv4, NAT64, ULA,
  // link-local and multicast. Block special-use and legacy transition ranges.
  const canonical = new URL(`http://[${address}]/`).hostname.slice(1, -1);
  const [first, second = "0"] = canonical.split(":");
  const prefix = Number.parseInt(first, 16);
  return (
    prefix >= 0x2000 &&
    prefix <= 0x3fff &&
    prefix !== 0x2002 &&
    prefix !== 0x3fff &&
    !(
      prefix === 0x2001 &&
      (Number.parseInt(second || "0", 16) < 0x200 || second === "db8")
    )
  );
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
  url.hash = "";
  return url;
}

/** No Electron cookie jar, renderer headers, ambient proxy, or app credentials. */
export async function fetchAudiobookPublisher(
  value: string,
  signal: AbortSignal,
): Promise<Response> {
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
      addresses.some(({ address }) => !isPublicAudiobookAddress(address))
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
    if (status !== 200) {
      upstream.destroy();
      throw new AudiobookPublisherError("network", status);
    }
    const headers = new Headers();
    for (const [name, values] of Object.entries(upstream.headers)) {
      if (values !== undefined)
        headers.set(name, Array.isArray(values) ? values.join(", ") : values);
    }
    return new Response(
      Readable.toWeb(upstream) as ReadableStream<Uint8Array>,
      { status, headers },
    );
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
