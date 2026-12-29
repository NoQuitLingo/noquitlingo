import { TokenStorage, localStorageAdapter } from "./storage";
import { createUsageIdempotencyKey } from "./usageErrors";
import type { components } from "./schema";
import type { ProviderSession, SocialProvider } from "./socialLogin";
export type UserRegistration = components["schemas"]["UserRegister"];
export type RegistrationStatus =
  components["schemas"]["RegistrationStatusResponse"];
export type EmailVerificationStatus =
  components["schemas"]["EmailVerificationStatus"];
export type EmailVerificationSent =
  components["schemas"]["EmailVerificationSent"];
export type EmailVerificationConfirmed =
  components["schemas"]["EmailVerificationConfirmed"];
import { publishApiMutation, type ApiMutation } from "./apiMutations";
import { RequestTimeoutError, runWithRequestDeadline } from "./requestDeadline";
import {
  cachedSessionKey,
  cacheableAvatarUrl,
  isCacheableSessionUser,
  normalizeSessionUser,
  restoreCachedSession,
  tokenSubject,
  type CachedSessionProfile,
} from "./cachedSession";
export {
  CACHED_SESSION_LEASE_MS,
  type CachedSessionProfile,
} from "./cachedSession";

import {
  retainedLocalAccessKey,
  restoreRetainedLocalAccess,
  type RetainedLocalAccess,
} from "./retainedLocalAccess";
export type { RetainedLocalAccess } from "./retainedLocalAccess";

const API_BASE = "/api/auth";
export const MAX_AVATAR_FILE_BYTES = 5 * 1024 * 1024;

export function throwIfRequestAborted(signal?: AbortSignal | null): void {
  if (!signal?.aborted) return;
  // React Native signals need not implement throwIfAborted or reason.
  if (signal.reason !== undefined) throw signal.reason;
  const error = new Error("Request aborted");
  error.name = "AbortError";
  throw error;
}

/**
 * User profile returned from API
 */
export interface UserProfile {
  id: string;
  email: string;
  username: string | null;
  avatar_url: string | null;
  role: "user" | "admin";
  is_active: boolean;
  /** Optional for older backends/cached profiles; display only, never AI authority. */
  is_verified?: boolean;
  email_verification_required?: boolean;
  passwordless_provider?: SocialProvider | null;
  created_at: string;
}
const ACCESS_TOKEN_KEY = "access_token";
const TOKEN_EXPIRY_KEY = "token_expiry";
const REFRESH_TOKEN_KEY = "refresh_token";
type RequestHeadersProvider = () => HeadersInit | Promise<HeadersInit>;
export type AccessTokenListener = (
  token: string | null,
  source?: "renewal",
) => void;

export interface VerifiedAccountResolution {
  scope: string;
  /** Routing only; must not start another verification or publish a user. */
  onScopeBound?: (isCurrent: () => boolean) => void;
  isSelected?: () => boolean;
}
export type VerifiedAccountResolver = (context: {
  user: UserProfile;
  scope: string;
  isCurrent: () => boolean;
}) => Promise<VerifiedAccountResolution | null>;

// Order both snapshot transports even when the device clock has coarse resolution.
let capabilityRequestId = 0;
export function nextCapabilityRequestId() {
  return ++capabilityRequestId;
}

/** A fresh /me result plus its operation-owned canonical-scope handoff. */
export interface VerifiedUserAdmission {
  user: UserProfile | null;
  scope: string | null;
  reboundFrom: string | null;
  /** Ephemeral /me offer. Never part of UserProfile or its durable lease. */
  capabilities?: { value: unknown; requestId: number };
  isCurrent: () => boolean;
}

export class AuthSessionExpiredError extends Error {
  readonly status = 401;
  constructor() {
    super("Session expired");
    this.name = "AuthSessionExpiredError";
  }
}

export class AuthRuntimeChangedError extends Error {
  constructor() {
    super("Authentication runtime changed");
    this.name = "AuthRuntimeChangedError";
  }
}

export interface ApiRequestObservation {
  method: string;
  path: string;
  durationMs: number;
  status: number | null;
  responseBytes: number | null;
  retryCount: number;
  errorName: string | null;
}

export type ApiRequestObserver = (observation: ApiRequestObservation) => void;
const apiRequestObservers = new Set<ApiRequestObserver>();

export function subscribeApiRequestObserver(observer: ApiRequestObserver) {
  apiRequestObservers.add(observer);
  return () => apiRequestObservers.delete(observer);
}

function getObservedRequestPath(url: string): string {
  try {
    const path = new URL(url, "http://noquitlingo.local").pathname;
    return path.startsWith("/api/auth/extension/devices/")
      ? "/api/auth/extension/devices/{id}"
      : path;
  } catch {
    return "/api/unknown";
  }
}

function notifyApiRequestObservers(observation: ApiRequestObservation) {
  apiRequestObservers.forEach((observer) => {
    try {
      observer(observation);
    } catch {
      // Instrumentation must never affect the product request.
    }
  });
}

export interface ApiErrorMetadata {
  code: string;
  params: Readonly<Record<string, unknown>>;
  retryable: boolean;
  requestId?: string;
}

const EMPTY_ERROR_PARAMS: Readonly<Record<string, unknown>> = Object.freeze({});

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

const normalizeApiErrorCode = (value: unknown): string => {
  if (typeof value !== "string") return "request.failed";
  const code = value.trim();
  return /^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/.test(code)
    ? code
    : "request.failed";
};

const parseApiErrorPayload = (
  payload: unknown,
  fallback: string,
): { message: string; metadata: ApiErrorMetadata } => {
  if (!isRecord(payload)) {
    return {
      message: fallback,
      metadata: {
        code: "request.failed",
        params: EMPTY_ERROR_PARAMS,
        retryable: false,
      },
    };
  }

  const message =
    typeof payload.message === "string" && payload.message.trim()
      ? payload.message.trim()
      : fallback;
  const requestId =
    typeof payload.request_id === "string" && payload.request_id.trim()
      ? payload.request_id.trim()
      : undefined;

  return {
    message,
    metadata: {
      code: normalizeApiErrorCode(payload.error),
      params: isRecord(payload.params) ? payload.params : EMPTY_ERROR_PARAMS,
      retryable: payload.retryable === true,
      ...(requestId ? { requestId } : {}),
    },
  };
};

export async function apiErrorFromResponse(
  response: Response,
  fallback: string,
): Promise<ApiError> {
  let parsed = parseApiErrorPayload(undefined, fallback);
  if (response.headers.get("content-type")?.includes("application/json")) {
    try {
      parsed = parseApiErrorPayload(await response.json(), fallback);
    } catch {
      // A malformed error body is classified by status and the local fallback.
    }
  }
  const headerRequestId = response.headers.get("X-Request-ID")?.trim();
  const metadata =
    parsed.metadata.requestId || !headerRequestId
      ? parsed.metadata
      : { ...parsed.metadata, requestId: headerRequestId };
  return new ApiError(response.status, parsed.message, response, metadata);
}

function toRequestHeaders(headers?: HeadersInit): Headers {
  return new Headers(headers || {});
}

export type FetchImplementation = (
  input: RequestInfo | URL,
  init?: RequestInit,
) => Promise<Response>;

export type BackendFetch = (
  url: string,
  options: RequestInit,
  signInOrigin?: string,
) => Promise<Response>;

export interface ApiRequestInit extends RequestInit {
  /** Operation-owned authority, checked before every send/refresh; not a fetch option. */
  isCurrent?: () => boolean;
  /** Endpoint-owned read-model notification policy; never forwarded to fetch. */
  mutationNotification?: "auto" | "none";
  contentProgressMutation?: ApiMutation["contentProgress"];
}

export interface AccountDeletionResult {
  user_id: string;
  request_id: string;
  status: "pending" | "complete";
}
export type AccountDeletionHandler = (
  scope: string,
  result: AccountDeletionResult,
  storage: TokenStorage,
) => Promise<void>;
const deletionKey = (scope: string) =>
  `auth_account_deletion_v1:${encodeURIComponent(scope)}`;
