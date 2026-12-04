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
      if (credentials === "expired") {
        // Ordinary access-token age is not a failed renewal.
        expect(f.auth.getReauthenticationEpisode()).toBeNull();
      } else {
        const episode = f.auth.getReauthenticationEpisode();
        expect(episode).not.toBeNull();
        await f.auth.clearTokens("expired");
        expect(f.auth.getReauthenticationEpisode()).toBe(episode);

        const restarted = new AuthService(f.storage);
        restarted.setSessionScope(scope);
        restarted.setRetainedLocalAccessEnabled(true);
        expect(await restarted.getCurrentUser()).toBeNull();
        expect(restarted.getReauthenticationEpisode()).not.toBeNull();
        expect(await restarted.getVerifiedLocalSubject(scope)).toBe("25");
        expect(f.fetcher).not.toHaveBeenCalled();
        const previousCredentials = restarted.captureRuntimeGuard();
        const localOwner = restarted.captureLocalAdmissionGuard();
        f.fetcher.mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              access_token: jwt,
              expires_in: 900,
            }),
          ),
        );
        await restarted.reauthenticate(user.email, "unused");
        expect(previousCredentials()).toBe(false);
        expect(localOwner()).toBe(true);
        expect(restarted.getReauthenticationEpisode()).toBeNull();
        await restarted.clearTokens("expired");
        expect(restarted.getReauthenticationEpisode()).not.toBeNull();
        restarted.setSessionScope(otherScope);
        expect(restarted.getReauthenticationEpisode()).toBeNull();
      }
    },
  );
  it("restores the account's provider after expiry and a new runtime", async () => {
    const f = await fixture();
    f.fetcher.mockResolvedValueOnce(
      Response.json({
        ...user,
        passwordless_provider: "apple",
      }),
    );
    expect((await f.auth.getCurrentUser())?.passwordless_provider).toBe(
      "apple",
    );
    await f.auth.clearTokens("expired");

    const restarted = new AuthService(f.storage);
    restarted.setSessionScope(scope);
    restarted.setRetainedLocalAccessEnabled(true);
    expect((await restarted.getRetainedCurrentUser())?.user).toMatchObject({
      id: user.id,
      passwordless_provider: "apple",
    });
  });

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
    await f.auth.clearTokens("expired");
    const episode = f.auth.getReauthenticationEpisode();
    expect(episode).not.toBeNull();
    expect(await f.auth.getCurrentUser()).toBeNull();
    expect(f.auth.getReauthenticationEpisode()).toBe(episode);
    expect(f.fetcher).not.toHaveBeenCalled();
  });
  it("does not admit a verification-only browser profile", async () => {
    const f = await fixture(false);
    f.values.set(
      cachedSessionKey(scope),
      JSON.stringify({
        schema: 1,
        scope,
        verifiedAt: Date.now(),
        user: {
          ...user,
          email_verification_required: true,
          is_verified: false,
        },
      }),
    );
    expect(await f.auth.getVerifiedLocalSubject(scope)).toBeNull();
    expect(f.fetcher).not.toHaveBeenCalled();
  });
  it("retires local owners and serializes verification-only withdrawal after an older grant", async () => {
    const f = await fixture();
    let release!: () => void;
    let started!: () => void;
    let restrictedProfileStored!: () => void;
    const held = new Promise<void>((yes) => {
      release = yes;
    });
    const writing = new Promise<void>((yes) => {
      started = yes;
    });
    const restricted = new Promise<void>((yes) => {
      restrictedProfileStored = yes;
    });
    const set = f.storage.setItem.bind(f.storage);
    vi.spyOn(f.storage, "setItem").mockImplementation(async (key, value) => {
      if (key === retainedLocalAccessKey(scope)) {
        started();
        await held;
      }
      await set(key, value);
      if (
        key === cachedSessionKey(scope) &&
        JSON.parse(value).user.email_verification_required
      ) {
        restrictedProfileStored();
      }
    });
    f.fetcher
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            ...user,
            email_verification_required: false,
            is_verified: false,
          }),
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            ...user,
            email_verification_required: true,
            is_verified: false,
          }),
        ),
      );
    const olderGrant = f.auth.getCurrentUser();
    const retired = expect(olderGrant).rejects.toMatchObject({
      name: "AuthRuntimeChangedError",
    });
    await writing;
    // Same-runtime profile reads are single-flight. A retired A -> B -> A
    // writer may still own an asynchronous storage write when A is rechecked.
    f.auth.setSessionScope(otherScope);
    f.auth.setSessionScope(scope);
    const current = f.auth.captureLocalAdmissionGuard();
    const withdrawal = f.auth.getCurrentUser();
    await restricted;
    expect(current()).toBe(false);
    release();
    await Promise.all([retired, withdrawal]);
    expect(f.values.has(retainedLocalAccessKey(scope))).toBe(false);
    expect(await f.auth.getVerifiedLocalSubject(scope)).toBeNull();
    expect(
      (await f.auth.getCachedCurrentUser())?.user.email_verification_required,
    ).toBe(true);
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
    await f.auth.clearTokens("expired");
    expect(f.auth.getReauthenticationEpisode()).not.toBeNull();
    await f.auth.clearTokens("logout");
    expect(f.auth.getReauthenticationEpisode()).toBeNull();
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
