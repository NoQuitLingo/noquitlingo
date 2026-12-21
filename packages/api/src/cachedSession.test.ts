import { afterEach, describe, expect, it, vi } from "vitest";
import type { components } from "./schema";
import {
  AuthRuntimeChangedError,
  AuthService,
  AuthSessionExpiredError,
  type UserProfile,
} from "./auth";
import {
  CACHED_SESSION_LEASE_MS,
  cachedSessionKey,
  restoreCachedSession,
} from "./cachedSession";

const scopeA = '["https://backend.test/deployment-a","account-a"]';
const scopeB = '["https://backend.test/deployment-a","account-b"]';
const profile: UserProfile = {
  id: "user-a",
  email: "a@example.test",
  username: "Alice",
  avatar_url: "/api/auth/avatars/avatar-v1",
  role: "user",
  is_active: true,
  created_at: "2026-01-01T00:00:00Z",
};
const jwt = (subject: string) =>
  `header.${btoa(JSON.stringify({ sub: subject })).replace(/=/g, "")}.signature`;
const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { "Content-Type": "application/json" },
  });
const rotated = () =>
  json({
    access_token: jwt(profile.id),
    expires_in: 900,
    refresh_token: "rotated-refresh",
  });
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
async function setup() {
  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
    removeItem: (key: string) => {
      values.delete(key);
    },
  };
  const service = new AuthService(storage);
  service.setBaseUrl("https://backend.test/deployment-a");
  service.setSessionScope(scopeA);
  await service.setAccessToken(jwt(profile.id), 900, "refresh-a");
  return { service, storage, values };
}
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("scoped cached session lease", () => {
  it("normalizes the actual backend's integer ID before publishing and restoring a session", async () => {
    const { service, values } = await setup();
    await service.setAccessToken(jwt("42"), 900, "refresh-numeric");
    const wire: components["schemas"]["CurrentUserResponse"] = {
      ...profile,
      id: 42,
      is_verified: true,
      client_capabilities: {
        schema_version: 1,
        backend_version: null,
        features: {},
      },
    };
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(json(wire)));
    const admission = await service.getCurrentUserWithAdmission();
    expect(admission.capabilities?.value).toEqual(wire.client_capabilities);
    expect(admission.user).toEqual({
      ...profile,
      id: "42",
      is_verified: true,
    });
    expect((await service.getCachedCurrentUser())?.user).toMatchObject({
      id: "42",
      is_verified: true,
    });
    const snapshot = JSON.parse(values.get(cachedSessionKey(scopeA))!);
    expect(snapshot.user).not.toHaveProperty("client_capabilities");
    // Storage retains one strict representation; accepting the wire shape must
    // not make noncanonical or foreign disk records eligible for display.
    snapshot.user.id = 42;
    expect(
      restoreCachedSession(JSON.stringify(snapshot), scopeA, jwt("42")),
    ).toBeNull();
    expect(
      restoreCachedSession(
        values.get(cachedSessionKey(scopeA))!,
        scopeA,
        jwt("43"),
      ),
    ).toBeNull();
  });

  it.each([0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, null, {}, []])(
    "does not grant a session for an invalid numeric wire identity %j",
    async (id) => {
      const { service } = await setup();
      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue(json({ ...profile, id })),
      );
      await expect(service.getCurrentUser()).rejects.toMatchObject({
        status: 502,
      });
      expect(await service.getCachedCurrentUser()).toBeNull();
    },
  );

  it("bounds /me and never persists a late profile after the verification deadline", async () => {
    vi.useFakeTimers();
    const { service, values } = await setup();
    const response = deferred<Response>();
    vi.stubGlobal("fetch", vi.fn().mockReturnValue(response.promise));
    const pending = expect(service.getCurrentUser()).rejects.toMatchObject({
      code: "network.timeout",
    });
    await vi.advanceTimersByTimeAsync(15_000);
    await pending;
    response.resolve(json(profile));
    await vi.advanceTimersByTimeAsync(1);
    expect(values.has(cachedSessionKey(scopeA))).toBe(false);
    expect(await service.getAccessToken()).toBe(jwt(profile.id));
  });

  it("releases a timed-out shared refresh so a subsequent foreground request can retry", async () => {
    vi.useFakeTimers();
    const { service } = await setup();
    const response = deferred<Response>();
    const fetcher = vi
      .fn()
      .mockReturnValueOnce(response.promise)
      .mockImplementation(async () => rotated());
    vi.stubGlobal("fetch", fetcher);
    const failed = expect(service.refreshAccessToken()).rejects.toMatchObject({
      code: "network.timeout",
    });
    await vi.advanceTimersByTimeAsync(15_000);
    await failed;
    await service.refreshAccessToken();
    response.resolve(json({ access_token: "late-token", expires_in: 900 }));
    await vi.advanceTimersByTimeAsync(1);
    expect(await service.getAccessToken()).toBe(jwt(profile.id));
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("restores only a verified, unexpired scope with the same token subject", async () => {
    const { service, values } = await setup();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(json(profile)));
    expect(await service.getCurrentUser()).toEqual(profile);
    const snapshot = await service.getCachedCurrentUser();
    expect(snapshot?.user).toEqual(profile);
    const raw = values.get(cachedSessionKey(scopeA))!;
    const at = snapshot!.verifiedAt;
    expect(restoreCachedSession(raw, scopeB, jwt(profile.id), at)).toBeNull();
    expect(restoreCachedSession(raw, scopeA, jwt("user-b"), at)).toBeNull();
    expect(restoreCachedSession(raw, scopeA, null, at)).toBeNull();
    expect(restoreCachedSession(raw, scopeA, "not-a-jwt", at)).toBeNull();
    expect(
      restoreCachedSession(raw, scopeA, jwt(profile.id), at - 1),
    ).toBeNull();
    expect(
      restoreCachedSession(
        raw,
        scopeA,
        jwt(profile.id),
        at + CACHED_SESSION_LEASE_MS,
      ),
    ).toBeNull();
    expect(
      restoreCachedSession(
        raw,
        scopeA,
        jwt(profile.id),
        at + CACHED_SESSION_LEASE_MS - 1,
      ),
    ).not.toBeNull();
    expect(raw).not.toContain("refresh-a");
    expect(raw).not.toContain(jwt(profile.id));
  });

  it("does not persist signed avatar URLs or arbitrary response fields", async () => {
    const { service, values } = await setup();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        json({
          ...profile,
          avatar_url: "/api/avatar?access_token=secret",
          arbitrary: "private-extra",
        }),
      ),
    );
    await service.getCurrentUser();
    expect((await service.getCachedCurrentUser())?.user.avatar_url).toBeNull();
    const raw = values.get(cachedSessionKey(scopeA))!;
    expect(raw).not.toContain("secret");
    expect(raw).not.toContain("private-extra");
  });

  it("does not treat a temporary /me failure as an expired session or renew its lease", async () => {
    const { service, values } = await setup();
    const request = vi
      .fn()
      .mockResolvedValueOnce(json(profile))
      .mockResolvedValueOnce(json({}, 503));
    vi.stubGlobal("fetch", request);
    await service.getCurrentUser();
    const raw = values.get(cachedSessionKey(scopeA));
    await expect(service.getCurrentUser()).rejects.toMatchObject({
      status: 503,
    });
    expect(values.get(cachedSessionKey(scopeA))).toBe(raw);
    expect(await service.getAccessToken()).toBe(jwt(profile.id));
  });

  it("does not grant a lease for a malformed profile", async () => {
    const { service } = await setup();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(json({ id: profile.id })));
    await expect(service.getCurrentUser()).rejects.toMatchObject({
      status: 502,
    });
    expect(await service.getCachedCurrentUser()).toBeNull();
  });

  it.each([401, 403])(
    "removes the lease on confirmed refresh status %s",
    async (status) => {
      const { service, values } = await setup();
      vi.stubGlobal(
        "fetch",
        vi
          .fn()
          .mockResolvedValueOnce(json(profile))
          .mockResolvedValueOnce(json({}, 401))
          .mockResolvedValueOnce(json({}, status)),
      );
      await service.getCurrentUser();
      expect(await service.getCurrentUser()).toBeNull();
      expect(await service.getAccessToken()).toBeNull();
      expect(values.has(cachedSessionKey(scopeA))).toBe(false);
    },
  );

  it("retries a rejected /me exactly once without recursive profile calls", async () => {
    const { service } = await setup();
    const request = vi
      .fn()
      .mockResolvedValueOnce(json({}, 401))
      .mockResolvedValueOnce(rotated())
      .mockResolvedValueOnce(json({}, 401));
    vi.stubGlobal("fetch", request);
    expect(await service.getCurrentUser()).toBeNull();
    expect(request).toHaveBeenCalledTimes(3);
    expect(request.mock.calls.map(([url]) => url)).toEqual([
      "https://backend.test/deployment-a/api/auth/me",
      "https://backend.test/deployment-a/api/auth/refresh",
      "https://backend.test/deployment-a/api/auth/me",
    ]);
  });

  it("surfaces refresh outage as transient instead of returning the preceding 401", async () => {
    const { service } = await setup();
    const request = vi
      .fn()
      .mockResolvedValueOnce(json({}, 401))
      .mockImplementation(() => Promise.resolve(json({}, 503)));
    vi.stubGlobal("fetch", request);
    await expect(
      service.authFetch("/api/content/continue"),
    ).rejects.toMatchObject({ status: 503 });
    expect(await service.getAccessToken()).toBe(jwt(profile.id));
    expect(request).toHaveBeenCalledTimes(3);
  });

  it("rejects low-level reads after confirmed session expiry", async () => {
    const { service } = await setup();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(() => Promise.resolve(json({}, 401))),
    );
    await expect(
      service.authFetch("/api/content/continue"),
    ).rejects.toBeInstanceOf(AuthSessionExpiredError);
  });
});

