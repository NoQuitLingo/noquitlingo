import { readContentRetention } from "../clientCache/localRetention";

/** Optional PDF transport, not a document cache. A session belongs to one PDF.js
 * document; descriptors/capabilities never escape this owner or enter storage. */
export interface PdfDeliveryTransport {
  /** Fresh backend authentication on every call, including renewal/fallback. */
  sessionRequest(url: string, init: RequestInit): Promise<Response>;
  /** Plain streaming Fetch, never a session-authenticated client. */
  edgeRequest(url: string, init: RequestInit): Promise<Response>;
}

const DELIVERY_TYPE = "application/vnd.noquitlingo.delivery+json";
const CONTROL_LIMIT = 64 * 1024;
const digest = /^[a-f0-9]{64}$/;
const revisionPattern = /^sha256:[a-f0-9]{64}$/;
const byteHeaders = ["Range", "If-None-Match", "If-Range"] as const;

/** Only the canonical token-free hint is persistable. Invalid optional hints
 * are omitted, retaining the existing authorized asset path. The SourceItem's
 * numeric database ID is not the source ID's (potentially opaque) book token. */
export function projectPdfDeliveryUrl(
  value: unknown,
  revision: unknown,
): string | undefined {
  if (
    typeof value !== "string" ||
    typeof revision !== "string" ||
    !revisionPattern.test(revision)
  )
    return undefined;
  const match =
    /^\/api\/content\/delivery\/pdf\/([1-9][0-9]{0,9})\?revision=sha256%3A[a-f0-9]{64}$/.exec(
      value,
    );
  return match &&
    Number(match[1]) <= 2147483647 &&
    value ===
      `/api/content/delivery/pdf/${match[1]}?${new URLSearchParams({ revision })}`
    ? value
    : undefined;
}

export class PdfDeliveryError extends Error {
  constructor(public readonly status?: number) {
    super("PDF delivery unavailable.");
    this.name = "PdfDeliveryError";
  }
}
const terminal = (status?: number) => new PdfDeliveryError(status);
const obsolete = () =>
  new DOMException("PDF document load was cancelled.", "AbortError");
const cancel = async (response: Response) => {
  await response.body?.cancel().catch(() => undefined);
};
const mediaType = (response: Response) =>
  response.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase();
const privateNoStore = (response: Response) => {
  const policy = (response.headers.get("Cache-Control") ?? "")
    .split(",")
    .map((value) => value.trim().toLowerCase());
  return policy.includes("private") && policy.includes("no-store");
};
function object(
  value: unknown,
  keys: string[],
): value is Record<string, unknown> {
  return (
    !!value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    keys.every((key) => Object.hasOwn(value, key)) &&
    Object.keys(value).every((key) => keys.includes(key))
  );
}
function lengthOf(value: string | null): number | undefined {
  if (value === null || !/^[0-9]+$/.test(value)) return undefined;
  const size = Number(value);
  return Number.isSafeInteger(size) && size > 0 ? size : undefined;
}
const typedArrayName = Object.getOwnPropertyDescriptor(
  Object.getPrototypeOf(Uint8Array.prototype),
  Symbol.toStringTag,
)?.get;
const bytes = (value: unknown): value is Uint8Array =>
  ArrayBuffer.isView(value) && typedArrayName?.call(value) === "Uint8Array";

