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
function setup() {
  let catalog: DeviceCatalog = {
    supported: true,
    qualified: false,
    sources: [source()],
    folders: [],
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
    keyWord?: string,
    exactQuery = false,
  ) => {
    const reader = createLinkedDictionaryReader(port, remote);
    const owner = observeDictionaryLookup({
      reader,
      word,
      keyWord,
      exactQuery,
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
  it("re-evaluates headword language on catalog change before reading a device index", async () => {
    const f = setup();
    f.replace({
      ...f.catalog(),
      sources: [{ ...source(), headwordLanguage: "es" }],
    });
    f.start("pan");
    await flush();
    expect(f.request.mock.calls.some(([r]) => r.operation === "lookup")).toBe(
      false,
    );
    expect(f.state().data?.dictionaryReason).toBe("missing_resource");
    f.replace({ ...f.catalog(), sources: [source()] });
    await flush();
    expect(f.state().data?.lookupOwnership).toBe("device");
    expect(f.remote.lookup).not.toHaveBeenCalled();
  });
  it("does not replace standalone expressions in local or online sources", async () => {
    const f = setup();
    f.nativeResult(async () => ({
      status: "ok",
      data: {
        source: { origin: "device", installationId: "opaque" },
        revision: "r1",
        status: "not-found",
      },
    }));
    f.start("in spite of", ["online"], undefined, "spite", true);
    f.resolveRemote({
      data: {
        word: "in spite of",
        found: false,
        results: [{ source_id: "online", found: false }],
      },
    });
    await flush();
    expect(
      f.request.mock.calls
        .map(([request]) => request)
        .filter((request) => request.operation === "lookup")
        .map((request) => request.query),
    ).toEqual(["in spite of"]);
    expect(vi.mocked(f.remote.lookup).mock.calls.map(([word]) => word)).toEqual(
      ["in spite of"],
    );
    expect(f.state().data).toMatchObject({
      word: "in spite of",
      found: false,
    });
    expect(f.state().pending).toBe(false);
  });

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

  it.each([
    { keyWord: undefined, expected: "sarcophagus" },
    { keyWord: "stone", expected: "stone" },
  ])(
    "uses $expected after a local phrase miss without replacing another dictionary's phrase hit",
    async ({ keyWord, expected }) => {
      const f = setup();
      f.replace({
        ...f.catalog(),
        sources: [source("phrase"), { ...source("fallback"), order: 1 }],
      });
      let finishFallback!: (response: LocalDictionaryResponse) => void;
      f.nativeResult(async (r) => {
        if (r.operation !== "lookup") throw new Error("Expected lookup");
        const data = {
          source: {
            origin: "device" as const,
            installationId: r.installationId,
          },
          revision: "r1",
        };
        if (r.installationId === "phrase")
          return {
            status: "ok",
            data: {
              ...data,
              status: "found",
              body: {
                kind: "html",
                documents: [{ documentId: "phrase", headword: r.query }],
                total: 1,
              },
            },
          };
        if (r.query === "stone sarcophagus")
          return { status: "ok", data: { ...data, status: "not-found" } };
        return new Promise((resolve) => {
          finishFallback = resolve;
        });
      });
      f.start("stone sarcophagus", [], undefined, keyWord);
      await flush();
      expect(
        f.request.mock.calls.flatMap(([r]) =>
          r.operation === "lookup" ? [[r.installationId, r.query]] : [],
        ),
      ).toEqual([
        ["phrase", "stone sarcophagus"],
        ["fallback", "stone sarcophagus"],
        ["fallback", expected],
      ]);
      expect(f.state().data?.sources[0]).toMatchObject({
        found: true,
        body: { documents: [{ headword: "stone sarcophagus" }] },
      });
      expect(f.state().data?.sources[1].status).toBe("pending");
      expect(f.state().pending).toBe(true);
      finishFallback({
        status: "ok",
        data: {
          source: { origin: "device", installationId: "fallback" },
          revision: "r1",
          status: "found",
          body: {
            kind: "html",
            documents: [{ documentId: "word", headword: expected }],
            total: 1,
          },
        },
      });
      await flush();
      expect(f.state()).toMatchObject({
        pending: false,
        data: {
          word: "stone sarcophagus",
          sources: [
            {
              body: {
                lookupQuery: "stone sarcophagus",
                documents: [{ headword: "stone sarcophagus" }],
              },
            },
            {
              found: true,
              body: {
                lookupQuery: expected,
                documents: [{ headword: expected }],
              },
            },
          ],
        },
      });
      expect(f.remote.sources).not.toHaveBeenCalled();
      expect(f.remote.lookup).not.toHaveBeenCalled();
    },
  );

  it.each(["not-found", "error", "unavailable"] as const)(
    "keeps a final %s result and only retries a missing phrase locally",
    async (status) => {
      const f = setup();
      f.nativeResult(async () => ({
        status: "ok",
        data: {
          source: { origin: "device", installationId: "opaque" },
          revision: "r1",
          ...(status === "not-found"
            ? { status }
            : { status, code: "read-failed" }),
        },
      }));
      f.start("stone sarcophagus");
      await flush();
      expect(
        f.request.mock.calls.flatMap(([r]) =>
          r.operation === "lookup" ? [r.query] : [],
        ),
      ).toEqual(
        status === "not-found"
          ? ["stone sarcophagus", "sarcophagus"]
          : ["stone sarcophagus"],
      );
      expect(f.state()).toMatchObject({
        pending: false,
        data: { found: false, sources: [{ status }] },
      });
      expect(f.remote.sources).not.toHaveBeenCalled();
      expect(f.remote.lookup).not.toHaveBeenCalled();
    },
  );

  it("combines enabled local dictionaries with selected online sources and retains local results on remote failure", async () => {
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
    const f = setup();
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
  it.each(["US", "stone sarcophagus"])(
    "retires a replaced generation during %s lookup and ignores its late native completion; theme changes do not reread",
    async (word) => {
      const f = setup();
      let resolve!: (value: LocalDictionaryResponse) => void;
      f.nativeResult((r) => {
        if (r.operation === "lookup" && r.query === "stone sarcophagus")
          return Promise.resolve({
            status: "ok",
            data: {
              source: { origin: "device", installationId: "opaque" },
              revision: "r1",
              status: "not-found",
            },
          });
        return new Promise((done) => {
          resolve = done;
        });
      });
      f.start(word);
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
    },
  );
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