describe("authentication runtime races", () => {
  it("clears local credentials and its lease before waiting for remote logout", async () => {
    const { service, values } = await setup();
    const remote = deferred<Response>();
    const entered = deferred<void>();
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(json(profile))
        .mockImplementationOnce(() => {
          entered.resolve();
          return remote.promise;
        }),
    );
    await service.getCurrentUser();
    const pending = service.logout();
    await entered.promise;
    expect(await service.getAccessToken()).toBeNull();
    expect(values.has(cachedSessionKey(scopeA))).toBe(false);
    service.setSessionScope(scopeB);
    await service.setAccessToken(jwt("user-b"), 900, "refresh-b");
    remote.resolve(new Response(null, { status: 204 }));
    await pending;
    expect(await service.getAccessToken()).toBe(jwt("user-b"));
  });
  it.each(["login", "refresh"] as const)(
    "cannot write a late %s response into a new account",
    async (operation) => {
      const { service } = await setup();
      const response = deferred<Response>();
      const entered = deferred<void>();
      vi.stubGlobal(
        "fetch",
        vi.fn(() => {
          entered.resolve();
          return response.promise;
        }),
      );
      const pending =
        operation === "login"
          ? service.login("a@example.test", "unused")
          : service.refreshAccessToken();
      const rejected = expect(pending).rejects.toBeInstanceOf(
        AuthRuntimeChangedError,
      );
      await entered.promise;
      service.setSessionScope(scopeB);
      await service.setAccessToken(jwt("user-b"), 900, "refresh-b");
      response.resolve(rotated());
      await rejected;
      expect(await service.getAccessToken()).toBe(jwt("user-b"));
      expect(await service.getRefreshToken()).toBe("refresh-b");
    },
  );

  it.each(["switch", "clear"] as const)(
    "discards a pending profile after %s",
    async (operation) => {
      const { service, values } = await setup();
      const response = deferred<Response>();
      const entered = deferred<void>();
      vi.stubGlobal(
        "fetch",
        vi.fn(() => {
          entered.resolve();
          return response.promise;
        }),
      );
      const rejected = expect(service.getCurrentUser()).rejects.toBeInstanceOf(
        AuthRuntimeChangedError,
      );
      await entered.promise;
      if (operation === "switch") service.setSessionScope(scopeB);
      else await service.clearTokens();
      response.resolve(json(profile));
      await rejected;
      expect(values.has(cachedSessionKey(scopeA))).toBe(false);
      expect(values.has(cachedSessionKey(scopeB))).toBe(false);
    },
  );

  it("does not share a pending profile across a new password login in the same scope", async () => {
    const { service } = await setup();
    const response = deferred<Response>();
    const entered = deferred<void>();
    const other = { ...profile, id: "user-b" };
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockImplementationOnce(() => {
          entered.resolve();
          return response.promise;
        })
        .mockResolvedValueOnce(
          json({ access_token: jwt(other.id), expires_in: 900 }),
        )
        .mockResolvedValueOnce(json(other)),
    );
    const pending = service.getCurrentUserWithAdmission();
    await entered.promise;
    await service.login(other.email, "unused");
    expect(await service.getRefreshToken()).toBeNull();
    const next = service.getCurrentUserWithAdmission();
    response.resolve(json(profile));
    await expect(pending).rejects.toBeInstanceOf(AuthRuntimeChangedError);
    expect((await next).user).toEqual(other);
  });

  it("does not restore a retired lease when an older token read outlives /me", async () => {
    vi.useFakeTimers();
    const { service, values } = await setup();
    service.setRetainedLocalAccessEnabled(true);
    const entered = deferred<void>();
    const lateToken = deferred<string>();
    const delayed = vi.spyOn(service, "getAccessToken");
    service.setVerifiedAccountResolver(async () => {
      delayed.mockImplementationOnce(() => {
        entered.resolve();
        return lateToken.promise;
      });
      service.setVerifiedAccountResolver(null);
      return null;
    });
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(json(profile))
        .mockResolvedValueOnce(
          json({
            ...profile,
            email_verification_required: true,
            is_verified: false,
          }),
        ),
    );
    const expired = expect(
      service.getCurrentUserWithAdmission(),
    ).rejects.toMatchObject({ name: "RequestTimeoutError" });
    await entered.promise;
    await vi.advanceTimersByTimeAsync(15_000);
    await expired;
    await service.getCurrentUser();
    lateToken.resolve(jwt(profile.id));
    await vi.advanceTimersByTimeAsync(0);
    expect(
      JSON.parse(values.get(cachedSessionKey(scopeA))!).user.is_verified,
    ).toBe(false);
    expect(await service.getRetainedCurrentUser()).toBeNull();
  });

  it("does not publish an offer if selection changes during profile persistence", async () => {
    const { service, storage } = await setup();
    let selected = true;
    service.setVerifiedAccountResolver(async () => ({
      scope: scopeA,
      isSelected: () => selected,
    }));
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        json({
          ...profile,
          client_capabilities: {
            schema_version: 1,
            backend_version: null,
            features: {},
          },
        }),
      ),
    );
    vi.spyOn(storage, "setItem").mockImplementation((key) => {
      if (key === cachedSessionKey(scopeA)) selected = false;
    });
    await expect(service.getCurrentUserWithAdmission()).rejects.toBeInstanceOf(
      AuthRuntimeChangedError,
    );
  });

  it("does not let an obsolete refresh completion release the new runtime's shared refresh", async () => {
    const { service } = await setup();
    const old = deferred<Response>();
    const current = deferred<Response>();
    const oldEntered = deferred<void>();
    const currentEntered = deferred<void>();
    const request = vi
      .fn()
      .mockImplementationOnce(() => {
        oldEntered.resolve();
        return old.promise;
      })
      .mockImplementationOnce(() => {
        currentEntered.resolve();
        return current.promise;
      });
    vi.stubGlobal("fetch", request);
    const obsolete = expect(
      service.refreshAccessToken(),
    ).rejects.toBeInstanceOf(AuthRuntimeChangedError);
    await oldEntered.promise;
    service.setSessionScope(scopeB);
    const pending = service.refreshAccessToken();
    await currentEntered.promise;
    old.resolve(rotated());
    await obsolete;
    const coalesced = service.refreshAccessToken();
    current.resolve(rotated());
    await Promise.all([pending, coalesced]);
    expect(request).toHaveBeenCalledTimes(2);
  });
});
