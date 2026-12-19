// @vitest-environment jsdom

import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  authService,
  nextCapabilityRequestId,
  type VerifiedUserAdmission,
} from "@lumoralingo/api";
import {
  bindClientPolicyAdmission,
  ensureClientCapabilities,
} from "@lumoralingo/shared/client-policy";
import { getWebClientCache } from "../lib/webClientCache";
import { getCurrentUserWithAdmission } from "../api/auth";
import { AuthProvider, useAuth } from "./AuthContext";

const mocks = vi.hoisted(() => ({
  account: "a",
  listeners: new Set<() => void>(),
  getCurrentUser: vi.fn(),
  getCachedCurrentUser: vi.fn(),
  runtime: {
    isDesktop: true,
    loading: false,
    desktopRuntimeMode: "self-hosted",
    localProfile: null,
  },
}));

vi.mock("../api/auth", () => ({
  getAuthBaseUrl: () => "https://api.example.com",
  getAuthSessionScope: () =>
    JSON.stringify(["https://api.example.com", mocks.account]),
  subscribeAuthSessionScope: (listener: () => void) => {
    mocks.listeners.add(listener);
    return () => mocks.listeners.delete(listener);
  },
  subscribeAccessToken: () => () => {},
  bindDesktopLocalAuthProfile: async () => {},
  initializeAuthBaseUrlFromStorage: vi.fn(),
  getAccessToken: async () => "unused",
  getCurrentUserWithAdmission: vi.fn(async () => {
    const isCurrent = authService.captureRuntimeGuard();
    return { user: await mocks.getCurrentUser(), isCurrent };
  }),
  getCachedCurrentUser: mocks.getCachedCurrentUser,
  login: vi.fn(),
  logout: vi.fn(),
}));
vi.mock("../auth/accountProfiles", () => ({
  readAccountRegistry: () => ({ activeAccountId: mocks.account }),
}));
vi.mock("./DesktopRuntimeContext", () => ({
  useDesktopRuntime: () => mocks.runtime,
}));
vi.mock("../lib/webClientCache", async () => {
  const { ClientReadCache, createMemoryCacheStorage } =
    await import("@lumoralingo/shared/client-cache");
  const cache = new ClientReadCache(createMemoryCacheStorage());
  return { getWebClientCache: () => cache };
});

const scope = (id: string) => JSON.stringify(["https://api.example.com", id]);
const user = (id: string, username = id) => ({
  id,
  email: `${id}@example.com`,
  username,
  avatar_url: null,
  role: "user" as const,
  is_active: true,
  created_at: "2026-01-01T00:00:00Z",
});
const cached = (id: string) => ({
  schema: 1 as const,
  scope: scope(id),
  verifiedAt: Date.now(),
  user: user(id, `${id} cached`),
});
const retained = (id: string) => ({
  ...cached(id),
  subject: id,
  user: user(id, `${id} retained`),
});
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function selectAccount(id: string) {
  mocks.account = id;
  authService.setSessionScope(scope(id));
  mocks.listeners.forEach((listener) => listener());
}

beforeEach(() => {
  mocks.account = "a";
  mocks.listeners.clear();
  mocks.getCachedCurrentUser.mockReset().mockResolvedValue(cached("a"));
  mocks.getCurrentUser.mockReset().mockResolvedValue(user("a"));
  authService.setSessionScope(scope("a"));
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  authService.setSessionScope(null);
});

