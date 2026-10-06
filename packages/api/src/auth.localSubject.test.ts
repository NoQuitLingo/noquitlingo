import { afterEach, describe, expect, it, vi } from "vitest";
import { AuthService } from "./auth";
import type { TokenStorage } from "./storage";
import { cachedSessionKey } from "./cachedSession";
import { retainedLocalAccessKey } from "./retainedLocalAccess";

const scope = JSON.stringify(["https://identity.test", "local-profile-uuid"]);
const otherScope = JSON.stringify(["https://identity.test", "other-profile"]);
const user = {
  id: "25",
  email: "reader@example.test",
  username: "Reader",
  avatar_url: null,
  role: "user",
  is_active: true,
  created_at: "2026-01-01T00:00:00Z",
};
const jwt = `header.${btoa(JSON.stringify({ sub: user.id })).replace(/=/g, "")}.signature`;
async function fixture(retained = true) {
  const values = new Map<string, string>();
  const storage: TokenStorage = {
    getItem: vi.fn(async (key) => values.get(key) ?? null),
    async setItem(key, value) {
      values.set(key, value);
    },
    async removeItem(key) {
      values.delete(key);
    },
  };
  const auth = new AuthService(storage);
  auth.setSessionScope(scope);
  auth.setRetainedLocalAccessEnabled(retained);
  await auth.setAccessToken(jwt, 900);
  values.set(
    cachedSessionKey(scope),
    JSON.stringify({ schema: 1, scope, verifiedAt: Date.now(), user }),
  );
  values.set(
    retainedLocalAccessKey(scope),
    JSON.stringify({ schema: 1, scope, subject: user.id, verifiedAt: 1, user }),
  );
  const fetcher = vi
    .fn()
    .mockRejectedValue(new Error("Unexpected identity HTTP"));
  vi.stubGlobal("fetch", fetcher);
  return { auth, storage, values, fetcher };
}
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Auth-owned verified local subject capability", () => {
  it.each(["expired", "missing"])(
    "projects the aged verified native subject with %s credentials without reading a bearer",
    async (credentials) => {
      const f = await fixture();
      if (credentials === "expired") f.values.set("token_expiry", "1");
      else await f.auth.clearTokens("expired");
      const token = vi.spyOn(f.auth, "getAccessToken");
      const cached = vi.spyOn(f.auth, "getCachedCurrentUser");
      expect(await f.auth.getVerifiedLocalSubject(scope)).toBe("25");
      expect(token).not.toHaveBeenCalled();
      expect(cached).not.toHaveBeenCalled();
      expect(f.fetcher).not.toHaveBeenCalled();
    },
  );
  it("does not fall back to a live cached session when native retained authority is absent", async () => {
    const f = await fixture();
    f.values.delete(retainedLocalAccessKey(scope));
    const cached = vi.spyOn(f.auth, "getCachedCurrentUser");
    expect(await f.auth.getVerifiedLocalSubject(scope)).toBeNull();
    expect(cached).not.toHaveBeenCalled();
    expect(f.fetcher).not.toHaveBeenCalled();
  });
  it("requires the browser's same-scope verified snapshot and valid credentials", async () => {
    const f = await fixture(false);
    expect(await f.auth.getVerifiedLocalSubject(scope)).toBe("25");
    f.values.set("token_expiry", "1");
    expect(await f.auth.getVerifiedLocalSubject(scope)).toBeNull();
    expect(f.fetcher).not.toHaveBeenCalled();
  });
  it("rejects a changed subject or a foreign scope", async () => {
    const f = await fixture();
    f.values.set(
      retainedLocalAccessKey(scope),
      JSON.stringify({ schema: 1, scope, subject: "26", verifiedAt: 1, user }),
    );
    expect(await f.auth.getVerifiedLocalSubject(scope)).toBeNull();
    expect(await f.auth.getVerifiedLocalSubject(otherScope)).toBeNull();
    expect(f.fetcher).not.toHaveBeenCalled();
  });
  it("retires logout and aborted callers without exposing a profile", async () => {
    const f = await fixture();
    const controller = new AbortController();
    controller.abort();
    const read = vi.mocked(f.storage.getItem);
    read.mockClear();
    expect(
      await f.auth.getVerifiedLocalSubject(scope, controller.signal),
    ).toBeNull();
    expect(read).not.toHaveBeenCalled();
    await f.auth.clearTokens("logout");
    expect(await f.auth.getVerifiedLocalSubject(scope)).toBeNull();
    expect(f.fetcher).not.toHaveBeenCalled();
  });
  it("fences a held retained storage read across A-B-A", async () => {
    const f = await fixture();
    let resolve!: (raw: string | null) => void;
    let began!: () => void;
    const started = new Promise<void>((yes) => {
      began = yes;
    });
    const held = new Promise<string | null>((yes) => {
      resolve = yes;
    });
    const get = vi.mocked(f.storage.getItem).getMockImplementation()!;
    vi.mocked(f.storage.getItem).mockImplementationOnce(() => {
      began();
      return held;
    });
    const subject = f.auth.getVerifiedLocalSubject(scope);
    await started;
    f.auth.setSessionScope(otherScope);
    f.auth.setSessionScope(scope);
    resolve(f.values.get(retainedLocalAccessKey(scope))!);
    expect(await subject).toBeNull();
    vi.mocked(f.storage.getItem).mockImplementation(get);
    expect(await f.auth.getVerifiedLocalSubject(scope)).toBe("25");
    expect(f.fetcher).not.toHaveBeenCalled();
  });
});
