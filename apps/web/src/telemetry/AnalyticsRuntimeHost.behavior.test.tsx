import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UsageAnalytics } from "@noquitlingo/shared/telemetry";
import { AnalyticsRuntimeHost } from "./AnalyticsRuntimeHost";
import { webUsageActivity } from "./invitationActivity";

type Admission = {
  isCurrent(): boolean;
  subscribeRetirement(listener: () => void): () => void;
};
const h = vi.hoisted(() => ({
  auth: {
    user: null as null | {
      id: number;
      isLocalProfile?: boolean;
      email_verification_required?: boolean;
      is_verified?: boolean;
    },
    loading: true,
    isAuthenticated: false,
    hasRetainedLocalAccess: false,
    remoteAdmission: null as Admission | null,
  },
  desktop: { isDesktop: false, loading: false, desktopRuntimeMode: "cloud" },
  generation: 0,
  scopeListeners: new Set<() => void>(),
  tokenListeners: new Set<(token: string | null) => void>(),
  runtime: {
    consent: { synchronizeStoredDecision: vi.fn(async () => {}) },
    admit: vi.fn(async (_admission: { isCurrent(): boolean }) => {}),
    leave: vi.fn(),
    getDisclosure: vi.fn(() => null),
  },
  get: vi.fn(),
}));
vi.mock("../context/AuthContext", () => ({ useAuth: () => h.auth }));
vi.mock("../context/DesktopRuntimeContext", () => ({
  useDesktopRuntime: () => h.desktop,
}));
vi.mock("../api/auth", () => ({
  getAuthBaseUrl: () => "https://service.test/installation/api",
  getAuthSessionScope: () => "account-123",
  captureLocalAdmissionGuard: () => {
    const generation = h.generation;
    return () => generation === h.generation;
  },
  subscribeAuthSessionScope: (listener: () => void) => {
    h.scopeListeners.add(listener);
    return () => h.scopeListeners.delete(listener);
  },
  subscribeAccessToken: (listener: (token: string | null) => void) => {
    h.tokenListeners.add(listener);
    return () => h.tokenListeners.delete(listener);
  },
}));
vi.mock("./usageAnalytics", () => ({ getWebUsageAnalytics: () => h.get() }));

