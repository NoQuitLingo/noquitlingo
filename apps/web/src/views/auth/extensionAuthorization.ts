import type { components, RegistrationStatus } from "@lumoralingo/api";
import { getRuntimeOrigin } from "../../utils/runtimeOrigin";

export const EXTENSION_AUTH_PATH = "/auth/extension/authorize";
const STORAGE_PREFIX = "lumora.extension.authorization.";
const HANDLE = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
type AuthorizationContext =
  components["schemas"]["ExtensionAuthorizationContext"];
export type ExtensionTransaction = AuthorizationContext & {
  webOrigin: string;
};

function validCallback(value: string): URL {
  const url = new URL(value);
  if (
    url.protocol !== "https:" ||
    !/^[a-p]{32}\.chromiumapp\.org$/.test(url.host) ||
    url.username ||
    url.password ||
    url.hash ||
    !/^\/[A-Za-z0-9/_-]*$/.test(url.pathname)
  )
    throw new Error("Invalid extension callback");
  return url;
}

function validateTransaction(
  value: ExtensionTransaction,
): ExtensionTransaction {
  if (
    value.webOrigin !== getRuntimeOrigin() ||
    typeof value.request_token !== "string" ||
    !value.request_token ||
    value.request_token.length > 4096 ||
    !Number.isInteger(value.expires_at) ||
    value.expires_at * 1000 <= Date.now() ||
    value.expires_at * 1000 > Date.now() + 16 * 60_000
  )
    throw new Error("Expired extension authorization");
  const cancel = validCallback(value.cancel_url);
  if (
    cancel.searchParams.size !== 2 ||
    cancel.searchParams.get("error") !== "access_denied" ||
    !/^[A-Za-z0-9._~-]{16,256}$/.test(cancel.searchParams.get("state") ?? "")
  )
    throw new Error("Invalid extension authorization");
  return value;
}

export function readExtensionTransaction(
  handle: string,
): ExtensionTransaction | null {
  if (!HANDLE.test(handle)) return null;
  try {
    return validateTransaction(
      JSON.parse(sessionStorage.getItem(STORAGE_PREFIX + handle) ?? "null"),
    );
  } catch {
    return null;
  }
}

export function clearExtensionTransaction(handle: string) {
  sessionStorage.removeItem(STORAGE_PREFIX + handle);
}

export function extensionAuthorizationPath(handle: string, windowHash = "") {
  // Keep the extension's opaque window marker through the initial URL rewrite
  // so it can identify and size only its own popup. It grants no authority.
  const hash =
    windowHash.startsWith("#extension-window=") &&
    HANDLE.test(windowHash.slice("#extension-window=".length))
      ? windowHash
      : "";
  return `${EXTENSION_AUTH_PATH}?transaction=${HANDLE.test(handle) ? handle : "invalid"}${hash}`;
}

/** Only an opaque, tab-local handle can continue through sign-in. No return URL. */
export function extensionContinuation(search: string) {
  const params = new URLSearchParams(search);
  if (!params.has("extension")) return null;
  const handle = params.get("extension") ?? "";
  return {
    handle,
    path: extensionAuthorizationPath(handle),
    transaction:
      params.getAll("extension").length === 1
        ? readExtensionTransaction(handle)
        : null,
  };
}

export function extensionSignInPath(
  handle: string,
  route: "/login" | "/register" = "/login",
) {
  return `${route}?mode=add-account&extension=${HANDLE.test(handle) ? handle : "invalid"}`;
}

export function isExtensionWebsiteBackend(baseUrl: string) {
  try {
    const websiteOrigin = getRuntimeOrigin();
    const url = new URL(baseUrl || websiteOrigin);
    return (
      url.origin === websiteOrigin &&
      url.pathname === "/" &&
      !url.search &&
      !url.hash &&
      !url.username &&
      !url.password
    );
  } catch {
    return false;
  }
}

export async function startExtensionTransaction(
  search: string,
  signal: AbortSignal,
) {
  // The server validates the exact registered client, callback, state and S256 challenge.
  const response = await fetch(
    new URL(
      `/api/auth/extension/authorization-context${search}`,
      getRuntimeOrigin(),
    ).href,
    {
      signal,
      credentials: "omit",
      cache: "no-store",
      redirect: "error",
      referrerPolicy: "no-referrer",
    },
  );
  if (!response.ok) throw new Error("Invalid extension authorization");
  const context: AuthorizationContext = await response.json();
  signal.throwIfAborted();
  const transaction = validateTransaction({
    ...context,
    webOrigin: getRuntimeOrigin(),
  });
  const requested = new URLSearchParams(search);
  const cancel = new URL(transaction.cancel_url);
  if (
    `${cancel.origin}${cancel.pathname}` !== requested.get("redirect_uri") ||
    cancel.searchParams.get("state") !== requested.get("state")
  )
    throw new Error("Extension callback mismatch");
  const handle = crypto.randomUUID();
  sessionStorage.setItem(STORAGE_PREFIX + handle, JSON.stringify(transaction));
  return handle;
}

export function validateExtensionRedirect(
  transaction: ExtensionTransaction,
  value: string,
) {
  validateTransaction(transaction);
  const cancel = validCallback(transaction.cancel_url);
  const result = validCallback(value);
  if (
    result.origin !== cancel.origin ||
    result.pathname !== cancel.pathname ||
    result.searchParams.size !== 2 ||
    result.searchParams.get("state") !== cancel.searchParams.get("state") ||
    !/^[A-Za-z0-9_-]{43}$/.test(result.searchParams.get("code") ?? "")
  )
    throw new Error("Extension callback mismatch");
  return result.href;
}

/** Registration policy must come from the same site that requested authorization. */
export async function extensionRegistrationStatus(): Promise<RegistrationStatus> {
  const response = await fetch(
    new URL("/api/auth/registration-status", getRuntimeOrigin()).href,
    {
      credentials: "omit",
      cache: "no-store",
      redirect: "error",
      referrerPolicy: "no-referrer",
      signal: AbortSignal.timeout(15_000),
    },
  );
  if (!response.ok) throw new Error("Registration status unavailable");
  return response.json();
}

export function leaveForExtension(url: string) {
  window.location.assign(url);
}
