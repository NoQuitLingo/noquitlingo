import { afterEach, expect, it, vi } from "vitest";
import { fetchConditionalImage } from "./conditionalImage";
import {
  createImageReadSession,
  isManagedCoverDeliveryUrl,
  type CoverDeliveryTransport,
} from "./coverDelivery";
import {
  createOriginalImageDescriptor,
  isManagedOriginalImageDeliveryUrl,
  ORIGINAL_IMAGE_DELIVERY_MAX_BYTES,
  projectOriginalImageDeliveryUrls,
} from "./originalImageDelivery";
import { createPageImageDescriptor } from "./pageImageDescriptor";
import { createMediaDescriptor } from "./validation";
import { PAGE_IMAGE_CACHE_LIMITS } from "./types";

const backend = "https://backend.test";
const digest = "a".repeat(64);
const validator = "b".repeat(64);
const comicRevision = `sha256:${digest}`;
const epubVariant = `images/${"c".repeat(64)}`;
const mimeBytes = {
  "image/jpeg": new Uint8Array([255, 216, 255, 224, 0, 0, 0, 0, 0, 0, 0, 0]),
  "image/png": new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]),
  "image/webp": new Uint8Array([82, 73, 70, 70, 4, 0, 0, 0, 87, 69, 66, 80]),
};
type Mime = keyof typeof mimeBytes;
const stable = (variant = "pages/0", revision = comicRevision, item = 42) =>
  `/api/content/delivery/image/${item}/${variant}?${new URLSearchParams({ revision })}`;
const server = (
  variant = "pages/0",
  revision = comicRevision,
  item = 42,
  etag = validator,
) => ({
  url: `/api/content/delivery/read/original-image/${item}/${variant}?${new URLSearchParams({ revision, validator: etag })}`,
  authorization: "session",
  capability: null,
  expires_at: null,
});
const descriptor = (variant = "pages/0", revision = comicRevision) => ({
  version: 1,
  selection: { kind: "original-image", item_id: 42, variant, revision },
  validator,
  read: {
    url: "https://edge.test/v1/read",
    authorization: "capability",
    capability: "opaque-capability",
    expires_at: Math.floor(Date.now() / 1000) + 60,
  },
  server: server(variant, revision),
});
const json = (
  value: unknown,
  status = 200,
  type = "application/vnd.noquitlingo.delivery+json",
) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { "Content-Type": type, "Cache-Control": "private, no-store" },
  });
function image(
  mime: Mime = "image/jpeg",
  status = 200,
  headers: Record<string, string> = {},
  bytes = mimeBytes[mime],
) {
  return new Response(status === 304 ? null : bytes, {
    status,
    headers: {
      "Content-Type": mime,
      "Cache-Control": "private, no-store",
      ETag: `"${validator}"`,
      "Content-Length": String(bytes.byteLength),
      ...headers,
    },
  });
}
const failure = (
  code: string,
  status: number,
  category: string,
  recovery: string,
) =>
  json(
    { version: 1, error: { code, category, recovery } },
    status,
    "application/json",
  );
function harness(
  variant = "pages/0",
  revision = comicRevision,
  mime: Mime = "image/jpeg",
) {
  const request = vi.fn<Parameters<typeof fetchConditionalImage>[0]["request"]>(
    async () => json(descriptor(variant, revision)),
  );
  const sessionRequest = vi.fn<CoverDeliveryTransport["sessionRequest"]>(
    async () => image(mime),
  );
  const edgeRequest = vi.fn<CoverDeliveryTransport["edgeRequest"]>(async () =>
    image(mime),
  );
  const delivery = {
    url: stable(variant, revision),
    backend,
    sessionRequest,
    edgeRequest,
  };
  const controller = new AbortController();
  const imageSession = createImageReadSession();
  const read = (validators = {}) =>
    fetchConditionalImage({
      request,
      delivery,
      signal: controller.signal,
      validators,
      imageSession,
      limits: PAGE_IMAGE_CACHE_LIMITS,
    });
  return {
    request,
    sessionRequest,
    edgeRequest,
    delivery,
    controller,
    imageSession,
    read,
  };
}
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it.each(Object.keys(mimeBytes) as Mime[])(
  "keeps exact ORIGINAL %s bytes on the first disabled GET for Comic and EPUB",
  async (mime) => {
    for (const [variant, revision] of [
      ["pages/0", comicRevision],
      [epubVariant, digest],
    ]) {
      const h = harness(variant, revision, mime);
      h.request.mockResolvedValueOnce(image(mime));
      await expect(h.read()).resolves.toEqual({
        status: "modified",
        bytes: mimeBytes[mime],
        mime,
        cacheable: false,
        etag: `"${validator}"`,
      });
      expect(h.request).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          redirect: "error",
          headers: {
            Accept: "image/jpeg,image/png,image/webp",
            "X-NoQuitLingo-Accept-Delivery": "v3",
          },
        }),
      );
      expect(h.imageSession.managed).toBe(true);
      expect(h.sessionRequest).not.toHaveBeenCalled();
      expect(h.edgeRequest).not.toHaveBeenCalled();
    }
  },
);