const revocationProofKey = (scope: string) =>
  `auth_account_revocation_proof_v1:${encodeURIComponent(scope)}`;
function deletionResult(value: unknown): AccountDeletionResult {
  if (
    !isRecord(value) ||
    typeof value.user_id !== "string" ||
    !/^[1-9]\d*$/.test(value.user_id) ||
    typeof value.request_id !== "string" ||
    !/^[0-9a-f-]{36}$/.test(value.request_id) ||
    !["pending", "complete"].includes(String(value.status))
  )
    throw new ApiError(502, "Account deletion status unavailable.");
  return value as unknown as AccountDeletionResult;
}

export class AuthService {
  private storage: TokenStorage;
  private accountDeletionHandler: AccountDeletionHandler | null = null;
  private completedDeletions = new Map<string, AccountDeletionResult>();
  private createDeletionRequestId: () => string = () => crypto.randomUUID();
  private baseUrl: string = "";
  private refreshPromise: Promise<any> | null = null;
  private requestHeadersProvider: RequestHeadersProvider | null = null;
  private backendFetch: BackendFetch | null = null;
  private accessTokenListeners = new Set<AccessTokenListener>();
  private retirementListeners = new Set<() => void>();

  subscribeRuntimeRetirement(listener: () => void) {
    this.retirementListeners.add(listener);
    return () => {
      this.retirementListeners.delete(listener);
    };
  }
  private runtimeGeneration = 0;
  private localAdmissionGeneration = 0;
  private sessionScope: string | null = null;
  private tokenRefreshOwner: "client" | "host" = "client";
  private hostLocalSubject: { subject: string; generation: number } | null =
    null;
  private retainedLocalAccessEnabled = false;
  private tokenClearReason: "expired" | "revoked" | "logout" | null = null;
  private reauthenticationEpisode: number | null = null;
  private nextReauthenticationEpisode = 1;
  private reauthenticationListeners = new Set<() => void>();
  private accessTokenProjectionRevision = 0;
  private accessTokenWrites = 0;
  private loginTokenWrite: Promise<void> | null = null;
  private retainedWrites: Promise<void> = Promise.resolve();
  private revokedLocalScopes = new Set<string>();
  private verifiedAccountResolver: VerifiedAccountResolver | null = null;
  private currentUserFlight: {
    generation: number;
    promise: Promise<VerifiedUserAdmission>;
  } | null = null;

  setAccountDeletionHandler(
    handler: AccountDeletionHandler,
    createRequestId?: () => string,
  ) {
    this.accountDeletionHandler = handler;
    if (createRequestId) this.createDeletionRequestId = createRequestId;
  }

  private async finishAccountDeletion(
    scope: string,
    result: AccountDeletionResult,
    storage: TokenStorage,
  ) {
    const handler = this.accountDeletionHandler;
    if (!handler) throw new ApiError(503, "Account cleanup is unavailable.");
    await storage.setItem(deletionKey(scope), JSON.stringify(result));
    await handler(scope, result, storage);
    this.completedDeletions.set(scope, result);
    await this.forgetCachedSession(scope, storage);
    await storage.removeItem(revocationProofKey(scope));
    await storage.removeItem(deletionKey(scope));
  }