function publishVerified() {
  const generation = h.generation;
  let active = true;
  const listeners = new Set<() => void>();
  h.auth.remoteAdmission = {
    isCurrent: () => active && generation === h.generation,
    subscribeRetirement: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
  return () => {
    active = false;
    listeners.forEach((listener) => listener());
  };
}

beforeEach(() => {
  h.auth = {
    user: null,
    loading: true,
    isAuthenticated: false,
    hasRetainedLocalAccess: false,
    remoteAdmission: null,
  };
  h.desktop = { isDesktop: false, loading: false, desktopRuntimeMode: "cloud" };
  h.generation = 0;
  vi.clearAllMocks();
  h.get.mockReturnValue(h.runtime);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("optional web runtime admission", () => {
  it("does not load an owner for cached, retained-only, unverified or Local-Only identities", async () => {
    const view = render(<AnalyticsRuntimeHost />);
    h.auth.user = { id: 123 };
    h.auth.loading = false;
    // Real AuthProvider exposes a cached lease as authenticated, but no remote proof.
    h.auth.isAuthenticated = true;
    view.rerender(<AnalyticsRuntimeHost />);
    await vi.dynamicImportSettled();
    expect(h.get).not.toHaveBeenCalled();
    h.auth.hasRetainedLocalAccess = true;
    view.rerender(<AnalyticsRuntimeHost />);
    await vi.dynamicImportSettled();
    expect(h.get).not.toHaveBeenCalled();
    h.auth.hasRetainedLocalAccess = false;
    publishVerified();
    h.auth.user.email_verification_required = true;
    h.auth.user.is_verified = false;
    view.rerender(<AnalyticsRuntimeHost />);
    await vi.dynamicImportSettled();
    expect(h.get).not.toHaveBeenCalled();
    h.auth.user.is_verified = true;
    h.desktop.isDesktop = true;
    h.desktop.desktopRuntimeMode = "local-only";
    view.rerender(<AnalyticsRuntimeHost />);
    await vi.dynamicImportSettled();
    expect(h.get).not.toHaveBeenCalled();
    h.desktop.desktopRuntimeMode = "cloud";
    view.rerender(<AnalyticsRuntimeHost />);
    await waitFor(() => expect(h.runtime.admit).toHaveBeenCalledTimes(1));
    expect(h.runtime.admit.mock.calls[0][0]).toEqual({
      mode: "cloud",
      backend: "https://service.test/installation/api",
      account: "123",
      admitted: true,
      platform: "desktop",
      isCurrent: expect.any(Function),
    });
  });

  it("cannot re-admit stale React identity after expiry or A→B→A without a new verified proof", async () => {
    h.auth.user = { id: 123 };
    h.auth.loading = false;
    h.auth.isAuthenticated = true;
    publishVerified();
    const view = render(<AnalyticsRuntimeHost />);
    await waitFor(() => expect(h.runtime.admit).toHaveBeenCalledTimes(1));
    const first = h.runtime.admit.mock.calls[0][0];
    act(() =>
      window.dispatchEvent(
        new StorageEvent("storage", {
          key: "noquitlingo:analytics:consent:v1:test",
        }),
      ),
    );
    expect(h.runtime.consent.synchronizeStoredDecision).toHaveBeenCalledWith(
      "noquitlingo:analytics:consent:v1:test",
    );
    const retired = h.runtime.leave.mock.calls.length;
    act(() => {
      h.generation++;
      h.tokenListeners.forEach((listener) => listener(null));
      h.scopeListeners.forEach((listener) => listener());
      expect(h.runtime.leave.mock.calls.length).toBeGreaterThan(retired);
      expect(first.isCurrent()).toBe(false);
      h.generation++;
      h.scopeListeners.forEach((listener) => listener());
    });
    view.rerender(<AnalyticsRuntimeHost />);
    await vi.dynamicImportSettled();
    expect(h.runtime.admit).toHaveBeenCalledTimes(1);

    const retireAdmission = publishVerified();
    view.rerender(<AnalyticsRuntimeHost />);
    await waitFor(() => expect(h.runtime.admit).toHaveBeenCalledTimes(2));
    const second = h.runtime.admit.mock.calls[1][0];
    expect(second.isCurrent()).toBe(true);
    const beforeLogout = h.runtime.leave.mock.calls.length;
    retireAdmission();
    expect(second.isCurrent()).toBe(false);
    expect(h.runtime.leave.mock.calls.length).toBeGreaterThan(beforeLogout);
    view.unmount();
    expect(h.scopeListeners.size).toBe(0);
    expect(h.tokenListeners.size).toBe(0);
  });

  it("keeps local active time through remote expiry but not an account-generation change", async () => {
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const values = new Map<string, string>();
    const runtime = new UsageAnalytics({
      storage: {
        getItem: (key) => values.get(key) ?? null,
        setItem: (key, value) => {
          values.set(key, value);
        },
        removeItem: (key) => {
          values.delete(key);
        },
      },
      randomUUID: () => "00000000-0000-4000-8000-000000000001",
      loadAdapter: vi.fn(),
    });
    h.get.mockReturnValue({
      consent: runtime.consent,
      leave: () => runtime.leave(),
      getDisclosure: () => runtime.getDisclosure(),
      createActiveUse: (isCurrent: () => boolean) =>
        runtime.createActiveUse(isCurrent),
      admit: (admission: Parameters<UsageAnalytics["admit"]>[0]) =>
        runtime.admit(admission, {
          mode: "cloud",
          backend: "https://service.test/installation/api",
          host: "https://analytics.test",
          token: `phc_${"t".repeat(32)}`,
          environment: "staging",
          release: "test.1",
          recipient: "Test recipient",
          privacyNotice: "https://service.test/privacy",
          syntheticAccountIds: [],
        }),
    });
    h.auth.user = { id: 123 };
    h.auth.loading = false;
    h.auth.isAuthenticated = true;
    const retire = publishVerified();
    const view = render(<AnalyticsRuntimeHost />);
    await waitFor(() =>
      expect(webUsageActivity.stoppingPoint().bound).toBe(true),
    );
    const foreground = webUsageActivity.beginForeground(
      () => h.generation === 0,
    );
    foreground.ready();
    try {
      now = 10_000;
      foreground.interact();
      act(() => retire());
      h.auth.user = null;
      h.auth.isAuthenticated = false;
      view.rerender(<AnalyticsRuntimeHost />);
      expect(runtime.consent.snapshot().available).toBe(false);
      expect(webUsageActivity.stoppingPoint().bound).toBe(true);
      now = 20_000;
      foreground.interact();
      act(() => {
        h.generation++;
        h.scopeListeners.forEach((listener) => listener());
      });
      expect(webUsageActivity.stoppingPoint().bound).toBe(false);
      now = 30_000;
      foreground.interact();
      runtime.invitation.checkpoint();
      expect(
        JSON.parse(values.get("noquitlingo:analytics:invitation:v1")!).activeMs,
      ).toBe(20_000);
    } finally {
      foreground.dispose();
      view.unmount();
    }
  });

  it("fences a pending lazy import when logout retires its admission", async () => {
    h.auth.user = { id: 123 };
    h.auth.loading = false;
    h.auth.isAuthenticated = true;
    const retire = publishVerified();
    render(<AnalyticsRuntimeHost />);
    retire();
    await vi.dynamicImportSettled();
    expect(h.get).not.toHaveBeenCalled();
  });
});