it("leaves unadvertised and larger raw originals on the exact legacy request", async () => {
  const h = harness();
  h.delivery.url = `/api/content/asset?source_id=comic:book:0&path=pages/0&document_revision=${encodeURIComponent(comicRevision)}`;
  const bytes = new Uint8Array(ORIGINAL_IMAGE_DELIVERY_MAX_BYTES + 1);
  bytes.set(mimeBytes["image/png"]);
  h.request.mockResolvedValueOnce(
    new Response(bytes, { headers: { "Content-Type": "image/png" } }),
  );
  const received = await h.read();
  expect(received).toMatchObject({
    status: "modified",
    mime: "image/png",
    cacheable: true,
  });
  if (received.status !== "modified")
    throw new Error("Expected raw image bytes");
  expect(received.bytes.byteLength).toBe(bytes.byteLength);
  expect(received.bytes.subarray(0, 12)).toEqual(mimeBytes["image/png"]);
  expect(h.imageSession.managed).toBe(false);
  expect(h.request.mock.calls[0][0].headers).not.toHaveProperty(
    "X-NoQuitLingo-Accept-Delivery",
  );
  expect(h.sessionRequest).not.toHaveBeenCalled();
  expect(h.edgeRequest).not.toHaveBeenCalled();
  expect(isManagedOriginalImageDeliveryUrl(h.delivery.url, backend)).toBe(
    false,
  );
});

it.each(Object.keys(mimeBytes) as Mime[])(
  "uses capability-only edge %s reads and exact conditional validators",
  async (mime) => {
    const h = harness(epubVariant, digest, mime);
    await expect(h.read()).resolves.toMatchObject({
      status: "modified",
      bytes: mimeBytes[mime],
      mime,
    });
    h.edgeRequest.mockResolvedValueOnce(image(mime, 304));
    await expect(
      h.read({ etag: `"${validator}"`, lastModified: "private" }),
    ).resolves.toEqual({
      status: "not-modified",
      cacheable: false,
      etag: `"${validator}"`,
    });
    expect(h.request).toHaveBeenCalledOnce();
    expect(h.edgeRequest.mock.calls[1]).toEqual([
      "https://edge.test/v1/read",
      {
        method: "GET",
        signal: expect.any(AbortSignal),
        headers: {
          Accept: "image/jpeg,image/png,image/webp",
          "If-None-Match": `"${validator}"`,
          "X-NoQuitLingo-Delivery-Capability": "opaque-capability",
        },
        cache: "no-store",
        redirect: "manual",
        credentials: "omit",
        referrer: "",
        referrerPolicy: "no-referrer",
      },
    ]);
    expect(h.sessionRequest).not.toHaveBeenCalled();
  },
);

it("uses the exact independently authenticated original session route when selected", async () => {
  const h = harness();
  h.request.mockResolvedValueOnce(json({ ...descriptor(), read: server() }));
  await expect(h.read()).resolves.toMatchObject({
    status: "modified",
    bytes: mimeBytes["image/jpeg"],
  });
  expect(h.sessionRequest).toHaveBeenCalledExactlyOnceWith(
    server().url,
    expect.objectContaining({
      headers: { Accept: "image/jpeg,image/png,image/webp" },
      redirect: "error",
      method: "GET",
    }),
  );
  expect(h.edgeRequest).not.toHaveBeenCalled();
});

