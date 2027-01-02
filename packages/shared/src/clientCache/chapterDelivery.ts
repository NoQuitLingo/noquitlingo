import { fetchConditionalCacheJson } from "./conditionalJson";
import { chapterContentKey, readContentRetention } from "./localRetention";
import { CacheReadError, cacheReadErrorForStatus } from "./errors";
import { utf8ByteLength } from "./identity";
import type { ReadingCore } from "./resources/readingCore";
import type { NavigationRequest } from "./resources/navigation";

/** The platform captures its admitted runtime and fences headers AND completed
 * bytes. This callback must preserve credential omission; session routes never
 * pass through it. Native must supply a streaming-capable response body. */
export interface ChapterDeliveryTransport {
  edgeRequest(url: string, init: RequestInit): Promise<Response>;
  /** Native binary SHA-256 when WebCrypto is unavailable; lowercase hex. */
  sha256?(bytes: Uint8Array): Promise<string>;
  /** Expo Android may flush an empty initial buffer before any network bytes. */
  allowEmptyInitialChunk?: boolean;
}

const DELIVERY_TYPE = "application/vnd.noquitlingo.chapter-delivery+json";
const CONTROL_LIMIT = 64 * 1024;
const CORE_LIMIT = 4 * 1024 * 1024;
// Fetch chunks can come from another JS realm. Use the intrinsic typed-array
// brand, not instanceof or a caller-spoofable Symbol.toStringTag property.
const typedArrayName = Object.getOwnPropertyDescriptor(
  Object.getPrototypeOf(Uint8Array.prototype),
  Symbol.toStringTag,
)?.get;
const terminal = () => new CacheReadError("delivery-terminal");
const digest = (value: unknown): value is string =>
  typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const mediaType = (response: Response) =>
  response.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase();
const privateNoStore = (response: Response) => {
  const policy = (response.headers.get("Cache-Control") ?? "")
    .split(",")
    .map((part) => part.trim().toLowerCase());
  return policy.includes("private") && policy.includes("no-store");
};
function object(
  value: unknown,
  required: readonly string[],
  optional: readonly string[] = [],
): value is Record<string, unknown> {
  return (
    !!value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    required.every((key) => Object.hasOwn(value, key)) &&
    Object.keys(value).every(
      (key) => required.includes(key) || optional.includes(key),
    )
  );
}

function sourceId(value: unknown): value is string {
  if (
    typeof value !== "string" ||
    value.length > 1024 ||
    utf8ByteLength(value) > 1024 ||
    /[\u0000-\u001f\u007f-\u009f\ud800-\udfff]/u.test(value)
  )
    return false;
  const match = /^epub:([^:]+):(0|[1-9][0-9]*)$/.exec(value);
  if (!match || !Number.isSafeInteger(Number(match[2]))) return false;
  const marker = /@u([^@]*)$/.exec(match[1]);
  return !marker || /^[1-9][0-9]*$/.test(marker[1]);
}

