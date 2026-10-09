import { afterEach, describe, expect, it, vi } from "vitest";
import { AuthService, AuthRuntimeChangedError, type UserProfile } from "./auth";
import { cachedSessionKey } from "./cachedSession";

const user: UserProfile = {
  id: "1",
  email: "learner@test.com",
  username: null,
  avatar_url: null,
  role: "user",
  is_active: true,
  created_at: "2026-01-01T00:00:00Z",
};
function fixture() {
  const values = new Map<string, string>([
    [
      "access_token",
      `fixture.${btoa(JSON.stringify({ sub: user.id }))}.signature`,
    ],
    ["token_expiry", String(Date.now() + 3600_000)],
  ]);
  const service = new AuthService({
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value);
    },
    removeItem: (key) => {
      values.delete(key);
    },
  });
  service.setSessionScope("temporary");
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify(user), { status: 200 })),
  );
  return { service, values };
}
afterEach(() => vi.unstubAllGlobals());

describe("verified owner admission", () => {
  it("resolves and admits the canonical scope once, never the temporary scope", async () => {
    const { service, values } = fixture();
    const obsolete = service.captureRuntimeGuard();
    const bind = vi.fn();
    const resolver = vi.fn(async () => ({
      scope: "original",
      onScopeBound: bind,
    }));
    service.setVerifiedAccountResolver(resolver);
    const first = service.getCurrentUserWithAdmission();
    const second = service.getCurrentUserWithAdmission();
    expect(second).toBe(first);
    const admission = await first;
    expect(admission.scope).toBe("original");
    expect(admission.reboundFrom).toBe("temporary");
    expect(admission.user).toEqual(user);
    expect(admission.isCurrent()).toBe(true);
    expect(obsolete()).toBe(false);
    expect(resolver).toHaveBeenCalledOnce();
    expect(bind).toHaveBeenCalledOnce();
    expect(values.has(cachedSessionKey("temporary"))).toBe(false);
    expect(values.has(cachedSessionKey("original"))).toBe(true);
    service.setSessionScope("other");
    service.setSessionScope("original");
    expect(admission.isCurrent()).toBe(false);
  });

  it("does not start verification in an account selected after the request was initiated", async () => {
    const { service } = fixture();
    const work = service.getCurrentUserWithAdmission();
    service.setSessionScope("other");
    await expect(work).rejects.toBeInstanceOf(AuthRuntimeChangedError);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("cannot exchange a guard after an intervening A -> B -> A activation", async () => {
    const { service, values } = fixture();
    let finish!: (value: { scope: string }) => void;
    let entered!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    service.setVerifiedAccountResolver(async () => {
      entered();
      return new Promise((resolve) => {
        finish = resolve;
      });
    });
    const work = service.getCurrentUserWithAdmission();
    await started;
    service.setSessionScope("other");
    service.setSessionScope("temporary");
    finish({ scope: "original" });
    await expect(work).rejects.toBeInstanceOf(AuthRuntimeChangedError);
    expect(service.getSessionScope()).toBe("temporary");
    expect(values.has(cachedSessionKey("original"))).toBe(false);
  });

  it("does not admit any user when owner persistence fails", async () => {
    const { service, values } = fixture();
    service.setVerifiedAccountResolver(async () => {
      throw new Error("Storage unavailable");
    });
    await expect(service.getCurrentUser()).rejects.toThrow(
      "Storage unavailable",
    );
    expect(values.has(cachedSessionKey("temporary"))).toBe(false);
  });

  it("rejects a changed selection even before its storage event is delivered", async () => {
    const { service, values } = fixture();
    service.setVerifiedAccountResolver(async () => ({
      scope: "original",
      isSelected: () => false,
    }));
    await expect(service.getCurrentUser()).rejects.toBeInstanceOf(
      AuthRuntimeChangedError,
    );
    expect(values.has(cachedSessionKey("original"))).toBe(false);
  });
});