it.each([
  ["transport_unavailable", 503, "transport"],
  ["capacity_exceeded", 503, "capacity"],
  ["deadline_exceeded", 504, "transport"],
] as const)(
  "pins one original server fallback for %s and keeps missing-byte 304 repair off the edge",
  async (code, status, category) => {
    const h = harness();
    h.edgeRequest.mockResolvedValueOnce(
      failure(code, status, category, "fallback"),
    );
    h.sessionRequest.mockResolvedValueOnce(image("image/jpeg", 304));
    await expect(h.read({ etag: `"${validator}"` })).resolves.toMatchObject({
      status: "not-modified",
    });
    await expect(h.read()).resolves.toMatchObject({
      status: "modified",
      bytes: mimeBytes["image/jpeg"],
    });
    expect(h.sessionRequest.mock.calls.map(([url]) => url)).toEqual([
      server().url,
      server().url,
    ]);
    expect(h.sessionRequest.mock.calls[1][1].headers).toEqual({
      Accept: "image/jpeg,image/png,image/webp",
    });
    expect(h.edgeRequest).toHaveBeenCalledOnce();
    expect(h.request).toHaveBeenCalledOnce();
  },
);

it.each([
  ["capability_expired", 401],
  ["route_retired", 410],
] as const)(
  "renews %s once on the same stable original URL and immutable validator",
  async (code, status) => {
    const h = harness();
    h.edgeRequest.mockResolvedValueOnce(
      failure(code, status, "renewal", "renew"),
    );
    h.sessionRequest.mockResolvedValueOnce(
      json({
        ...descriptor(),
        read: { ...descriptor().read, capability: "renewed" },
      }),
    );
    await h.read();
    expect(h.sessionRequest).toHaveBeenCalledExactlyOnceWith(
      `${stable()}&validator=${validator}`,
      expect.objectContaining({
        headers: {
          Accept: "application/vnd.noquitlingo.delivery+json",
          "X-NoQuitLingo-Accept-Delivery": "v3",
        },
        redirect: "error",
      }),
    );
    expect(h.edgeRequest.mock.calls[1][1].headers).toMatchObject({
      "X-NoQuitLingo-Delivery-Capability": "renewed",
    });
    h.edgeRequest.mockResolvedValueOnce(
      failure(code, status, "renewal", "renew"),
    );
    await expect(h.read()).rejects.toMatchObject({ code: "delivery-terminal" });
    expect(h.sessionRequest).toHaveBeenCalledOnce();
  },
);

it("accepts direct ORIGINAL bytes on renewal after switch-off and pins repair to the original server", async () => {
  const h = harness(epubVariant, digest, "image/png");
  h.edgeRequest.mockResolvedValueOnce(
    failure("route_retired", 410, "renewal", "renew"),
  );
  await expect(h.read()).resolves.toMatchObject({
    status: "modified",
    bytes: mimeBytes["image/png"],
  });
  expect(h.sessionRequest).toHaveBeenCalledExactlyOnceWith(
    `${stable(epubVariant, digest)}&validator=${validator}`,
    expect.any(Object),
  );
  await h.read();
  expect(h.sessionRequest.mock.calls[1][0]).toBe(
    server(epubVariant, digest).url,
  );
  expect(h.request).toHaveBeenCalledOnce();
  expect(h.edgeRequest).toHaveBeenCalledOnce();
});

it.each(["revision", "validator", "kind", "variant"])(
  "rejects renewal changing the first original %s",
  async (field) => {
    const h = harness();
    h.edgeRequest.mockResolvedValueOnce(
      failure("capability_expired", 401, "renewal", "renew"),
    );
    const next = descriptor();
    if (field === "revision")
      next.selection.revision = `sha256:${"d".repeat(64)}`;
    if (field === "validator") next.validator = "d".repeat(64);
    if (field === "kind") next.selection.kind = "book-cover";
    if (field === "variant") next.selection.variant = "pages/1";
    next.server = server(
      next.selection.variant,
      next.selection.revision,
      42,
      next.validator,
    );
    h.sessionRequest.mockResolvedValueOnce(json(next));
    await expect(h.read()).rejects.toMatchObject({ code: "delivery-terminal" });
    expect(h.edgeRequest).toHaveBeenCalledOnce();
  },
);

