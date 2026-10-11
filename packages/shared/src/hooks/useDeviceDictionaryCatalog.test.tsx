import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useDeviceDictionaryCatalog } from "./useDeviceDictionaryCatalog";
import type {
  DeviceCatalog,
  LocalDictionaryPort,
  LocalDictionaryResponse,
  LocalDictionaryRequest,
} from "../localDictionaries/types";
(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
const trees: ReactTestRenderer[] = [];
afterEach(async () => {
  await act(async () => {
    trees.splice(0).forEach((t) => t.unmount());
  });
});
const catalog: DeviceCatalog = {
  supported: true,
  qualified: false,
  policy: "local-only",
  sources: [],
  folders: [],
};
const flush = async () => {
  for (let i = 0; i < 40; i++) await Promise.resolve();
};
async function mount(port?: LocalDictionaryPort) {
  let model!: ReturnType<typeof useDeviceDictionaryCatalog>;
  function Harness() {
    model = useDeviceDictionaryCatalog(port);
    return null;
  }
  await act(async () => {
    trees.push(create(<Harness />));
  });
  return () => model;
}
describe("device dictionary settings view model", () => {
  it("leaves unsupported platforms on their existing online behavior", async () => {
    const model = await mount();
    expect(model().data).toMatchObject({
      supported: false,
      lookupPolicy: "selected-online",
    });
    expect(await model().actions.perform({ operation: "retire" })).toBe(false);
  });
  it("defaults unresolved native policy to local-only and restores it without remote auth", async () => {
    let resolve!: (r: LocalDictionaryResponse) => void;
    const port: LocalDictionaryPort = {
      subscribe: () => () => undefined,
      request: vi.fn(
        () =>
          new Promise<LocalDictionaryResponse>((done) => {
            resolve = done;
          }),
      ),
    };
    const model = await mount(port);
    expect(model().data.lookupPolicy).toBe("local-only");
    await act(async () => {
      resolve({ status: "ok", data: catalog });
      await flush();
    });
    expect(model().data.catalog).toEqual(catalog);
  });
  it("addresses cancellation to its owned operation and exposes controlled failure codes", async () => {
    let resolve!: (r: LocalDictionaryResponse) => void;
    const request = vi.fn(
      async (r: LocalDictionaryRequest): Promise<LocalDictionaryResponse> =>
        r.operation === "link"
          ? new Promise((done) => {
              resolve = done;
            })
          : { status: "ok", data: r.operation === "catalog" ? catalog : null },
    );
    const model = await mount({ request, subscribe: () => () => undefined });
    let result!: Promise<boolean>;
    await act(async () => {
      result = model().actions.perform({
        operation: "link",
        requestId: "owned",
      });
      await flush();
    });
    expect(model().data.busy).toBe(true);
    act(() => model().actions.cancel());
    expect(request).toHaveBeenCalledWith({
      operation: "cancel",
      requestId: "owned",
    });
    await act(async () => {
      resolve({ status: "error", code: "permission-required" });
      await result;
    });
    expect(model().data).toMatchObject({
      busy: false,
      code: "permission-required",
    });
  });
  it("queues rapid choices with immediate feedback, no preparation row, and failure rollback", async () => {
    let finish!: () => void;
    const gate = new Promise<void>((resolve) => {
      finish = resolve;
    });
    let persisted: DeviceCatalog = {
      ...catalog,
      sources: [
        {
          installationId: "one",
          folderId: "folder",
          title: "Dictionary",
          revision: "r1",
          enabled: false,
          order: 0,
          status: "ready",
          warnings: [],
          contentBytes: "100",
          indexBytes: "10",
          themeMode: "app",
        },
      ],
    };
    const request = vi.fn(
      async (r: LocalDictionaryRequest): Promise<LocalDictionaryResponse> => {
        if (r.operation === "enabled") {
          await gate;
          persisted = {
            ...persisted,
            sources: persisted.sources.map((s) => ({
              ...s,
              enabled: r.enabled,
            })),
          };
        }
        if (r.operation === "theme")
          return { status: "error", code: "read-failed" };
        return { status: "ok", data: structuredClone(persisted) };
      },
    );
    const model = await mount({ request, subscribe: () => () => undefined });
    let first!: Promise<boolean>,
      second!: Promise<boolean>,
      theme!: Promise<boolean>;
    await act(async () => {
      first = model().actions.perform({
        operation: "enabled",
        installationId: "one",
        enabled: true,
      });
      await flush();
    });
    expect(model().data).toMatchObject({ busy: false, saving: true });
    expect(model().data.catalog?.sources[0].enabled).toBe(true);
    await act(async () => {
      second = model().actions.perform({
        operation: "enabled",
        installationId: "one",
        enabled: false,
      });
      theme = model().actions.perform({
        operation: "theme",
        installationId: "one",
        themeMode: "dictionary",
      });
      await flush();
    });
    expect(model().data.catalog?.sources[0]).toMatchObject({
      enabled: false,
      themeMode: "dictionary",
    });
    await act(async () => {
      finish();
      expect(await first).toBe(true);
      expect(await second).toBe(true);
      expect(await theme).toBe(false);
    });
    expect(
      request.mock.calls
        .filter(([r]) => r.operation !== "catalog")
        .map(([r]) => r.operation),
    ).toEqual(["enabled", "enabled", "theme"]);
    expect(model().data).toMatchObject({
      busy: false,
      saving: false,
      code: "read-failed",
    });
    expect(model().data.catalog?.sources[0]).toMatchObject({
      enabled: false,
      themeMode: "app",
    });
  });
  it("does not authorize online lookups from an optimistic setting", async () => {
    let finish!: () => void;
    const gate = new Promise<void>((resolve) => {
      finish = resolve;
    });
    let persisted = catalog;
    const model = await mount({
      subscribe: () => () => undefined,
      request: async (r) => {
        if (r.operation === "policy") {
          await gate;
          persisted = { ...catalog, policy: r.policy };
        }
        return { status: "ok", data: persisted };
      },
    });
    let result!: Promise<boolean>;
    await act(async () => {
      result = model().actions.perform({
        operation: "policy",
        policy: "selected-online",
      });
      await flush();
    });
    expect(model().data.catalog?.policy).toBe("selected-online");
    expect(model().data.lookupPolicy).toBe("local-only");
    await act(async () => {
      finish();
      await result;
    });
    expect(model().data.lookupPolicy).toBe("selected-online");
  });
  it("does not let a stale subscription read replace a confirmed setting", async () => {
    let notify!: () => void;
    let stale!: (r: LocalDictionaryResponse) => void;
    let deferRead = false;
    let persisted = catalog;
    const model = await mount({
      subscribe: (listener) => {
        notify = listener;
        return () => undefined;
      },
      request: async (r) => {
        if (r.operation === "policy")
          persisted = { ...catalog, policy: r.policy };
        if (r.operation === "catalog" && deferRead) {
          deferRead = false;
          return new Promise((resolve) => {
            stale = resolve;
          });
        }
        return { status: "ok", data: persisted };
      },
    });
    await act(async () => {
      deferRead = true;
      notify();
      await flush();
    });
    await act(async () => {
      await model().actions.perform({
        operation: "policy",
        policy: "selected-online",
      });
    });
    await act(async () => {
      stale({ status: "ok", data: catalog });
      await flush();
    });
    expect(model().data.catalog?.policy).toBe("selected-online");
    expect(model().data.lookupPolicy).toBe("selected-online");
  });
});
