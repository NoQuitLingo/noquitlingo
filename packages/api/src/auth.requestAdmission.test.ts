import { afterEach, describe, expect, it, vi } from "vitest";
import { AuthRuntimeChangedError, AuthService } from "./auth";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function session() {
  const values = new Map([
    ["access_token", "test-access"],
    ["refresh_token", "test-refresh"],
    ["token_expiry", String(Date.now() + 3_600_000)],
  ]);
  const storage = {
    getItem: (key: string): string | null | Promise<string | null> =>
      values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
    removeItem: (key: string) => {
      values.delete(key);
    },
  };
  const service = new AuthService(storage);
  service.setBaseUrl("https://lookup.invalid");
  return { service, storage };
}

const operations = [
  {
    name: "dictionary GET",
    url: "/api/dictionary/sources/lookup/admission%20test%20selection",
    method: "GET",
  },
  {
    name: "explanation POST",
    url: "/api/dictionary/explain-selection",
    method: "POST",
    body: JSON.stringify({ text: "admission test selection", stage: "brief" }),
  },
];

afterEach(() => vi.unstubAllGlobals());

describe("operation-owned request admission", () => {
  it.each(operations)(
    "does not send $name after authority expires during a credential wait",
    async ({ url, method, body }) => {
      const { service, storage } = session();
      const entered = deferred<void>();
      const token = deferred<string | null>();
      const getItem = storage.getItem;
      storage.getItem = (key) => {
        if (key !== "access_token") return getItem(key);
        entered.resolve();
        return token.promise;
      };
      const fetch = vi.fn();
      vi.stubGlobal("fetch", fetch);
      let admitted = true;
      const request = service.authFetch(url, {
        method,
        body,
        isCurrent: () => admitted,
        mutationNotification: "none",
      });
      const result = request.catch((error) => error);
      await entered.promise;
      admitted = false;
      token.resolve("test-access");
      expect(await result).toBeInstanceOf(AuthRuntimeChangedError);
      expect(fetch).not.toHaveBeenCalled();
    },
  );

  it.each(operations)(
    "does not replay $name after authority expires during a 401 refresh",
    async ({ url, method, body }) => {
      const { service } = session();
      const entered = deferred<void>();
      const refreshed = deferred<Response>();
      const fetch = vi.fn((input: RequestInfo | URL, _init?: RequestInit) => {
        if (String(input).endsWith("/api/auth/refresh")) {
          entered.resolve();
          return refreshed.promise;
        }
        return Promise.resolve(new Response(null, { status: 401 }));
      });
      vi.stubGlobal("fetch", fetch);
      let admitted = true;
      const result = service
        .authFetch(url, {
          method,
          body,
          isCurrent: () => admitted,
          mutationNotification: "none",
        })
        .catch((error) => error);
      await entered.promise;
      admitted = false;
      refreshed.resolve(
        Response.json({
          access_token: "renewed-test-access",
          expires_in: 3600,
        }),
      );
      expect(await result).toBeInstanceOf(AuthRuntimeChangedError);
      expect(fetch.mock.calls.map(([input]) => String(input))).toEqual([
        `https://lookup.invalid${url}`,
        "https://lookup.invalid/api/auth/refresh",
      ]);
      expect(fetch.mock.calls[0][1]).not.toHaveProperty("isCurrent");
    },
  );

  it.each(["retired", "aborted"])(
    "does not initiate refresh for a %s operation",
    async (reason) => {
      const { service } = session();
      const controller = new AbortController();
      let admitted = true;
      const fetch = vi.fn(async () => {
        if (reason === "retired") admitted = false;
        else controller.abort();
        return new Response(null, { status: 401 });
      });
      vi.stubGlobal("fetch", fetch);
      const result = service
        .authFetch(operations[0].url, {
          isCurrent: () => admitted,
          signal: controller.signal,
        })
        .catch((error) => error);
      expect(await result).toMatchObject({
        name: reason === "retired" ? "AuthRuntimeChangedError" : "AbortError",
      });
      expect(fetch).toHaveBeenCalledTimes(1);
    },
  );
});