type Resolution = {
  version: 1;
  selection: {
    kind: "pdf-document";
    item_id: number;
    variant: "document";
    revision: string;
  };
  validator: string;
  read: {
    url: string;
    authorization: "capability";
    capability: string;
    expires_at: number;
  };
  server: {
    url: string;
    authorization: "session";
    capability: null;
    expires_at: null;
  };
};
function parseResolution(
  value: unknown,
  url: string,
  revision: string,
): Resolution {
  if (
    !object(value, ["version", "selection", "validator", "read", "server"]) ||
    value.version !== 1 ||
    !object(value.selection, ["kind", "item_id", "variant", "revision"]) ||
    value.selection.kind !== "pdf-document" ||
    value.selection.item_id !== Number(url.split("/").pop()!.split("?")[0]) ||
    value.selection.variant !== "document" ||
    value.selection.revision !== revision ||
    typeof value.validator !== "string" ||
    !digest.test(value.validator) ||
    !object(value.server, [
      "url",
      "authorization",
      "capability",
      "expires_at",
    ]) ||
    value.server.authorization !== "session" ||
    value.server.capability !== null ||
    value.server.expires_at !== null ||
    value.server.url !==
      `/api/content/delivery/read/pdf-document/${value.selection.item_id}/document?${new URLSearchParams({ revision, validator: value.validator })}` ||
    !object(value.read, ["url", "authorization", "capability", "expires_at"]) ||
    value.read.authorization !== "capability" ||
    typeof value.read.url !== "string" ||
    value.read.url.length > 2048 ||
    typeof value.read.capability !== "string" ||
    value.read.capability.length > 32 * 1024 ||
    !/^[\x21-\x7e]+$/.test(value.read.capability) ||
    !Number.isSafeInteger(value.read.expires_at)
  )
    throw terminal();
  const expires = (value.read.expires_at as number) * 1000;
  const now = Date.now();
  if (expires <= now || expires > now + 300_000) throw terminal();
  try {
    const edge = new URL(value.read.url);
    if (
      edge.protocol !== "https:" ||
      edge.username ||
      edge.password ||
      edge.port ||
      value.read.url !== `${edge.origin}/v1/read`
    )
      throw terminal();
  } catch {
    throw terminal();
  }
  return value as unknown as Resolution;
}

// Same finite Worker error contract as coverDelivery. Unknown/mismatched
// envelopes are never permission to fall back to a less restrictive transport.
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
  if (code === "cancelled") throw obsolete();
  throw terminal(status);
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
function parseJson(data: Uint8Array): unknown {
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(data);
    const result: unknown = JSON.parse(text);
    const objects: Array<Set<string> | null> = [];
    let previous = "";
    // JSON.parse checks grammar but permits duplicate (including escaped) keys.
    for (const token of text.match(/"(?:[^"\\]|\\[\s\S])*"|[{}\[\]:]/g) ?? []) {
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
    return result;
  } catch {
    throw terminal();
  }
}

export class PdfDeliverySession {
  private readonly owner = new AbortController();
  private readonly requests = new Set<AbortController>();
  private queue: Promise<unknown> = Promise.resolve();
  private resolution?: Resolution;
  private validator?: string;
  private total?: number;
  private renewed = false;
  private serverOnly = false;
  private fallback = false;
  private failure?: PdfDeliveryError;
  private readonly retire = () => this.dispose();

