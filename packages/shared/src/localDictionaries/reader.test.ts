import { afterEach, describe, expect, it, vi } from "vitest";
import { createLinkedDictionaryReader } from "./reader";
import {
  observeDictionaryLookup,
  type DictionaryLookupState,
  type DictionaryReader,
} from "../utils/dictionaryLookupReader";
import type {
  DeviceCatalog,
  DeviceSource,
  LocalDictionaryPort,
  LocalDictionaryRequest,
  LocalDictionaryResponse,
} from "./types";

const source = (id = "opaque", revision = "r1"): DeviceSource => ({
  installationId: id,
  folderId: "folder",
  title: "Device",
  enabled: true,
  order: 0,
  revision,
  status: "ready",
  warnings: [],
  contentBytes: "4096",
  indexBytes: "0",
  themeMode: "app",
});
const flush = async () => {
  for (let i = 0; i < 60; i++) await Promise.resolve();
};
const cleanups: (() => void)[] = [];
afterEach(() => {
  cleanups
    .splice(0)
    .reverse()
    .forEach((f) => f());
});
function setup(policy: DeviceCatalog["policy"] = "local-only") {
  let catalog: DeviceCatalog = {
    supported: true,
    qualified: false,
    sources: [source()],
    folders: [],
    policy,
  };
  const listeners = new Set<() => void>();
  const scopeListeners = new Set<
    (event: "scope" | "denied" | "invalidate") => void
  >();
  let nativeResult:
    | ((r: LocalDictionaryRequest) => Promise<LocalDictionaryResponse>)
    | undefined;
  const request = vi.fn(
    async (r: LocalDictionaryRequest): Promise<LocalDictionaryResponse> => {
      if (r.operation === "catalog") return { status: "ok", data: catalog };
      if (r.operation === "lookup") {
        if (nativeResult) return nativeResult(r);
        return {
          status: "ok",
          data: {
            source: { origin: "device", installationId: r.installationId },
            revision: catalog.sources.find(
              (s) => s.installationId === r.installationId,
            )!.revision,
            status: "found",
            body: {
              kind: "html",
              documents: [{ documentId: "record", headword: r.query }],
              total: 1,
            },
          },
        };
      }
      return { status: "ok", data: null };
    },
  );
  const port: LocalDictionaryPort = {
    request,
    subscribe: (f) => {
      listeners.add(f);
      return () => listeners.delete(f);
    },
  };
  let resolveRemote!: (v: any) => void;
  let rejectRemote!: (v: any) => void;
  const remotePromise = new Promise<any>((resolve, reject) => {
    resolveRemote = resolve;
    rejectRemote = reject;
  });
  let remoteScope: string | null = "account-scope";
  const remote: DictionaryReader = {
    getScope: () => remoteScope,
    sources: vi.fn(async () => ({
      data: {
        items: [
          { source_id: "online", status: "ready", capabilities: ["entry"] },
        ],
        runtime: { state: "ready" as const },
      },
    })),
    lookup: vi.fn(() => remotePromise),
    subscribe: (f) => {
      scopeListeners.add(f);
      return () => scopeListeners.delete(f);
    },
  };
  let state: DictionaryLookupState = { data: null, pending: true };
  const retired = vi.fn();
  const start = (
    word = "US",
    ids: string[] = [],
    preferredSourceId?: string,
  ) => {
    const reader = createLinkedDictionaryReader(port, remote);
    const owner = observeDictionaryLookup({
      reader,
      word,
      sourceIds: ids,
      preferredSourceId,
      onChange: (v) => {
        state = v;
      },
      onScopeRetired: retired,
    });
    cleanups.push(() => owner.dispose());
    return owner;
  };
  return {
    port,
    request,
    remote,
    start,
    state: () => state,
    retired,
    resolveRemote,
    rejectRemote,
    replace: (next: DeviceCatalog) => {
      catalog = next;
      listeners.forEach((f) => f());
    },
    catalog: () => catalog,
    setScope: (value: string | null) => {
      remoteScope = value;
    },
    nativeResult: (value: typeof nativeResult) => {
      nativeResult = value;
    },
    scope: () => scopeListeners.forEach((f) => f("scope")),
    denied: () => scopeListeners.forEach((f) => f("denied")),
  };
}

