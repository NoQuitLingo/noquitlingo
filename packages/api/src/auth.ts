import { TokenStorage, localStorageAdapter } from "./storage";

const API_BASE = "/api/auth";
export const MAX_AVATAR_FILE_BYTES = 5 * 1024 * 1024;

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
  created_at: string;
}
const ACCESS_TOKEN_KEY = "access_token";
const TOKEN_EXPIRY_KEY = "token_expiry";
const REFRESH_TOKEN_KEY = "refresh_token";
type RequestHeadersProvider = () => HeadersInit | Promise<HeadersInit>;
export type AccessTokenListener = (token: string | null) => void;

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
    return new URL(url, "http://lumoralingo.local").pathname;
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

const getErrorMessageFromPayload = (
  payload: unknown,
  fallback: string,
): { message: string; details?: unknown } => {
  if (!payload || typeof payload !== "object") {
    return { message: fallback };
  }

  const errorPayload = payload as Record<string, unknown>;
  const detail = errorPayload.detail;
  const message = errorPayload.message;

  if (typeof detail === "string" && detail.trim()) {
    return { message: detail, details: detail };
  }

  if (detail && typeof detail === "object") {
    const detailRecord = detail as Record<string, unknown>;
    const detailMessage = detailRecord.message;
    if (typeof detailMessage === "string" && detailMessage.trim()) {
      return { message: detailMessage, details: detail };
    }
    if (typeof message === "string" && message.trim()) {
      return { message, details: detail };
    }
    return { message: fallback, details: detail };
  }

  if (typeof message === "string" && message.trim()) {
    return { message, details: payload };
  }

  return { message: fallback, details: payload };
};

function toRequestHeaders(headers?: HeadersInit): Headers {
  return new Headers(headers || {});
}

export type FetchImplementation = (
  input: RequestInfo | URL,
  init?: RequestInit,
) => Promise<Response>;

export class AuthService {
  private storage: TokenStorage;
  private baseUrl: string = "";
  private refreshPromise: Promise<any> | null = null;
  private requestHeadersProvider: RequestHeadersProvider | null = null;
  private accessTokenListeners = new Set<AccessTokenListener>();

  constructor(storage: TokenStorage = localStorageAdapter) {
    this.storage = storage;
  }

  /**
   * Set the storage adapter (e.g. for React Native)
   */
  setStorage(storage: TokenStorage) {
    this.storage = storage;
  }

  /**
   * Set the base URL for API requests (e.g. for Mobile)
   * Should not end with slash
   */
  setBaseUrl(url: string) {
    const normalized = url.trim();
    this.baseUrl = normalized.endsWith("/")
      ? normalized.slice(0, -1)
      : normalized;
  }

