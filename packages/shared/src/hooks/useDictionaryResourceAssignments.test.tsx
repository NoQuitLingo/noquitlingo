import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useDictionaryResourceAssignments } from "./useDictionaryResourceAssignments";
import type {
  DeviceResourceConfiguration,
  LocalDictionaryPort,
  LocalDictionaryResponse,
} from "../localDictionaries/types";
(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
const trees: ReactTestRenderer[] = [];
afterEach(async () => {
  await act(async () => trees.splice(0).forEach((tree) => tree.unmount()));
});
const config: DeviceResourceConfiguration = {
  installationId: "one",
  grantRevision: "grant1",
  assignments: [],
  directory: "",
  entries: [
    { kind: "file", path: "A.mdd" },
    { kind: "directory", path: "shared" },
  ],
};
async function mount(port: LocalDictionaryPort) {
  let model!: ReturnType<typeof useDictionaryResourceAssignments>;
  function Harness({ id }: { id: string }) {
    model = useDictionaryResourceAssignments(port, id);
    return null;
  }
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(<Harness id="one" />);
    trees.push(tree);
  });
  return {
    model: () => model,
    changeSource: async () => {
      await act(async () => tree.update(<Harness id="two" />));
    },
    tree,
  };
}
describe("resource assignment setup", () => {
  it("browses without granting access, retains explicit choices and saves against the observed grant", async () => {
    const request = vi.fn<LocalDictionaryPort["request"]>(async (r) => {
      if (r.operation === "resources-list")
        return { status: "ok", data: { ...config, directory: r.directory } };
      if (r.operation === "resources-assign")
        return {
          status: "ok",
          data: {
            supported: true,
            qualified: false,
            policy: "local-only",
            folders: [],
            sources: [
              { installationId: "one", resourceGrantRevision: "grant2" },
            ],
          },
        } as LocalDictionaryResponse;
      return { status: "ok", data: null };
    });
    const { model, tree } = await mount({ request, subscribe: () => () => {} });
    act(() => model().toggle({ kind: "file", path: "A.mdd" }));
    await act(async () => model().browse("shared"));
    expect(model().draft).toEqual([{ kind: "file", path: "A.mdd" }]);
    expect(request).not.toHaveBeenCalledWith(
      expect.objectContaining({ operation: "resources-assign" }),
    );
    await act(async () => {
      expect(await model().save()).toBe(true);
    });
    expect(request).toHaveBeenCalledWith(
      expect.objectContaining({
        operation: "resources-assign",
        grantRevision: "grant1",
        assignments: [{ kind: "file", path: "A.mdd" }],
      }),
    );
    expect(model().saved).toBe(true);
    // A retired editor must not deliver a late save response.
    let finish!: (value: LocalDictionaryResponse) => void;
    vi.mocked(request).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    let saving!: Promise<boolean>;
    act(() => {
      saving = model().save();
    });
    await act(async () => tree.unmount());
    expect(request).toHaveBeenCalledWith(
      expect.objectContaining({ operation: "cancel" }),
    );
    finish({ status: "ok", data: null });
    expect(await saving).toBe(false);
  });
  it("rejects changed grants and resets drafts when the selected source changes", async () => {
    let grantRevision = "grant1";
    const request = vi.fn<LocalDictionaryPort["request"]>(async (r) => ({
      status: "ok",
      data:
        r.operation === "resources-list"
          ? {
              ...config,
              installationId: r.installationId,
              directory: r.directory,
              grantRevision,
            }
          : null,
    }));
    const { model, changeSource } = await mount({
      request,
      subscribe: () => () => {},
    });
    act(() => model().toggle({ kind: "file", path: "A.mdd" }));
    grantRevision = "changed";
    await act(async () => model().browse("shared"));
    expect(model().error).toBe("source-changed");
    expect(await model().save()).toBe(false);
    await changeSource();
    expect(model().error).toBeUndefined();
    expect(model().location.directory).toBe("");
    expect(model().data?.installationId).toBe("two");
    expect(model().draft).toEqual([]);
  });
});