describe("linked dictionary composition", () => {
  it("starts two local reads, prioritizes the requested tab, and publishes it before a held source", async () => {
    const f = setup();
    f.replace({
      ...f.catalog(),
      sources: ["slow", "third", "selected"].map((id, order) => ({
        ...source(id),
        order,
      })),
    });
    const completions = new Map<
      string,
      (reply: LocalDictionaryResponse) => void
    >();
    f.nativeResult(
      (r) =>
        new Promise((resolve) => {
          if (r.operation === "lookup")
            completions.set(r.installationId, resolve);
        }),
    );
    f.start("US", [], "device:selected");
    await flush();
    expect([...completions.keys()]).toEqual(["selected", "slow"]);
    const reply = (id: string): LocalDictionaryResponse => ({
      status: "ok",
      data: {
        source: { origin: "device", installationId: id },
        revision: "r1",
        status: "found",
        body: {
          kind: "html",
          documents: [{ documentId: id, headword: "US" }],
          total: 1,
        },
      },
    });
    completions.get("selected")!(reply("selected"));
    await flush();
    expect([...completions.keys()]).toEqual(["selected", "slow", "third"]);
    expect(f.state().data?.sources.map((s) => s.sourceId)).toEqual([
      "device:slow",
      "device:third",
      "device:selected",
    ]);
    expect(f.state().data?.sources[2]).toMatchObject({
      status: "found",
      found: true,
    });
    expect(f.state().data?.sources[0].status).toBe("pending");
    expect(f.state().pending).toBe(true);
    completions.get("slow")!(reply("slow"));
    completions.get("third")!(reply("third"));
    await flush();
    expect(f.state().pending).toBe(false);
    expect(f.remote.lookup).not.toHaveBeenCalled();
  });

  it("combines legacy local-only catalogs with selected online sources and retains local results on remote failure", async () => {
    const f = setup();
    f.start("US", ["online"]);
    await flush();
    expect(f.state().data?.sources[0]).toMatchObject({
      found: true,
      source: { origin: "device" },
      body: { kind: "html", documents: [{ headword: "US" }] },
    });
    expect(f.remote.lookup).toHaveBeenCalledWith(
      "us",
      ["online"],
      expect.anything(),
    );
    f.rejectRemote(new Error("unauthorized"));
    await flush();
    f.denied();
    await flush();
    expect(f.state().data?.sources[0].found).toBe(true);
    expect(
      f.request.mock.calls.filter(([r]) => r.operation === "lookup"),
    ).toHaveLength(1);
  });
  it.each(["US", "us", "A", "a"])(
    "preserves %s without a backend scope or online effects",
    async (word) => {
      const f = setup();
      f.setScope(null);
      f.start(word, ["online"]);
      await flush();
      expect(f.state().data?.sources[0].body).toMatchObject({
        documents: [{ headword: word }],
      });
      expect(f.remote.sources).not.toHaveBeenCalled();
      expect(f.remote.lookup).not.toHaveBeenCalled();
    },
  );
  it("does not default online after an empty local selection, local miss, or explicit empty remote selection", async () => {
    const f = setup("selected-online");
    f.replace({ ...f.catalog(), sources: [] });
    f.start("missing", []);
    await flush();
    expect(f.state().data?.sources).toEqual([]);
    expect(f.remote.sources).not.toHaveBeenCalled();
  });
  it("keeps automatic preparation pending and looks up once the source becomes ready", async () => {
    const f = setup();
    f.replace({
      ...f.catalog(),
      sources: [{ ...source(), status: "preparing" }],
    });
    f.start();
    await flush();
    expect(f.state().pending).toBe(true);
    expect(f.state().data?.sources[0].status).toBe("pending");
    expect(
      f.request.mock.calls.filter(([r]) => r.operation === "lookup"),
    ).toHaveLength(0);
    f.replace({
      ...f.catalog(),
      sources: [{ ...source(), indexBytes: "100" }],
    });
    await flush();
    expect(f.state().pending).toBe(false);
    expect(f.state().data?.sources[0].found).toBe(true);
    expect(
      f.request.mock.calls.filter(([r]) => r.operation === "lookup"),
    ).toHaveLength(1);
    expect(f.remote.lookup).not.toHaveBeenCalled();
  });
  it("retires a replaced generation and ignores its late native completion; theme changes do not reread", async () => {
    const f = setup();
    let resolve!: (value: LocalDictionaryResponse) => void;
    f.nativeResult(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    f.start();
    await flush();
    f.nativeResult(undefined);
    f.replace({ ...f.catalog(), sources: [source("opaque", "r2")] });
    await flush();
    expect(f.state().data?.sources[0].revision).toBe("r2");
    resolve({
      status: "ok",
      data: {
        source: { origin: "device", installationId: "opaque" },
        revision: "r1",
        status: "not-found",
      },
    });
    await flush();
    expect(f.state().data?.sources[0]).toMatchObject({
      revision: "r2",
      found: true,
    });
    const count = f.request.mock.calls.filter(
      ([r]) => r.operation === "lookup",
    ).length;
    f.replace({
      ...f.catalog(),
      sources: [{ ...source("opaque", "r2"), themeMode: "dictionary" }],
    });
    await flush();
    expect(
      f.request.mock.calls.filter(([r]) => r.operation === "lookup"),
    ).toHaveLength(count);
  });
  it("account transitions clear the visible owner without unlinking installations", async () => {
    const f = setup();
    f.start();
    await flush();
    f.scope();
    await flush();
    expect(f.state().data).toBeNull();
    expect(f.retired).toHaveBeenCalledTimes(1);
    expect(f.request.mock.calls.some(([r]) => r.operation === "unlink")).toBe(
      false,
    );
  });
});