it.each(["revision", "kind", "variant", "item", "revision-family"])(
  "rejects a self-consistent first descriptor with wrong target %s before any hop",
  async (field) => {
    const h = harness();
    const next = descriptor();
    if (field === "revision")
      next.selection.revision = `sha256:${"d".repeat(64)}`;
    if (field === "kind") next.selection.kind = "book-cover";
    if (field === "variant") next.selection.variant = epubVariant;
    if (field === "item") next.selection.item_id = 43;
    if (field === "revision-family") next.selection.revision = digest;
    next.server = server(
      next.selection.variant,
      next.selection.revision,
      next.selection.item_id,
    );
    next.server.url = next.server.url.replace(
      "/original-image/",
      `/${next.selection.kind}/`,
    );
    h.request.mockResolvedValueOnce(json(next));
    await expect(h.read()).rejects.toMatchObject({ code: "delivery-terminal" });
    expect(h.edgeRequest).not.toHaveBeenCalled();
    expect(h.sessionRequest).not.toHaveBeenCalled();
  },
);

const poisoned = [
  stable().replace("/42/", "/0/"),
  stable().replace("/42/", "/042/"),
  stable().replace("/42/", "/2147483648/"),
  stable().replace("/42/", "/%34%32/"),
  stable().replace("/pages/", "/pages%2F"),
  stable().replace("/pages/0", "/pages/00"),
  stable().replace("/pages/0", "/pages/10000"),
  stable().replace("/image/", "/x/../image/"),
  stable().replace("/pages/0", "/pages//0"),
  stable().replace("%3A", ":"),
  stable().replace("%3A", "%3a"),
  stable().replace("revision=", "%72evision="),
  `${stable()}&revision=${encodeURIComponent(comicRevision)}`,
  `${stable()}&sig=secret`,
  `${stable()}&provider=private`,
  `${stable()}&validator=${validator}`,
  `${stable()}&X-Amz-Signature=secret`,
  `${stable()}#fragment`,
  `${stable()}&`,
  stable("pages/0", digest),
  stable(epubVariant, comicRevision),
  stable(epubVariant.toUpperCase(), digest),
  stable().replace("?revision", "?v=1&revision"),
  `/api/content/delivery/image/42/pages/0`,
  `https://foreign.test${stable()}`,
  `https://secret@backend.test${stable()}`,
  `//backend.test${stable()}`,
  server().url,
];
it.each(poisoned)(
  "rejects poisoned original URL %s without falling through to legacy fetch",
  async (uri) => {
    expect(isManagedOriginalImageDeliveryUrl(uri, backend)).toBe(false);
    expect(createOriginalImageDescriptor(uri, backend)).toBeNull();
    const h = harness();
    h.delivery.url = uri;
    await expect(h.read()).rejects.toMatchObject({ code: "delivery-terminal" });
    expect(h.request).not.toHaveBeenCalled();
    expect(h.sessionRequest).not.toHaveBeenCalled();
    expect(h.edgeRequest).not.toHaveBeenCalled();
  },
);

it("classifies platform auth aliases only for stripping and never sends them through transport", async () => {
  const uri = `${stable()}&token=secret&access_token=rotated&local_profile=alice&local_profile_id=bob&_auth=1`;
  expect(isManagedOriginalImageDeliveryUrl(uri, backend)).toBe(true);
  expect(createOriginalImageDescriptor(uri, backend)).toBe(
    createOriginalImageDescriptor(stable(), backend),
  );
  expect(createOriginalImageDescriptor(uri, backend)).not.toMatch(
    /secret|rotated|alice|bob|_auth/,
  );
  expect(
    isManagedOriginalImageDeliveryUrl(`${uri}&token=duplicate`, backend),
  ).toBe(false);
  const h = harness();
  h.delivery.url = uri;
  await expect(h.read()).rejects.toMatchObject({ code: "delivery-terminal" });
  expect(h.request).not.toHaveBeenCalled();
});

