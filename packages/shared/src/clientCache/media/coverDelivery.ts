import { CacheReadError, cacheReadErrorForStatus } from "../errors";
import {
  readContentRetention,
  type LocalContentRetention,
} from "../localRetention";
import {
  ORIGINAL_IMAGE_DELIVERY_MAX_BYTES,
  ORIGINAL_IMAGE_DELIVERY_MIME_TYPES,
  isOriginalImageDeliveryCandidate,
  originalImageDeliveryTargetFor,
} from "./originalImageDelivery";

/** Callbacks capture the initiating platform runtime. Only sessionRequest may
 * add fresh backend credentials; edgeRequest must preserve credential omission. */
export interface CoverDeliveryTransport {
  url: string;
  backend: string;
  sessionRequest(url: string, init: RequestInit): Promise<Response>;
  edgeRequest(url: string, init: RequestInit): Promise<Response>;
}

export interface ImageRequestInit {
  signal: AbortSignal;
  headers: Record<string, string>;
  cache: "no-store";
  redirect?: "error";
}

type Selection = {
  kind: "book-cover" | "original-image";
  item_id: number;
  variant: string;
  revision: string;
};
type SessionRoute = {
  url: string;
  authorization: "session";
  capability?: null;
  expires_at?: null;
};
type EdgeRoute = {
  url: string;
  authorization: "capability";
  capability: string;
  expires_at: number;
};
type Resolution = {
  version: 1;
  selection: Selection;
  validator: string;
  read: SessionRoute | EdgeRoute;
  server: SessionRoute;
};
type Target =
  | {
      kind: "book-cover";
      url: string;
      origin: string;
      item: number;
      variant: string;
      revision: string | undefined;
    }
  | NonNullable<ReturnType<typeof originalImageDeliveryTargetFor>>;
const JSON_LIMIT = 64 * 1024;
const DELIVERY_TYPE = "application/vnd.noquitlingo.delivery+json";
export const COVER_DELIVERY_MAX_BYTES = 2 * 1024 * 1024;
const coverProfile = Object.freeze({
  maxBytes: COVER_DELIVERY_MAX_BYTES,
  mimeTypes: Object.freeze(["image/webp"]),
});
const originalProfile = Object.freeze({
  maxBytes: ORIGINAL_IMAGE_DELIVERY_MAX_BYTES,
  mimeTypes: ORIGINAL_IMAGE_DELIVERY_MIME_TYPES,
});
const digest = (value: unknown): value is string =>
  typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const terminal = () => new CacheReadError("delivery-terminal");
const check = (signal: AbortSignal) => {
  if (signal.aborted) throw new CacheReadError("obsolete");
};
const cancel = async (response: Response) => {
  await response.body?.cancel().catch(() => undefined);
};
const mediaType = (response: Response) =>
  response.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase();
const privateNoStore = (response: Response) => {
  const policy = response.headers.get("Cache-Control") ?? "";
  return ["private", "no-store"].every((directive) =>
    policy.split(",").some((part) => part.trim().toLowerCase() === directive),
  );
};

// A revision-pinned backend GET can return private WebP bytes without
// granting local retention. Never interpret a partial grant as display-only.
function isDisplayOnlyCover(response: Response): boolean {
  const { headers } = response;
  const policy = (headers.get("Cache-Control") ?? "")
    .toLowerCase()
    .split(",")
    .map((part) => part.trim());
  return (
    response.status === 200 &&
    policy.length === 2 &&
    policy.includes("private") &&
    policy.includes("max-age=0") &&
    !headers.has("X-NoQuitLingo-Local-Retention") &&
    !headers.has("X-NoQuitLingo-Content-Key") &&
    !headers.has("X-NoQuitLingo-Content-Revision")
  );
}

