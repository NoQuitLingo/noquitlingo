// @vitest-environment jsdom
import { createHash, webcrypto } from "node:crypto";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChapterDeliveryTransport } from "./chapterDelivery";
import { ClientReadCache } from "./clientReadCache";
import { createMemoryCacheStorage } from "./memoryStorage";
import { createCacheKey } from "./identity";
import { createReadingNavigationIntent } from "./readingNavigationIntent";
import {
  readingCoreResource,
  type ReadingCoreOptions,
} from "./resources/readingCore";
import type { NavigationRequest } from "./resources/navigation";
import { loadReadingContent } from "../utils/loadReadingContent";
import { createClientReadQueryClient } from "../hooks/clientReadQueryLifecycle";
import { useReadingContentReadModel } from "../hooks/useReadingContentReadModel";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
const MIME = "application/vnd.noquitlingo.chapter-delivery+json";
const revision = "a".repeat(64);
const binding = "b".repeat(64);
const options: ReadingCoreOptions = {
  sourceId: "epub:Old Book~书@u7:9",
  includeSentences: false,
  locale: "en-US",
};
const canonical = "epub:canonical-book@u8:3";
const bytes = (value: unknown) =>
  new TextEncoder().encode(JSON.stringify(value));
const hash = (value: Uint8Array) =>
  createHash("sha256").update(value).digest("hex");