type Selection = {
  kind: "chapter-core";
  item_id: number;
  variant: "core" | "core-sentences";
  revision: string;
  source_id: string;
  requested_source_id: string;
};
type Resolution = {
  version: 1;
  selection: Selection;
  binding: string;
  read: {
    url: string;
    authorization: "capability";
    capability: string;
    expires_at: number;
  };
  server: {
    url: string;
    authorization: "session";
    capability?: null;
    expires_at?: null;
  };
};
function serverRoute(value: unknown, selection: Selection, binding: string) {
  if (
    !object(value, ["url", "authorization"], ["capability", "expires_at"]) ||
    value.authorization !== "session" ||
    value.capability != null ||
    value.expires_at != null ||
    typeof value.url !== "string" ||
    value.url.length > 8192 ||
    /[\\\s#\u0000-\u001f\u007f-\u009f]/.test(value.url)
  )
    return false;
  const prefix = `/api/content/delivery/chapter/${selection.item_id}/${selection.variant}?`;
  if (!value.url.startsWith(prefix)) return false;
  const expected: Record<string, string> = {
    source_id: selection.source_id,
    requested_source_id: selection.requested_source_id,
    revision: selection.revision,
    binding,
  };
  // Python urlencode and URLSearchParams differ for safe punctuation and spaces.
  // Compare exact decoded values, not escaping spelling; reject malformed UTF-8,
  // missing/extra/duplicate fields and path normalization before any HTTP call.
  const seen = new Set<string>();
  try {
    for (const field of value.url.slice(prefix.length).split("&")) {
      const pair = /^([^=]+)=(.*)$/.exec(field);
      if (!pair) return false;
      const key = decodeURIComponent(pair[1].replace(/\+/g, " "));
      const decoded = decodeURIComponent(pair[2].replace(/\+/g, " "));
      if (
        !Object.hasOwn(expected, key) ||
        seen.has(key) ||
        decoded !== expected[key]
      )
        return false;
      seen.add(key);
    }
    return seen.size === 4;
  } catch {
    return false;
  }
}
function edgeRoute(value: unknown) {
  if (
    !object(value, ["url", "authorization", "capability", "expires_at"]) ||
    value.authorization !== "capability" ||
    typeof value.url !== "string" ||
    value.url.length > 2048 ||
    typeof value.capability !== "string" ||
    value.capability.length > 32 * 1024 ||
    !/^[\x21-\x7e]+$/.test(value.capability) ||
    !Number.isSafeInteger(value.expires_at)
  )
    return false;
  const expires = (value.expires_at as number) * 1000;
  const now = Date.now();
  if (expires <= now || expires > now + 300_000) return false;
  try {
    const url = new URL(value.url);
    return (
      url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      value.url === `${url.origin}/v1/read`
    );
  } catch {
    return false;
  }
}
function resolution(
  value: unknown,
  options: { sourceId: string; includeSentences: boolean },
  first?: Resolution,
): Resolution {
  if (
    !object(value, ["version", "selection", "binding", "read", "server"]) ||
    value.version !== 1 ||
    !object(value.selection, [
      "kind",
      "item_id",
      "variant",
      "revision",
      "source_id",
      "requested_source_id",
    ]) ||
    value.selection.kind !== "chapter-core" ||
    !Number.isSafeInteger(value.selection.item_id) ||
    (value.selection.item_id as number) < 1 ||
    (value.selection.item_id as number) > 2147483647 ||
    value.selection.variant !==
      (options.includeSentences ? "core-sentences" : "core") ||
    !digest(value.selection.revision) ||
    !sourceId(value.selection.source_id) ||
    !sourceId(value.selection.requested_source_id) ||
    value.selection.requested_source_id !== options.sourceId ||
    !digest(value.binding)
  )
    throw terminal();
  const selection = value.selection as Selection;
  if (
    !serverRoute(value.server, selection, value.binding) ||
    !edgeRoute(value.read) ||
    (first &&
      (first.binding !== value.binding ||
        Object.keys(first.selection).some(
          (key) =>
            first.selection[key as keyof Selection] !==
            selection[key as keyof Selection],
        )))
  )
    throw terminal();
  // An alias's book token and ordinal may both differ from the canonical unit.
  // Only the backend's admitted descriptor can establish that mapping.
  return value as unknown as Resolution;
}

const failures = {
  invalid_request: [400, "request", "none"],
  not_found: [404, "request", "none"],
  method_not_allowed: [405, "request", "none"],
  origin_denied: [403, "denial", "none"],
  access_denied: [401, "denial", "none"],
  capability_expired: [401, "renewal", "renew"],
  route_retired: [410, "renewal", "renew"],
  withdrawn: [404, "withdrawal", "none"],
  revision_changed: [409, "revision", "none"],
  range_not_satisfiable: [416, "range", "none"],
  integrity_failed: [502, "integrity", "none"],
  invalid_authority: [502, "integrity", "none"],
  configuration_error: [502, "configuration", "none"],
  transport_unavailable: [503, "transport", "fallback"],
  capacity_exceeded: [503, "capacity", "fallback"],
  deadline_exceeded: [504, "transport", "fallback"],
  profile_unqualified: [422, "profile", "fallback"],
  cancelled: [499, "cancel", "none"],
} as const;
function recovery(value: unknown, status: number): "renew" | "fallback" {
  if (
    !object(value, ["version", "error"]) ||
    value.version !== 1 ||
    !object(value.error, ["code", "category", "recovery"]) ||
    typeof value.error.code !== "string" ||
    !Object.hasOwn(failures, value.error.code)
  )
    throw terminal();
  const code = value.error.code as keyof typeof failures;
  const [expected, category, action] = failures[code];
  if (
    status !== expected ||
    value.error.category !== category ||
    value.error.recovery !== action
  )
    throw terminal();
  if (action !== "none") return action;
  if (code === "cancelled") throw new CacheReadError("obsolete");
  if (
    [
      "access_denied",
      "origin_denied",
      "withdrawn",
      "not_found",
      "revision_changed",
    ].includes(code)
  )
    throw cacheReadErrorForStatus(status);
  throw terminal();
}
function networkRejection(error: unknown) {
  return (
    (error instanceof TypeError &&
      [
        "Failed to fetch",
        "fetch failed",
        "Network request failed",
        "Load failed",
      ].includes(error.message)) ||
    (error instanceof Error && error.name === "NetworkError")
  );
}
function parseJson(bytes: Uint8Array, uniqueKeys: boolean): unknown {
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    const value: unknown = JSON.parse(text);
    if (uniqueKeys) {
      // JSON.parse checks the grammar; this second token scan rejects duplicate
      // decoded members, including escaped aliases, in tiny control envelopes.
      const objects: Array<Set<string> | null> = [];
      let previous = "";
      for (const token of text.match(/"(?:[^"\\]|\\[\s\S])*"|[{}\[\]:]/g) ??
        []) {
        if (token === "{") objects.push(new Set());
        else if (token === "[") objects.push(null);
        else if (token === "}" || token === "]") objects.pop();
        else if (token === ":") {
          const key = JSON.parse(previous) as string;
          const keys = objects[objects.length - 1]!;
          if (keys.has(key)) throw terminal();
          keys.add(key);
        }
        previous = token;
      }
    }
    return value;
  } catch {
    throw terminal();
  }
}