function targetFor(
  uri: string,
  backend: string,
  allowPlatformAuth = false,
): Target | null {
  try {
    if (uri.length > 8192 || /[\\\s#]/.test(uri)) return null;
    const base = new URL(backend);
    if (
      !["https:", "http:"].includes(base.protocol) ||
      (backend !== base.origin && backend !== `${base.origin}/`)
    )
      return null;
    const url = new URL(uri, base);
    const relative = `${url.pathname}${url.search}`;
    if (
      url.origin !== base.origin ||
      (uri !== relative && uri !== `${base.origin}${relative}`)
    )
      return null;
    const match =
      /^\/api\/content\/delivery\/cover\/([1-9][0-9]*)\/(cover-thumb|cover-large)$/.exec(
        url.pathname,
      );
    if (!match || Number(match[1]) > 2147483647) return null;
    const allowed = allowPlatformAuth
      ? [
          "v",
          "token",
          "access_token",
          "local_profile",
          "local_profile_id",
          "_auth",
        ]
      : ["v"];
    for (const key of url.searchParams.keys()) {
      if (!allowed.includes(key) || url.searchParams.getAll(key).length !== 1)
        return null;
    }
    const version = url.searchParams.get("v");
    if (
      version !== null &&
      (!version ||
        version.length > 256 ||
        !/^[a-zA-Z0-9:_@.\-]+$/.test(version))
    )
      return null;
    return {
      kind: "book-cover",
      url: relative,
      origin: base.origin,
      item: Number(match[1]),
      variant: match[2],
      revision: version ?? undefined,
    };
  } catch {
    return null;
  }
}

/** Platform classification only. Strip these legacy backend auth parameters
 * before supplying delivery.url; they are never accepted by the transport. */
export function isManagedCoverDeliveryUrl(
  uri: string,
  backend: string,
): boolean {
  return targetFor(uri, backend, true) !== null;
}

function object(
  value: unknown,
  required: string[],
  optional: string[] = [],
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
function sessionRoute(
  value: unknown,
  selection: Selection,
  validator: string,
): value is SessionRoute {
  if (
    !object(value, ["url", "authorization"], ["capability", "expires_at"]) ||
    value.authorization !== "session" ||
    value.capability != null ||
    value.expires_at != null ||
    typeof value.url !== "string"
  )
    return false;
  // Compare the entire serialized relative route: no origin, extra/duplicate
  // parameters, encoded path segments, fragments, or credential aliases.
  const query = new URLSearchParams({
    revision: selection.revision,
    validator,
  });
  return (
    value.url ===
    `/api/content/delivery/read/${selection.kind}/${selection.item_id}/${selection.variant}?${query}`
  );
}
function edgeRoute(value: unknown): value is EdgeRoute {
  if (
    !object(value, ["url", "authorization", "capability", "expires_at"]) ||
    value.authorization !== "capability" ||
    typeof value.url !== "string" ||
    typeof value.capability !== "string" ||
    value.capability.length > 32 * 1024 ||
    !/^[\x21-\x7e]+$/.test(value.capability) ||
    !Number.isSafeInteger(value.expires_at)
  )
    return false;
  const expires = value.expires_at as number;
  if (expires * 1000 <= Date.now() || expires * 1000 > Date.now() + 300_000)
    return false;
  try {
    const url = new URL(value.url);
    return (
      url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      !url.port &&
      value.url === `${url.origin}/v1/read`
    );
  } catch {
    return false;
  }
}

async function boundedJson(
  response: Response,
  signal: AbortSignal,
): Promise<unknown> {
  const lengthHeader = response.headers.get("Content-Length");
  const length = lengthHeader === null ? null : Number(lengthHeader);
  if (
    length !== null &&
    (!Number.isSafeInteger(length) || length < 1 || length > JSON_LIMIT)
  ) {
    await cancel(response);
    throw terminal();
  }
  let bytes: Uint8Array;
  if (response.body?.getReader) {
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    let cancellation: Promise<void> | undefined;
    const abort = () => {
      cancellation ??= reader.cancel().catch(() => undefined);
    };
    signal.addEventListener("abort", abort, { once: true });
    try {
      check(signal);
      while (true) {
        const part = await reader.read();
        check(signal);
        if (part.done) break;
        size += part.value.byteLength;
        if (size > JSON_LIMIT) throw terminal();
        chunks.push(part.value);
      }
      bytes = new Uint8Array(size);
      let offset = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
      }
    } catch (error) {
      abort();
      throw error;
    } finally {
      signal.removeEventListener("abort", abort);
      await cancellation;
      reader.releaseLock();
    }
  } else {
    if (length === null) {
      await cancel(response);
      throw terminal();
    }
    bytes = new Uint8Array(await response.arrayBuffer());
  }
  check(signal);
  if (
    !bytes.length ||
    bytes.length > JSON_LIMIT ||
    (length !== null && bytes.length !== length)
  )
    throw terminal();
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    const value: unknown = JSON.parse(text);
    // JSON.parse otherwise silently accepts duplicate members (including
    // escaped aliases). The grammar is already checked; inspect only tokens.
    const objects: Array<Set<string> | null> = [];
    let previous = "";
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
    return value;
  } catch {
    throw terminal();
  }
}

async function resolution(
  response: Response,
  target: Target,
  signal: AbortSignal,
  first?: Resolution,
): Promise<Resolution> {
  if (
    response.status !== 200 ||
    mediaType(response) !== DELIVERY_TYPE ||
    !privateNoStore(response)
  ) {
    await cancel(response);
    throw terminal();
  }
  const value = await boundedJson(response, signal);
  if (
    !object(value, ["version", "selection", "validator", "read", "server"]) ||
    value.version !== 1 ||
    !object(value.selection, ["kind", "item_id", "variant", "revision"]) ||
    value.selection.kind !== target.kind ||
    value.selection.item_id !== target.item ||
    value.selection.variant !== target.variant ||
    typeof value.selection.revision !== "string" ||
    (target.revision !== undefined
      ? value.selection.revision !== target.revision
      : !/^[a-zA-Z0-9:_@.\-]{1,200}$/.test(value.selection.revision)) ||
    !digest(value.validator)
  )
    throw terminal();
  const selection = value.selection as Selection;
  if (
    !sessionRoute(value.server, selection, value.validator) ||
    !(
      sessionRoute(value.read, selection, value.validator) ||
      edgeRoute(value.read)
    )
  )
    throw terminal();
  if (
    first &&
    (first.validator !== value.validator ||
      first.selection.revision !== selection.revision)
  )
    throw terminal();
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
  cancelled: [499, "cancel", "none"],
} as const;
async function recovery(
  response: Response,
  signal: AbortSignal,
): Promise<"renew" | "fallback"> {
  if (mediaType(response) !== "application/json" || !privateNoStore(response)) {
    await cancel(response);
    throw terminal();
  }
  const value = await boundedJson(response, signal);
  if (
    !object(value, ["version", "error"]) ||
    value.version !== 1 ||
    !object(value.error, ["code", "category", "recovery"]) ||
    typeof value.error.code !== "string" ||
    !Object.hasOwn(failures, value.error.code)
  )
    throw terminal();
  const code = value.error.code as keyof typeof failures;
  const [status, category, action] = failures[code];
  if (
    response.status !== status ||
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
function networkRejection(error: unknown): boolean {
  // Fetch's known network rejections only, not arbitrary exceptions from a
  // runtime/auth adapter. No exception prose is retained, surfaced, or logged.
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
async function backendFailure(
  response: Response,
  signal: AbortSignal,
): Promise<never> {
  if (response.status === 409) {
    // A conflict alone is not proof that refreshing catalog metadata can help.
    // Unsupported delivery and unknown conflicts must remain terminal too.
    if (
      mediaType(response) === "application/json" &&
      privateNoStore(response)
    ) {
      const value = await boundedJson(response, signal);
      if (
        value !== null &&
        typeof value === "object" &&
        "error" in value &&
        value.error === "content.revision.changed"
      )
        throw new CacheReadError("revision-changed");
    }
    await cancel(response);
    throw terminal();
  }
  await cancel(response);
  if ([401, 403, 404, 410].includes(response.status))
    throw cacheReadErrorForStatus(response.status);
  if (
    response.status === 408 ||
    response.status === 429 ||
    response.status >= 500
  )
    throw new CacheReadError("unavailable");
  throw terminal();
}
async function rejectRedirect(response: Response) {
  if (
    response.redirected ||
    response.type === "opaqueredirect" ||
    (response.status >= 300 && response.status < 400 && response.status !== 304)
  ) {
    await cancel(response);
    throw terminal();
  }
}

/** Ephemeral owner of ONE coalesced media read, including local 304 repair.
 * Never persist/serialize this object or put it in resource keys or UI state. */
export class ImageReadSession {
  private deadline?: number;
  private pending = new Set<Promise<unknown>>();
  /** Caller deadlines may settle first. Keep actual body/cancellation completion
   * owned so the media coordinator cannot lend its network slot prematurely. */
  track<T>(work: () => Promise<T>): Promise<T> {
    const completion = work();
    this.pending.add(completion);
    void completion.then(
      () => this.pending.delete(completion),
      () => this.pending.delete(completion),
    );
    return completion;
  }
  async drain(): Promise<void> {
    while (this.pending.size) await Promise.allSettled([...this.pending]);
  }
  private delivery?: {
    target: Target;
    resolution?: Resolution;
    validator?: string;
    renewed: boolean;
    fallback: boolean;
  };
  get managed(): boolean {
    return this.delivery !== undefined;
  }
  get resolved(): boolean {
    return this.delivery?.resolution !== undefined;
  }
  get managedProfile():
    Readonly<{ maxBytes: number; mimeTypes: readonly string[] }> | undefined {
    if (!this.delivery) return undefined;
    return this.delivery.target.kind === "original-image"
      ? originalProfile
      : coverProfile;
  }
  remainingMs(): number {
    this.deadline ??= Date.now() + 15_000;
    const remaining = this.deadline - Date.now();
    if (remaining <= 0) throw new CacheReadError("unavailable");
    return remaining;
  }
  async request(
    transport: CoverDeliveryTransport | undefined,
    request: (init: ImageRequestInit) => Promise<Response>,
    init: ImageRequestInit,
  ): Promise<Response> {
    check(init.signal);
    const target =
      transport &&
      (targetFor(transport.url, transport.backend) ??
        originalImageDeliveryTargetFor(transport.url, transport.backend));
    if (!target) {
      if (
        this.managed ||
        (transport &&
          (isManagedCoverDeliveryUrl(transport.url, transport.backend) ||
            isOriginalImageDeliveryCandidate(transport.url)))
      )
        throw terminal();
      return request(init);
    }
    const firstRequest = !this.delivery;
    this.delivery ??= { target, renewed: false, fallback: false };
    const state = this.delivery;
    if (
      state.target.url !== target.url ||
      state.target.origin !== target.origin
    )
      throw terminal();
    const accept = async (response: Response) => {
      if (init.signal.aborted) await cancel(response);
      check(init.signal);
      await rejectRedirect(response);
      if (response.status !== 200 && response.status !== 304)
        await backendFailure(response, init.signal);
      return response;
    };
    if (!state.resolution) {
      const response = await accept(
        await request({
          ...init,
          redirect: "error",
          headers: {
            ...init.headers,
            ...(target.kind === "original-image"
              ? { Accept: originalProfile.mimeTypes.join(",") }
              : {}),
            "X-NoQuitLingo-Accept-Delivery": "v3",
          },
        }),
      );
      if (mediaType(response) !== DELIVERY_TYPE) {
        const displayOnly =
          firstRequest &&
          target.kind === "book-cover" &&
          !!target.revision &&
          !init.headers["If-None-Match"] &&
          !init.headers["If-Modified-Since"] &&
          isDisplayOnlyCover(response);
        return this.validateImage(response, displayOnly);
      }
      const resolved = await resolution(response, target, init.signal);
      if (state.validator && resolved.validator !== state.validator)
        throw terminal();
      state.resolution = resolved;
    }
    const headers: Record<string, string> = {
      Accept: this.managedProfile!.mimeTypes.join(","),
    };
    // Do not copy caller headers to the edge. Even validators have a finite form.
    if (/^"[a-f0-9]{64}"$/.test(init.headers["If-None-Match"] ?? ""))
      headers["If-None-Match"] = init.headers["If-None-Match"];
    const sessionInit: RequestInit = {
      method: "GET",
      signal: init.signal,
      headers,
      cache: "no-store",
      redirect: "error",
    };
    while (true) {
      check(init.signal);
      this.remainingMs();
      const current = state.resolution;
      const route = current.read;
      let action: "renew" | "fallback";
      if (route.authorization === "session") {
        const response = await accept(
          await transport!.sessionRequest(route.url, sessionInit),
        );
        return this.validateImage(response);
      }
      // A capability can expire while storage repairs a missing local 304.
      if (route.expires_at * 1000 <= Date.now()) action = "renew";
      else {
        let response: Response | undefined;
        try {
          response = await transport!.edgeRequest(route.url, {
            method: "GET",
            signal: init.signal,
            headers: {
              ...headers,
              "X-NoQuitLingo-Delivery-Capability": route.capability,
            },
            cache: "no-store",
            // "error" disguises redirects as network errors eligible for fallback.
            redirect: "manual",
            credentials: "omit",
            referrer: "",
            referrerPolicy: "no-referrer",
          });
        } catch (error) {
          check(init.signal);
          if (error instanceof Error && error.name === "AbortError")
            throw new CacheReadError("obsolete");
          if (!networkRejection(error))
            throw error instanceof CacheReadError && error.code === "obsolete"
              ? error
              : terminal();
        }
        if (init.signal.aborted && response) await cancel(response);
        check(init.signal);
        if (!response) action = "fallback";
        else {
          await rejectRedirect(response);
          if (response.status === 200 || response.status === 304)
            return this.validateImage(response);
          action = await recovery(response, init.signal);
        }
      }
      check(init.signal);
      if (action === "fallback") {
        if (state.fallback) throw terminal();
        state.fallback = true;
        // Fallback is one route transition. A missing local 304 body may still
        // need one exact server repair, but must not probe the failed edge again.
        state.resolution = { ...current, read: current.server };
        return this.validateImage(
          await accept(
            await transport!.sessionRequest(current.server.url, sessionInit),
          ),
        );
      } else {
        if (state.renewed) throw terminal();
        state.renewed = true;
        const url = new URL(target.url, target.origin);
        url.searchParams.set("revision", current.selection.revision);
        url.searchParams.set("validator", current.validator);
        const response = await accept(
          await transport!.sessionRequest(`${url.pathname}${url.search}`, {
            ...sessionInit,
            headers: {
              Accept: DELIVERY_TYPE,
              "X-NoQuitLingo-Accept-Delivery": "v3",
            },
          }),
        );
        if (mediaType(response) !== DELIVERY_TYPE) {
          // Disabled/ineligible delivery answers this revision-bound renewal
          // with the image itself, not another descriptor or redirect.
          const image = await this.validateImage(response);
          state.resolution = { ...current, read: current.server };
          return image;
        }
        state.resolution = await resolution(
          response,
          target,
          init.signal,
          current,
        );
      }
    }
  }
  retention?: LocalContentRetention;

  private async validateImage(
    response: Response,
    displayOnly = false,
  ): Promise<Response> {
    const state = this.delivery!;
    const validator = state.resolution?.validator ?? state.validator;
    const profile = this.managedProfile!;
    const etag = response.headers.get("ETag");
    const length = response.headers.get("Content-Length");
    const mime = mediaType(response);
    const target = state.target;
    const retention = readContentRetention(response.headers, {
      key: `${target.kind}/${target.item}/${target.variant}`,
      revision: state.resolution?.selection.revision ?? target.revision,
      previous: response.status === 304 ? this.retention : undefined,
    });
    if (
      (length !== null &&
        (!/^[0-9]+$/.test(length) ||
          Number(length) < 12 ||
          Number(length) > profile.maxBytes)) ||
      !/^"[a-f0-9]{64}"$/.test(etag ?? "") ||
      (validator && etag !== `"${validator}"`) ||
      (!retention && !displayOnly && !privateNoStore(response)) ||
      (response.status === 200 && !profile.mimeTypes.includes(mime ?? "")) ||
      (response.status === 304 &&
        mime != null &&
        !profile.mimeTypes.includes(mime))
    ) {
      await cancel(response);
      throw terminal();
    }
    this.retention = retention;
    // Direct ORIGINAL 304 repair is bound to its first digest too, even when
    // delivery was disabled and no resolution document was returned.
    if (state.target.kind === "original-image")
      state.validator ??= etag!.slice(1, -1);
    return response;
  }
}
export const createImageReadSession = (): ImageReadSession =>
  new ImageReadSession();