  /** The receipt, unlike login authority, remains usable after server revocation. */
  async deleteAccount(
    currentPassword: string | null,
    expectedScope = this.sessionScope,
    confirmationCurrent = () => true,
  ): Promise<AccountDeletionResult> {
    if (!expectedScope || !this.accountDeletionHandler)
      throw new ApiError(403, "Online account deletion is unavailable.");
    let scope = expectedScope;
    const storage = this.storage;
    const pending = await storage.getItem(deletionKey(scope));
    if (pending) {
      const saved = JSON.parse(pending);
      if (saved.status === "pending" || saved.status === "complete") {
        const result = deletionResult(saved);
        await this.finishAccountDeletion(scope, result, storage);
        return result;
      }
    }
    if (
      this.tokenRefreshOwner === "host" ||
      this.sessionScope !== scope ||
      !confirmationCurrent()
    )
      throw new AuthRuntimeChangedError();
    const guard = this.captureRuntimeGuard();
    const user = await this.getCurrentUser();
    const reconciled = this.completedDeletions.get(scope);
    if (reconciled) return reconciled;
    if (!guard() || !user || !confirmationCurrent())
      throw new AuthRuntimeChangedError();
    scope = this.sessionScope!;
    const token = await this.getAccessToken();
    if (!guard() || !token || !confirmationCurrent())
      throw new AuthRuntimeChangedError();
    const requestId = pending
      ? JSON.parse(pending).request_id
      : this.createDeletionRequestId();
    await storage.setItem(
      deletionKey(scope),
      JSON.stringify({ request_id: requestId }),
    );
    if (!guard() || !confirmationCurrent()) throw new AuthRuntimeChangedError();
    const result = await runWithRequestDeadline(async (signal) => {
      const response = await this.requestFetch(
        this.getFullUrl(`${API_BASE}/account-deletion`),
        {
          method: "POST",
          credentials: "include",
          signal,
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            current_password: currentPassword,
            request_id: requestId,
          }),
        },
      );
      if (!response.ok)
        throw await apiErrorFromResponse(
          response,
          "Account deletion unavailable.",
        );
      const receipt = deletionResult(await response.json());
      if (receipt.user_id !== user.id || receipt.request_id !== requestId)
        throw new ApiError(502, "Account deletion status unavailable.");
      return receipt;
    }, 30_000);
    // Server commitment belongs to the captured account even after A→B→A.
    await this.finishAccountDeletion(scope, result, storage);
    return result;
  }

  private async reconcileAccountDeletion(
    proof?: string | null,
  ): Promise<boolean> {
    const scope = this.sessionScope,
      storage = this.storage;
    if (
      !scope ||
      !this.accountDeletionHandler ||
      this.tokenRefreshOwner === "host"
    )
      return false;
    const guard = this.captureRuntimeGuard();
    const raw = await storage.getItem(deletionKey(scope));
    if (!guard()) throw new AuthRuntimeChangedError();
    if (raw) {
      const saved = JSON.parse(raw);
      if (saved.status === "pending" || saved.status === "complete") {
        await this.finishAccountDeletion(scope, deletionResult(saved), storage);
        return true;
      }
    }
    const credential =
      proof || (await storage.getItem(revocationProofKey(scope)));
    if (!guard()) throw new AuthRuntimeChangedError();
    if (!credential) return false;
    const response = await runWithRequestDeadline(
      (signal) =>
        this.requestFetch(
          this.getFullUrl(`${API_BASE}/account-deletion/status`),
          {
            method: "POST",
            signal,
            credentials: "omit",
            headers: { Authorization: `Bearer ${credential}` },
          },
        ),
      10_000,
    );
    if (!guard()) throw new AuthRuntimeChangedError();
    if (response.status === 404 || response.status === 401) return false;
    if (!response.ok)
      throw await apiErrorFromResponse(response, "Account status unavailable.");
    const receipt = deletionResult(await response.json());
    if (tokenSubject(credential) !== receipt.user_id)
      throw new ApiError(502, "Account status unavailable.");
    await this.finishAccountDeletion(scope, receipt, storage);
    return true;
  }

  setRetainedLocalAccessEnabled(enabled: boolean) {
    if (this.retainedLocalAccessEnabled !== enabled)
      this.localAdmissionGeneration++;
    this.retainedLocalAccessEnabled = enabled;
  }
  getTokenClearReason() {
    return this.tokenClearReason;
  }

  /** UI recovery state only: neither credentials nor local/remote admission. */
  getReauthenticationEpisode() {
    return this.reauthenticationEpisode;
  }

  subscribeReauthentication(listener: () => void): () => void {
    this.reauthenticationListeners.add(listener);
    return () => this.reauthenticationListeners.delete(listener);
  }

  private setReauthenticationRequired(required: boolean) {
    required &&=
      this.sessionScope !== null && this.tokenRefreshOwner === "client";
    if (required === (this.reauthenticationEpisode !== null)) return;
    this.reauthenticationEpisode = required
      ? this.nextReauthenticationEpisode++
      : null;
    for (const listener of this.reauthenticationListeners) {
      try {
        listener();
      } catch {
        // Feedback subscribers cannot affect credential persistence or admission.
      }
    }
  }

  async getRetainedCurrentUser(): Promise<RetainedLocalAccess | null> {
    const scope = this.sessionScope,
      guard = this.captureLocalAdmissionGuard();
    if (
      !this.retainedLocalAccessEnabled ||
      !scope ||
      this.revokedLocalScopes.has(scope)
    )
      return null;
    try {
      await this.retainedWrites;
      const raw = await this.storage.getItem(retainedLocalAccessKey(scope));
      if (!guard() || this.revokedLocalScopes.has(scope)) return null;
      return restoreRetainedLocalAccess(raw, scope);
    } catch {
      return null;
    }
  }
  /** Bind the host-validated subject of a tokenless local transport. This
   * projection is retired with its admission and does not authorize HTTP. */
  bindHostLocalSubject(scope: string, subject: string): void {
    if (this.sessionScope !== scope || this.tokenRefreshOwner !== "host")
      throw new AuthRuntimeChangedError();
    this.hostLocalSubject = {
      subject,
      generation: this.localAdmissionGeneration,
    };
  }

  /** The Desktop Local-Only sidecar remains reachable without internet. */
  hasHostLocalSubject(): boolean {
    return this.hostLocalSubject?.generation === this.localAdmissionGeneration;
  }

  /** Verified identity projection for an admitted local owner. This never
   * performs HTTP or exposes credentials/profile privileges to consumers. */
  async getVerifiedLocalSubject(
    scope: string,
    signal?: AbortSignal,
  ): Promise<string | null> {
    const guard = this.captureLocalAdmissionGuard();
    const current = () =>
      guard() && !signal?.aborted && this.sessionScope === scope;
    if (!current()) return null;
    if (this.hostLocalSubject?.generation === this.localAdmissionGeneration)
      return this.hostLocalSubject.subject;
    try {
      if (this.retainedLocalAccessEnabled) {
        const binding = await this.getRetainedCurrentUser();
        if (
          !current() ||
          !binding ||
          binding.scope !== scope ||
          binding.subject !== binding.user.id
        )
          return null;
        return binding.subject;
      }
      // Browser local identity still requires its existing verified snapshot
      // and valid online session; retained native access has no such expiry.
      const binding = await this.getCachedCurrentUser();
      if (!current()) return null;
      const expired = await this.isTokenExpired();
      if (
        !current() ||
        !binding ||
        binding.scope !== scope ||
        (binding.user.email_verification_required &&
          binding.user.is_verified !== true) ||
        expired ||
        this.tokenClearReason === "revoked" ||
        this.tokenClearReason === "logout"
      )
        return null;
      return binding.user.id;
    } catch {
      return null;
    }
  }
  private hostTokenRefreshHandler:
    ((rejectedToken: string) => Promise<void>) | null = null;

  constructor(storage: TokenStorage = localStorageAdapter) {
    this.storage = storage;
  }

  /**
   * Set the storage adapter (e.g. for React Native)
   */
  setStorage(storage: TokenStorage) {
    if (this.storage === storage) return;
    this.invalidateRuntime();
    this.storage = storage;
  }

  /** Call before switching accounts, including two accounts on the same backend. */
  invalidateRuntime() {
    this.localAdmissionGeneration++;
    this.invalidateCredentials();
    this.hostTokenRefreshHandler = null;
    this.setReauthenticationRequired(false);
  }

  private invalidateCredentials() {
    this.runtimeGeneration++;
    for (const listener of this.retirementListeners) {
      try {
        listener();
      } catch {
        /* Lifecycle observers cannot block withdrawal. */
      }
    }
    this.refreshPromise = null;
    // Expiry cannot remove the admitted host handler: during asynchronous token
    // deletion it still fences missing-bearer HTTP and owns explicit renewal.
  }

  setSessionScope(scope: string | null) {
    if (this.sessionScope === scope) return;
    this.invalidateRuntime();
    this.sessionScope = scope;
  }

  getSessionScope() {
    return this.sessionScope;
  }

  setVerifiedAccountResolver(resolver: VerifiedAccountResolver | null) {
    this.verifiedAccountResolver = resolver;
  }

  /** Embedded readers receive access tokens from their native host. They must
   * never refresh using a WebView's unrelated cookies or refresh credentials. */
  setTokenRefreshOwner(owner: "client" | "host") {
    if (this.tokenRefreshOwner === owner) return;
    this.invalidateRuntime();
    this.tokenRefreshOwner = owner;
  }

  /** Only delegates credential renewal to the admitted native owner. No cookie
   * or refresh-token fallback is permitted in a host-owned runtime. */
  setHostTokenRefreshHandler(
    handler: ((rejectedToken: string) => Promise<void>) | null,
  ) {
    this.hostTokenRefreshHandler = handler;
  }

  /** A scope can change A -> B -> A while a domain operation awaits storage or
   * body decoding. Capture once before the wait; scope equality is insufficient. */
  captureRuntimeGuard(): () => boolean {
    const generation = this.runtimeGeneration;
    return () => generation === this.runtimeGeneration;
  }

  /** Identity fence for an already admitted local owner, NOT authorization.
   * Ordinary credential expiry retires HTTP work but not retained local data.
   * Account/storage/origin changes, logout, removal and revocation retire both. */
  captureLocalAdmissionGuard(): () => boolean {
    const generation = this.localAdmissionGeneration;
    return () => generation === this.localAdmissionGeneration;
  }

  private assertRuntime(generation: number) {
    if (generation !== this.runtimeGeneration)
      throw new AuthRuntimeChangedError();
  }

  async getCachedCurrentUser(): Promise<CachedSessionProfile | null> {
    const scope = this.sessionScope;
    const generation = this.runtimeGeneration;
    if (!scope) return null;
    try {
      const [raw, token] = await Promise.all([
        this.storage.getItem(cachedSessionKey(scope)),
        this.getAccessToken(),
      ]);
      this.assertRuntime(generation);
      return restoreCachedSession(raw, scope, token);
    } catch (error) {
      if (error instanceof AuthRuntimeChangedError) throw error;
      return null;
    }
  }

  async forgetCachedSession(
    scope: string | null = this.sessionScope,
    storage: TokenStorage = this.storage,
  ): Promise<void> {
    if (!scope) return;
    if (scope === this.sessionScope) {
      this.localAdmissionGeneration++;
      this.setReauthenticationRequired(false);
    }
    this.revokedLocalScopes.add(scope);
    const removal = this.retainedWrites
      .catch(() => undefined)
      .then(async () => {
        await storage.removeItem(retainedLocalAccessKey(scope));
        await storage.removeItem(cachedSessionKey(scope));
        await storage.removeItem(revocationProofKey(scope));
      });
    this.retainedWrites = removal.catch(() => undefined);
    await removal;
  }

  private async rememberVerifiedUser(
    user: UserProfile,
    assertCurrent: () => void,
  ) {
    assertCurrent();
    const scope = this.sessionScope;
    if (!scope || !isCacheableSessionUser(user)) return;
    const token = await this.getAccessToken();
    assertCurrent();
    const subject = tokenSubject(token);
    if (subject && subject !== user.id) throw new AuthRuntimeChangedError();
    if (!subject) return;
    // Project only profile fields, never credentials or arbitrary response extras.
    const {
      id,
      email,
      username,
      avatar_url,
      role,
      is_active,
      is_verified,
      email_verification_required,
      passwordless_provider,
      created_at,
    } = user;
    if (email_verification_required && is_verified !== true) {
      this.localAdmissionGeneration++;
      this.revokedLocalScopes.add(scope);
    }
    const snapshot: CachedSessionProfile = {
      schema: 1,
      scope,
      verifiedAt: Date.now(),
      user: {
        id,
        email,
        username,
        avatar_url: cacheableAvatarUrl(avatar_url),
        role,
        is_active,
        is_verified,
        email_verification_required,
        passwordless_provider,
        created_at,
      },
    };
    try {
      await this.storage.setItem(
        cachedSessionKey(scope),
        JSON.stringify(snapshot),
      );
    } catch {
      /* Persistence must not fail a verified online session. */
    }
    assertCurrent();
    if (this.retainedLocalAccessEnabled) {
      const storage = this.storage;
      if (email_verification_required && is_verified !== true) {
        // A verification-only session is not authority for retained learning.
        const removal = this.retainedWrites
          .catch(() => undefined)
          .then(async () => {
            assertCurrent();
            try {
              await storage.removeItem(retainedLocalAccessKey(scope));
            } catch {
              /* The in-memory fence still denies local admission. */
            }
            assertCurrent();
            this.revokedLocalScopes.add(scope);
          });
        this.retainedWrites = removal.catch(() => undefined);
        await removal;
        return;
      }
      const write = this.retainedWrites
        .catch(() => undefined)
        .then(async () => {
          assertCurrent();
          await storage.setItem(
            retainedLocalAccessKey(scope),
            JSON.stringify({
              ...snapshot,
              subject: user.id,
              user: { ...snapshot.user, role: "user" },
            }),
          );
          assertCurrent();
          this.revokedLocalScopes.delete(scope);
        });
      this.retainedWrites = write.catch(() => undefined);
      await write.catch(() => undefined);
      assertCurrent();
    }
  }

  /**
   * Set the base URL for API requests (e.g. for Mobile)
   * Should not end with slash
   */
  setBaseUrl(url: string) {
    const normalized = url.trim();
    const next = normalized.endsWith("/")
      ? normalized.slice(0, -1)
      : normalized;
    if (next !== this.baseUrl) this.invalidateRuntime();
    this.baseUrl = next;
  }

  getBaseUrl(): string {
    return this.baseUrl;
  }

  setBackendFetch(transport: BackendFetch | null) {
    this.backendFetch = transport;
  }

  fetchBackend(url: string, options: RequestInit, signInOrigin?: string) {
    return this.backendFetch
      ? this.backendFetch(url, options, signInOrigin)
      : fetch(url, options);
  }

  setRequestHeadersProvider(provider: RequestHeadersProvider | null) {
    this.requestHeadersProvider = provider;
  }

  subscribeAccessToken(listener: AccessTokenListener): () => void {
    this.accessTokenListeners.add(listener);
    return () => {
      this.accessTokenListeners.delete(listener);
    };
  }

  private notifyAccessTokenListeners(token: string | null, renewed = false) {
    this.accessTokenListeners.forEach((listener) => {
      try {
        if (renewed) listener(token, "renewal");
        else listener(token);
      } catch {
        // Token persistence and refresh must not fail because a UI subscriber did.
      }
    });
  }

  private async applyRequestHeadersProvider(
    headers: Headers,
  ): Promise<Headers> {
    if (!this.requestHeadersProvider) {
      return headers;
    }

    const providedHeaders = new Headers(await this.requestHeadersProvider());
    providedHeaders.forEach((value, key) => {
      if (!headers.has(key)) {
        headers.set(key, value);
      }
    });
    return headers;
  }

  private async requestFetch(
    fullUrl: string,
    options: RequestInit = {},
  ): Promise<Response> {
    const generation = this.runtimeGeneration;
    const headers = await this.applyRequestHeadersProvider(
      toRequestHeaders(options.headers),
    );
    this.assertRuntime(generation);
    return this.fetchBackend(fullUrl, { ...options, headers });
  }

  private async observedFetch(
    fetchImplementation: FetchImplementation | undefined,
    fullUrl: string,
    options: RequestInit,
    retryCount: number,
  ): Promise<Response> {
    const startedAt = Date.now();
    const method = String(options.method || "GET").toUpperCase();
    const path = getObservedRequestPath(fullUrl);
    try {
      const response = await (fetchImplementation
        ? fetchImplementation(fullUrl, options)
        : this.fetchBackend(fullUrl, options));
      const rawLength = response.headers.get("content-length");
      const responseBytes = rawLength === null ? null : Number(rawLength);
      notifyApiRequestObservers({
        method,
        path,
        durationMs: Date.now() - startedAt,
        status: response.status,
        responseBytes: Number.isFinite(responseBytes) ? responseBytes : null,
        retryCount,
        errorName: null,
      });
      return response;
    } catch (error) {
      notifyApiRequestObservers({
        method,
        path,
        durationMs: Date.now() - startedAt,
        status: null,
        responseBytes: null,
        retryCount,
        errorName: error instanceof Error ? error.name : "UnknownError",
      });
      throw error;
    }
  }

  private getFullUrl(path: string): string {
    if (path.startsWith("http")) return path;
    return `${this.baseUrl}${path}`;
  }

  private publicSignupFetch(
    path:
      | "registration-status"
      | "register"
      | "security-retry"
      | "invitations/check",
    options: RequestInit,
    origin?: string,
  ): Promise<Response> {
    const pathname = `${API_BASE}/${path}`;
    if (origin === undefined)
      return this.requestFetch(this.getFullUrl(pathname), options);
    const url = new URL(origin);
    if (url.origin !== origin || !["https:", "http:"].includes(url.protocol))
      throw new Error("Invalid registration server.");
    // The selected sign-in server can differ from the active saved account.
    return this.fetchBackend(
      `${origin}${pathname}`,
      {
        ...options,
        credentials: "omit",
        redirect: "error",
        cache: "no-store",
      },
      origin,
    );
  }

  async checkSignupInvitation(
    origin: string,
    payload: components["schemas"]["SignupInvitationCheck"],
    parentSignal: AbortSignal,
  ) {
    return runWithRequestDeadline(
      async (signal) => {
        const response = await this.publicSignupFetch(
          "invitations/check",
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
            signal,
          },
          origin,
        );
        // Older servers validate the code only as part of registration.
        if (response.status !== 404 && !response.ok)
          throw await apiErrorFromResponse(
            response,
            "Invitation check failed.",
          );
        throwIfRequestAborted(signal);
      },
      15_000,
      parentSignal,
    );
  }

  async checkRegistrationStatus({
    origin,
    signal: parentSignal,
  }: {
    origin?: string;
    signal?: AbortSignal;
  } = {}): Promise<RegistrationStatus> {
    const generation = this.runtimeGeneration;
    return runWithRequestDeadline(
      async (signal) => {
        const response = await this.publicSignupFetch(
          "registration-status",
          { signal },
          origin,
        );
        if (!response.ok) {
          throw await apiErrorFromResponse(
            response,
            "Registration status unavailable.",
          );
        }
        const data: unknown = await response.json();
        if (origin === undefined) this.assertRuntime(generation);
        throwIfRequestAborted(signal);
        if (
          !isRecord(data) ||
          typeof data.registration_allowed !== "boolean" ||
          (data.turnstile_required !== undefined &&
            typeof data.turnstile_required !== "boolean")
        ) {
          throw new Error("Invalid registration status response.");
        }
        return {
          registration_allowed: data.registration_allowed,
          invite_signup_available: data.invite_signup_available === true,
          message: typeof data.message === "string" ? data.message : "",
          turnstile_required: data.turnstile_required === true,
          email_verification_required:
            data.email_verification_required === true,
          retry_after_seconds:
            typeof data.retry_after_seconds === "number" &&
            Number.isFinite(data.retry_after_seconds)
              ? Math.max(0, data.retry_after_seconds)
              : 0,
          turnstile_site_key:
            typeof data.turnstile_site_key === "string"
              ? data.turnstile_site_key
              : null,
          challenge_page_url:
            typeof data.challenge_page_url === "string"
              ? data.challenge_page_url
              : null,
        };
      },
      15_000,
      parentSignal,
    );
  }

  /**
   * Get stored access token
   */
  async getAccessToken(): Promise<string | null> {
    if (this.loginTokenWrite) await this.loginTokenWrite;
    return await this.storage.getItem(ACCESS_TOKEN_KEY);
  }

  /** Storage-only native capability projection. Never refreshes, verifies a
   * session or exposes refresh credentials. A rotating token/expiry pair is
   * unavailable until its complete write; account/runtime ABA also retires it.
   * The caller must still require current authenticated remote admission. */
  async getStoredAccessTokenProjection(): Promise<{
    accessToken: string;
    expiresAt: number;
  } | null> {
    if (this.accessTokenWrites || this.tokenClearReason) return null;
    const current = this.captureRuntimeGuard();
    const revision = this.accessTokenProjectionRevision;
    const storage = this.storage;
    const [accessToken, rawExpiry] = await Promise.all([
      storage.getItem(ACCESS_TOKEN_KEY),
      storage.getItem(TOKEN_EXPIRY_KEY),
    ]);
    const expiresAt = Number(rawExpiry);
    if (
      !current() ||
      this.accessTokenWrites ||
      this.tokenClearReason ||
      revision !== this.accessTokenProjectionRevision ||
      !accessToken ||
      !Number.isFinite(expiresAt) ||
      expiresAt <= Date.now() + 60_000
    )
      return null;
    return { accessToken, expiresAt };
  }

  async getRefreshToken(): Promise<string | null> {
    if (this.loginTokenWrite) await this.loginTokenWrite;
    const token = await this.storage.getItem(REFRESH_TOKEN_KEY);
    if (!token) {
      return null;
    }
    const trimmed = token.trim();
    return trimmed ? trimmed : null;
  }

  /**
   * Store access token and expiry
   */
  async setAccessToken(
    token: string,
    expiresIn: number,
    refreshToken?: string,
    source?: "login" | "renewal",
  ) {
    const generation = this.runtimeGeneration;
    this.accessTokenProjectionRevision++;
    this.accessTokenWrites++;
    try {
      await this.storage.setItem(ACCESS_TOKEN_KEY, token);
      this.assertRuntime(generation);
      const expiry = Date.now() + expiresIn * 1000;
      await this.storage.setItem(TOKEN_EXPIRY_KEY, expiry.toString());
      this.assertRuntime(generation);
      if (typeof refreshToken === "string" && refreshToken.trim()) {
        await this.storage.setItem(REFRESH_TOKEN_KEY, refreshToken.trim());
        this.assertRuntime(generation);
      } else if (source === "login") {
        // A cookie-only login must not inherit a previous subject's proof.
        await this.storage.removeItem(REFRESH_TOKEN_KEY);
        this.assertRuntime(generation);
      }
      this.tokenClearReason = null;
    } finally {
      this.accessTokenWrites--;
      this.accessTokenProjectionRevision++;
    }
    this.setReauthenticationRequired(false);
    this.notifyAccessTokenListeners(token, source === "renewal");
  }

  /**
   * Clear stored tokens
   */
  async clearTokens(reason: "expired" | "revoked" | "logout" = "logout") {
    if (reason === "expired") this.invalidateCredentials();
    else this.invalidateRuntime();
    const generation = this.runtimeGeneration;
    this.tokenClearReason = reason;
    this.setReauthenticationRequired(reason === "expired");
    if (reason !== "expired" && this.sessionScope)
      this.revokedLocalScopes.add(this.sessionScope);
    this.notifyAccessTokenListeners(null);
    if (reason === "expired") {
      if (this.sessionScope) {
        const proof = await this.storage.getItem(REFRESH_TOKEN_KEY);
        if (proof)
          await this.storage.setItem(
            revocationProofKey(this.sessionScope),
            proof,
          );
        try {
          await this.storage.removeItem(cachedSessionKey(this.sessionScope));
        } catch {
          // Removing online credentials must also work with synchronous storage.
        }
      }
    } else await this.forgetCachedSession().catch(() => undefined);
    this.assertRuntime(generation);
    await this.storage.removeItem(ACCESS_TOKEN_KEY);
    this.assertRuntime(generation);
    await this.storage.removeItem(TOKEN_EXPIRY_KEY);
    this.assertRuntime(generation);
    await this.storage.removeItem(REFRESH_TOKEN_KEY);
    this.assertRuntime(generation);
  }

  /**
   * Check if token is expired or about to expire (within 60s)
   */
  async isTokenExpired(): Promise<boolean> {
    const expiry = await this.storage.getItem(TOKEN_EXPIRY_KEY);
    if (!expiry) return true;
    return Date.now() >= parseInt(expiry) - 60000; // 60s buffer
  }

  /**
   * Register a new user
   */
  async register(payload: UserRegistration, origin?: string) {
    return runWithRequestDeadline(
      (signal) => this.registerInternal(payload, signal, origin),
      30_000,
    );
  }

  private async registerInternal(
    payload: UserRegistration,
    signal: AbortSignal,
    origin?: string,
  ) {
    const generation = this.runtimeGeneration;
    const response = await this.publicSignupFetch(
      "register",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal,
      },
      origin,
    );

    if (!response.ok) {
      throw await apiErrorFromResponse(response, "Registration failed.");
    }

    const data = await response.json();
    this.assertRuntime(generation);
    if (signal.aborted) throw new RequestTimeoutError();
    return data;
  }

  getEmailVerificationStatus(signal?: AbortSignal) {
    return runWithRequestDeadline(
      (ownedSignal) =>
        this.get<EmailVerificationStatus>(
          `${API_BASE}/email-verification/status`,
          { signal: ownedSignal },
        ),
      15_000,
      signal,
    );
  }

  sendEmailVerification(
    signal?: AbortSignal,
    turnstileToken: string | null = null,
  ) {
    return runWithRequestDeadline(
      (ownedSignal) =>
        this.post<EmailVerificationSent>(
          `${API_BASE}/email-verification/send`,
          { turnstile_token: turnstileToken },
          { signal: ownedSignal },
        ),
      30_000,
      signal,
    );
  }

  getSecurityRetry(signal?: AbortSignal, origin?: string) {
    return this.securityRetry(false, signal, origin);
  }

  reportSecurityFailure(signal?: AbortSignal, origin?: string) {
    return this.securityRetry(true, signal, origin);
  }

  private securityRetry(
    failed: boolean,
    signal?: AbortSignal,
    origin?: string,
  ) {
    const generation = this.runtimeGeneration;
    // This is public bootstrap, not an authenticated learning request. In
    // particular, native signup must work before a bearer exists.
    return runWithRequestDeadline(
      async (ownedSignal) => {
        const response = await this.publicSignupFetch(
          "security-retry",
          {
            method: failed ? "POST" : "GET",
            credentials: "omit",
            signal: ownedSignal,
            ...(failed
              ? {
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({ reason: "widget_failure" }),
                }
              : {}),
          },
          origin,
        );
        if (!response.ok)
          throw await apiErrorFromResponse(
            response,
            "Security check unavailable.",
          );
        const result: unknown = await response.json();
        this.assertRuntime(generation);
        throwIfRequestAborted(ownedSignal);
        if (
          !isRecord(result) ||
          typeof result.retry_after_seconds !== "number" ||
          !Number.isFinite(result.retry_after_seconds) ||
          result.retry_after_seconds < 0
        ) {
          throw new Error("Invalid security retry response.");
        }
        return { retry_after_seconds: result.retry_after_seconds };
      },
      15_000,
      signal,
    );
  }

  confirmEmailVerification(code: string, signal?: AbortSignal) {
    return runWithRequestDeadline(
      (ownedSignal) =>
        this.post<EmailVerificationConfirmed>(
          `${API_BASE}/email-verification/confirm`,
          { code },
          { signal: ownedSignal },
        ),
      15_000,
      signal,
    );
  }

  /**
   * Login with email and password
   */
  async login(email: string, password: string) {
    return runWithRequestDeadline(
      (signal) => this.loginInternal(email, password, signal),
      15_000,
    );
  }

  /** Bind a provider exchange only to its explicitly selected backend. */
  async loginWithProvider(session: ProviderSession) {
    if (
      !this.sessionScope ||
      this.tokenRefreshOwner !== "client" ||
      this.baseUrl !== session.origin ||
      tokenSubject(session.access_token) !== String(session.user_id) ||
      tokenSubject(session.refresh_token) !== String(session.user_id)
    )
      throw new AuthRuntimeChangedError();
    await this.installLoginTokens(
      session.access_token,
      session.expires_in,
      session.refresh_token,
    );
  }

  private async installLoginTokens(
    token: string,
    expiresIn: number,
    refreshToken?: string,
  ) {
    // A new login, unlike renewal, can change subjects in the selected scope.
    // Retire any older /me and do not expose a partially written login.
    this.invalidateCredentials();
    const write = this.setAccessToken(token, expiresIn, refreshToken, "login");
    this.loginTokenWrite = write;
    try {
      await write;
    } finally {
      if (this.loginTokenWrite === write) this.loginTokenWrite = null;
    }
  }

  /** Renew this owner's credentials without retiring retained local work. */
  async reauthenticate(
    email: string,
    password: string,
    expectedSubject?: string,
  ) {
    this.invalidateCredentials();
    return runWithRequestDeadline(
      (signal) => this.loginInternal(email, password, signal, expectedSubject),
      15_000,
    );
  }

  private async loginInternal(
    email: string,
    password: string,
    signal: AbortSignal,
    expectedSubject?: string,
  ) {
    const generation = this.runtimeGeneration;
    const response = await this.requestFetch(
      this.getFullUrl(`${API_BASE}/login`),
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // An owner-bound attempt must not accept another account's cookie.
        credentials: expectedSubject === undefined ? "include" : "omit",
        body: JSON.stringify({ email, password }),
        signal,
      },
    );

    if (!response.ok) {
      throw await apiErrorFromResponse(response, "Login failed.");
    }

    const data = await response.json();
    this.assertRuntime(generation);
    if (signal.aborted) throw new RequestTimeoutError();
    if (
      expectedSubject !== undefined &&
      (tokenSubject(data.access_token) !== expectedSubject ||
        tokenSubject(data.refresh_token) !== expectedSubject)
    ) {
      throw new AuthRuntimeChangedError();
    }
    await this.installLoginTokens(
      data.access_token,
      data.expires_in,
      data.refresh_token,
    );
    return data;
  }

  /**
   * Refresh the access token
   */
  async refreshAccessToken() {
    if (this.tokenRefreshOwner === "host") throw new AuthSessionExpiredError();
    if (this.refreshPromise) {
      return this.refreshPromise;
    }

    const promise = runWithRequestDeadline(
      (signal) => this.refreshAccessTokenInternal(signal),
      15_000,
    ).finally(() => {
      if (this.refreshPromise === promise) this.refreshPromise = null;
    });
    this.refreshPromise = promise;
    return promise;
  }

  private isSessionExpiredStatus(status: number): boolean {
    return status === 401 || status === 403;
  }

  private async sleep(ms: number): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, ms));
  }

  private async refreshAccessTokenInternal(signal: AbortSignal) {
    const generation = this.runtimeGeneration;
    let lastError: Error | null = null;
    const refreshToken = await this.getRefreshToken();
    this.assertRuntime(generation);

    const refreshHeaders: HeadersInit = {};
    let refreshBody: string | undefined;
    if (refreshToken) {
      refreshHeaders["Content-Type"] = "application/json";
      refreshBody = JSON.stringify({ refresh_token: refreshToken });
    }

    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        this.assertRuntime(generation);
        if (signal.aborted) throw new RequestTimeoutError();
        const response = await this.requestFetch(
          this.getFullUrl(`${API_BASE}/refresh`),
          {
            method: "POST",
            credentials: "include", // Include cookies for refresh token
            headers: refreshHeaders,
            body: refreshBody,
            signal,
          },
        );

        this.assertRuntime(generation);
        if (signal.aborted) throw new RequestTimeoutError();

        if (response.ok) {
          const data = await response.json();
          this.assertRuntime(generation);
          if (signal.aborted) throw new RequestTimeoutError();
          await this.setAccessToken(
            data.access_token,
            data.expires_in,
            data.refresh_token,
            "renewal",
          );
          return data;
        }

        if (this.isSessionExpiredStatus(response.status)) {
          if (await this.reconcileAccountDeletion(refreshToken))
            throw new AuthSessionExpiredError();
          await this.clearTokens("expired");
          throw new AuthSessionExpiredError();
        }

        if (attempt === 0) {
          await this.sleep(250);
          continue;
        }

        throw new ApiError(
          response.status,
          "Session verification unavailable",
          response,
        );
      } catch (error) {
        if (
          error instanceof AuthSessionExpiredError ||
          error instanceof AuthRuntimeChangedError ||
          signal.aborted
        ) {
          throw error;
        }

        lastError =
          error instanceof Error ? error : new Error("Refresh request failed");

        if (attempt === 0) {
          await this.sleep(250);
          continue;
        }
      }
    }

    throw lastError ?? new Error("Refresh request failed");
  }

  /**
   * Logout
   */
  async logout() {
    const fullUrl = this.getFullUrl(`${API_BASE}/logout`);
    // Revoke local display/tokens even if the logout request never reaches the server.
    const generation = this.runtimeGeneration + 1;
    await this.clearTokens();
    this.assertRuntime(generation);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15_000);
    try {
      await this.requestFetch(fullUrl, {
        method: "POST",
        credentials: "include",
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timeout);
    }
  }

  /**
   * Get current user profile
   */
  async getCurrentUser(): Promise<UserProfile | null> {
    const admission = await this.getCurrentUserWithAdmission();
    if (!admission.isCurrent()) throw new AuthRuntimeChangedError();
    return admission.user;
  }

  getCurrentUserWithAdmission(): Promise<VerifiedUserAdmission> {
    if (this.currentUserFlight?.generation === this.runtimeGeneration)
      return this.currentUserFlight.promise;
    const flight = {
      generation: this.runtimeGeneration,
      promise: Promise.resolve()
        .then(() => {
          this.assertRuntime(flight.generation);
          return runWithRequestDeadline(
            (signal) =>
              this.loadCurrentUser(signal, () => {
                if (this.currentUserFlight === flight)
                  flight.generation = this.runtimeGeneration;
              }),
            15_000,
          );
        })
        .finally(() => {
          if (this.currentUserFlight === flight) this.currentUserFlight = null;
        }),
    };
    this.currentUserFlight = flight;
    return flight.promise;
  }

  private async loadCurrentUser(
    signal: AbortSignal,
    onOwnRebind: () => void,
  ): Promise<VerifiedUserAdmission> {
    let generation = this.runtimeGeneration;
    const sourceScope = this.sessionScope;
    let selected = () => true;
    const result = (
      user: UserProfile | null,
      reboundFrom: string | null = null,
    ) => {
      const guard = this.captureRuntimeGuard();
      return {
        user,
        scope: this.sessionScope,
        reboundFrom,
        isCurrent: () => guard() && selected(),
      };
    };
    if (await this.reconcileAccountDeletion()) return result(null);
    const token = await this.getAccessToken();
    this.assertRuntime(generation);
    if (!token) {
      // The clear reason is volatile. Restore the recovery affordance after a
      // restart only for a verified retained owner, never an anonymous profile.
      const retained = await this.getRetainedCurrentUser();
      this.assertRuntime(generation);
      this.setReauthenticationRequired(
        this.tokenClearReason === "expired" || Boolean(retained),
      );
      return result(null);
    }
    const requestId = nextCapabilityRequestId();
    let response: Response;
    try {
      response = await this.authFetch(`${API_BASE}/me`, {
        signal,
        cache: "no-store",
      });
    } catch (error) {
      if (error instanceof AuthSessionExpiredError) return result(null);
      throw error;
    }
    this.assertRuntime(generation);
    if (response.status === 401 || response.status === 403) {
      await this.clearTokens(response.status === 403 ? "revoked" : "expired");
      return result(null);
    }
    if (!response.ok)
      throw await apiErrorFromResponse(
        response,
        "Session verification unavailable",
      );
    const responseUser: unknown = await response.json();
    this.assertRuntime(generation);
    if (signal.aborted) throw new RequestTimeoutError();
    if (isRecord(responseUser) && responseUser.is_active === false) {
      await this.clearTokens("revoked");
      return result(null);
    }
    const { client_capabilities, ...profile } = isRecord(responseUser)
      ? responseUser
      : {};
    const user = normalizeSessionUser(profile);
    if (!user) throw new ApiError(502, "Session verification unavailable");
    const subject = tokenSubject(token);
    if (subject && subject !== user.id) throw new AuthRuntimeChangedError();
    let reboundFrom: string | null = null;
    if (sourceScope && this.verifiedAccountResolver) {
      const initiatingGeneration = generation;
      const resolution = await this.verifiedAccountResolver({
        user,
        scope: sourceScope,
        isCurrent: () =>
          this.runtimeGeneration === initiatingGeneration && !signal.aborted,
      });
      this.assertRuntime(initiatingGeneration);
      if (signal.aborted) throw new RequestTimeoutError();
      if (resolution) {
        selected = resolution.isSelected ?? selected;
        if (!selected()) throw new AuthRuntimeChangedError();
        if (resolution.scope !== sourceScope) {
          // Only this verified operation may exchange its retired guard. Every
          // other old-runtime request remains obsolete, including A -> B -> A.
          this.setSessionScope(resolution.scope);
          generation = this.runtimeGeneration;
          onOwnRebind();
          const boundGeneration = generation;
          resolution.onScopeBound?.(
            () =>
              this.runtimeGeneration === boundGeneration &&
              !signal.aborted &&
              selected(),
          );
          this.assertRuntime(boundGeneration);
          reboundFrom = sourceScope;
        }
      }
    }
    const assertCurrent = () => {
      this.assertRuntime(generation);
      if (signal.aborted) throw new RequestTimeoutError();
      if (!selected()) throw new AuthRuntimeChangedError();
    };
    await this.rememberVerifiedUser(user, assertCurrent);
    assertCurrent();
    const admission = result(user, reboundFrom);
    return client_capabilities == null
      ? admission
      : {
          ...admission,
          capabilities: { value: client_capabilities, requestId },
        };
  }

  /**
   * Change password
   */
  async changePassword(currentPassword: string, newPassword: string) {
    const generation = this.runtimeGeneration;
    const response = await this.authFetch(`${API_BASE}/change-password`, {
      method: "POST",
      credentials: "include",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        current_password: currentPassword,
        new_password: newPassword,
      }),
    });

    if (!response.ok) {
      throw await apiErrorFromResponse(response, "Password change failed.");
    }

    const data = await response.json();
    this.assertRuntime(generation);
    await this.setAccessToken(
      data.access_token,
      data.expires_in,
      data.refresh_token,
    );
    return data;
  }

  async uploadAvatar(
    formData: FormData,
    options: { signal?: AbortSignal } = {},
  ): Promise<UserProfile> {
    const generation = this.runtimeGeneration;
    throwIfRequestAborted(options.signal);
    const response = await this.authFetch(`${API_BASE}/me/avatar`, {
      method: "POST",
      body: formData,
      signal: options.signal,
    });
    try {
      return await this.handleResponse<UserProfile>(response);
    } finally {
      // Headers may arrive in A while the JSON body completes after A -> B -> A.
      this.assertRuntime(generation);
      throwIfRequestAborted(options.signal);
    }
  }

  /**
   * Fetch with automatic token refresh
   */
  async authFetch(
    url: string,
    options: ApiRequestInit = {},
    fetchImplementation?: FetchImplementation,
  ) {
    const {
      mutationNotification = "auto",
      contentProgressMutation,
      isCurrent,
      ...requestOptions
    } = options;
    const generation = this.runtimeGeneration;
    const hostOwnsToken = this.tokenRefreshOwner === "host";
    const mutationScope = this.sessionScope;
    const assertRequestCurrent = () => {
      this.assertRuntime(generation);
      throwIfRequestAborted(requestOptions.signal);
      if (isCurrent && !isCurrent()) throw new AuthRuntimeChangedError();
    };
    const notifyMutation = async (response: Response) => {
      if (mutationNotification === "none") return;
      if (!/^(POST|PUT|PATCH|DELETE)$/i.test(requestOptions.method ?? "GET"))
        return;
      if (
        response.ok &&
        !response.headers.get("content-type")?.includes("text/event-stream")
      ) {
        // Only the opted-in progress endpoint may project confirmation fields.
        // Preserve the raw response for its caller and never publish an old
        // account activation's body after A -> B -> A.
        let confirmation: unknown;
        if (
          contentProgressMutation &&
          /^(?:PUT \/api\/content\/progress|POST \/api\/content\/progress\/(?:replay|sync))$/.test(
            `${(requestOptions.method ?? "GET").toUpperCase()} ${getObservedRequestPath(url)}`,
          ) &&
          typeof response.clone === "function"
        ) {
          try {
            confirmation = await response.clone().json();
          } catch {
            /* An unreadable projection cannot fail a committed write. */
          }
        }
        publishApiMutation(
          mutationScope,
          requestOptions.method ?? "GET",
          url,
          contentProgressMutation,
          generation === this.runtimeGeneration &&
            !requestOptions.signal?.aborted
            ? confirmation
            : undefined,
        );
      }
    };
    assertRequestCurrent();
    let token = await this.getAccessToken();
    assertRequestCurrent();
    // A native PDF host can admit retained local data with no network bearer.
    // Do not send anonymous requests/cookies or turn their 401 into a content
    // withdrawal. Tokenless Local-Only has no renewal handler and stays valid.
    if (
      !token &&
      ((hostOwnsToken && this.hostTokenRefreshHandler) ||
        (!hostOwnsToken &&
          this.retainedLocalAccessEnabled &&
          this.sessionScope))
    ) {
      throw new ApiError(503, "Network credentials unavailable");
    }

    // Try to refresh if expired
    const expired = await this.isTokenExpired();
    assertRequestCurrent();
    if (expired && token && !hostOwnsToken) {
      await this.refreshAccessToken();
      assertRequestCurrent();
      token = await this.getAccessToken();
    }

    assertRequestCurrent();

    const headers = await this.applyRequestHeadersProvider(
      toRequestHeaders(requestOptions.headers),
    );
    assertRequestCurrent();
    if (token) {
      headers.set("Authorization", `Bearer ${token}`);
    }

    // Reuse the same action key if authentication renews and retries this request.
    if (
      /^POST$/i.test(requestOptions.method ?? "GET") &&
      !headers.has("Idempotency-Key")
    )
      headers.set("Idempotency-Key", createUsageIdempotencyKey());
    const fullUrl = this.getFullUrl(url);
    assertRequestCurrent();
    const response = await this.observedFetch(
      fetchImplementation,
      fullUrl,
      {
        ...requestOptions,
        headers,
        ...(hostOwnsToken ? { credentials: "omit" as const } : {}),
      },
      0,
    );
    // The server can commit while this device switches accounts. Clear the
    // captured scope, never the newly active account, even if its UI result is obsolete.
    await notifyMutation(response);
    this.assertRuntime(generation);
    if (
      response.status === 403 &&
      this.accountDeletionHandler &&
      typeof response.clone === "function"
    ) {
      const body = await response
        .clone()
        .json()
        .catch(() => null);
      if (
        body?.error === "auth.account.deleted" &&
        (await this.reconcileAccountDeletion(token))
      )
        throw new AuthSessionExpiredError();
    }

    // A native host can renew without tearing down the caller's read model.
    // One request retries once; the host bridge owns coalescing and its deadline.
    if (
      response.status === 401 &&
      token &&
      hostOwnsToken &&
      this.hostTokenRefreshHandler
    ) {
      assertRequestCurrent();
      await this.hostTokenRefreshHandler(token);
      assertRequestCurrent();
      const nextToken = await this.getAccessToken();
      assertRequestCurrent();
      if (!nextToken) return response;
      headers.set("Authorization", `Bearer ${nextToken}`);
      assertRequestCurrent();
      const retried = await this.observedFetch(
        fetchImplementation,
        fullUrl,
        {
          ...requestOptions,
          headers,
          credentials: "omit",
        },
        1,
      );
      await notifyMutation(retried);
      this.assertRuntime(generation);
      return retried;
    }

    // If 401 and we have a token, try refresh once
    if (response.status === 401 && token && !hostOwnsToken) {
      // A failed refresh throws its transient error, not the original 401.
      assertRequestCurrent();
      await this.refreshAccessToken();
      assertRequestCurrent();
      token = await this.getAccessToken();
      assertRequestCurrent();
      if (token) {
        headers.set("Authorization", `Bearer ${token}`);
      } else {
        headers.delete("Authorization");
      }
      assertRequestCurrent();
      const retried = await this.observedFetch(
        fetchImplementation,
        fullUrl,
        { ...requestOptions, headers },
        1,
      );
      await notifyMutation(retried);
      this.assertRuntime(generation);
      if (retried.status === 401) {
        await this.clearTokens("expired");
        throw new AuthSessionExpiredError();
      }
      return retried;
    }

    return response;
  }

  /**
   * Handle response and extract JSON data with error handling
   */
  private async handleResponse<T>(response: Response): Promise<T> {
    if (!response.ok) {
      throw await apiErrorFromResponse(
        response,
        `Request failed with status ${response.status}.`,
      );
    }

    const contentType = response.headers.get("content-type");
    if (contentType?.includes("application/json")) {
      return response.json();
    }

    // For non-JSON responses, return empty object
    return {} as T;
  }

  /**
   * GET request with automatic JSON parsing
   */
  async get<T = any>(url: string, options?: RequestInit): Promise<T> {
    const response = await this.authFetch(url, {
      ...options,
      method: "GET",
    });
    return this.handleResponse<T>(response);
  }

  /**
   * POST request with automatic JSON parsing
   */
  async post<T = any>(
    url: string,
    data?: any,
    options?: ApiRequestInit,
  ): Promise<T> {
    const headers = toRequestHeaders(options?.headers);
    if (!headers.has("Content-Type")) {
      headers.set("Content-Type", "application/json");
    }

    const response = await this.authFetch(url, {
      ...options,
      method: "POST",
      headers,
      body: data !== undefined ? JSON.stringify(data) : undefined,
    });
    return this.handleResponse<T>(response);
  }

  /**
   * POST multipart form data without overriding the runtime-owned boundary.
   */
  async postForm<T = any>(
    url: string,
    formData: FormData,
    options?: ApiRequestInit,
  ): Promise<T> {
    const response = await this.authFetch(url, {
      ...options,
      method: "POST",
      body: formData,
    });
    return this.handleResponse<T>(response);
  }

  /**
   * PUT request with automatic JSON parsing
   */
  async put<T = any>(
    url: string,
    data?: any,
    options?: ApiRequestInit,
  ): Promise<T> {
    const headers = toRequestHeaders(options?.headers);
    if (!headers.has("Content-Type")) {
      headers.set("Content-Type", "application/json");
    }

    const response = await this.authFetch(url, {
      ...options,
      method: "PUT",
      headers,
      body: data !== undefined ? JSON.stringify(data) : undefined,
    });
    return this.handleResponse<T>(response);
  }

  async putForm<T = any>(
    url: string,
    formData: FormData,
    options?: RequestInit,
  ): Promise<T> {
    const response = await this.authFetch(url, {
      ...options,
      method: "PUT",
      body: formData,
    });
    return this.handleResponse<T>(response);
  }

  /**
   * DELETE request with automatic JSON parsing
   */
  async delete<T = any>(url: string, options?: RequestInit): Promise<T> {
    const response = await this.authFetch(url, {
      ...options,
      method: "DELETE",
    });
    return this.handleResponse<T>(response);
  }

  /**
   * PATCH request with automatic JSON parsing
   */
  async patch<T = any>(
    url: string,
    data?: any,
    options?: RequestInit,
  ): Promise<T> {
    const headers = toRequestHeaders(options?.headers);
    if (!headers.has("Content-Type")) {
      headers.set("Content-Type", "application/json");
    }

    const response = await this.authFetch(url, {
      ...options,
      method: "PATCH",
      headers,
      body: data !== undefined ? JSON.stringify(data) : undefined,
    });
    return this.handleResponse<T>(response);
  }

  /**
   * GET request with timeout
   */
  async getWithTimeout<T = any>(
    url: string,
    timeoutMs: number,
    options?: RequestInit,
  ): Promise<T> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);

    try {
      return await this.get<T>(url, {
        ...options,
        signal: controller.signal,
      });
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") {
        throw new ApiError(408, "The request timed out.", undefined, {
          code: "network.timeout",
          params: { timeoutMs },
          retryable: true,
        });
      }
      throw error;
    } finally {
      clearTimeout(timeout);
    }
  }

  /**
   * POST request with timeout
   */
  async postWithTimeout<T = any>(
    url: string,
    data: any,
    timeoutMs: number,
    options?: RequestInit,
  ): Promise<T> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);

    try {
      return await this.post<T>(url, data, {
        ...options,
        signal: controller.signal,
      });
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") {
        throw new ApiError(408, "The request timed out.", undefined, {
          code: "network.timeout",
          params: { timeoutMs },
          retryable: true,
        });
      }
      throw error;
    } finally {
      clearTimeout(timeout);
    }
  }
}

