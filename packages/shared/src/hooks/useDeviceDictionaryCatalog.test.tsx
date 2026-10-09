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
});
