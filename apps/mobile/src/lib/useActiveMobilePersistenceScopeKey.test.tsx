import { act, renderHook, waitFor } from "@testing-library/react-native/pure";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import {
  ClientReadCache,
  createMemoryCacheStorage,
} from "@noquitlingo/shared/client-cache";
import { useActiveMobilePersistenceScopeKey } from "./useActiveMobilePersistenceScopeKey";
const fixture = vi.hoisted(() => ({
  cache: null as unknown as ClientReadCache,
  resolve: vi.fn(),
  segments: ["podcast", "7"],
  user: { id: 1, email: "same@example.test" },
}));
vi.mock("./mobileClientCache", () => ({
  getMobileClientCache: () => fixture.cache,
}));
vi.mock("./persistenceScope", () => ({
  getActiveMobilePersistenceScope: fixture.resolve,
}));
vi.mock("expo-router", () => ({ useSegments: () => fixture.segments }));
vi.mock("@noquitlingo/store", () => ({
  useCurrentUser: () => fixture.user,
}));
const a = JSON.stringify(["https://a.test", "a"]);
const b = JSON.stringify(["https://b.test", "b"]);
beforeEach(() => {
  vi.clearAllMocks();
  fixture.segments = ["podcast", "7"];
  fixture.user = { id: 1, email: "same@example.test" };
  fixture.cache = new ClientReadCache(createMemoryCacheStorage());
  fixture.cache.setScope(a);
});
afterEach(() => fixture.cache.dispose());
describe("active mobile persistence scope", () => {
  it("hides old download scope while the same user ID on another backend resolves", async () => {
    fixture.resolve.mockResolvedValueOnce({
      scopeId: "download-a",
      accountId: "a",
      backendBaseUrl: "https://a.test",
    });
    const hook = renderHook(() => useActiveMobilePersistenceScopeKey());
    await waitFor(() => expect(hook.result.current).toBe("download-a"));
    let finish!: (value: {
      scopeId: string;
      accountId: string;
      backendBaseUrl: string;
    }) => void;
    fixture.resolve.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    await act(async () => {
      fixture.cache.setScope(b);
    });
    expect(hook.result.current).toBeNull();
    await act(async () => {
      finish({
        scopeId: "download-b",
        accountId: "b",
        backendBaseUrl: "https://b.test",
      });
    });
    expect(hook.result.current).toBe("download-b");
    await act(async () => {
      fixture.cache.setScope(null);
    });
    expect(hook.result.current).toBeNull();
  });
  it("keeps a validated scope through route changes instead of disabling mounted queries", async () => {
    fixture.resolve.mockResolvedValueOnce({
      scopeId: "download-a",
      accountId: "a",
      backendBaseUrl: "https://a.test",
    });
    const hook = renderHook(() => useActiveMobilePersistenceScopeKey());
    await waitFor(() => expect(hook.result.current).toBe("download-a"));

    fixture.resolve.mockImplementation(() => new Promise(() => undefined));
    fixture.segments = ["podcast", "8"];
    await act(async () => hook.rerender(undefined));

    expect(hook.result.current).toBe("download-a");
    expect(fixture.resolve).toHaveBeenCalledTimes(1);
  });

  it("restores a verified scope on the very first render of a reopened screen", async () => {
    fixture.resolve.mockResolvedValueOnce({
      scopeId: "download-a",
      accountId: "a",
      backendBaseUrl: "https://a.test",
    });
    const first = renderHook(() => useActiveMobilePersistenceScopeKey());
    await waitFor(() => expect(first.result.current).toBe("download-a"));
    await act(async () => first.unmount());
    fixture.resolve.mockImplementation(() => new Promise(() => undefined));
    const paints: Array<string | null> = [];
    const reopened = renderHook(() => {
      const scope = useActiveMobilePersistenceScopeKey();
      paints.push(scope);
      return scope;
    });
    expect(paints[0]).toBe("download-a");
    expect(fixture.resolve).toHaveBeenCalledTimes(1);
    await act(async () => {
      fixture.cache.setScope(b);
      fixture.cache.setScope(a);
    });
    expect(reopened.result.current).toBeNull();
  });

  it("rejects an old resolver result after a backend switch", async () => {
    let finishA!: (value: {
      scopeId: string;
      accountId: string;
      backendBaseUrl: string;
    }) => void;
    fixture.resolve.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishA = resolve;
        }),
    );
    const hook = renderHook(() => useActiveMobilePersistenceScopeKey());
    fixture.resolve.mockResolvedValueOnce({
      scopeId: "download-b",
      accountId: "b",
      backendBaseUrl: "https://b.test",
    });
    await act(async () => {
      fixture.cache.setScope(b);
    });
    await waitFor(() => expect(hook.result.current).toBe("download-b"));
    await act(async () => {
      finishA({
        scopeId: "download-a",
        accountId: "a",
        backendBaseUrl: "https://a.test",
      });
    });
    expect(hook.result.current).toBe("download-b");
  });
});