it("keeps original identity separate from covers and optimized pages without inventing routes", () => {
  const identity = createOriginalImageDescriptor(stable(), backend);
  expect(identity).toBe(
    JSON.stringify(["original-image-v1", 42, "pages/0", comicRevision]),
  );
  expect(createOriginalImageDescriptor(`${backend}${stable()}`, backend)).toBe(
    identity,
  );
  expect(createOriginalImageDescriptor(stable(), "http://127.0.0.1:1234")).toBe(
    identity,
  );
  expect(
    createOriginalImageDescriptor(stable(), `${backend}/prefix`),
  ).toBeNull();
  expect(
    createOriginalImageDescriptor(
      stable("pages/0", comicRevision, 2147483647),
      backend,
    ),
  ).not.toBeNull();
  expect(
    createOriginalImageDescriptor(stable("pages/9999"), backend),
  ).not.toBeNull();
  const raw = `/api/content/asset?${new URLSearchParams({ source_id: "comic:book:0", path: "pages/0", document_revision: comicRevision })}`;
  const optimized = createPageImageDescriptor(raw, backend);
  expect(optimized).toBe(
    JSON.stringify(["page-image-v1", "comic:book:0", "pages/0", comicRevision]),
  );
  expect(identity).not.toBe(optimized);
  expect(identity).not.toBe(createMediaDescriptor(stable(), backend));
  expect(createOriginalImageDescriptor(raw, backend)).toBeNull();
  expect(createPageImageDescriptor(stable(), backend)).toBeNull();
  expect(isManagedCoverDeliveryUrl(stable(), backend)).toBe(false);
  expect(
    createOriginalImageDescriptor(
      "/api/content/delivery/cover/42/cover-thumb?v=stamp",
      backend,
    ),
  ).toBeNull();
  for (const uri of [
    stable("pages/1"),
    stable("pages/0", `sha256:${"d".repeat(64)}`),
    stable("pages/0", comicRevision, 43),
    stable(epubVariant, digest),
  ])
    expect(createOriginalImageDescriptor(uri, backend)).not.toBe(identity);
});

it.each<Record<string, string>>([
  { ETag: `W/"${validator}"` },
  { ETag: `"${digest}"` },
  { ETag: "missing" },
  { "Content-Type": "image/gif" },
  { "Content-Type": "image/avif" },
  { "Content-Type": "image/jpg" },
  { "Content-Type": "application/octet-stream" },
  { "Cache-Control": "public, no-store" },
  { "Cache-Control": "private" },
  { "Content-Length": "24" },
  { "Content-Length": "1e1" },
  { "Content-Length": "0" },
  { "Content-Length": String(ORIGINAL_IMAGE_DELIVERY_MAX_BYTES + 1) },
])(
  "rejects invalid ORIGINAL metadata without recovery (%j)",
  async (headers) => {
    const h = harness();
    h.edgeRequest.mockResolvedValueOnce(image("image/jpeg", 200, headers));
    await expect(h.read()).rejects.toMatchObject({ code: "delivery-terminal" });
    expect(h.sessionRequest).not.toHaveBeenCalled();
  },
);

it.each([
  mimeBytes["image/png"],
  new Uint8Array(12),
  new TextEncoder().encode('{"kind":"original-image"}'),
  new TextEncoder().encode("<svg>not original raster</svg>"),
  new Uint8Array(ORIGINAL_IMAGE_DELIVERY_MAX_BYTES + 1),
])(
  "rejects spoofed, non-image, or oversized bytes in a declared JPEG",
  async (bytes) => {
    const h = harness();
    h.request.mockResolvedValueOnce(image("image/jpeg", 200, {}, bytes));
    await expect(h.read()).rejects.toMatchObject({ code: "delivery-terminal" });
    expect(h.sessionRequest).not.toHaveBeenCalled();
    expect(h.edgeRequest).not.toHaveBeenCalled();
  },
);

it("does not let non-resolution JSON become image bytes", async () => {
  const h = harness();
  h.request.mockResolvedValueOnce(
    json({ arbitrary: true }, 200, "application/json"),
  );
  await expect(h.read()).rejects.toMatchObject({ code: "delivery-terminal" });
  expect(h.edgeRequest).not.toHaveBeenCalled();
});

it.each(["initial", "edge", "renewal", "fallback"])(
  "rejects redirects on the original %s hop",
  async (hop) => {
    const h = harness();
    const response = image();
    Object.defineProperty(response, "redirected", { value: true });
    if (hop === "initial") h.request.mockResolvedValueOnce(response);
    if (hop === "edge") h.edgeRequest.mockResolvedValueOnce(response);
    if (hop === "renewal" || hop === "fallback") {
      h.edgeRequest.mockResolvedValueOnce(
        hop === "renewal"
          ? failure("route_retired", 410, "renewal", "renew")
          : failure("capacity_exceeded", 503, "capacity", "fallback"),
      );
      h.sessionRequest.mockResolvedValueOnce(response);
    }
    await expect(h.read()).rejects.toMatchObject({ code: "delivery-terminal" });
    if (hop === "edge") {
      expect(h.edgeRequest.mock.calls[0][1].redirect).toBe("manual");
      expect(h.sessionRequest).not.toHaveBeenCalled();
    }
    expect(h.sessionRequest.mock.calls.length).toBe(
      hop === "renewal" || hop === "fallback" ? 1 : 0,
    );
  },
);