  constructor(
    private readonly options: PdfDeliveryTransport & {
      url: string;
      revision: string;
      signal?: AbortSignal;
      isCurrent(): boolean;
    },
  ) {
    if (!projectPdfDeliveryUrl(options.url, options.revision)) throw terminal();
    options.signal?.addEventListener("abort", this.retire, { once: true });
    if (options.signal?.aborted) this.dispose();
  }
  /** Safe terminal evidence for PDF.js, which may otherwise wrap away status. */
  get error() {
    return this.failure;
  }
  dispose() {
    this.owner.abort();
    this.options.signal?.removeEventListener("abort", this.retire);
    for (const request of this.requests) request.abort();
    this.resolution = undefined;
  }
  private check(signal: AbortSignal) {
    if (!this.options.isCurrent()) this.dispose();
    if (this.failure) throw this.failure;
    if (this.owner.signal.aborted || signal.aborted) throw obsolete();
  }
  private fail(error: unknown): PdfDeliveryError {
    this.failure ??= error instanceof PdfDeliveryError ? error : terminal();
    this.dispose();
    return this.failure;
  }
  private async accept(response: Response, signal: AbortSignal) {
    try {
      this.check(signal);
      if (
        response.redirected ||
        response.type === "opaqueredirect" ||
        (response.status >= 300 &&
          response.status < 400 &&
          response.status !== 304)
      )
        throw terminal();
      return response;
    } catch (error) {
      await cancel(response);
      throw error;
    }
  }
  private async control(response: Response, signal: AbortSignal, mime: string) {
    const declared = response.headers.get("Content-Length");
    const length = lengthOf(declared);
    if (
      mediaType(response) !== mime ||
      !privateNoStore(response) ||
      (declared !== null && (!length || length > CONTROL_LIMIT)) ||
      !response.body?.getReader
    ) {
      await cancel(response);
      throw terminal();
    }
    const reader = response.body.getReader();
    const buffer = new Uint8Array(length ?? CONTROL_LIMIT);
    let size = 0;
    let cancellation: Promise<void> | undefined;
    const abort = () => {
      cancellation ??= reader.cancel().catch(() => undefined);
    };
    signal.addEventListener("abort", abort, { once: true });
    try {
      this.check(signal);
      while (true) {
        const part = await reader.read();
        this.check(signal);
        if (part.done) break;
        if (
          !bytes(part.value) ||
          !part.value.byteLength ||
          part.value.byteLength > buffer.byteLength - size
        )
          throw terminal();
        buffer.set(part.value, size);
        size += part.value.byteLength;
      }
      if (!size || (length !== undefined && size !== length)) throw terminal();
      return parseJson(buffer.subarray(0, size));
    } catch (error) {
      abort();
      throw error;
    } finally {
      signal.removeEventListener("abort", abort);
      await cancellation;
      reader.releaseLock();
    }
  }
  private async resolve(response: Response, signal: AbortSignal) {
    if (response.status !== 200) {
      await cancel(response);
      throw terminal();
    }
    const next = parseResolution(
      await this.control(response, signal, DELIVERY_TYPE),
      this.options.url,
      this.options.revision,
    );
    if (this.validator && next.validator !== this.validator)
      throw terminal(409);
    this.validator = next.validator;
    this.resolution = next;
  }
  private async select(
    init: RequestInit & {
      signal: AbortSignal;
      headers: Headers;
      method: string;
    },
  ): Promise<Response> {
    const { signal } = init;
    const backend = async (url: string, negotiate = false) => {
      this.check(signal);
      const headers = new Headers(init.headers);
      if (negotiate && init.method === "GET")
        headers.set("X-NoQuitLingo-Accept-Delivery", "v3");
      const response = await this.accept(
        await this.options.sessionRequest(url, {
          method: init.method,
          signal,
          headers,
          cache: "no-store",
          redirect: "manual",
        }),
        signal,
      );
      if (![200, 206, 304].includes(response.status)) {
        await cancel(response);
        throw terminal(response.status);
      }
      return response;
    };
    // HEAD never mints a grant and every HEAD/conditional read still authenticates.
    if (init.method === "HEAD" || this.serverOnly || !this.resolution) {
      const response = await backend(
        this.serverOnly && this.resolution
          ? this.resolution.server.url
          : this.options.url,
        !this.serverOnly && init.method === "GET",
      );
      if (mediaType(response) !== DELIVERY_TYPE) return response;
      if (init.method !== "GET" || this.serverOnly || response.status === 304) {
        await cancel(response);
        throw terminal();
      }
      await this.resolve(response, signal);
    }
    while (true) {
      this.check(signal);
      const current = this.resolution!;
      let action: "renew" | "fallback";
      if (current.read.expires_at * 1000 <= Date.now()) action = "renew";
      else {
        let response: Response | undefined;
        try {
          const headers = new Headers(init.headers);
          headers.set(
            "X-NoQuitLingo-Delivery-Capability",
            current.read.capability,
          );
          response = await this.options.edgeRequest(current.read.url, {
            method: init.method,
            signal,
            headers,
            credentials: "omit",
            redirect: "manual",
            cache: "no-store",
            referrer: "",
            referrerPolicy: "no-referrer",
          });
        } catch (error) {
          this.check(signal);
          if (error instanceof Error && error.name === "AbortError")
            throw obsolete();
          if (!networkRejection(error)) throw terminal();
        }
        if (!response) {
          this.check(signal);
          action = "fallback";
        } else {
          await this.accept(response, signal);
          if ([200, 206, 304].includes(response.status)) return response;
          action = recovery(
            await this.control(response, signal, "application/json"),
            response.status,
          );
        }
      }
      this.check(signal);
      if (action === "fallback") {
        if (this.fallback) throw terminal();
        this.fallback = true;
        this.serverOnly = true;
        return backend(current.server.url);
      }
      if (this.renewed) throw terminal();
      this.renewed = true;
      // Same request method/range/validators, pinned revision AND validator.
      const response = await backend(
        `${this.options.url}&validator=${current.validator}`,
        true,
      );
      if (mediaType(response) !== DELIVERY_TYPE) {
        this.serverOnly = true;
        return response;
      }
      await this.resolve(response, signal);
    }
  }
  private validate(
    response: Response,
    init: { method: string; headers: Headers },
  ): number | undefined {
    const etag = response.headers.get("ETag");
    const mime = mediaType(response);
    const length = lengthOf(response.headers.get("Content-Length"));
    const range = response.headers.get("Content-Range");
    const encoding = response.headers.get("Content-Encoding");
    const item = this.options.url.split("/").pop()!.split("?")[0];
    let retained = false;
    try {
      retained = !!readContentRetention(response.headers, {
        key: `pdf-document/${item}/document`,
        revision: this.options.revision,
      });
    } catch {
      throw terminal();
    }
    if (
      !/^"[a-f0-9]{64}"$/.test(etag ?? "") ||
      (this.validator && etag !== `"${this.validator}"`) ||
      (!retained && !privateNoStore(response)) ||
      (encoding !== null && encoding !== "identity") ||
      (response.status === 304
        ? mime != null && mime !== "application/pdf"
        : mime !== "application/pdf")
    )
      throw terminal();
    const conditional = init.headers.get("If-None-Match");
    const notModified = conditional
      ?.split(",")
      .some(
        (value) =>
          value.trim() === "*" || value.trim().replace(/^W\//, "") === etag,
      );
    if (response.status === 304) {
      if (
        !notModified ||
        range !== null ||
        response.headers.has("Content-Length")
      )
        throw terminal();
      // Browsers may expose an empty 304 stream; discard it as HEAD metadata
      // without reading it in request().
      this.validator ??= etag!.slice(1, -1);
      return undefined;
    }
    if (!length || notModified) throw terminal();
    let total = length;
    const requested = init.headers.get("Range");
    const ifRange = init.headers.get("If-Range");
    const useRange =
      requested !== null && (ifRange === null || ifRange === etag);
    if (response.status === 206) {
      const match = /^bytes ([0-9]+)-([0-9]+)\/([0-9]+)$/.exec(range ?? "");
      if (!useRange || !match) throw terminal();
      const [start, end, full] = match.slice(1).map(Number);
      if (
        ![start, end, full].every(Number.isSafeInteger) ||
        start < 0 ||
        end < start ||
        end >= full ||
        end - start + 1 !== length
      )
        throw terminal();
      total = full;
      const selected = /^bytes=(\d*)-(\d*)$/.exec(requested!);
      if (!selected || (!selected[1] && !selected[2])) throw terminal();
      const left = selected[1]
        ? Number(selected[1])
        : Math.max(0, full - Number(selected[2]));
      const right =
        selected[1] && selected[2]
          ? Math.min(full - 1, Number(selected[2]))
          : full - 1;
      if (start !== left || end !== right) throw terminal();
    } else if (response.status !== 200 || range !== null || useRange)
      throw terminal();
    if (this.total !== undefined && this.total !== total) throw terminal(409);
    this.total = total;
    this.validator ??= etag!.slice(1, -1);
    // Some browser/WebView Fetch implementations expose an empty stream for
    // HEAD. Its presence does not imply document bytes; request() discards it.
    if (init.method === "HEAD") return undefined;
    if (!response.body?.getReader) throw terminal();
    return length;
  }

  /** Header/control transitions serialize; PDF bodies remain demand-streamed in
   * parallel. Thus concurrent ranges cannot multiply document recovery budgets. */
  async request(init: RequestInit = {}): Promise<Response> {
    // A retired owner must reject even if an older physical request is still
    // unwinding and therefore holds the header queue.
    this.check(init.signal ?? this.owner.signal);
    const controller = new AbortController();
    const signal = controller.signal;
    const abort = () => controller.abort();
    init.signal?.addEventListener("abort", abort, { once: true });
    this.requests.add(controller);
    if (init.signal?.aborted) abort();
    let handedOff = false;
    const cleanup = () => {
      this.requests.delete(controller);
      init.signal?.removeEventListener("abort", abort);
    };
    let rejectAbort!: (reason: unknown) => void;
    const cancelled = new Promise<never>((_, reject) => {
      rejectAbort = reject;
    });
    const onAbort = () => rejectAbort(this.failure ?? obsolete());
    signal.addEventListener("abort", onAbort, { once: true });
    // Bound header/control waits, not the user's document lifetime/full size.
    const timer = setTimeout(() => {
      this.fail(terminal(504));
    }, 15_000);
    const work = this.queue.then(async () => {
      this.check(signal);
      const method = init.method ?? "GET";
      if ((method !== "GET" && method !== "HEAD") || init.body != null)
        throw terminal();
      const supplied = new Headers(init.headers);
      const headers = new Headers();
      for (const name of byteHeaders) {
        const value = supplied.get(name);
        if (value !== null) {
          if (value.length > 4096) throw terminal();
          headers.set(name, value);
        }
      }
      const request = { method, headers, signal };
      const response = await this.select(request);
      try {
        this.check(signal);
        const length = this.validate(response, request);
        if (length === undefined) {
          // HEAD/304 metadata describes the representation, not a body to consume.
          // Never read/buffer it; retain the header queue until teardown settles.
          await cancel(response);
          this.check(signal);
          cleanup();
          return new Response(null, {
            status: response.status,
            headers: response.headers,
          });
        }
        const result = this.stream(response, length, controller, cleanup);
        handedOff = true;
        return result;
      } catch (error) {
        await cancel(response);
        throw error;
      }
    });
    this.queue = work.catch(() => undefined);
    try {
      if (signal.aborted) onAbort();
      return await Promise.race([work, cancelled]);
    } catch (error) {
      if (!this.options.isCurrent()) this.dispose();
      if (error instanceof Error && error.name === "AbortError") {
        if (!init.signal?.aborted) this.dispose();
        throw this.failure ?? obsolete();
      }
      if (!signal.aborted && !this.owner.signal.aborted) throw this.fail(error);
      throw this.failure ?? obsolete();
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      if (!handedOff) cleanup();
    }
  }
  private stream(
    response: Response,
    length: number,
    request: AbortController,
    cleanup: () => void,
  ): Response {
    const reader = response.body!.getReader();
    let size = 0;
    let ended = false;
    let cancellation: Promise<void> | undefined;
    let output!: ReadableStreamDefaultController<Uint8Array>;
    const finish = () => {
      request.signal.removeEventListener("abort", abort);
      cleanup();
    };
    const stop = () => {
      cancellation ??= reader
        .cancel()
        .catch(() => undefined)
        .then(() => {
          reader.releaseLock();
          finish();
        });
      return cancellation;
    };
    const abort = () => {
      if (!ended) {
        ended = true;
        output.error(this.failure ?? obsolete());
      }
      void stop();
    };
    const stream = new ReadableStream<Uint8Array>(
      {
        start: (controller) => {
          output = controller;
          request.signal.addEventListener("abort", abort, { once: true });
        },
        pull: async () => {
          try {
            this.check(request.signal);
            const part = await reader.read();
            this.check(request.signal);
            if (ended) return;
            if (part.done) {
              if (size !== length) throw terminal();
              ended = true;
              output.close();
              reader.releaseLock();
              finish();
              return;
            }
            if (
              !bytes(part.value) ||
              !part.value.byteLength ||
              part.value.byteLength > length - size
            )
              throw terminal();
            size += part.value.byteLength;
            output.enqueue(part.value);
          } catch (error) {
            // No retry, fallback, or byte splicing after a body was exposed.
            if (!ended) {
              const failure = request.signal.aborted
                ? obsolete()
                : this.fail(error);
              if (!ended) {
                ended = true;
                output.error(failure);
              }
            }
            await stop();
          }
        },
        cancel: async () => {
          ended = true;
          request.abort();
          await stop();
        },
      },
      { highWaterMark: 0 },
    );
    // A new streaming response intentionally hides the physical hop URL. Both
    // HEAD and Range have the same synthetic origin for PDF.js's origin check.
    return new Response(stream, {
      status: response.status,
      headers: response.headers,
    });
  }
}