async function startSwitch() {
  const view = renderHook(() => useAuth(), {
    wrapper: ({ children }) => <AuthProvider>{children}</AuthProvider>,
  });
  await waitFor(() => expect(view.result.current.loading).toBe(false));
  expect(view.result.current.user?.id).toBe("a");
  const local = deferred<ReturnType<typeof retained>>();
  const cache = deferred<ReturnType<typeof cached>>();
  vi.spyOn(authService, "getRetainedCurrentUser").mockReturnValue(
    local.promise,
  );
  mocks.getCachedCurrentUser.mockImplementation(() =>
    mocks.account === "b" ? cache.promise : Promise.resolve(cached("a")),
  );
  mocks.getCurrentUser.mockRejectedValue(new Error("offline"));
  let result!: Promise<boolean>;
  await act(async () => {
    selectAccount("b");
    // The menu starts restoration before the scope bootstrap clears/publishes user.
    result = view.result.current.restoreRetainedLocalAccess();
  });
  return { local, cache, result, view };
}

it("does not use a saved session from another origin on the auth-only entry", async () => {
  mocks.runtime.isDesktop = false;
  try {
    const view = renderHook(() => useAuth(), {
      wrapper: ({ children }) => (
        <AuthProvider sameOriginOnly>{children}</AuthProvider>
      ),
    });
    await waitFor(() => expect(view.result.current.loading).toBe(false));
    await act(() => view.result.current.revalidateUserProfile());
    expect(view.result.current.isAuthenticated).toBe(false);
    expect(mocks.getCachedCurrentUser).not.toHaveBeenCalled();
    expect(mocks.getCurrentUser).not.toHaveBeenCalled();
  } finally {
    mocks.runtime.isDesktop = true;
  }
});

it("recovers a blocked capability read only when the fresh Desktop profile arrives", async () => {
  const unbind = bindClientPolicyAdmission(getWebClientCache());
  const read = vi
    .spyOn(authService, "authFetch")
    .mockResolvedValue(new Response(null, { status: 403 }));
  const profile = deferred<VerifiedUserAdmission>();
  vi.mocked(getCurrentUserWithAdmission).mockReturnValueOnce(profile.promise);
  const offer = {
    schema_version: 1,
    backend_version: null,
    features: { beta_opt_in: { state: "available" } },
  };
  try {
    const view = renderHook(() => useAuth(), { wrapper: AuthProvider });
    await waitFor(() =>
      expect(view.result.current.user?.username).toBe("a cached"),
    );
    expect(await ensureClientCapabilities()).toBeNull();
    await act(async () =>
      profile.resolve({
        user: user("a"),
        scope: scope("a"),
        reboundFrom: null,
        isCurrent: authService.captureRuntimeGuard(),
        capabilities: { value: offer, requestId: nextCapabilityRequestId() },
      }),
    );
    expect(view.result.current.user?.username).toBe("a");
    expect(await ensureClientCapabilities()).toEqual(offer);
    expect(read).toHaveBeenCalledOnce();
  } finally {
    unbind();
  }
});

describe("retained saved-account switch", () => {
  it.each(["cleared", "cached"] as const)(
    "accepts the selected owner after parallel bootstrap has %s its user",
    async (stage) => {
      const { local, cache, result, view } = await startSwitch();
      if (stage === "cached") {
        await act(async () => cache.resolve(cached("b")));
        expect(view.result.current.user?.username).toBe("b cached");
      } else {
        expect(view.result.current.user).toBeNull();
      }
      let accepted: boolean | undefined;
      await act(async () => {
        local.resolve(retained("b"));
        accepted = await result;
        cache.resolve(cached("b"));
      });
      expect(accepted).toBe(true);
      expect(view.result.current.user?.id).toBe("b");
      if (stage === "cached") {
        // A concurrent verified/cache publication is newer than the retained read.
        expect(view.result.current.user?.username).toBe("b cached");
      }
    },
  );

  it("rejects the old owner's completion after B is retired", async () => {
    const { local, cache, result, view } = await startSwitch();
    await act(async () => selectAccount("a"));
    let accepted: boolean | undefined;
    await act(async () => {
      local.resolve(retained("b"));
      accepted = await result;
      cache.resolve(cached("b"));
    });
    expect(accepted).toBe(false);
    expect(view.result.current.user?.id).toBe("a");
  });
});