it.each([
  `${server().url}&token=secret`,
  `${backend}${server().url}`,
  server().url.replace("original-image", "book-cover"),
  server().url.replace("/pages/", "/pages%2F"),
  `${server().url}&validator=${validator}`,
])("rejects poisoned original session route %s", async (url) => {
  const h = harness();
  h.request.mockResolvedValueOnce(
    json({ ...descriptor(), server: { ...server(), url } }),
  );
  await expect(h.read()).rejects.toMatchObject({ code: "delivery-terminal" });
  expect(h.edgeRequest).not.toHaveBeenCalled();
});

it.each([
  "https://edge.test/v1/read?token=private",
  "http://edge.test/v1/read",
  "https://private@edge.test/v1/read",
])("rejects poisoned edge URL %s", async (url) => {
  const h = harness();
  h.request.mockResolvedValueOnce(
    json({ ...descriptor(), read: { ...descriptor().read, url } }),
  );
  await expect(h.read()).rejects.toMatchObject({ code: "delivery-terminal" });
  expect(h.edgeRequest).not.toHaveBeenCalled();
});

it("rejects duplicate resolution JSON keys and unknown provider fields", async () => {
  for (const text of [
    JSON.stringify(descriptor()).replace(
      '"version":1',
      '"version":1,"\\u0076ersion":1',
    ),
    JSON.stringify({ ...descriptor(), provider: "private" }),
  ]) {
    const h = harness();
    h.request.mockResolvedValueOnce(
      new Response(text, {
        headers: {
          "Content-Type": "application/vnd.noquitlingo.delivery+json",
          "Cache-Control": "private, no-store",
        },
      }),
    );
    await expect(h.read()).rejects.toMatchObject({ code: "delivery-terminal" });
    expect(h.edgeRequest).not.toHaveBeenCalled();
  }
});

it("binds a disabled direct 304 repair to its first validator, including a later resolution", async () => {
  for (const negotiated of [false, true]) {
    const h = harness();
    h.request.mockResolvedValueOnce(image("image/jpeg", 304));
    await h.read({ etag: `"${validator}"` });
    const next = descriptor();
    next.validator = digest;
    next.server = server("pages/0", comicRevision, 42, digest);
    h.request.mockResolvedValueOnce(
      negotiated
        ? json(next)
        : image("image/jpeg", 200, { ETag: `"${digest}"` }),
    );
    await expect(h.read()).rejects.toMatchObject({ code: "delivery-terminal" });
    expect(h.edgeRequest).not.toHaveBeenCalled();
  }
});

it.each(["descriptor", "image"])(
  "drains asynchronous %s body cancellation after retirement",
  async (kind) => {
    const h = harness();
    let release!: () => void;
    const cancel = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    const response = new Response(new ReadableStream({ cancel }), {
      headers: {
        "Content-Type":
          kind === "descriptor"
            ? "application/vnd.noquitlingo.delivery+json"
            : "image/jpeg",
        "Cache-Control": "private, no-store",
        ETag: `"${validator}"`,
      },
    });
    if (kind === "descriptor") h.request.mockResolvedValueOnce(response);
    else h.edgeRequest.mockResolvedValueOnce(response);
    const reading = h.read();
    const rejected = expect(reading).rejects.toMatchObject({
      code: "obsolete",
    });
    await vi.waitFor(() =>
      expect(
        kind === "descriptor" ? h.request : h.edgeRequest,
      ).toHaveBeenCalledOnce(),
    );
    h.controller.abort();
    await rejected;
    await vi.waitFor(() => expect(cancel).toHaveBeenCalledOnce());
    let drained = false;
    const draining = h.imageSession.drain().then(() => {
      drained = true;
    });
    await Promise.resolve();
    expect(drained).toBe(false);
    release();
    await draining;
    expect(drained).toBe(true);
    expect(h.sessionRequest).not.toHaveBeenCalled();
  },
);