function core() {
  return {
    requested_source_id: options.sourceId,
    id: canonical,
    source_type: "epub",
    core_revision: revision,
    title: "Chapter",
    full_text: "One.",
    sentence_count: 1,
    blocks: [{ type: "paragraph", text: "One.", sentences: ["One."] }],
    sentences: [{ index: 0, text: "One." }],
    metadata: { artifact_key: revision, filename: "book.epub" },
  };
}
function state() {
  return {
    requested_source_id: options.sourceId,
    id: canonical,
    source_type: "epub",
    core_revision: revision,
    study_highlights: ["one"],
    unclear_sentences: [],
    metadata: { resume_anchor: { kind: "sentence", index: 0 } },
    reader_bootstrap: {
      schema_version: 1,
      navigation: { previous: null, next: null },
      lookup: { count: 0, capped: false },
      revisions: { core: revision, study: "content:1" },
    },
  };
}
function descriptor() {
  const selection = {
    kind: "chapter-core",
    item_id: 42,
    variant: "core",
    revision,
    source_id: canonical,
    requested_source_id: options.sourceId,
  };
  return {
    version: 1,
    selection,
    binding,
    read: {
      url: "https://edge.test/v1/read",
      authorization: "capability",
      capability: "opaque-flight-capability",
      expires_at: Math.floor(Date.now() / 1000) + 60,
    },
    server: {
      url: `/api/content/delivery/chapter/42/core?${new URLSearchParams({ source_id: canonical, requested_source_id: options.sourceId, revision, binding })}`,
      authorization: "session",
      capability: null,
      expires_at: null,
    },
  };
}
function json(
  value: unknown,
  status = 200,
  type = MIME,
  extra: Record<string, string> = {},
) {
  return new Response(JSON.stringify(value), {
    status,
    headers: {
      "Content-Type": type,
      "Cache-Control": "private, no-store",
      ...extra,
    },
  });
}
function bodyHeaders(
  value = bytes(core()),
  extra: Record<string, string> = {},
) {
  return {
    "Content-Type": "application/json",
    "Cache-Control": "private, no-store",
    ETag: `W/"reading-core-v1-${hash(value)}"`,
    ...extra,
  };
}
function body(value: unknown = core(), extra: Record<string, string> = {}) {
  const encoded = bytes(value);
  return new Response(encoded, { headers: bodyHeaders(encoded, extra) });
}
function failure(
  code: string,
  status: number,
  category: string,
  recovery: string,
) {
  return json(
    { version: 1, error: { code, category, recovery } },
    status,
    "application/json",
  );
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function harness(changes: Partial<ReadingCoreOptions> = {}) {
  const controller = new AbortController();
  const request = vi.fn<NavigationRequest>(async () => json(descriptor()));
  const edgeRequest = vi.fn<ChapterDeliveryTransport["edgeRequest"]>(async () =>
    body(),
  );
  const delivery: ChapterDeliveryTransport = { edgeRequest };
  const resource = readingCoreResource(request, {
    ...options,
    delivery,
    ...changes,
  });
  const read = (validators = {}) =>
    resource.fetch({ signal: controller.signal, validators });
  return { request, edgeRequest, delivery, resource, controller, read };
}
function cacheOwner() {
  const storage = createMemoryCacheStorage();
  const cache = new ClientReadCache(storage);
  cache.setScope("account-a");
  return { cache, storage };
}
function navigation(cache: ClientReadCache) {
  return createReadingNavigationIntent({
    cache,
    previousSourceId: "epub:Old Book~书@u7:8",
    previousRevision: revision,
    nextSourceId: options.sourceId,
    targetSourceId: options.sourceId,
    isCurrent: () => true,
  })!;
}
beforeEach(() => {
  vi.stubGlobal("crypto", webcrypto);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("chapter negotiation and projection", () => {
  it("uses an injected native binary digest without WebCrypto and keeps cache identity unchanged", async () => {
    vi.stubGlobal("crypto", undefined);
    const h = harness();
    const sha256 = vi.fn(async (input: Uint8Array) => hash(input));
    h.delivery.sha256 = sha256;
    expect((await h.read()).status).toBe("modified");
    expect(sha256).toHaveBeenCalledOnce();
    expect(Array.from(sha256.mock.calls[0][0])).toEqual(
      Array.from(bytes(core())),
    );
    expect(h.request.mock.calls[0][1].headers).toHaveProperty(
      "X-NoQuitLingo-Accept-Delivery",
      "v3",
    );
    expect(createCacheKey(h.resource)).toBe(
      createCacheKey(readingCoreResource(h.request, options)),
    );
  });

  it("retains ordinary server JSON without negotiation when neither native hashing nor WebCrypto exists", async () => {
    vi.stubGlobal("crypto", undefined);
    const h = harness();
    h.request.mockResolvedValueOnce(Response.json(core()));
    expect((await h.read()).status).toBe("modified");
    expect(h.request.mock.calls[0][1].headers).toEqual({});
    expect(h.edgeRequest).not.toHaveBeenCalled();
    expect(createCacheKey(h.resource)).toBe(
      createCacheKey(readingCoreResource(h.request, options)),
    );
  });

  it("preserves resource keys and sends only the edge header allowlist, never session state", async () => {
    const h = harness();
    const initial = json(descriptor());
    h.request.mockImplementationOnce(async (_url, init) => {
      Object.assign(init.headers, {
        Authorization: "session-bearer",
        Cookie: "session-cookie",
        "X-NoQuitLingo-Local-Profile": "scope",
      });
      return initial;
    });
    const result = await h.read();
    expect(result).toMatchObject({
      status: "modified",
      cacheable: false,
      data: { id: canonical, core_revision: revision },
    });
    expect(result).not.toHaveProperty("binding");
    expect(JSON.stringify(result)).not.toMatch(
      /opaque-flight|session-bearer|session-cookie/,
    );
    expect(h.request).toHaveBeenCalledOnce();
    expect(h.edgeRequest).toHaveBeenCalledWith("https://edge.test/v1/read", {
      method: "GET",
      signal: expect.any(AbortSignal),
      headers: {
        Accept: "application/json",
        "X-NoQuitLingo-Delivery-Capability": "opaque-flight-capability",
      },
      cache: "no-store",
      credentials: "omit",
      redirect: "manual",
      referrer: "",
      referrerPolicy: "no-referrer",
    });
    expect(createCacheKey(h.resource)).toBe(
      createCacheKey(readingCoreResource(h.request, options)),
    );
    expect(h.resource.representation).toBe("reading-core-v1");
  });

  it.each([false, true])(
    "negotiates both sentence variants (%s) without confusing binding with the body digest",
    async (includeSentences) => {
      const h = harness({ includeSentences });
      const resolved = descriptor();
      if (includeSentences) {
        resolved.selection.variant = "core-sentences";
        resolved.server.url = resolved.server.url.replace(
          "/core?",
          "/core-sentences?",
        );
      }
      h.request.mockResolvedValueOnce(json(resolved));
      h.edgeRequest.mockResolvedValueOnce(
        body(core(), { ETag: `"reading-core-v1-${hash(bytes(core()))}"` }),
      );
      const result = await h.read();
      expect(result.status).toBe("modified");
      if (result.status === "modified")
        expect(result.data.sentences).toEqual(
          includeSentences ? core().sentences : undefined,
        );
      expect(result.etag).not.toContain(binding);
    },
  );

  it.each([false, true])(
    "keeps ordinary direct JSON uncapped, including large units (%s)",
    async (large) => {
      const h = harness();
      const value = {
        ...core(),
        full_text: large ? "x".repeat(4 * 1024 * 1024 + 1) : "One.",
      };
      h.request.mockResolvedValueOnce(Response.json(value));
      expect(await h.read()).toMatchObject({
        status: "modified",
        data: { full_text: value.full_text },
      });
      expect(h.edgeRequest).not.toHaveBeenCalled();
      expect(h.request).toHaveBeenCalledOnce();
    },
  );

  it.each([{}, { etag: '"old"' }, { lastModified: "yesterday" }])(
    "keeps 304 repair and conditionals on their original server path (%j)",
    async (validators) => {
      const h = harness();
      h.request
        .mockResolvedValueOnce(new Response(null, { status: 304 }))
        .mockResolvedValueOnce(Response.json(core()));
      const result = await h.read(validators);
      const conditional = Object.keys(validators).length > 0;
      expect(result.status).toBe(conditional ? "not-modified" : "modified");
      expect(h.request).toHaveBeenCalledTimes(conditional ? 1 : 2);
      if (!conditional) expect(h.request.mock.calls[1][1].headers).toEqual({});
      else
        expect(h.request.mock.calls[0][1].headers).not.toHaveProperty(
          "X-NoQuitLingo-Accept-Delivery",
        );
      expect(h.edgeRequest).not.toHaveBeenCalled();
    },
  );

  it("never enables delivery without the adapter or for Plain Text", async () => {
    for (const plain of [false, true]) {
      const h = harness({
        ...(plain
          ? { sourceId: "plain_text:book:0" }
          : { delivery: undefined }),
      });
      h.request.mockResolvedValueOnce(
        Response.json(
          plain
            ? {
                ...core(),
                id: "plain_text:book:0",
                requested_source_id: "plain_text:book:0",
                source_type: "plain_text",
              }
            : core(),
        ),
      );
      expect((await h.read()).status).toBe("modified");
      expect(h.request.mock.calls[0][1].headers).toEqual({});
      expect(h.edgeRequest).not.toHaveBeenCalled();
    }
  });

  it("coalesces delivery, preserves independent live state and consumes navigation only on the initial demand", async () => {
    const { cache, storage } = cacheOwner();
    const intent = navigation(cache);
    const h = harness({ navigationIntent: intent });
    const edge = deferred<Response>();
    h.edgeRequest.mockReturnValueOnce(edge.promise);
    try {
      const first = cache.read(h.resource);
      const joined = cache.read(
        readingCoreResource(h.request, { ...options, delivery: h.delivery }),
      );
      await vi.waitFor(() => expect(h.edgeRequest).toHaveBeenCalledOnce());
      expect(h.request.mock.calls[0][0]).toContain(
        "navigation_from_source_id=",
      );
      edge.resolve(
        body({
          ...core(),
          study_highlights: ["private"],
          unclear_sentences: ["private"],
        }),
      );
      const results = await Promise.all([first, joined]);
      expect(results[0].data).toEqual(results[1].data);
      expect(results[0].data).not.toHaveProperty("study_highlights");
      expect((await storage.usage()).entries).toBe(0);
      expect(h.request).toHaveBeenCalledOnce();
      await h.read();
      expect(h.request.mock.calls[1][0]).not.toContain("navigation_from");
      expect(h.edgeRequest).toHaveBeenCalledTimes(2);
    } finally {
      cache.dispose();
    }
  });
});

describe("strict descriptor and route validation", () => {
  it("accepts equivalent Python query escaping and omitted null route fields", async () => {
    const h = harness();
    const value = descriptor();
    value.server.url = value.server.url
      .replace(/%7E/g, "~")
      .replace(/\+/g, "%20")
      .replace(/%3A/g, "%3a");
    const {
      capability: _capability,
      expires_at: _expires,
      ...server
    } = value.server;
    h.request.mockResolvedValueOnce(json({ ...value, server }));
    h.edgeRequest.mockResolvedValueOnce(
      failure("profile_unqualified", 422, "profile", "fallback"),
    );
    h.request.mockResolvedValueOnce(body());
    expect((await h.read()).status).toBe("modified");
    expect(h.request.mock.calls[1][0]).toBe(server.url);
  });

  const invalidDescriptors: Array<
    [string, (value: ReturnType<typeof descriptor>) => unknown]
  > = [
    ["version", (v) => ({ ...v, version: 2 })],
    ["unknown envelope field", (v) => ({ ...v, provider: "secret" })],
    [
      "unknown selection field",
      (v) => ({ ...v, selection: { ...v.selection, ordinal: 3 } }),
    ],
    [
      "wrong kind",
      (v) => ({ ...v, selection: { ...v.selection, kind: "book-cover" } }),
    ],
    ["zero item", (v) => ({ ...v, selection: { ...v.selection, item_id: 0 } })],
    [
      "oversize item",
      (v) => ({ ...v, selection: { ...v.selection, item_id: 2147483648 } }),
    ],
    [
      "fractional item",
      (v) => ({ ...v, selection: { ...v.selection, item_id: 1.5 } }),
    ],
    [
      "wrong variant",
      (v) => ({
        ...v,
        selection: { ...v.selection, variant: "core-sentences" },
      }),
    ],
    [
      "revision",
      (v) => ({
        ...v,
        selection: { ...v.selection, revision: "A".repeat(64) },
      }),
    ],
    ["binding", (v) => ({ ...v, binding: "not-a-digest" })],
    [
      "requested identity",
      (v) => ({
        ...v,
        selection: { ...v.selection, requested_source_id: canonical },
      }),
    ],
    ...[
      "plain_text:book:0",
      "epub:book:0:extra",
      "epub:book:01",
      "epub:book:-1",
      "epub:book@u0:0",
      "epub:book\n:0",
      "epub:book\ud800:0",
      `epub:${"书".repeat(400)}:0`,
    ].map((id): [string, (v: ReturnType<typeof descriptor>) => unknown] => [
      id,
      (v) => ({ ...v, selection: { ...v.selection, source_id: id } }),
    ]),
    ["session read", (v) => ({ ...v, read: v.server })],
    [
      "extra capability field",
      (v) => ({ ...v, read: { ...v.read, token: "secret" } }),
    ],
    [
      "expired",
      (v) => ({
        ...v,
        read: { ...v.read, expires_at: Math.floor(Date.now() / 1000) },
      }),
    ],
    [
      "too far future",
      (v) => ({
        ...v,
        read: { ...v.read, expires_at: Math.floor(Date.now() / 1000) + 301 },
      }),
    ],
    [
      "fractional expiry",
      (v) => ({
        ...v,
        read: { ...v.read, expires_at: v.read.expires_at + 0.5 },
      }),
    ],
    ...[
      "",
      "x".repeat(32 * 1024 + 1),
      "with space",
      "secret\nheader",
      "书",
    ].map(
      (capability): [string, (v: ReturnType<typeof descriptor>) => unknown] => [
        "capability",
        (v) => ({ ...v, read: { ...v.read, capability } }),
      ],
    ),
    ...[
      "http://edge.test/v1/read",
      "https://secret@edge.test/v1/read",
      "https://edge.test/v1/read#x",
      "https://edge.test/v1/read?token=x",
      "https://edge.test/a/../v1/read",
      "https://edge.test/%76%31/read",
      "https://edge.test/v1/read\n",
    ].map((url): [string, (v: ReturnType<typeof descriptor>) => unknown] => [
      url,
      (v) => ({ ...v, read: { ...v.read, url } }),
    ]),
    [
      "server auth",
      (v) => ({ ...v, server: { ...v.server, authorization: "capability" } }),
    ],
    [
      "server capability",
      (v) => ({ ...v, server: { ...v.server, capability: "secret" } }),
    ],
    [
      "server expiry",
      (v) => ({ ...v, server: { ...v.server, expires_at: 123 } }),
    ],
  ];
  it.each(invalidDescriptors)(
    "rejects descriptor %s before any edge or fallback",
    async (_name, change) => {
      // Keep the five-minute boundary fixed between issuance and validation.
      vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
      const h = harness();
      h.request.mockResolvedValueOnce(json(change(descriptor())));
      await expect(h.read()).rejects.toMatchObject({
        code: "delivery-terminal",
      });
      expect(h.request).toHaveBeenCalledOnce();
      expect(h.edgeRequest).not.toHaveBeenCalled();
    },
  );

  it.each([
    (url: string) => `https://backend.test${url}`,
    (url: string) => `//backend.test${url}`,
    (url: string) => url.replace("/42/", "/%34%32/"),
    (url: string) => url.replace("/42/", "/043/"),
    (url: string) => url.replace("/chapter/", "/x/../chapter/"),
    (url: string) => `${url}&binding=${binding}`,
    (url: string) => `${url}&%62inding=${binding}`,
    (url: string) => `${url}&access_token=secret`,
    (url: string) => `${url}&extra=1`,
    (url: string) => `${url}#fragment`,
    (url: string) => `${url}\n`,
    (url: string) => url.replace("source_id=", "source_id=%00"),
    (url: string) => url.replace("source_id=", "source_id=%FF"),
    (url: string) => url.replace("source_id=", "source_id=%GG"),
    (url: string) => url.replace(`binding=${binding}`, `binding=${revision}`),
    (url: string) =>
      url.replace("requested_source_id", "requested_source_id%00"),
    (url: string) => url.replace("/api/", "/api\\"),
  ])("rejects unsafe or unbound server route %#", async (change) => {
    const h = harness();
    const value = descriptor();
    value.server.url = change(value.server.url);
    h.request.mockResolvedValueOnce(json(value));
    await expect(h.read()).rejects.toMatchObject({ code: "delivery-terminal" });
    expect(h.edgeRequest).not.toHaveBeenCalled();
    expect(h.request).toHaveBeenCalledOnce();
  });

  it.each([
    "duplicate",
    "escaped duplicate",
    "oversize",
    "dishonest length",
    "wrong MIME",
    "public",
  ])("fails closed on %s descriptor JSON", async (kind) => {
    const h = harness();
    let raw = JSON.stringify(descriptor());
    if (kind === "duplicate")
      raw = raw.replace('"version":1', '"version":1,"version":1');
    if (kind === "escaped duplicate")
      raw = raw.replace('"version":1', '"version":1,"\\u0076ersion":1');
    if (kind === "oversize") raw += " ".repeat(64 * 1024);
    h.request.mockResolvedValueOnce(
      new Response(raw, {
        headers: {
          "Content-Type": kind === "wrong MIME" ? "text/plain" : MIME,
          "Cache-Control":
            kind === "public" ? "public, no-store" : "private, no-store",
          ...(kind === "dishonest length" ? { "Content-Length": "2" } : {}),
        },
      }),
    );
    await expect(h.read()).rejects.toMatchObject({
      code: kind === "wrong MIME" ? "invalid-response" : "delivery-terminal",
    });
    expect(h.edgeRequest).not.toHaveBeenCalled();
    expect(h.request).toHaveBeenCalledOnce();
  });
});

describe("finite recovery", () => {
  it.each([
    ["transport_unavailable", 503, "transport"],
    ["capacity_exceeded", 503, "capacity"],
    ["deadline_exceeded", 504, "transport"],
    ["profile_unqualified", 422, "profile"],
  ] as const)(
    "permits one independent session fallback for %s",
    async (code, status, category) => {
      const h = harness();
      h.edgeRequest.mockResolvedValueOnce(
        failure(code, status, category, "fallback"),
      );
      h.request
        .mockResolvedValueOnce(json(descriptor()))
        .mockResolvedValueOnce(
          body({ ...core(), full_text: "x".repeat(4 * 1024 * 1024 + 1) }),
        );
      expect((await h.read()).status).toBe("modified");
      expect(h.request.mock.calls[1]).toEqual([
        descriptor().server.url,
        { signal: expect.any(AbortSignal), headers: {} },
      ]);
      expect(h.request).toHaveBeenCalledTimes(2);
      expect(h.edgeRequest).toHaveBeenCalledOnce();
    },
  );

  it.each([
    new TypeError("Failed to fetch"),
    new TypeError("Network request failed"),
    Object.assign(new Error("hidden"), { name: "NetworkError" }),
  ])("allows only known fetch network rejection (%#)", async (error) => {
    const h = harness();
    h.edgeRequest.mockRejectedValueOnce(error);
    h.request
      .mockResolvedValueOnce(json(descriptor()))
      .mockResolvedValueOnce(body());
    expect((await h.read()).status).toBe("modified");
    expect(h.request).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["access_denied", 401, "denial", "unauthorized"],
    ["origin_denied", 403, "denial", "forbidden"],
    ["withdrawn", 404, "withdrawal", "not-found"],
    ["not_found", 404, "request", "not-found"],
    ["revision_changed", 409, "revision", "revision-changed"],
    ["integrity_failed", 502, "integrity", "delivery-terminal"],
    ["invalid_authority", 502, "integrity", "delivery-terminal"],
    ["configuration_error", 502, "configuration", "delivery-terminal"],
    ["invalid_request", 400, "request", "delivery-terminal"],
    ["method_not_allowed", 405, "request", "delivery-terminal"],
    ["range_not_satisfiable", 416, "range", "delivery-terminal"],
    ["cancelled", 499, "cancel", "obsolete"],
  ] as const)(
    "never falls back or renews after %s",
    async (code, status, category, expected) => {
      const h = harness();
      h.edgeRequest.mockResolvedValueOnce(
        failure(code, status, category, "none"),
      );
      await expect(h.read()).rejects.toMatchObject({ code: expected });
      expect(h.request).toHaveBeenCalledOnce();
      expect(h.edgeRequest).toHaveBeenCalledOnce();
    },
  );

  it.each([
    "unknown code",
    "wrong status",
    "wrong category",
    "wrong recovery",
    "unknown key",
    "duplicate key",
    "oversize",
    "dishonest length",
    "no-store",
    "raw provider",
  ])(
    "rejects %s errors without raw exception copy or provider fallback",
    async (kind) => {
      const h = harness();
      let value: Record<string, unknown> = {
        version: 1,
        error: {
          code: "transport_unavailable",
          category: "transport",
          recovery: "fallback",
        },
      };
      if (kind === "unknown code")
        value.error = {
          code: "provider_down",
          category: "transport",
          recovery: "fallback",
        };
      if (kind === "wrong category")
        value.error = {
          code: "transport_unavailable",
          category: "provider",
          recovery: "fallback",
        };
      if (kind === "wrong recovery")
        value.error = {
          code: "transport_unavailable",
          category: "transport",
          recovery: "renew",
        };
      if (kind === "unknown key")
        value = { ...value, detail: "secret provider" };
      if (kind === "raw provider") value = { detail: "secret provider" };
      let raw = JSON.stringify(value);
      if (kind === "duplicate key")
        raw = raw.replace('"version":1', '"version":1,"\\u0076ersion":1');
      if (kind === "oversize") raw += " ".repeat(64 * 1024);
      h.edgeRequest.mockResolvedValueOnce(
        new Response(raw, {
          status: kind === "wrong status" ? 500 : 503,
          headers: {
            "Content-Type": "application/json",
            "Cache-Control":
              kind === "no-store" ? "private" : "private, no-store",
            ...(kind === "dishonest length" ? { "Content-Length": "2" } : {}),
          },
        }),
      );
      const pending = h.read();
      await expect(pending).rejects.toMatchObject({
        code: "delivery-terminal",
        message: "Client read: delivery-terminal",
      });
      expect(h.request).toHaveBeenCalledOnce();
    },
  );

  it.each([
    new Error("private backend path"),
    new TypeError("private adapter error"),
    Object.assign(new Error("private"), { status: 503 }),
  ])(
    "does not interpret arbitrary rejection %# as network fallback",
    async (error) => {
      const h = harness();
      h.edgeRequest.mockRejectedValueOnce(error);
      await expect(h.read()).rejects.toMatchObject({
        code: "delivery-terminal",
        message: "Client read: delivery-terminal",
      });
      expect(h.request).toHaveBeenCalledOnce();
    },
  );

  it.each(["opaqueredirect", "redirected"])(
    "rejects %s without confusing redirects with network fallback",
    async (kind) => {
      const h = harness();
      const cancel = vi.fn();
      const response = new Response(new ReadableStream({ cancel }), {
        headers: bodyHeaders(),
      });
      Object.defineProperty(
        response,
        kind === "redirected" ? "redirected" : "type",
        {
          value: kind === "redirected" ? true : "opaqueredirect",
        },
      );
      h.edgeRequest.mockImplementation(async (_url, init) => {
        // Browser fetch hides redirect:error behind the same rejection as an
        // outage. Manual mode must expose the response without following it.
        if (init.redirect === "error") throw new TypeError("Failed to fetch");
        return response;
      });
      await expect(h.read()).rejects.toMatchObject({
        code: "delivery-terminal",
      });
      expect(h.edgeRequest.mock.calls[0][1].redirect).toBe("manual");
      expect(cancel).toHaveBeenCalledOnce();
      expect(h.request).toHaveBeenCalledOnce();
    },
  );

  it.each(["initial", "edge", "renewal", "fallback"])(
    "fails closed on %s redirects",
    async (route) => {
      const h = harness();
      const redirect = new Response(null, {
        status: 302,
        headers: { Location: "https://provider.test/private" },
      });
      if (route === "initial") h.request.mockResolvedValueOnce(redirect);
      else if (route === "edge") h.edgeRequest.mockResolvedValueOnce(redirect);
      else {
        h.edgeRequest.mockResolvedValueOnce(
          route === "renewal"
            ? failure("capability_expired", 401, "renewal", "renew")
            : failure("capacity_exceeded", 503, "capacity", "fallback"),
        );
        h.request
          .mockResolvedValueOnce(json(descriptor()))
          .mockResolvedValueOnce(redirect);
      }
      await expect(h.read()).rejects.toMatchObject({
        code: "delivery-terminal",
      });
      expect(h.edgeRequest).toHaveBeenCalledTimes(route === "initial" ? 0 : 1);
      expect(h.request).toHaveBeenCalledTimes(
        route === "renewal" || route === "fallback" ? 2 : 1,
      );
    },
  );

  it.each(["capability_expired", "route_retired"])(
    "renews once after %s on the exact pinned session URL",
    async (code) => {
      const h = harness();
      const next = descriptor();
      next.read.capability = "renewed-capability";
      h.request
        .mockResolvedValueOnce(json(descriptor()))
        .mockResolvedValueOnce(json(next));
      h.edgeRequest
        .mockResolvedValueOnce(
          failure(
            code,
            code === "route_retired" ? 410 : 401,
            "renewal",
            "renew",
          ),
        )
        .mockResolvedValueOnce(body());
      expect((await h.read()).status).toBe("modified");
      expect(h.request.mock.calls[1]).toEqual([
        descriptor().server.url,
        {
          signal: expect.any(AbortSignal),
          headers: { Accept: MIME, "X-NoQuitLingo-Accept-Delivery": "v3" },
        },
      ]);
      expect(h.edgeRequest.mock.calls[1][1].headers).toEqual({
        Accept: "application/json",
        "X-NoQuitLingo-Delivery-Capability": "renewed-capability",
      });
      expect(h.request.mock.calls[0][1].signal).toBe(
        h.edgeRequest.mock.calls[1][1].signal,
      );
    },
  );

  it("allows one fallback after one renewal, without navigation or validators on either", async () => {
    const { cache } = cacheOwner();
    const h = harness({ navigationIntent: navigation(cache) });
    try {
      h.request
        .mockResolvedValueOnce(json(descriptor()))
        .mockResolvedValueOnce(json(descriptor()))
        .mockResolvedValueOnce(body());
      h.edgeRequest
        .mockResolvedValueOnce(
          failure("capability_expired", 401, "renewal", "renew"),
        )
        .mockResolvedValueOnce(
          failure("profile_unqualified", 422, "profile", "fallback"),
        );
      expect((await cache.read(h.resource)).data.id).toBe(canonical);
      expect(h.request).toHaveBeenCalledTimes(3);
      expect(h.request.mock.calls[0][0]).toContain("navigation_from_source_id");
      expect(
        h.request.mock.calls
          .slice(1)
          .every(([url]) => url === descriptor().server.url),
      ).toBe(true);
      expect(h.request.mock.calls[2][1].headers).toEqual({});
      expect(h.edgeRequest).toHaveBeenCalledTimes(2);
    } finally {
      cache.dispose();
    }
  });

  it.each([
    "binding",
    "revision",
    "source_id",
    "requested_source_id",
    "item_id",
    "variant",
  ])("rejects renewal %s drift without another edge attempt", async (key) => {
    const h = harness();
    const value = descriptor();
    if (key === "binding") value.binding = "d".repeat(64);
    else
      Object.assign(value.selection, {
        [key]:
          key === "item_id"
            ? 43
            : key === "variant"
              ? "core-sentences"
              : key === "revision"
                ? "d".repeat(64)
                : "epub:changed@u8:1",
      });
    value.server.url = `/api/content/delivery/chapter/${value.selection.item_id}/${value.selection.variant}?${new URLSearchParams({ source_id: value.selection.source_id, requested_source_id: value.selection.requested_source_id, revision: value.selection.revision, binding: value.binding })}`;
    h.request
      .mockResolvedValueOnce(json(descriptor()))
      .mockResolvedValueOnce(json(value));
    h.edgeRequest.mockResolvedValueOnce(
      failure("capability_expired", 401, "renewal", "renew"),
    );
    await expect(h.read()).rejects.toMatchObject({ code: "delivery-terminal" });
    expect(h.edgeRequest).toHaveBeenCalledOnce();
  });

  it("does not loop on a second renewal or a failed server fallback", async () => {
    for (const renew of [true, false]) {
      const h = harness();
      h.request
        .mockResolvedValueOnce(json(descriptor()))
        .mockResolvedValueOnce(
          renew
            ? json(descriptor())
            : failure("capacity_exceeded", 503, "capacity", "fallback"),
        );
      h.edgeRequest.mockImplementation(async () =>
        renew
          ? failure("route_retired", 410, "renewal", "renew")
          : failure("capacity_exceeded", 503, "capacity", "fallback"),
      );
      await expect(h.read()).rejects.toMatchObject({
        code: "delivery-terminal",
      });
      expect(h.request).toHaveBeenCalledTimes(2);
      expect(h.edgeRequest).toHaveBeenCalledTimes(renew ? 2 : 1);
    }
  });

  it.each([false, true])(
    "accepts edge-off direct JSON on pinned renewal, with single server-only 304 repair (%s)",
    async (repair) => {
      const h = harness();
      h.request.mockResolvedValueOnce(json(descriptor()));
      if (repair)
        h.request.mockResolvedValueOnce(
          new Response(null, {
            status: 304,
            headers: { "Cache-Control": "private, no-store" },
          }),
        );
      h.request.mockResolvedValueOnce(
        body({ ...core(), full_text: "x".repeat(4 * 1024 * 1024 + 1) }),
      );
      h.edgeRequest.mockResolvedValueOnce(
        failure("route_retired", 410, "renewal", "renew"),
      );
      expect((await h.read()).status).toBe("modified");
      expect(h.request).toHaveBeenCalledTimes(repair ? 3 : 2);
      if (repair)
        expect(h.request.mock.calls[2]).toEqual([
          descriptor().server.url,
          { signal: expect.any(AbortSignal), headers: {} },
        ]);
      expect(h.edgeRequest).toHaveBeenCalledOnce();
    },
  );
});

describe("stream bounds, integrity and retirement", () => {
  it.each(["descriptor", "edge"])(
    "copies tiny recycled chunks for bounded %s JSON without retaining each chunk",
    async (route) => {
      const h = harness();
      const encoded = bytes(route === "descriptor" ? descriptor() : core());
      const chunk = new Uint8Array(1);
      let offset = 0;
      const response = new Response(
        new ReadableStream<Uint8Array>(
          {
            pull(controller) {
              if (offset === encoded.length) controller.close();
              else {
                chunk[0] = encoded[offset++];
                controller.enqueue(chunk);
              }
            },
          },
          { highWaterMark: 0 },
        ),
        {
          headers:
            route === "descriptor"
              ? { "Content-Type": MIME, "Cache-Control": "private, no-store" }
              : bodyHeaders(encoded),
        },
      );
      if (route === "descriptor") h.request.mockResolvedValueOnce(response);
      else h.edgeRequest.mockResolvedValueOnce(response);
      expect((await h.read()).status).toBe("modified");
      expect(offset).toBe(encoded.length);
    },
  );

  it("accepts one Android startup flush per response without losing bytes or integrity", async () => {
    const h = harness();
    h.delivery.allowEmptyInitialChunk = true;
    const framed = (value: Uint8Array, headers: Record<string, string>) =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new Uint8Array(0));
            controller.enqueue(value);
            controller.close();
          },
        }),
        { headers: { ...headers, "Content-Length": String(value.length) } },
      );
    h.request.mockResolvedValueOnce(
      framed(bytes(descriptor()), {
        "Content-Type": MIME,
        "Cache-Control": "private, no-store",
      }),
    );
    h.edgeRequest.mockResolvedValueOnce(framed(bytes(core()), bodyHeaders()));
    expect((await h.read()).status).toBe("modified");
  });

  it.each(["only", "repeated", "after data"])(
    "still rejects %s empty Android frames",
    async (kind) => {
      const h = harness();
      h.delivery.allowEmptyInitialChunk = true;
      const value = bytes(core());
      h.edgeRequest.mockResolvedValueOnce(
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(
                kind === "after data" ? value.slice(0, 1) : new Uint8Array(0),
              );
              if (kind !== "only") {
                controller.enqueue(new Uint8Array(0));
                controller.enqueue(
                  kind === "after data" ? value.slice(1) : value,
                );
              }
              controller.close();
            },
          }),
          { headers: bodyHeaders() },
        ),
      );
      await expect(h.read()).rejects.toMatchObject({
        code: "delivery-terminal",
      });
    },
  );

  it.each([
    ["descriptor", "empty"],
    ["descriptor", "non-byte"],
    ["edge", "empty"],
    ["edge", "non-byte"],
  ])(
    "rejects %s %s chunks immediately and cancels the unread stream",
    async (route, kind) => {
      const h = harness();
      const cancel = vi.fn();
      let pulls = 0;
      const response = new Response(
        new ReadableStream(
          {
            pull(controller) {
              pulls++;
              controller.enqueue(
                kind === "empty" ? new Uint8Array(0) : new Uint16Array([1]),
              );
            },
            cancel,
          },
          { highWaterMark: 0 },
        ),
        {
          headers:
            route === "descriptor"
              ? { "Content-Type": MIME, "Cache-Control": "private, no-store" }
              : bodyHeaders(),
        },
      );
      if (route === "descriptor") h.request.mockResolvedValueOnce(response);
      else h.edgeRequest.mockResolvedValueOnce(response);
      await expect(h.read()).rejects.toMatchObject({
        code: "delivery-terminal",
      });
      expect(pulls).toBe(1);
      expect(cancel).toHaveBeenCalledOnce();
      expect(h.request).toHaveBeenCalledOnce();
    },
  );

  it.each([false, true])(
    "cancels a genuinely streaming body at its byte bound, dishonest length=%s, without reading its tail",
    async (dishonest) => {
      const h = harness();
      const cancel = vi.fn();
      let pulls = 0;
      const stream = new ReadableStream<Uint8Array>(
        {
          pull(controller) {
            pulls++;
            controller.enqueue(new Uint8Array(64 * 1024));
          },
          cancel,
        },
        { highWaterMark: 0 },
      );
      h.edgeRequest.mockResolvedValueOnce(
        new Response(stream, {
          headers: bodyHeaders(
            undefined,
            dishonest ? { "Content-Length": "1" } : {},
          ),
        }),
      );
      await expect(h.read()).rejects.toMatchObject({
        code: "delivery-terminal",
      });
      expect(pulls).toBe(dishonest ? 1 : 65);
      expect(cancel).toHaveBeenCalledOnce();
      expect(h.request).toHaveBeenCalledOnce();
    },
  );

  it("retires a stuck descriptor under the same deadline and drains its cancellation", async () => {
    vi.useFakeTimers();
    const h = harness();
    const completion = deferred<void>();
    const cancel = vi.fn(() => completion.promise);
    h.request.mockResolvedValueOnce(
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new Uint8Array([123]));
          },
          cancel,
        }),
        {
          headers: {
            "Content-Type": MIME,
            "Cache-Control": "private, no-store",
          },
        },
      ),
    );
    let settled = false;
    const pending = h.read().finally(() => {
      settled = true;
    });
    const failed = expect(pending).rejects.toMatchObject({
      code: "delivery-terminal",
    });
    await vi.advanceTimersByTimeAsync(15_000);
    expect(cancel).toHaveBeenCalledOnce();
    expect(settled).toBe(false);
    completion.resolve();
    await failed;
    expect(h.edgeRequest).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(["renewal", "fallback"])(
    "pins ordinary %s JSON to the first canonical identity and revision",
    async (route) => {
      for (const change of [
        { id: "epub:another@u8:3" },
        {
          core_revision: "c".repeat(64),
          metadata: { artifact_key: "c".repeat(64) },
        },
      ]) {
        const h = harness();
        h.request
          .mockResolvedValueOnce(json(descriptor()))
          .mockResolvedValueOnce(body({ ...core(), ...change }));
        h.edgeRequest.mockResolvedValueOnce(
          route === "renewal"
            ? failure("route_retired", 410, "renewal", "renew")
            : failure("capacity_exceeded", 503, "capacity", "fallback"),
        );
        await expect(h.read()).rejects.toMatchObject({
          code: "delivery-terminal",
        });
        expect(h.request).toHaveBeenCalledTimes(2);
        expect(h.edgeRequest).toHaveBeenCalledOnce();
      }
    },
  );

  it.each([
    "length too big",
    "lying small length",
    "unknown length",
    "length syntax",
    "truncated",
    "no stream",
    "bad UTF8",
    "bad JSON",
    "wrong hash",
    "wrong id",
    "wrong revision",
    "wrong request",
    "wrong MIME",
    "public",
    "missing ETag",
  ])("rejects %s edge core without fallback", async (kind) => {
    const h = harness();
    let encoded = bytes(core());
    const headers: Record<string, string> = {};
    if (["lying small length", "unknown length"].includes(kind))
      encoded = new Uint8Array(4 * 1024 * 1024 + 1).fill(32);
    if (kind === "length too big")
      headers["Content-Length"] = String(4 * 1024 * 1024 + 1);
    if (kind === "lying small length") headers["Content-Length"] = "2";
    if (kind === "length syntax") headers["Content-Length"] = "1e2";
    if (kind === "truncated")
      headers["Content-Length"] = String(encoded.length + 1);
    if (kind === "bad UTF8") encoded = new Uint8Array([0xc0, 0x80]);
    if (kind === "bad JSON") encoded = new TextEncoder().encode("not-json");
    if (kind === "wrong id")
      encoded = bytes({ ...core(), id: "epub:foreign@u8:3" });
    if (kind === "wrong revision")
      encoded = bytes({
        ...core(),
        core_revision: "c".repeat(64),
        metadata: { artifact_key: "c".repeat(64) },
      });
    if (kind === "wrong request")
      encoded = bytes({ ...core(), requested_source_id: canonical });
    if (kind === "wrong MIME") headers["Content-Type"] = "text/plain";
    if (kind === "public") headers["Cache-Control"] = "public, no-store";
    if (kind === "wrong hash") headers.ETag = `W/"reading-core-v1-${binding}"`;
    if (kind === "missing ETag") headers.ETag = "";
    const response = new Response(encoded, {
      headers: bodyHeaders(encoded, headers),
    });
    if (kind === "no stream")
      Object.defineProperty(response, "body", { value: null });
    const jsonRead = vi.spyOn(response, "json");
    const arrayRead = vi.spyOn(response, "arrayBuffer");
    h.edgeRequest.mockResolvedValueOnce(response);
    await expect(h.read()).rejects.toMatchObject({ code: "delivery-terminal" });
    expect(jsonRead).not.toHaveBeenCalled();
    expect(arrayRead).not.toHaveBeenCalled();
    expect(h.request).toHaveBeenCalledOnce();
  });

  it("checks actual multi-chunk UTF-8 bytes and strong/weak body validators", async () => {
    const h = harness();
    const encoded = bytes({ ...core(), full_text: "书😀One." });
    let position = 0;
    h.edgeRequest.mockResolvedValueOnce(
      new Response(
        new ReadableStream({
          pull(controller) {
            if (position === encoded.length) controller.close();
            else {
              controller.enqueue(encoded.slice(position, position + 1));
              position++;
            }
          },
        }),
        {
          headers: bodyHeaders(encoded, {
            "Content-Length": String(encoded.length),
          }),
        },
      ),
    );
    expect(await h.read()).toMatchObject({ data: { full_text: "书😀One." } });
  });

  it.each([
    ["owner", "edge"],
    ["deadline", "edge"],
    ["owner", "fallback"],
    ["deadline", "fallback"],
  ])(
    "does not release a %s cancellation of %s until actual reader.cancel completes",
    async (reason, route) => {
      vi.useFakeTimers();
      const h = harness();
      const cancelled = deferred<void>();
      const cancel = vi.fn(() => cancelled.promise);
      const response = new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new Uint8Array([123]));
          },
          cancel,
        }),
        { headers: bodyHeaders() },
      );
      if (route === "edge") h.edgeRequest.mockResolvedValueOnce(response);
      else {
        h.edgeRequest.mockResolvedValueOnce(
          failure("capacity_exceeded", 503, "capacity", "fallback"),
        );
        h.request
          .mockResolvedValueOnce(json(descriptor()))
          .mockResolvedValueOnce(response);
      }
      let settled = false;
      const pending = h.read().finally(() => {
        settled = true;
      });
      const failed = expect(pending).rejects.toMatchObject({
        code: reason === "owner" ? "obsolete" : "delivery-terminal",
      });
      await vi.advanceTimersByTimeAsync(0);
      expect(h.edgeRequest).toHaveBeenCalledOnce();
      if (reason === "owner") h.controller.abort();
      else await vi.advanceTimersByTimeAsync(15_000);
      await vi.advanceTimersByTimeAsync(0);
      expect(cancel).toHaveBeenCalledOnce();
      expect(settled).toBe(false);
      cancelled.resolve();
      await failed;
      expect(settled).toBe(true);
      expect(h.request).toHaveBeenCalledTimes(route === "edge" ? 1 : 2);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it.each(["initial", "edge"])(
    "keeps the cache slot after the exact deadline through late %s headers and delayed cancel",
    async (route) => {
      vi.useFakeTimers();
      const cache = new ClientReadCache(createMemoryCacheStorage(), {
        maxFetch: 1,
      });
      cache.setScope("account-a");
      const h = harness();
      const late = deferred<Response>();
      const cancellation = deferred<void>();
      const cancel = vi.fn(() => cancellation.promise);
      if (route === "initial") h.request.mockReturnValueOnce(late.promise);
      else h.edgeRequest.mockReturnValueOnce(late.promise);
      const nextRequest = vi.fn<NavigationRequest>(async () =>
        Response.json({
          ...core(),
          requested_source_id: canonical,
          title: "current",
        }),
      );
      const nextResource = readingCoreResource(nextRequest, {
        ...options,
        sourceId: canonical,
      });
      let settled = false;
      const published = vi.fn();
      const pending = cache.read(h.resource).finally(() => {
        settled = true;
      });
      void pending.then(published, () => undefined);
      const failed = expect(pending).rejects.toMatchObject({
        code: route === "initial" ? "unavailable" : "delivery-terminal",
      });
      try {
        await vi.advanceTimersByTimeAsync(0);
        const transportSignal = h.request.mock.calls[0][1].signal;
        const queued = cache.read(nextResource);
        await vi.advanceTimersByTimeAsync(14_999);
        expect(transportSignal.aborted).toBe(false);
        await vi.advanceTimersByTimeAsync(1);
        expect(transportSignal.aborted).toBe(true);
        expect(settled).toBe(false);
        expect(nextRequest).not.toHaveBeenCalled();
        late.resolve(
          new Response(new ReadableStream({ cancel }), {
            status: 503,
            headers: {
              "Content-Type": "application/json",
              "Cache-Control": "private, no-store",
            },
          }),
        );
        await vi.advanceTimersByTimeAsync(0);
        expect(cancel).toHaveBeenCalledOnce();
        // An uncooperative cancel must not fabricate spare capacity, even long
        // after the UI deadline. Only actual completion admits the next read.
        await vi.advanceTimersByTimeAsync(30_000);
        expect(nextRequest).not.toHaveBeenCalled();
        expect(settled).toBe(false);
        cancellation.resolve();
        await failed;
        expect((await queued).data.title).toBe("current");
        expect(nextRequest).toHaveBeenCalledOnce();
        expect(published).not.toHaveBeenCalled();
        expect(h.request).toHaveBeenCalledOnce();
        expect(h.edgeRequest).toHaveBeenCalledTimes(
          route === "initial" ? 0 : 1,
        );
      } finally {
        cancellation.resolve();
        cache.dispose();
      }
    },
  );

  it.each(["deadline", "abort"])(
    "owns a late native hash after %s until it settles, without publishing old content",
    async (reason) => {
      vi.useFakeTimers();
      vi.stubGlobal("crypto", undefined);
      const cache = new ClientReadCache(createMemoryCacheStorage(), {
        maxFetch: 1,
      });
      cache.setScope("account-a");
      const h = harness();
      const hashing = deferred<string>();
      const sha256 = vi.fn<NonNullable<ChapterDeliveryTransport["sha256"]>>(
        () => hashing.promise,
      );
      h.delivery.sha256 = sha256;
      const nextRequest = vi.fn<NavigationRequest>(async () =>
        Response.json({
          ...core(),
          requested_source_id: canonical,
          title: "current",
        }),
      );
      const nextResource = readingCoreResource(nextRequest, {
        ...options,
        sourceId: canonical,
      });
      const published = vi.fn();
      const pending = cache.read(h.resource, { signal: h.controller.signal });
      void pending.then(published, () => undefined);
      const failed = expect(pending).rejects.toMatchObject({
        code: reason === "deadline" ? "delivery-terminal" : "obsolete",
      });
      try {
        await vi.advanceTimersByTimeAsync(0);
        expect(sha256).toHaveBeenCalledOnce();
        if (reason === "abort") {
          h.controller.abort();
          await failed;
          cache.setScope("account-b");
          cache.setScope("account-a");
        }
        const queued = cache.read(nextResource);
        await vi.advanceTimersByTimeAsync(15_000);
        expect(h.edgeRequest.mock.calls[0][1].signal?.aborted).toBe(true);
        expect(nextRequest).not.toHaveBeenCalled();
        expect(published).not.toHaveBeenCalled();
        hashing.resolve(hash(bytes(core())));
        await failed;
        expect((await queued).data.title).toBe("current");
        expect(nextRequest).toHaveBeenCalledOnce();
        expect(published).not.toHaveBeenCalled();
        expect(h.request).toHaveBeenCalledOnce();
        expect(h.edgeRequest).toHaveBeenCalledOnce();
      } finally {
        hashing.resolve(hash(bytes(core())));
        cache.dispose();
      }
    },
  );

  it("uses one 15-second deadline across descriptor, edge and renewal", async () => {
    vi.useFakeTimers();
    const h = harness();
    const first = deferred<Response>();
    const late = deferred<Response>();
    h.edgeRequest
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(late.promise);
    h.request
      .mockResolvedValueOnce(json(descriptor()))
      .mockImplementationOnce(async () => json(descriptor()));
    const pending = h.read();
    const failed = expect(pending).rejects.toMatchObject({
      code: "delivery-terminal",
    });
    await vi.advanceTimersByTimeAsync(10_000);
    first.resolve(failure("capability_expired", 401, "renewal", "renew"));
    await vi.advanceTimersByTimeAsync(0);
    expect(h.edgeRequest).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.edgeRequest.mock.calls[1][1].signal?.aborted).toBe(true);
    late.resolve(body());
    await failed;
    expect(h.request).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("cancels late edge headers and never publishes or falls back after retirement", async () => {
    const h = harness();
    const late = deferred<Response>();
    h.edgeRequest.mockReturnValueOnce(late.promise);
    let settled = false;
    const pending = h.read().finally(() => {
      settled = true;
    });
    const failed = expect(pending).rejects.toMatchObject({ code: "obsolete" });
    await vi.waitFor(() => expect(h.edgeRequest).toHaveBeenCalledOnce());
    h.controller.abort();
    expect(settled).toBe(false);
    const cancellation = deferred<void>();
    const cancel = vi.fn(() => cancellation.promise);
    const response = new Response(new ReadableStream({ cancel }), {
      headers: bodyHeaders(),
    });
    late.resolve(response);
    await vi.waitFor(() => expect(cancel).toHaveBeenCalledOnce());
    expect(settled).toBe(false);
    cancellation.resolve();
    await failed;
    expect(h.request).toHaveBeenCalledOnce();
  });

  it("fences A to B to A, without cancelling another coalesced consumer", async () => {
    const { cache } = cacheOwner();
    const h = harness();
    const late = deferred<Response>();
    h.edgeRequest.mockReturnValueOnce(late.promise);
    const consumer = new AbortController();
    try {
      const first = cache.read(h.resource, { signal: consumer.signal });
      const joined = cache.read(h.resource);
      const firstFailed = expect(first).rejects.toMatchObject({
        code: "obsolete",
      });
      const joinedFailed = expect(joined).rejects.toMatchObject({
        code: "obsolete",
      });
      await vi.waitFor(() => expect(h.edgeRequest).toHaveBeenCalledOnce());
      consumer.abort();
      await firstFailed;
      expect(h.edgeRequest.mock.calls[0][1].signal?.aborted).toBe(false);
      cache.setScope("account-b");
      cache.setScope("account-a");
      await joinedFailed;
      late.resolve(body());
      expect(h.edgeRequest.mock.calls[0][1].signal?.aborted).toBe(true);
      await vi.waitFor(() =>
        expect(late.promise).resolves.toHaveProperty("bodyUsed", true),
      );
    } finally {
      cache.dispose();
    }
  });
});

