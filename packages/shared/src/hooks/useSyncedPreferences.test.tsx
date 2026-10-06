import * as React from "react";
import { act, create } from "react-test-renderer";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { useSyncedPreferences } from "./useSyncedPreferences";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const originalConsoleError = console.error;
const consoleErrorSpy = vi
  .spyOn(console, "error")
  .mockImplementation((...args: Parameters<typeof console.error>) => {
    if (
      typeof args[0] === "string" &&
      args[0].includes("react-test-renderer is deprecated")
    ) {
      return;
    }
    originalConsoleError(...args);
  });

afterAll(() => {
  consoleErrorSpy.mockRestore();
});

function createStorage() {
  const map = new Map<string, string>();
  return {
    getItem: vi.fn(async (key: string) => map.get(key) ?? null),
    setItem: vi.fn(async (key: string, value: string) => {
      map.set(key, value);
    }),
    removeItem: vi.fn(async (key: string) => {
      map.delete(key);
    }),
    map,
  };
}

const flushPromises = async () => {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
};

describe("useSyncedPreferences", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("hydrates cached account preferences before remote refresh", async () => {
    const storage = createStorage();
    await storage.setItem(
      "synced_preferences:https%3A%2F%2Fapi.example.com:42:default",
      JSON.stringify({
        revision: 2,
        preferences: { autoPronounce: false },
        field_updated_at: {},
        updated_at: null,
        schema_version: 1,
      }),
    );
    let resolveRemote!: (value: any) => void;
    const remote = new Promise((resolve) => {
      resolveRemote = resolve;
    });
    const api = {
      getPreferences: vi.fn(() => remote as any),
      patchPreferences: vi.fn(),
    };
    let hook!: ReturnType<typeof useSyncedPreferences>;

    function Harness() {
      hook = useSyncedPreferences({
        storage,
        api,
        account: { backendOrigin: "https://api.example.com", userId: "42" },
      });
      return null;
    }

    await act(async () => {
      create(<Harness />);
      await flushPromises();
    });
    expect(hook.data.preferences.autoPronounce).toBe(false);

    await act(async () => {
      resolveRemote({
        revision: 3,
        preferences: { autoPronounce: true },
        field_updated_at: {},
        updated_at: null,
        schema_version: 1,
      });
      await flushPromises();
    });

    expect(hook.data.preferences.autoPronounce).toBe(true);
    expect(hook.data.syncStatus).toBe("synced");
  });

  it("queues updates when remote patch fails", async () => {
    const storage = createStorage();
    const api = {
      getPreferences: vi.fn(async () => ({
        revision: 0,
        preferences: {},
        field_updated_at: {},
        updated_at: null,
        schema_version: 1,
      })),
      patchPreferences: vi.fn(async () => {
        throw new Error("offline");
      }),
    };
    let hook!: ReturnType<typeof useSyncedPreferences>;

    function Harness() {
      hook = useSyncedPreferences({
        storage,
        api,
        account: { backendOrigin: "https://api.example.com", userId: "42" },
        debounceMs: 0,
      });
      return null;
    }

    await act(async () => {
      create(<Harness />);
      await flushPromises();
    });
    await act(async () => {
      await hook.actions.updatePreference("autoPronounce", false);
      await flushPromises();
    });

    expect(hook.data.preferences.autoPronounce).toBe(false);
    expect(hook.data.syncStatus).toBe("offline-pending");
    const pending = JSON.parse(
      storage.map.get(
        "synced_preferences_pending:https%3A%2F%2Fapi.example.com:42:default",
      )!,
    );
    expect(pending.version).toBe(2);
    expect(pending.changes.autoPronounce.value).toBe(false);
    expect(pending.sending.changes).toEqual({ autoPronounce: false });
  });

  it("uses separate cache keys for different accounts", async () => {
    const storage = createStorage();
    const api = {
      getPreferences: vi.fn(async () => ({
        revision: 1,
        preferences: { theme: "light" },
        field_updated_at: {},
        updated_at: null,
        schema_version: 1,
      })),
      patchPreferences: vi.fn(),
    };
    let hook!: ReturnType<typeof useSyncedPreferences>;

    function Harness({ userId }: { userId: string }) {
      hook = useSyncedPreferences({
        storage,
        api,
        account: { backendOrigin: "https://api.example.com", userId },
      });
      return null;
    }

    let renderer: ReturnType<typeof create>;
    await act(async () => {
      renderer = create(<Harness userId="42" />);
      await flushPromises();
    });
    await act(async () => {
      renderer.update(<Harness userId="84" />);
      await flushPromises();
    });

    expect(storage.setItem).toHaveBeenCalledWith(
      "synced_preferences:https%3A%2F%2Fapi.example.com:42:default",
      expect.any(String),
    );
    expect(storage.setItem).toHaveBeenCalledWith(
      "synced_preferences:https%3A%2F%2Fapi.example.com:84:default",
      expect.any(String),
    );
    expect(hook.data.syncStatus).toBe("synced");
  });

  it("stays local when signed out", async () => {
    const storage = createStorage();
    const api = {
      getPreferences: vi.fn(),
      patchPreferences: vi.fn(),
    };
    let hook!: ReturnType<typeof useSyncedPreferences>;

    function Harness() {
      hook = useSyncedPreferences({ storage, api, account: null });
      return null;
    }

    await act(async () => {
      create(<Harness />);
      await flushPromises();
    });
    await act(async () => {
      await hook.actions.updatePreference("autoPronounce", false);
      await flushPromises();
    });

    expect(hook.data.preferences.autoPronounce).toBe(false);
    expect(hook.data.syncStatus).toBe("local");
    expect(api.getPreferences).not.toHaveBeenCalled();
    expect(api.patchPreferences).not.toHaveBeenCalled();
  });
});