/**
 * Custom API Error class
 */
export class ApiError extends Error {
  public readonly status: number;
  public readonly response?: Response;
  public readonly code: string;
  public readonly params: Readonly<Record<string, unknown>>;
  public readonly retryable: boolean;
  public readonly requestId?: string;
  /** @deprecated Use params. */
  public readonly details: Readonly<Record<string, unknown>>;

  constructor(
    status: number,
    message: string,
    response?: Response,
    metadata: ApiErrorMetadata = {
      code: "request.failed",
      params: EMPTY_ERROR_PARAMS,
      retryable: false,
    },
  ) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.response = response;
    this.code = normalizeApiErrorCode(metadata.code);
    this.params = metadata.params;
    this.retryable = metadata.retryable;
    this.requestId = metadata.requestId;
    this.details = metadata.params;

    // Maintains proper stack trace for where our error was thrown (only available on V8)
    if (Error.captureStackTrace) {
      Error.captureStackTrace(this, ApiError);
    }
  }

  /**
   * Check if error is a specific HTTP status
   */
  is(status: number): boolean {
    return this.status === status;
  }

  /**
   * Check if error is a client error (4xx)
   */
  isClientError(): boolean {
    return this.status >= 400 && this.status < 500;
  }

  /**
   * Check if error is a server error (5xx)
   */
  isServerError(): boolean {
    return this.status >= 500 && this.status < 600;
  }
}

// Export a singleton for default web usage
export const authService = new AuthService();
export const authFetch: AuthService["authFetch"] =
  authService.authFetch.bind(authService);

// Preserve generic request signatures even in consumers without strictBindCallApply.
export const apiGet: AuthService["get"] = authService.get.bind(authService);
export const apiPost: AuthService["post"] = authService.post.bind(authService);
export const apiPostForm: AuthService["postForm"] =
  authService.postForm.bind(authService);
export const apiPut: AuthService["put"] = authService.put.bind(authService);
export const apiPutForm: AuthService["putForm"] =
  authService.putForm.bind(authService);
export const apiDelete: AuthService["delete"] =
  authService.delete.bind(authService);
export const apiPatch: AuthService["patch"] =
  authService.patch.bind(authService);