/** Internal resource seam: one invocation belongs to one coalesced cache read.
 * It owns the unconditional missing-entity 304 repair so neither a descriptor,
 * recovery allowance nor a deadline ever lives on a reusable resource. */
export async function fetchChapterDelivery(options: {
  request: NavigationRequest;
  initialRequest: (init: Parameters<NavigationRequest>[1]) => Promise<Response>;
  delivery: ChapterDeliveryTransport;
  sourceId: string;
  includeSentences: boolean;
  signal: AbortSignal;
  project: (value: unknown) => ReadingCore;
}) {
  let pinned: Resolution | undefined;
  let negotiated = false;
  let edgeResponse: Response | undefined;
  const teardown = new Set<Promise<void>>();
  const deadline = Date.now() + 15_000;
  const check = (signal: AbortSignal) => {
    if (signal.aborted) throw new CacheReadError("obsolete");
    if (Date.now() >= deadline)
      throw negotiated ? terminal() : new CacheReadError("unavailable");
  };
  const ownCancellation = (cancel: () => Promise<void>) => {
    const completion = Promise.resolve()
      .then(cancel)
      .catch(() => undefined);
    teardown.add(completion);
    void completion.then(() => teardown.delete(completion));
    return completion;
  };
  const cancel = (response: Response) =>
    ownCancellation(async () => {
      await response.body?.cancel();
    });
  const accept = async (response: Response, signal: AbortSignal) => {
    if (signal.aborted) {
      await cancel(response);
      check(signal);
    }
    if (
      response.redirected ||
      response.type === "opaqueredirect" ||
      (response.status >= 300 &&
        response.status < 400 &&
        response.status !== 304)
    ) {
      await cancel(response);
      throw terminal();
    }
    check(signal);
    return response;
  };
  const readBytes = async (
    response: Response,
    signal: AbortSignal,
    max?: number,
  ) => {
    // Only edge/control responses have a portable byte profile. Ordinary pinned
    // server JSON remains uncapped, including decoded/compressed responses.
    const declared =
      max === undefined ? null : response.headers.get("Content-Length");
    const length = declared === null ? null : Number(declared);
    if (
      (declared !== null &&
        (!/^[0-9]+$/.test(declared) ||
          !Number.isSafeInteger(length) ||
          length! < 1 ||
          length! > max!)) ||
      typeof response.body?.getReader !== "function"
    ) {
      await cancel(response);
      throw terminal();
    }
    const reader = response.body.getReader();
    let cancellation: Promise<void> | undefined;
    const abort = () => {
      cancellation ??= ownCancellation(() => reader.cancel());
    };
    // Tiny/empty runtime chunks cannot turn the byte bound into millions of
    // retained JS objects. Only uncapped ordinary server JSON uses chunk lists.
    const buffer =
      max === undefined ? undefined : new Uint8Array(length ?? max);
    const chunks: Uint8Array[] | undefined = buffer ? undefined : [];
    let allowEmpty = options.delivery.allowEmptyInitialChunk === true;
    let size = 0;
    signal.addEventListener("abort", abort, { once: true });
    try {
      check(signal);
      while (true) {
        const part = await reader.read();
        check(signal);
        if (part.done) break;
        if (buffer) {
          if (
            !ArrayBuffer.isView(part.value) ||
            typedArrayName?.call(part.value) !== "Uint8Array" ||
            part.value.byteLength > buffer.byteLength - size
          )
            throw terminal();
          // The native startup flush is not EOF. Never spin on empty chunks
          // or tolerate empties after data; all byte/digest checks still apply.
          if (!part.value.byteLength) {
            if (!allowEmpty || size !== 0) throw terminal();
            allowEmpty = false;
            continue;
          }
          buffer.set(part.value, size);
        } else chunks!.push(part.value);
        size += part.value.byteLength;
      }
      if (!size || (length !== null && size !== length)) throw terminal();
      if (buffer)
        return size === buffer.byteLength ? buffer : buffer.slice(0, size);
      const bytes = new Uint8Array(size);
      let offset = 0;
      for (const chunk of chunks!) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
      }
      return bytes;
    } catch (error) {
      abort();
      throw error instanceof CacheReadError ? error : terminal();
    } finally {
      signal.removeEventListener("abort", abort);
      await cancellation;
      reader.releaseLock();
    }
  };
  const control = async (
    response: Response,
    signal: AbortSignal,
    type: string,
  ) => {
    if (mediaType(response) !== type || !privateNoStore(response)) {
      await cancel(response);
      throw terminal();
    }
    return parseJson(await readBytes(response, signal, CONTROL_LIMIT), true);
  };
  const server = async (response: Response, signal: AbortSignal) => {
    await accept(response, signal);
    if (response.status !== 200 && response.status !== 304) {
      await cancel(response);
      if ([401, 403, 404, 409, 410].includes(response.status))
        throw cacheReadErrorForStatus(response.status);
      throw terminal();
    }
    if (
      (!readContentRetention(response.headers, {
        key: chapterContentKey(options.sourceId, options.includeSentences),
        revision: pinned?.selection.revision,
      }) &&
        !privateNoStore(response)) ||
      (response.status === 200 && mediaType(response) !== "application/json")
    ) {
      await cancel(response);
      throw terminal();
    }
    return response;
  };
  try {
    return await fetchConditionalCacheJson<ReadingCore>({
      signal: options.signal,
      validators: {},
      content: {
        key: chapterContentKey(options.sourceId, options.includeSentences),
        revisionOf: (core) => core.core_revision,
      },
      drainOnAbort: true,
      request: async ({ signal }) => {
        let response = await accept(
          await options.initialRequest({
            signal,
            headers: { "X-NoQuitLingo-Accept-Delivery": "v3" },
          }),
          signal,
        );
        if (response.status === 304) {
          // This flight has no local validator/entity. Repair once, on the old
          // server path, without negotiation or replaying navigation evidence.
          response = await accept(
            await options.initialRequest({ signal, headers: {} }),
            signal,
          );
          if (
            response.status === 304 ||
            mediaType(response) === DELIVERY_TYPE
          ) {
            await cancel(response);
            throw new CacheReadError("invalid-response");
          }
          return response;
        }
        if (mediaType(response) !== DELIVERY_TYPE) return response;
        negotiated = true;
        if (response.status !== 200) {
          await cancel(response);
          throw terminal();
        }
        pinned = resolution(
          await control(response, signal, DELIVERY_TYPE),
          options,
        );
        let current = pinned;
        let renewed = false;
        const readServer = async (firstResponse?: Response) => {
          const send = () =>
            options.request(pinned!.server.url, { signal, headers: {} });
          let result = await server(firstResponse ?? (await send()), signal);
          if (result.status === 304)
            result = await server(await send(), signal);
          if (result.status === 304) throw terminal();
          return result;
        };
        while (true) {
          check(signal);
          let action: "renew" | "fallback";
          if (current.read.expires_at * 1000 <= Date.now()) action = "renew";
          else {
            let edge: Response | undefined;
            try {
              edge = await options.delivery.edgeRequest(current.read.url, {
                method: "GET",
                signal,
                headers: {
                  Accept: "application/json",
                  "X-NoQuitLingo-Delivery-Capability": current.read.capability,
                },
                cache: "no-store",
                credentials: "omit",
                // Manual never follows. Unlike "error", it exposes opaque/3xx
                // redirects so they cannot masquerade as a network rejection.
                redirect: "manual",
                referrer: "",
                referrerPolicy: "no-referrer",
              });
            } catch (error) {
              check(signal);
              if (error instanceof Error && error.name === "AbortError")
                throw new CacheReadError("obsolete");
              if (!networkRejection(error))
                throw error instanceof CacheReadError &&
                  error.code === "obsolete"
                  ? error
                  : terminal();
            }
            if (!edge) {
              check(signal);
              action = "fallback";
            } else {
              await accept(edge, signal);
              if (edge.status === 200) {
                if (
                  mediaType(edge) !== "application/json" ||
                  (!readContentRetention(edge.headers, {
                    key: chapterContentKey(
                      options.sourceId,
                      options.includeSentences,
                    ),
                    revision: pinned.selection.revision,
                  }) &&
                    !privateNoStore(edge)) ||
                  !/^(?:W\/)?"reading-core-v1-[a-f0-9]{64}"$/.test(
                    edge.headers.get("ETag") ?? "",
                  )
                ) {
                  await cancel(edge);
                  throw terminal();
                }
                edgeResponse = edge;
                return edge;
              }
              action = recovery(
                await control(edge, signal, "application/json"),
                edge.status,
              );
            }
          }
          check(signal);
          if (action === "fallback") return readServer(); // Exactly one transition, never a probe loop.
          if (renewed) throw terminal();
          renewed = true;
          response = await accept(
            await options.request(pinned.server.url, {
              signal,
              headers: {
                Accept: DELIVERY_TYPE,
                "X-NoQuitLingo-Accept-Delivery": "v3",
              },
            }),
            signal,
          );
          if (mediaType(response) !== DELIVERY_TYPE) {
            // Edge disabled after admission: the pinned route supplies ordinary,
            // potentially large core JSON, never a different selection.
            return readServer(response);
          }
          if (response.status !== 200) {
            await cancel(response);
            throw terminal();
          }
          current = resolution(
            await control(response, signal, DELIVERY_TYPE),
            options,
            pinned,
          );
        }
      },
      readJson: async (response, signal) => {
        if (response !== edgeResponse) {
          // Keep ordinary direct JSON on its old path. After negotiation, own
          // server streaming teardown too, without imposing the edge byte cap.
          return pinned && typeof response.body?.getReader === "function"
            ? parseJson(await readBytes(response, signal), false)
            : response.json();
        }
        const bytes = await readBytes(response, signal, CORE_LIMIT);
        const actual = options.delivery.sha256
          ? await options.delivery.sha256(bytes)
          : Array.from(
              new Uint8Array(
                await globalThis.crypto.subtle.digest("SHA-256", bytes),
              ),
              (part) => part.toString(16).padStart(2, "0"),
            ).join("");
        check(signal);
        if (
          !digest(actual) ||
          response.headers.get("ETag")?.replace(/^W\//, "") !==
            `"reading-core-v1-${actual}"`
        )
          throw terminal();
        check(signal);
        return parseJson(bytes, false);
      },
      project: (value) => {
        try {
          const core = options.project(value);
          if (
            pinned &&
            (core.id !== pinned.selection.source_id ||
              core.core_revision !== pinned.selection.revision ||
              core.requested_source_id !== pinned.selection.requested_source_id)
          )
            throw terminal();
          check(options.signal);
          return core;
        } catch (error) {
          throw pinned ? terminal() : error;
        }
      },
    });
  } catch (error) {
    if (options.signal.aborted) throw new CacheReadError("obsolete");
    if (
      negotiated &&
      (!(error instanceof CacheReadError) ||
        ["unavailable", "invalid-response"].includes(error.code))
    )
      throw terminal();
    throw error;
  } finally {
    // Deadline/owner cancellation may win the caller race. Keep real async
    // reader cancellation owned until it settles; never fire-and-forget cancel.
    while (teardown.size) await Promise.all([...teardown]);
  }
}