describe("public Reading owners", () => {
  it("passes delivery through imperative loading while personal state stays on the session transport", async () => {
    const { cache } = cacheOwner();
    const h = harness();
    h.request.mockImplementation(async (path) =>
      path.includes("/reading/state?")
        ? Response.json(state())
        : json(descriptor()),
    );
    try {
      const result = await loadReadingContent({
        ...options,
        cache,
        request: h.request,
        delivery: h.delivery,
        signal: h.controller.signal,
      });
      expect(result.article).toHaveProperty("study_highlights", ["one"]);
      expect(result.core).not.toHaveProperty("study_highlights");
      const stateCall = h.request.mock.calls.find(([url]) =>
        url.includes("/reading/state?"),
      );
      expect(stateCall?.[1].headers).not.toHaveProperty(
        "X-NoQuitLingo-Accept-Delivery",
      );
      expect(h.edgeRequest).toHaveBeenCalledOnce();
    } finally {
      cache.dispose();
    }
  });

  it("retires an unused navigation intent on a fresh cache hit with delivery enabled", async () => {
    const { cache, storage } = cacheOwner();
    const h = harness();
    h.request.mockImplementation(async (path) =>
      Response.json(path.includes("/reading/state?") ? state() : core()),
    );
    try {
      await cache.read(readingCoreResource(h.request, options));
      await vi.waitFor(async () =>
        expect((await storage.usage()).entries).toBe(1),
      );
      const intent = navigation(cache);
      const retire = vi.spyOn(intent, "retire");
      const take = vi.spyOn(intent, "take");
      await loadReadingContent({
        ...options,
        cache,
        request: h.request,
        delivery: h.delivery,
        signal: h.controller.signal,
        navigationIntent: intent,
      });
      expect(retire).toHaveBeenCalled();
      expect(take).not.toHaveBeenCalled();
      expect(h.edgeRequest).not.toHaveBeenCalled();
      expect(
        h.request.mock.calls.filter(([url]) => url.includes("/reading/core?")),
      ).toHaveLength(1);
    } finally {
      cache.dispose();
    }
  });

  it("passes delivery through the Query hook and retires intent on fresh Query reuse without changing its key", async () => {
    const { cache } = cacheOwner();
    const queries = createClientReadQueryClient(cache);
    const h = harness();
    h.request.mockImplementation(async (path) =>
      path.includes("/reading/state?")
        ? Response.json(state())
        : json(descriptor()),
    );
    const container = document.createElement("div");
    const root = createRoot(container);
    let intent = navigation(cache);
    let model: ReturnType<typeof useReadingContentReadModel> | undefined;
    function View() {
      model = useReadingContentReadModel({
        ...options,
        cache,
        request: h.request,
        delivery: h.delivery,
        navigationIntent: intent,
        queryClient: queries.client,
      });
      return createElement("span", null, model.data.core?.title);
    }
    try {
      await act(async () => {
        root.render(createElement(View));
      });
      await vi.waitFor(async () => {
        await act(async () => {});
        expect(model?.data.stateReady).toBe(true);
      });
      expect(h.edgeRequest).toHaveBeenCalledOnce();
      await act(async () => {
        root.render(null);
      });
      intent = navigation(cache);
      const retire = vi.spyOn(intent, "retire");
      const take = vi.spyOn(intent, "take");
      await act(async () => {
        root.render(createElement(View));
      });
      await vi.waitFor(async () => {
        await act(async () => {});
        expect(model?.data.stateReady).toBe(true);
      });
      expect(retire).toHaveBeenCalled();
      expect(take).not.toHaveBeenCalled();
      expect(h.edgeRequest).toHaveBeenCalledOnce();
      expect(
        queries.client
          .getQueryCache()
          .getAll()
          .filter((query) => query.queryKey[0] === "reading-core"),
      ).toHaveLength(1);
    } finally {
      await act(async () => {
        root.unmount();
      });
      queries.dispose();
      cache.dispose();
    }
  });
});

it.each([8192, 32 * 1024])(
  "accepts an opaque printable capability of %i bytes in the header only",
  async (length) => {
    const d = descriptor();
    d.read.capability = "x".repeat(length);
    const h = harness();
    h.request.mockResolvedValueOnce(json(d));
    await h.read();
    expect(h.edgeRequest.mock.calls[0][0]).toBe(d.read.url);
    expect(h.edgeRequest.mock.calls[0][1].headers).toMatchObject({
      "X-NoQuitLingo-Delivery-Capability": d.read.capability,
    });
  },
);