  getBaseUrl(): string {
    return this.baseUrl;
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

  private notifyAccessTokenListeners(token: string | null) {
    this.accessTokenListeners.forEach((listener) => {
      try {
        listener(token);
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

  private async observedFetch(
    fetchImplementation: FetchImplementation,
    fullUrl: string,
    options: RequestInit,
    retryCount: number,
  ): Promise<Response> {
    const startedAt = Date.now();
    const method = String(options.method || "GET").toUpperCase();
    const path = getObservedRequestPath(fullUrl);
    try {
      const response = await fetchImplementation(fullUrl, options);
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

  /**
   * Check if registration is allowed on this server
   */
  async checkRegistrationStatus() {
    try {
      const response = await fetch(
        this.getFullUrl(`${API_BASE}/registration-status`),
      );
      if (!response.ok) return { registration_allowed: true };
      return await response.json();
    } catch {
      return { registration_allowed: true };
    }
  }

  /**
   * Get stored access token
   */
  async getAccessToken(): Promise<string | null> {
    return await this.storage.getItem(ACCESS_TOKEN_KEY);
  }

  async getRefreshToken(): Promise<string | null> {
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
  ) {
    await this.storage.setItem(ACCESS_TOKEN_KEY, token);
    const expiry = Date.now() + expiresIn * 1000;
    await this.storage.setItem(TOKEN_EXPIRY_KEY, expiry.toString());
    if (typeof refreshToken === "string" && refreshToken.trim()) {
      await this.storage.setItem(REFRESH_TOKEN_KEY, refreshToken.trim());
    }
    this.notifyAccessTokenListeners(token);
  }

  /**
   * Clear stored tokens
   */
  async clearTokens() {
    await this.storage.removeItem(ACCESS_TOKEN_KEY);
    await this.storage.removeItem(TOKEN_EXPIRY_KEY);
    await this.storage.removeItem(REFRESH_TOKEN_KEY);
    this.notifyAccessTokenListeners(null);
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
  async register(
    email: string,
    password: string,
    username: string | null = null,
  ) {
    const response = await fetch(this.getFullUrl(`${API_BASE}/register`), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password, username }),
    });

    if (!response.ok) {
      const error = await response.json();
      throw new Error(error.detail || "Registration failed");
    }

    return await response.json();
  }

  /**
   * Login with email and password
   */
  async login(email: string, password: string) {
    const response = await fetch(this.getFullUrl(`${API_BASE}/login`), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "include", // Include cookies for refresh token
      body: JSON.stringify({ email, password }),
    });

    if (!response.ok) {
      const error = await response.json();
      throw new Error(error.detail || "Login failed");
    }

    const data = await response.json();
    await this.setAccessToken(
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
    if (this.refreshPromise) {
      return this.refreshPromise;
    }

    this.refreshPromise = this.refreshAccessTokenInternal().finally(() => {
      this.refreshPromise = null;
    });

    return this.refreshPromise;
  }

  private isSessionExpiredStatus(status: number): boolean {
    return status === 401 || status === 403;
  }

  private async sleep(ms: number): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, ms));
  }

  private async refreshAccessTokenInternal() {
    let lastError: Error | null = null;
    const refreshToken = await this.getRefreshToken();

    const refreshHeaders: HeadersInit = {};
    let refreshBody: string | undefined;
    if (refreshToken) {
      refreshHeaders["Content-Type"] = "application/json";
      refreshBody = JSON.stringify({ refresh_token: refreshToken });
    }

    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const response = await fetch(this.getFullUrl(`${API_BASE}/refresh`), {
          method: "POST",
          credentials: "include", // Include cookies for refresh token
          headers: refreshHeaders,
          body: refreshBody,
        });

        if (response.ok) {
          const data = await response.json();
          await this.setAccessToken(
            data.access_token,
            data.expires_in,
            data.refresh_token,
          );
          return data;
        }

        if (this.isSessionExpiredStatus(response.status)) {
          await this.clearTokens();
          throw new Error("Session expired");
        }

        if (attempt === 0) {
          await this.sleep(250);
          continue;
        }

        throw new Error(`Refresh failed (${response.status})`);
      } catch (error) {
        if (error instanceof Error && error.message === "Session expired") {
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
    try {
      await fetch(this.getFullUrl(`${API_BASE}/logout`), {
        method: "POST",
        credentials: "include",
      });
    } finally {
      await this.clearTokens();
    }
  }

  /**
   * Get current user profile
   */
  async getCurrentUser(): Promise<UserProfile | null> {
    let token = await this.getAccessToken();

    // 1. Proactive check
    if (!token) return null;

    // 2. Proactive Refresh
    if (await this.isTokenExpired()) {
      try {
        await this.refreshAccessToken();
        token = await this.getAccessToken();
      } catch {
        return null;
      }
    }

    // 3. Make the request
    const response = await fetch(this.getFullUrl(`${API_BASE}/me`), {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    });

    if (!response.ok) {
      if (response.status === 401) {
        // 4. Reactive Retry
        try {
          await this.refreshAccessToken();
          return await this.getCurrentUser(); // Recurse once
        } catch {
          return null;
        }
      }
      return null;
    }

    return await response.json();
  }

  /**
   * Change password
   */
  async changePassword(currentPassword: string, newPassword: string) {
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
      const error = await response.json();
      throw new Error(error.detail || "Password change failed");
    }

    const data = await response.json();
    await this.setAccessToken(
      data.access_token,
      data.expires_in,
      data.refresh_token,
    );
    return data;
  }

  async uploadAvatar(formData: FormData): Promise<UserProfile> {
    const response = await this.authFetch(`${API_BASE}/me/avatar`, {
      method: "POST",
      body: formData,
    });
    return this.handleResponse<UserProfile>(response);
  }

  /**
   * Fetch with automatic token refresh
   */
  async authFetch(
    url: string,
    options: RequestInit = {},
    fetchImplementation: FetchImplementation = globalThis.fetch,
  ) {
    let token = await this.getAccessToken();

    // Try to refresh if expired
    if ((await this.isTokenExpired()) && token) {
      try {
        await this.refreshAccessToken();
        token = await this.getAccessToken();
      } catch {
        token = null;
      }
    }

    const headers = await this.applyRequestHeadersProvider(
      toRequestHeaders(options.headers),
    );
    if (token) {
      headers.set("Authorization", `Bearer ${token}`);
    }

    const fullUrl = this.getFullUrl(url);
    const response = await this.observedFetch(
      fetchImplementation,
      fullUrl,
      {
        ...options,
        headers,
      },
      0,
    );

    // If 401 and we have a token, try refresh once
    if (response.status === 401 && token) {
      try {
        await this.refreshAccessToken();
        token = await this.getAccessToken();
        if (token) {
          headers.set("Authorization", `Bearer ${token}`);
        } else {
          headers.delete("Authorization");
        }
        return await this.observedFetch(
          fetchImplementation,
          fullUrl,
          { ...options, headers },
          1,
        );
      } catch {
        // Refresh failed
      }
    }

    return response;
  }

  /**
   * Handle response and extract JSON data with error handling
   */
  private async handleResponse<T>(response: Response): Promise<T> {
    if (!response.ok) {
      const contentType = response.headers.get("content-type");
      let errorMessage = `Request failed with status ${response.status}`;
      let errorDetails: unknown;

      if (contentType?.includes("application/json")) {
        try {
          const error = await response.json();
          const parsed = getErrorMessageFromPayload(error, errorMessage);
          errorMessage = parsed.message;
          errorDetails = parsed.details;
        } catch {
          // Failed to parse error JSON
        }
      }

      throw new ApiError(response.status, errorMessage, response, errorDetails);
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
    options?: RequestInit,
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
   * PUT request with automatic JSON parsing
   */
  async put<T = any>(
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
        throw new ApiError(408, `Request timeout after ${timeoutMs}ms`);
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
        throw new ApiError(408, `Request timeout after ${timeoutMs}ms`);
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
  public readonly details?: unknown;

  constructor(
    status: number,
    message: string,
    response?: Response,
    details?: unknown,
  ) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.response = response;
    this.details = details;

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
export const authFetch = authService.authFetch.bind(authService);

// Export convenience methods
export const apiGet = authService.get.bind(authService);
export const apiPost = authService.post.bind(authService);
export const apiPut = authService.put.bind(authService);
export const apiPutForm = authService.putForm.bind(authService);
export const apiDelete = authService.delete.bind(authService);
export const apiPatch = authService.patch.bind(authService);
