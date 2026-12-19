import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  authService,
  CACHED_SESSION_LEASE_MS,
  nextCapabilityRequestId,
  type UserProfile,
  type VerifiedUserAdmission,
} from "@lumoralingo/api";
import { useAuthStore } from "@lumoralingo/store";
import {
  bindClientPolicyAdmission,
  ensureClientCapabilities,
} from "@lumoralingo/shared/client-policy";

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
  vi.spyOn(authService, "getRetainedCurrentUser").mockResolvedValue(null);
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
    const registering = state().register({
      email: "reader@example.com",
      password: "unused",
      terms_version: "1.0",
    });
    const rejected = expect(registering).rejects.toMatchObject({
      name: "AuthRuntimeChangedError",
    });
    bind("backend/account-b");
    resolve({});
    await rejected;
    expect(login).not.toHaveBeenCalled();
  });

  it("adopts the fresh profile offer only after publishing its canonical owner", async () => {
    const scope = authService.getSessionScope();
    const snapshot = { schema_version: 1, backend_version: null, features: {} };
    const read = vi
      .spyOn(authService, "authFetch")
      .mockRejectedValue(new Error("blocked"));
    const unbind = bindClientPolicyAdmission({
      getAdmission: () => ({
        scope: state().remoteAdmission ? scope : null,
        epoch: 1,
      }),
      subscribe: useAuthStore.subscribe,
    });
    try {
      vi.mocked(authService.getCurrentUserWithAdmission).mockResolvedValueOnce({
        ...admission(user),
        capabilities: { value: snapshot, requestId: nextCapabilityRequestId() },
      });
      await state()._initialize();
      expect(await ensureClientCapabilities()).toEqual(snapshot);
      expect(read).not.toHaveBeenCalled();
    } finally {
      unbind();
    }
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
      remoteAdmission: null,
      isInitialized: true,
      isLoading: false,
    });
    resolve(admission(null));
    await initialized;
    expect(state().user).toBeNull();
  });

  it("admits retained native identity before a cached lease while online verification is pending or fails", async () => {
    lease();
    const localUser = { ...user, username: "Saved local reader" };
    const retained = {
      schema: 1 as const,
      scope: "backend/account-a",
      subject: user.id,
      user: localUser,
      verifiedAt: Date.now() - CACHED_SESSION_LEASE_MS,
    };
    vi.mocked(authService.getRetainedCurrentUser).mockResolvedValue(retained);
    let reject!: (error: Error) => void;
    vi.mocked(authService.getCurrentUserWithAdmission).mockReturnValue(
      new Promise((_, fail) => {
        reject = fail;
      }),
    );
    // A hot update can leave a display user without current tab admission.
    useAuthStore.setState({ user, isInitialized: true });
    const initialized = state()._initialize();
    await settle();
    try {
      expect(state()).toMatchObject({
        user: localUser,
        retainedLocalAccess: true,
        remoteAdmission: null,
        displayUntil: null,
        isInitialized: true,
        isLoading: false,
      });
    } finally {
      reject(new Error("offline"));
      await initialized;
    }
    await vi.advanceTimersByTimeAsync(CACHED_SESSION_LEASE_MS);
    expect(state()).toMatchObject({
      user: localUser,
      retainedLocalAccess: true,
      remoteAdmission: null,
      displayUntil: null,
    });

    const reauthenticate = vi
      .spyOn(authService, "reauthenticate")
      .mockRejectedValueOnce(new Error("Invalid credentials"));
    await expect(
      state().reauthenticate("incorrect", "backend/account-a"),
    ).rejects.toThrow("Invalid credentials");
    expect(state()).toMatchObject({
      user: localUser,
      retainedLocalAccess: true,
      isLoading: false,
    });

    // An older restoration may still be waiting when the owner signs in.
    let finishRestore!: () => void;
    vi.mocked(authService.getCurrentUserWithAdmission).mockResolvedValueOnce(
      admission(null),
    );
    vi.mocked(authService.getRetainedCurrentUser).mockReturnValueOnce(
      new Promise((resolve) => {
        finishRestore = () => resolve(retained);
      }),
    );
    const oldRefresh = state().refreshUser();
    await settle();

    let finishLogin!: (value: unknown) => void;
    reauthenticate.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishLogin = resolve;
        }),
    );
    vi.mocked(authService.getCurrentUserWithAdmission).mockImplementation(
      async () => admission(user),
    );
    const reconnect = state().reauthenticate("correct", "backend/account-a");
    expect(state()).toMatchObject({
      user: localUser,
      retainedLocalAccess: true,
      isLoading: true,
    });
    // Startup reconciliation must not compete with an explicit sign-in.
    await state()._initialize();
    finishLogin({});
    await reconnect;
    finishRestore();
    await oldRefresh;
    expect(state()).toMatchObject({
      user,
      retainedLocalAccess: false,
      isLoading: false,
    });
    expect(state().remoteAdmission?.()).toBe(true);
    await expect(
      state().reauthenticate("unused", "backend/account-b"),
    ).rejects.toMatchObject({ name: "AuthRuntimeChangedError" });
    expect(reauthenticate.mock.calls).toEqual([
      [user.email, "incorrect"],
      [user.email, "correct"],
    ]);
  });

  it("rejects a late retained identity after an account switch and return", async () => {
    let restore!: (
      value: Awaited<ReturnType<typeof authService.getRetainedCurrentUser>>,
    ) => void;
    vi.mocked(authService.getRetainedCurrentUser).mockReturnValueOnce(
      new Promise((resolve) => {
        restore = resolve;
      }),
    );
    const initialized = state()._initialize();
    await settle();
    bind("backend/account-b");
    bind("backend/account-a");
    const verifiedUser = { ...user, username: "Verified after returning" };
    vi.mocked(authService.getCurrentUserWithAdmission).mockImplementation(
      async () => admission(verifiedUser),
    );
    await state().refreshUser();
    restore({
      schema: 1,
      scope: "backend/account-a",
      subject: user.id,
      user,
      verifiedAt: Date.now(),
    });
    await initialized;
    expect(state()).toMatchObject({
      user: verifiedUser,
      retainedLocalAccess: false,
    });
    expect(state().remoteAdmission?.()).toBe(true);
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
    const proof = state().remoteAdmission!;
    expect(proof()).toBe(true);
    const logout = state().logout();
    expect(proof()).toBe(false);
    expect(state().remoteAdmission).toBeNull();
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

  it("preserves a verified proof on refresh but never across expiry or A→B→A", async () => {
    await state()._initialize();
    const first = state().remoteAdmission!;
    expect(first()).toBe(true);
    await state()._initialize();
    expect(authService.getCurrentUserWithAdmission).toHaveBeenCalledTimes(1);
    await state().refreshUser();
    expect(state().remoteAdmission).toBe(first);

    // A stale displayed user cannot mint a fresh proof when credentials retire.
    authService.invalidateRuntime();
    expect(state().user).toEqual(user);
    expect(first()).toBe(false);
    await state()._initialize();
    const second = state().remoteAdmission!;
    expect(second()).toBe(true);
    bind("backend/account-b");
    bind("backend/account-a");
    expect(first()).toBe(false);
    expect(second()).toBe(false);
    expect(state().remoteAdmission).toBeNull();
  });

  it("cannot restore admission while native teardown keeps the old API scope alive", async () => {
    await state()._initialize();
    const old = state().remoteAdmission!;
    // Account switching unbinds the store first, then awaits native cleanup.
    // The old API scope must stay available for that cleanup, not for admission.
    state()._bindSession(null);
    expect(authService.getSessionScope()).toBe("backend/account-a");
    await state().refreshUser();
    expect(state().remoteAdmission).toBeNull();
    expect(state().user).toBeNull();
    expect(old()).toBe(false);
    expect(authService.getCurrentUserWithAdmission).toHaveBeenCalledTimes(1);
  });

  it("expires send-time proof without timer delivery and cannot revive it by rewinding the clock", async () => {
    await state()._initialize();
    const proof = state().remoteAdmission!;
    const before = Date.now();
    vi.setSystemTime(state().displayUntil!);
    expect(state().user).toEqual(user);
    expect(proof()).toBe(false);
    vi.setSystemTime(before);
    expect(proof()).toBe(false);
    await state().refreshUser();
    expect(state().remoteAdmission).not.toBe(proof);
    expect(state().remoteAdmission?.()).toBe(true);
  });

  it("retires remote proof before waiting for local restoration on lease expiry", async () => {
    await state()._initialize();
    const proof = state().remoteAdmission!;
    let resolve!: (value: null) => void;
    vi.spyOn(authService, "getRetainedCurrentUser").mockReturnValue(
      new Promise((done) => {
        resolve = done;
      }),
    );
    vi.advanceTimersByTime(CACHED_SESSION_LEASE_MS);
    expect(state().user).toEqual(user);
    expect(state().remoteAdmission).toBeNull();
    expect(proof()).toBe(false);
    resolve(null);
    await settle();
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
    expect(state().remoteAdmission?.()).toBe(true);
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