it("bounds an unknown-length stream and waits for its cancellation completion", async () => {
  const h = harness();
  let release!: () => void;
  const cancel = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        release = resolve;
      }),
  );
  h.request.mockResolvedValueOnce(
    new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(
            new Uint8Array(ORIGINAL_IMAGE_DELIVERY_MAX_BYTES + 1),
          );
        },
        cancel,
      }),
      {
        headers: {
          "Content-Type": "image/png",
          "Cache-Control": "private, no-store",
          ETag: `"${validator}"`,
        },
      },
    ),
  );
  const rejected = expect(h.read()).rejects.toMatchObject({
    code: "delivery-terminal",
  });
  await vi.waitFor(() => expect(cancel).toHaveBeenCalledOnce());
  release();
  await rejected;
  await h.imageSession.drain();
  expect(h.edgeRequest).not.toHaveBeenCalled();
});

it("keeps one deadline across original reads and cancels a stalled fallback body", async () => {
  vi.useFakeTimers();
  const h = harness();
  await h.read();
  await vi.advanceTimersByTimeAsync(14_000);
  const cancel = vi.fn();
  h.edgeRequest.mockResolvedValueOnce(
    failure("capacity_exceeded", 503, "capacity", "fallback"),
  );
  h.sessionRequest.mockResolvedValueOnce(
    new Response(new ReadableStream({ cancel }), {
      headers: {
        "Content-Type": "image/png",
        "Cache-Control": "private, no-store",
        ETag: `"${validator}"`,
      },
    }),
  );
  const rejected = expect(h.read()).rejects.toMatchObject({
    code: "delivery-terminal",
  });
  await vi.advanceTimersByTimeAsync(1000);
  await rejected;
  await h.imageSession.drain();
  expect(cancel).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

it("projects only referenced, exact-revision, credential-free canonical hints", () => {
  const hints = {
    "pages/0": stable(),
    "pages/1": stable("pages/1"),
    "pages/2": stable("pages/2"),
    provider: "private",
  };
  expect(
    projectOriginalImageDeliveryUrls(hints, {
      kind: "comic",
      revision: comicRevision,
      referencedPaths: ["pages/0", "pages/1", "pages/0"],
    }),
  ).toEqual({ "pages/0": stable(), "pages/1": stable("pages/1") });
  for (const value of [
    ...poisoned,
    `${stable()}&token=secret`,
    stable("pages/1"),
    stable("pages/0", `sha256:${"d".repeat(64)}`),
    { url: stable() },
    null,
    42,
  ])
    expect(
      projectOriginalImageDeliveryUrls(
        { "pages/0": value },
        {
          kind: "comic",
          revision: comicRevision,
          referencedPaths: ["pages/0"],
        },
      ),
    ).toBeUndefined();
  for (const input of [
    undefined,
    null,
    [],
    "private",
    42,
    {},
    Object.create({ "pages/0": stable() }),
  ])
    expect(
      projectOriginalImageDeliveryUrls(input, {
        kind: "comic",
        revision: comicRevision,
        referencedPaths: ["pages/0"],
      }),
    ).toBeUndefined();
});

it("does not persist unreferenced archive assets or unsafe logical paths for EPUB", () => {
  const valid = stable(epubVariant, digest);
  const path = "OEBPS/Images/picture one.jpg";
  const hints = {
    [path]: valid,
    "archive/unreferenced.png": valid,
    "../secret.png": valid,
    "image.png?token=secret": valid,
    "https://private/image.png": valid,
    "images/%2e%2e/secret.png": valid,
  };
  expect(
    projectOriginalImageDeliveryUrls(hints, {
      kind: "epub",
      revision: digest,
      referencedPaths: [
        path,
        "../secret.png",
        "image.png?token=secret",
        "https://private/image.png",
        "images/%2e%2e/secret.png",
      ],
    }),
  ).toEqual({ [path]: valid });
  expect(
    projectOriginalImageDeliveryUrls(
      { [path]: valid },
      { kind: "epub", revision: "d".repeat(64), referencedPaths: [path] },
    ),
  ).toBeUndefined();
  expect(
    projectOriginalImageDeliveryUrls(
      { [path]: valid },
      { kind: "epub", revision: digest, referencedPaths: [] },
    ),
  ).toBeUndefined();
});
