import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  authService,
  CACHED_SESSION_LEASE_MS,
  type UserProfile,
  type VerifiedUserAdmission,
} from "@lumoralingo/api";
import { useAuthStore } from "@lumoralingo/store";

const user: UserProfile = {
  id: "reader",
  email: "reader@example.com",
  username: null,
  avatar_url: null,
  role: "user",
  is_active: true,
  created_at: "2026-09-07T00:00:00Z",
};
const state = () => useAuthStore.getState();
function bind(scope: string) {
  authService.setSessionScope(scope);
  state()._bindSession(scope);
}
async function settle() {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}
function admission(profile: UserProfile | null): VerifiedUserAdmission {
  return {
    user: profile,
    scope: authService.getSessionScope(),
    reboundFrom: null,
    isCurrent: authService.captureRuntimeGuard(),
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-09-07T12:00:00Z"));
  state()._clearSession();
  bind("before");
  bind("backend/account-a");
  useAuthStore.setState({ isInitialized: false });
  vi.spyOn(authService, "getCachedCurrentUser").mockResolvedValue(null);
  vi.spyOn(authService, "getCurrentUserWithAdmission").mockImplementation(
    async () => admission(user),
  );
});
afterEach(() => {
  state()._clearSession();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function lease(remaining = 60_000) {
  const verifiedAt = Date.now() - CACHED_SESSION_LEASE_MS + remaining;
  vi.mocked(authService.getCachedCurrentUser).mockResolvedValue({
    schema: 1,
    scope: "backend/account-a",
    user,
    verifiedAt,
  });
  return verifiedAt + CACHED_SESSION_LEASE_MS;
}

describe("mobile session display admission", () => {
  it("retains app initialization during account changes so the login form remains mounted", async () => {
    await state()._initialize();
    bind("backend/account-b");
    expect(state()).toMatchObject({
      isInitialized: true,
      user: null,
      isLoading: true,
    });
    await state().refreshUser();
    expect(state().isLoading).toBe(false);
  });
  it("does not auto-login a completed registration into a different account runtime", async () => {
    let resolve!: (value: unknown) => void;
    vi.spyOn(authService, "register").mockReturnValue(
      new Promise((done) => {
        resolve = done;
      }),
    );
    const login = vi.spyOn(authService, "login");
    const registering = state().register("reader@example.com", "unused");
    const rejected = expect(registering).rejects.toMatchObject({
      name: "AuthRuntimeChangedError",
    });
    bind("backend/account-b");
    resolve({});
    await rejected;
    expect(login).not.toHaveBeenCalled();
  });

  it("publishes a scoped lease before a suspended online verification", async () => {
    const until = lease();
    let resolve!: (value: VerifiedUserAdmission) => void;
    vi.mocked(authService.getCurrentUserWithAdmission).mockReturnValue(
      new Promise((done) => {
        resolve = done;
      }),
    );
    const initialized = state()._initialize();
    await settle();
    expect(state()).toMatchObject({
      user,
      displayUntil: until,
      isInitialized: true,
      isLoading: false,
    });
    resolve(admission(null));
    await initialized;
    expect(state().user).toBeNull();
  });

  it("does not extend a lease on a temporary failure and expires visible data", async () => {
    const until = lease();
    vi.mocked(authService.getCurrentUserWithAdmission).mockRejectedValue(
      new Error("offline"),
    );
    await state()._initialize();
    expect(state().displayUntil).toBe(until);
    // AuthService's actual restore rejects an expired lease.
    vi.mocked(authService.getCachedCurrentUser).mockResolvedValue(null);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(state()).toMatchObject({ user: null, displayUntil: null });
  });

  it("expires a visible lease while the network is still pending", async () => {
    lease();
    let resolve!: (value: VerifiedUserAdmission) => void;
    vi.mocked(authService.getCurrentUserWithAdmission).mockReturnValue(
      new Promise((done) => {
        resolve = done;
      }),
    );
    const pending = state()._initialize();
    await settle();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(state().user).toBeNull();
    resolve(admission(user));
    await pending;
    expect(state().user).toEqual(user);
  });

  it("rejects old account results even when both accounts use the same backend", async () => {
    lease();
    const oldAdmission = admission(user);
    let resolve!: (value: VerifiedUserAdmission) => void;
    vi.mocked(authService.getCurrentUserWithAdmission).mockReturnValueOnce(
      new Promise((done) => {
        resolve = done;
      }),
    );
    const pending = state()._initialize();
    await settle();
    bind("backend/account-b");
    expect(state().user).toBeNull();
    vi.mocked(authService.getCachedCurrentUser).mockResolvedValue(null);
    const next = { ...user, id: "other-reader" };
    vi.mocked(authService.getCurrentUserWithAdmission).mockImplementation(
      async () => admission(next),
    );
    await state().refreshUser();
    resolve(oldAdmission);
    await pending;
    expect(state().user).toEqual(next);
  });

  it("does not admit an offline first login without a verified snapshot", async () => {
    vi.mocked(authService.getCurrentUserWithAdmission).mockRejectedValue(
      new Error("offline"),
    );
    await state()._initialize();
    expect(state()).toMatchObject({
      user: null,
      isInitialized: true,
      isLoading: false,
    });
  });

  it("clears before remote logout and does not erase a subsequent account", async () => {
    await state()._initialize();
    let resolve!: () => void;
    vi.spyOn(authService, "logout").mockReturnValue(
      new Promise<void>((done) => {
        resolve = done;
      }),
    );
    const logout = state().logout();
    expect(state().user).toBeNull();
    bind("backend/account-b");
    const next = { ...user, id: "other-reader" };
    vi.mocked(authService.getCurrentUserWithAdmission).mockImplementation(
      async () => admission(next),
    );
    await state().refreshUser();
    resolve();
    await logout;
    expect(state().user).toEqual(next);
  });

  it("admits a login after its own canonical owner rebind", async () => {
    vi.spyOn(authService, "login").mockResolvedValue({});
    vi.mocked(authService.getCurrentUserWithAdmission).mockImplementation(
      async () => {
        const reboundFrom = authService.getSessionScope();
        bind("backend/original-owner");
        return { ...admission(user), reboundFrom };
      },
    );
    await state().login("reader@example.com", "unused");
    expect(state()).toMatchObject({
      sessionScope: "backend/original-owner",
      user,
      isLoading: false,
    });
  });

  it("rejects the owner handoff after a subsequent account switch and return", async () => {
    vi.spyOn(authService, "login").mockResolvedValue({});
    vi.mocked(authService.getCurrentUserWithAdmission).mockImplementation(
      async () => {
        const reboundFrom = authService.getSessionScope();
        bind("backend/original-owner");
        const owned = { ...admission(user), reboundFrom };
        bind("backend/account-b");
        bind("backend/original-owner");
        return owned;
      },
    );
    await expect(
      state().login("reader@example.com", "unused"),
    ).rejects.toMatchObject({
      name: "AuthRuntimeChangedError",
    });
    expect(state().user).toBeNull();
  });

  it("coalesces foreground refresh and never exposes raw errors as store copy", async () => {
    vi.spyOn(authService, "login").mockRejectedValue(
      new Error("secret url and backend detail"),
    );
    await expect(
      state().login("reader@example.com", "unused"),
    ).rejects.toThrow();
    expect(state().error).toBe("Login failed");
    const first = state().refreshUser();
    expect(state().refreshUser()).toBe(first);
    await first;
    expect(authService.getCurrentUserWithAdmission).toHaveBeenCalledTimes(1);
  });
});
