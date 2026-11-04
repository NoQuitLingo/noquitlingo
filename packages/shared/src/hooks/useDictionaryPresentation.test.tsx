import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useDictionaryPresentation } from "./useDictionaryPresentation";

import { useDeviceDictionaryEntries } from "./useDeviceDictionaryEntries";
import type {
  DeviceCatalog,
  LocalDictionaryRequest,
  LocalDictionaryResponse,
} from "../localDictionaries/types";
import {
  presentationAssetBase,
  type ResolvedDictionaryTheme,
} from "../localDictionaries/presentation";
(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
const trees: ReactTestRenderer[] = [];
afterEach(async () => {
  await act(async () => {
    trees.splice(0).forEach((t) => t.unmount());
  });
});
const flush = async () => {
  for (let i = 0; i < 80; i++) await Promise.resolve();
};
const session = {
  presentationId: "viewer",
  capability: "c".repeat(43),
  assetBase: presentationAssetBase("desktop", "viewer", "c".repeat(43)),
};
const theme: ResolvedDictionaryTheme = {
  background: "#fff",
  foreground: "#111",
  link: "#333",
  border: "#888",
  fontFamily: "Arial, sans-serif",
  fontSize: 16,
  lineHeight: 1.5,
  colorScheme: "light",
};
const catalog: DeviceCatalog = {
  supported: true,
  qualified: false,
  folders: [],
  sources: [
    {
      installationId: "local",
      folderId: "folder",
      title: "Local",
      enabled: true,
      order: 0,
      revision: "r1",
      status: "ready",
      warnings: [],
      contentBytes: "100",
      indexBytes: "0",
      themeMode: "app",
    },
  ],
};
function port() {
  let listener: () => void = () => undefined;
  const request = vi.fn(
    async (r: LocalDictionaryRequest): Promise<LocalDictionaryResponse> => {
      switch (r.operation) {
        case "catalog":
          return { status: "ok", data: catalog };
        case "presentation-begin":
          return { status: "ok", data: session };
        case "document":
          return {
            status: "ok",
            data: {
              installationId: "local",
              revision: "r1",
              documentId: r.documentId,
              headword: "US",
              text: '<p>US</p><img src="word.png"><script>fetch("https://bad")</script><a href="entry://A">A</a>',
              stylesheets: [],
            },
          };
        case "presentation-publish":
          return {
            status: "ok",
            data: { url: session.assetBase.slice(0, -6) + "document" },
          };
        case "presentation-theme":
          return {
            status: "ok",
            data: { css: "body{color:red}", preserveColors: false },
          };
        case "presentation-action":
          return {
            status: "ok",
            data: { link: { id: r.linkId, kind: "entry", word: "A" } },
          };
        default:
          return { status: "ok", data: null };
      }
    },
  );
  return {
    request,
    subscribe: (fn: () => void) => {
      listener = fn;
      return () => {
        listener = () => undefined;
      };
    },
    emit: () => listener(),
  };
}
async function mount(p = port()) {
  let model!: ReturnType<typeof useDictionaryPresentation>;
  let input = {
    port: p,
    installationId: "local",
    revision: "r1",
    documentId: "d1",
    theme,
    onEntry: vi.fn(),
    onClose: vi.fn(),
    onScroll: vi.fn(),
    sendCommand: vi.fn(),
  };
  function Harness() {
    model = useDictionaryPresentation(input);
    return null;
  }
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(<Harness />);
    trees.push(tree);
    await flush();
  });
  return {
    model: () => model,
    p,
    input,
    tree,
    update: async (next: Partial<typeof input>) => {
      input = { ...input, ...next };
      await act(async () => {
        tree.update(<Harness />);
        await flush();
      });
    },
  };
}
describe("owned local dictionary presentation", () => {
  it("rereads a returning document under a new authorized capability", async () => {
    const p = port();
    const original = p.request.getMockImplementation()!;
    let number = 0;
    p.request.mockImplementation(async (r) => {
      if (r.operation === "presentation-begin") {
        const presentationId = `viewer${++number}`;
        return {
          status: "ok",
          data: {
            ...session,
            presentationId,
            assetBase: presentationAssetBase(
              "desktop",
              presentationId,
              session.capability,
            ),
          },
        };
      }
      if (r.operation === "presentation-publish")
        return {
          status: "ok",
          data: {
            url:
              presentationAssetBase(
                "desktop",
                r.presentationId,
                r.capability,
              ).slice(0, -6) + "document",
          },
        };
      return original(r);
    });
    const h = await mount(p);
    await h.update({ documentId: "d2" });
    await h.update({ documentId: "d1" });
    expect(
      p.request.mock.calls.filter(([r]) => r.operation === "document"),
    ).toHaveLength(3);
    expect(number).toBe(3);
    expect(h.model().data.session?.presentationId).toBe("viewer3");
    const publications = p.request.mock.calls
      .map(([r]) => r)
      .filter((r) => r.operation === "presentation-publish");
    expect(publications[2].prepared.html).toContain(
      presentationAssetBase("desktop", "viewer3", session.capability) + "a0",
    );
    expect(publications[2].prepared.html).not.toContain("viewer1");
    expect(h.model().data.pending).toBe(true);
    // A failed host reauthorization never becomes a successful display.
    p.request.mockImplementation(async (r) =>
      r.operation === "presentation-begin"
        ? { status: "error", code: "source-changed" }
        : original(r),
    );
    await h.update({ documentId: "d2" });
    expect(h.model().data.url).toBeUndefined();
    expect(h.model().data.code).toBe("source-changed");
  });
  it("prepares only the active document and publishes inert data to an opaque host URL", async () => {
    const h = await mount();
    expect(h.model().data.url).toBe(
      session.assetBase.slice(0, -6) + "document",
    );
    const publish = h.p.request.mock.calls
      .map(([r]) => r)
      .find((r) => r.operation === "presentation-publish")!;
    if (publish.operation !== "presentation-publish")
      throw new Error("fixture");
    expect(publish.prepared.html).not.toContain("script");
    expect(publish.prepared.html).not.toContain("https://bad");
    expect(
      h.p.request.mock.calls.filter(([r]) => r.operation === "document"),
    ).toHaveLength(1);
    expect(h.model().data.warnings).toContain("active-content-removed");
  });
  it("keeps loading until the current viewer has settled, ignoring stale ready events", async () => {
    const h = await mount();
    expect(h.model().data.url).toBeDefined();
    expect(h.model().data.pending).toBe(true);
    await act(async () => {
      h.model().actions.event({
        type: "ready",
        presentationId: session.presentationId,
        capability: "wrong",
      });
      await flush();
    });
    expect(h.model().data.pending).toBe(true);
    await act(async () => {
      h.model().actions.event({
        type: "ready",
        presentationId: session.presentationId,
        capability: session.capability,
      });
      await flush();
    });
    expect(h.model().data.pending).toBe(false);
    expect(
      h.p.request.mock.calls.filter(([r]) => r.operation === "document"),
    ).toHaveLength(1);
  });
  it("does not misreport optional font fallback as unavailable images, audio or links", async () => {
    const h = await mount();
    await act(async () => {
      h.model().actions.event({
        type: "style-error",
        presentationId: session.presentationId,
        capability: session.capability,
      });
      await flush();
    });
    expect(h.model().data.warnings).toContain("styles-limited");
    expect(h.model().data.warnings).not.toContain("assets-unavailable");
    await act(async () => {
      h.model().actions.event({
        type: "asset-error",
        presentationId: session.presentationId,
        capability: session.capability,
      });
      await flush();
    });
    expect(h.model().data.warnings).toContain("assets-unavailable");
  });
  it("updates themes without rereading the body and validates session events", async () => {
    const h = await mount();
    await h.update({
      theme: { ...theme, colorScheme: "dark", background: "#000" },
    });
    expect(
      h.p.request.mock.calls.filter(([r]) => r.operation === "document"),
    ).toHaveLength(1);
    expect(h.input.sendCommand).toHaveBeenCalledWith(
      expect.objectContaining({ type: "theme" }),
    );
    await act(async () => {
      h.model().actions.event({
        type: "action",
        presentationId: "spoof",
        capability: session.capability,
        value: "l0",
      });
      h.model().actions.event({
        type: "scroll",
        presentationId: session.presentationId,
        capability: session.capability,
        value: -1,
      });
      await flush();
    });
    expect(
      h.p.request.mock.calls.filter(
        ([r]) => r.operation === "presentation-action",
      ),
    ).toHaveLength(0);
    expect(h.input.onScroll).not.toHaveBeenCalled();
    await act(async () => {
      h.model().actions.event({
        type: "action",
        presentationId: session.presentationId,
        capability: session.capability,
        value: "l0",
      });
      await flush();
    });
    expect(h.input.onEntry).toHaveBeenCalledWith("A");
    expect(h.p.request).toHaveBeenCalledWith({
      operation: "presentation-close",
      presentationId: session.presentationId,
      capability: session.capability,
    });
  });
  it("closes a late successful begin after unmount instead of leaking a capability", async () => {
    const p = port();
    let finish!: (response: LocalDictionaryResponse) => void;
    const original = p.request.getMockImplementation()!;
    p.request.mockImplementation((r) =>
      r.operation === "presentation-begin"
        ? new Promise((resolve) => {
            finish = resolve;
          })
        : original(r),
    );
    const h = await mount(p);
    await act(async () => {
      h.tree.unmount();
      await flush();
    });
    await act(async () => {
      finish({ status: "ok", data: session });
      await flush();
    });
    expect(p.request).toHaveBeenCalledWith({
      operation: "presentation-close",
      presentationId: session.presentationId,
      capability: session.capability,
    });
    expect(
      p.request.mock.calls.filter(([r]) => r.operation === "document"),
    ).toHaveLength(0);
  });
  it("rejects a host URL outside the exact presentation and closes before recovery", async () => {
    const p = port();
    const original = p.request.getMockImplementation()!;
    p.request.mockImplementation((r) =>
      r.operation === "presentation-publish"
        ? Promise.resolve({
            status: "ok",
            data: { url: "https://outside.test/document" },
          })
        : original(r),
    );
    const h = await mount(p);
    expect(h.model().data.url).toBeUndefined();
    expect(h.model().data.code).toBe("invalid-request");
    expect(p.request).toHaveBeenCalledWith(
      expect.objectContaining({
        operation: "presentation-close",
        presentationId: session.presentationId,
      }),
    );
  });
  it("cancels late publication and ignores its result after viewer retirement", async () => {
    const p = port();
    const original = p.request.getMockImplementation()!;
    let finish!: (response: LocalDictionaryResponse) => void;
    p.request.mockImplementation((r) =>
      r.operation === "presentation-publish"
        ? new Promise((resolve) => {
            finish = resolve;
          })
        : original(r),
    );
    const h = await mount(p);
    expect(h.model().data.pending).toBe(true);
    const publish = p.request.mock.calls
      .map(([r]) => r)
      .find((r) => r.operation === "presentation-publish")!;
    if (publish.operation !== "presentation-publish")
      throw new Error("fixture");
    await act(async () => {
      h.tree.unmount();
      await flush();
    });
    expect(p.request).toHaveBeenCalledWith({
      operation: "cancel",
      requestId: publish.requestId,
    });
    await act(async () => {
      finish({
        status: "ok",
        data: { url: session.assetBase.slice(0, -6) + "document" },
      });
      await flush();
    });
    expect(h.model().data.url).toBeUndefined();
    expect(h.input.onEntry).not.toHaveBeenCalled();
    expect(p.request).toHaveBeenCalledWith(
      expect.objectContaining({ operation: "presentation-close" }),
    );
  });
  it("closes a retired viewer without claiming that its source changed", async () => {
    const h = await mount();
    await act(async () => {
      h.model().actions.event({
        type: "retired",
        presentationId: session.presentationId,
        capability: session.capability,
      });
      await flush();
    });
    expect(h.input.onClose).toHaveBeenCalledOnce();
    expect(h.model().data.url).toBeUndefined();
    expect(h.model().data.code).toBeUndefined();
    expect(h.p.request).toHaveBeenCalledWith({
      operation: "presentation-close",
      presentationId: session.presentationId,
      capability: session.capability,
    });
    await act(async () => {
      h.model().actions.event({
        type: "action",
        presentationId: session.presentationId,
        capability: session.capability,
        value: "l0",
      });
      await flush();
    });
    expect(h.input.onEntry).not.toHaveBeenCalled();
  });
  it("retires on source replacement and exposes a controlled recovery code", async () => {
    const h = await mount();
    const original = h.p.request.getMockImplementation()!;
    h.p.request.mockImplementation((r) =>
      r.operation === "catalog"
        ? Promise.resolve({
            status: "ok",
            data: {
              ...catalog,
              sources: catalog.sources.map((s) => ({ ...s, revision: "r2" })),
            },
          })
        : original(r),
    );
    await act(async () => {
      h.p.emit();
      await flush();
    });
    expect(h.model().data).toMatchObject({
      code: "source-changed",
      pending: false,
    });
    expect(h.model().data.url).toBeUndefined();
  });
  it("does not silently use another document or remote path after an entry read error", async () => {
    const p = port();
    const original = p.request.getMockImplementation()!;
    p.request.mockImplementation((r) =>
      r.operation === "document"
        ? Promise.resolve({ status: "error", code: "invalid-dictionary" })
        : original(r),
    );
    const h = await mount(p);
    expect(h.model().data).toMatchObject({
      code: "invalid-dictionary",
      pending: false,
    });
    expect(
      p.request.mock.calls.filter(
        ([r]) => r.operation === "presentation-publish",
      ),
    ).toHaveLength(0);
  });
  it.each([
    { query: "US", lookupQuery: undefined },
    { query: "the US", lookupQuery: "US" },
  ])(
    "paginates $query with the exact successful query and retains only one finite page",
    async ({ query, lookupQuery }) => {
      const p = port();
      const body = {
        kind: "html" as const,
        lookupQuery,
        documents: Array.from({ length: 8 }, (_, i) => ({
          documentId: `d${i}`,
          headword: "US",
        })),
        nextOffset: 8,
        total: 9,
      };
      p.request.mockImplementation(async (r) =>
        r.operation === "lookup"
          ? {
              status: "ok",
              data: {
                source: { origin: "device", installationId: "local" },
                revision: "r1",
                status: "found",
                body: {
                  kind: "html",
                  documents: [{ documentId: "d8", headword: "US" }],
                  total: 9,
                },
              },
            }
          : { status: "ok", data: null },
      );
      let model!: ReturnType<typeof useDeviceDictionaryEntries>;
      function Harness() {
        model = useDeviceDictionaryEntries({
          port: p,
          installationId: "local",
          revision: "r1",
          query,
          body,
        });
        return null;
      }
      await act(async () => {
        trees.push(create(<Harness />));
        await flush();
      });
      expect(model.data.document?.documentId).toBe("d0");
      await act(async () => {
        model.actions.next();
        await flush();
      });
      expect(p.request).toHaveBeenCalledWith(
        expect.objectContaining({
          operation: "lookup",
          query: "US",
          offset: 8,
        }),
      );
      expect(model.data.body.documents).toHaveLength(1);
      expect(model.data.offset).toBe(8);
      expect(model.data.document?.documentId).toBe("d8");
    },
  );
});
