import { afterEach, expect, it, vi } from "vitest";
import { fetchConditionalImage } from "./conditionalImage";
import {
  createImageReadSession,
  isManagedCoverDeliveryUrl,
  type CoverDeliveryTransport,
} from "./coverDelivery";

const backend = "https://backend.test";
const url = `${backend}/api/content/delivery/cover/42/cover-thumb?v=rev1`;
const validator = "a".repeat(64);
const webp = new Uint8Array([82, 73, 70, 70, 4, 0, 0, 0, 87, 69, 66, 80]);
const server = {
  url: `/api/content/delivery/read/book-cover/42/cover-thumb?revision=rev1&validator=${validator}`,
  authorization: "session",
  capability: null,
  expires_at: null,
};
const descriptor = () => ({
  version: 1,
  selection: {
    kind: "book-cover",
    item_id: 42,
    variant: "cover-thumb",
    revision: "rev1",
  },
  validator,
  read: {
    url: "https://edge.test/v1/read",
    authorization: "capability",
    capability: "opaque-capability",
    expires_at: Math.floor(Date.now() / 1000) + 60,
  },
  server,
});
function json(
  value: unknown,
  status = 200,
  type = "application/vnd.noquitlingo.delivery+json",
) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "Content-Type": type, "Cache-Control": "private, no-store" },
  });
}
function image(
  status = 200,
  headers: Record<string, string> = {},
  bytes = webp,
) {
  return new Response(status === 304 ? null : bytes, {
    status,
    headers: {
      "Content-Type": "image/webp",
      ETag: `"${validator}"`,
      "Cache-Control": "private, no-store",
      ...headers,
    },
  });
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
function harness() {
  const request = vi.fn(
    async (
      _init: Parameters<
        Parameters<typeof fetchConditionalImage>[0]["request"]
      >[0],
    ) => json(descriptor()),
  );
  const sessionRequest = vi.fn<CoverDeliveryTransport["sessionRequest"]>(
    async () => image(),
  );
  const edgeRequest = vi.fn<CoverDeliveryTransport["edgeRequest"]>(async () =>
    image(),
  );
  const delivery = { url, backend, sessionRequest, edgeRequest };
  const controller = new AbortController();
  const imageSession = createImageReadSession();
  const read = (validators = {}) =>
    fetchConditionalImage({
      request,
      delivery,
      validators,
      imageSession,
      signal: controller.signal,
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

it("classifies only canonical same-backend prepared covers, tolerating only platform-stripped auth parameters", () => {
  expect(isManagedCoverDeliveryUrl(url, backend)).toBe(true);
  expect(
    isManagedCoverDeliveryUrl(
      "/api/content/delivery/cover/2147483647/cover-large",
      backend,
    ),
  ).toBe(true);
  expect(
    isManagedCoverDeliveryUrl(
      `${url}&token=secret&access_token=bearer&local_profile_id=alice&local_profile=bob&_auth=1`,
      backend,
    ),
  ).toBe(true);
  for (const value of [
    url.replace("/42/", "/0/"),
    url.replace("/42/", "/042/"),
    url.replace("/42/", "/2147483648/"),
    url.replace("/42/", "/%34%32/"),
    url.replace("/cover/", "/x/../cover/"),
    `${url}#x`,
    `${url}&v=other`,
    `${url}&revision=r`,
    url.replace(backend, "https://foreign.test"),
    url.replace(backend, "https://secret@backend.test"),
    "/api/content/asset?source_id=pdf:42",
    "/api/podcast/feed/42/artwork",
    "/api/content/audiobook/books/rss/cover",
  ])
    expect(isManagedCoverDeliveryUrl(value, backend), value).toBe(false);
});

it.each([
  ["content.revision.changed", "revision-changed"],
  ["content.delivery.unsupported", "delivery-terminal"],
])(
  "classifies backend conflict %s without retrying its image",
  async (code, expected) => {
    const h = harness();
    h.request.mockResolvedValue(json({ error: code }, 409, "application/json"));
    await expect(h.read()).rejects.toMatchObject({ code: expected });
    expect(h.request).toHaveBeenCalledOnce();
    expect(h.sessionRequest).not.toHaveBeenCalled();
    expect(h.edgeRequest).not.toHaveBeenCalled();
  },
);

it("uses one negotiated GET when disabled, without a probe or second request", async () => {
  const h = harness();
  h.request.mockResolvedValue(image(200, { "Content-Length": "12" }));
  await expect(h.read()).resolves.toMatchObject({
    status: "modified",
    mime: "image/webp",
    bytes: webp,
    cacheable: false,
  });
  expect(h.request).toHaveBeenCalledOnce();
  expect(h.request.mock.calls[0][0]).toMatchObject({
    redirect: "error",
    headers: { "X-NoQuitLingo-Accept-Delivery": "v3" },
  });
  expect(h.sessionRequest).not.toHaveBeenCalled();
  expect(h.edgeRequest).not.toHaveBeenCalled();
});

it("displays a private pinned cover without treating revalidation as retention", async () => {
  const h = harness();
  h.request.mockResolvedValue(
    image(200, { "Cache-Control": "private, max-age=0" }),
  );
  const result = await h.read();
  expect(result).toMatchObject({
    status: "modified",
    bytes: webp,
    cacheable: false,
  });
  expect(result.retention).toBeUndefined();
});

it.each(["partial", "unversioned", "conditional", "negotiated", "public"])(
  "rejects a %s cover without a retention grant",
  async (kind) => {
    const h = harness();
    const response = image(200, {
      "Cache-Control":
        kind === "public" ? "public, max-age=0" : "private, max-age=0",
      ...(kind === "partial"
        ? { "X-NoQuitLingo-Content-Revision": "rev1" }
        : {}),
    });
    if (kind === "unversioned") h.delivery.url = url.split("?")[0];
    if (kind === "negotiated") h.edgeRequest.mockResolvedValue(response);
    else h.request.mockResolvedValue(response);
    await expect(
      h.read(kind === "conditional" ? { etag: `"${validator}"` } : {}),
    ).rejects.toMatchObject({ code: "delivery-terminal" });
  },
);

it.each(["mime", "signature", "oversize", "truncated", "policy", "etag"])(
  "rejects a disabled/local direct cover with invalid %s without another request",
  async (kind) => {
    const h = harness();
    h.request.mockResolvedValueOnce(
      image(
        200,
        {
          ...(kind === "mime" ? { "Content-Type": "image/png" } : {}),
          ...(kind === "truncated" ? { "Content-Length": "24" } : {}),
          ...(kind === "policy" ? { "Cache-Control": "private" } : {}),
          ...(kind === "etag" ? { ETag: '"unbound"' } : {}),
        },
        kind === "oversize"
          ? new Uint8Array(2 * 1024 * 1024 + 1)
          : kind === "signature"
            ? new Uint8Array(12)
            : webp,
      ),
    );
    await expect(h.read()).rejects.toMatchObject({ code: "delivery-terminal" });
    expect(h.request).toHaveBeenCalledOnce();
    expect(h.edgeRequest).not.toHaveBeenCalled();
    expect(h.sessionRequest).not.toHaveBeenCalled();
  },
);

it.each([
  "/api/content/asset?source_id=pdf:42",
  "/api/podcast/feed/42/artwork",
  "/api/content/audiobook/books/rss/cover",
])("keeps %s on the exact legacy request path", async (path) => {
  const h = harness();
  h.delivery.url = path;
  h.request.mockResolvedValue(image());
  await h.read({ etag: '"old"' });
  expect(h.request.mock.calls[0][0]).toEqual({
    signal: expect.any(AbortSignal),
    cache: "no-store",
    headers: {
      Accept: "image/avif,image/webp,image/png,image/jpeg,image/gif",
      "If-None-Match": '"old"',
    },
  });
  expect(h.sessionRequest).not.toHaveBeenCalled();
  expect(h.edgeRequest).not.toHaveBeenCalled();
});

it("rejects unstripped auth before invoking any callbacks", async () => {
  const h = harness();
  h.delivery.url += "&access_token=secret";
  await expect(h.read()).rejects.toMatchObject({ code: "delivery-terminal" });
  expect(h.request).not.toHaveBeenCalled();
  expect(h.sessionRequest).not.toHaveBeenCalled();
  expect(h.edgeRequest).not.toHaveBeenCalled();
});

it("negotiates an edge read and genuine conditional 304 without copying session credentials", async () => {
  const h = harness();
  await expect(h.read()).resolves.toMatchObject({
    status: "modified",
    cacheable: false,
    bytes: webp,
  });
  h.edgeRequest.mockResolvedValueOnce(image(304));
  await expect(
    h.read({ etag: `"${validator}"`, lastModified: "backend-private-value" }),
  ).resolves.toMatchObject({
    status: "not-modified",
    etag: `"${validator}"`,
    cacheable: false,
  });
  expect(h.request).toHaveBeenCalledOnce();
  expect(h.edgeRequest.mock.calls[1]).toEqual([
    "https://edge.test/v1/read",
    {
      method: "GET",
      signal: expect.any(AbortSignal),
      headers: {
        Accept: "image/webp",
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
});

it.each([
  ["capability_expired", 401],
  ["route_retired", 410],
] as const)(
  "renews %s once on the same stable GET locked to first identity",
  async (code, status) => {
    const h = harness();
    h.edgeRequest.mockResolvedValueOnce(
      failure(code, status, "renewal", "renew"),
    );
    h.sessionRequest.mockResolvedValueOnce(
      json({
        ...descriptor(),
        read: { ...descriptor().read, capability: "new-capability" },
      }),
    );
    await h.read();
    expect(h.sessionRequest).toHaveBeenCalledExactlyOnceWith(
      `/api/content/delivery/cover/42/cover-thumb?v=rev1&revision=rev1&validator=${validator}`,
      expect.objectContaining({
        method: "GET",
        redirect: "error",
        headers: {
          Accept: "application/vnd.noquitlingo.delivery+json",
          "X-NoQuitLingo-Accept-Delivery": "v3",
        },
      }),
    );
    expect(h.edgeRequest.mock.calls[1][1].headers).toMatchObject({
      "X-NoQuitLingo-Delivery-Capability": "new-capability",
    });
    h.edgeRequest.mockResolvedValueOnce(
      failure(code, status, "renewal", "renew"),
    );
    await expect(h.read()).rejects.toMatchObject({ code: "delivery-terminal" });
    expect(h.sessionRequest).toHaveBeenCalledOnce();
  },
);

it("accepts a renewed same-identity session descriptor", async () => {
  const h = harness();
  h.edgeRequest.mockResolvedValueOnce(
    failure("route_retired", 410, "renewal", "renew"),
  );
  h.sessionRequest.mockResolvedValueOnce(
    json({ ...descriptor(), read: server }),
  );
  await expect(h.read()).resolves.toMatchObject({ status: "modified" });
  expect(h.sessionRequest).toHaveBeenCalledTimes(2);
  expect(h.sessionRequest.mock.calls[1][0]).toBe(server.url);
  expect(h.sessionRequest.mock.calls[1][1].headers).toEqual({
    Accept: "image/webp",
  });
});

it("accepts direct image bytes on revision-bound renewal after switch-off, without another GET", async () => {
  const h = harness();
  h.edgeRequest.mockResolvedValueOnce(
    failure("route_retired", 410, "renewal", "renew"),
  );
  await expect(h.read()).resolves.toMatchObject({
    status: "modified",
    cacheable: false,
    bytes: webp,
  });
  expect(h.request).toHaveBeenCalledOnce();
  expect(h.edgeRequest).toHaveBeenCalledOnce();
  expect(h.sessionRequest).toHaveBeenCalledExactlyOnceWith(
    `/api/content/delivery/cover/42/cover-thumb?v=rev1&revision=rev1&validator=${validator}`,
    expect.objectContaining({
      headers: {
        Accept: "application/vnd.noquitlingo.delivery+json",
        "X-NoQuitLingo-Accept-Delivery": "v3",
      },
    }),
  );
  // Any subsequent local-file repair stays on the original bound server route.
  await h.read();
  expect(h.sessionRequest.mock.calls[1][0]).toBe(server.url);
  expect(h.sessionRequest.mock.calls[1][1].headers).toEqual({
    Accept: "image/webp",
  });
  expect(h.edgeRequest).toHaveBeenCalledOnce();
  expect(h.request).toHaveBeenCalledOnce();
});

it.each(["etag", "policy", "mime", "signature"])(
  "rejects direct renewal bytes with invalid %s without retry or fallback",
  async (kind) => {
    const h = harness();
    h.edgeRequest.mockResolvedValueOnce(
      failure("route_retired", 410, "renewal", "renew"),
    );
    h.sessionRequest.mockResolvedValueOnce(
      image(
        200,
        {
          ...(kind === "etag" ? { ETag: `"${"b".repeat(64)}"` } : {}),
          ...(kind === "policy" ? { "Cache-Control": "private" } : {}),
          ...(kind === "mime" ? { "Content-Type": "image/png" } : {}),
        },
        kind === "signature" ? new Uint8Array(12) : webp,
      ),
    );
    await expect(h.read()).rejects.toMatchObject({ code: "delivery-terminal" });
    expect(h.sessionRequest).toHaveBeenCalledOnce();
    expect(h.edgeRequest).toHaveBeenCalledOnce();
  },
);

it.each([
  ["transport_unavailable", 503, "transport"],
  ["capacity_exceeded", 503, "capacity"],
  ["deadline_exceeded", 504, "transport"],
] as const)(
  "pins one session fallback transition for %s across missing-body repair",
  async (code, status, category) => {
    const h = harness();
    h.edgeRequest.mockImplementation(async () =>
      failure(code, status, category, "fallback"),
    );
    h.sessionRequest.mockResolvedValueOnce(image(304));
    await expect(h.read({ etag: `"${validator}"` })).resolves.toMatchObject({
      status: "not-modified",
      cacheable: false,
    });
    expect(h.sessionRequest).toHaveBeenCalledExactlyOnceWith(
      server.url,
      expect.objectContaining({
        headers: { Accept: "image/webp", "If-None-Match": `"${validator}"` },
        redirect: "error",
      }),
    );
    await expect(h.read()).resolves.toMatchObject({
      status: "modified",
      bytes: webp,
    });
    expect(h.sessionRequest.mock.calls[1][0]).toBe(server.url);
    expect(h.sessionRequest.mock.calls[1][1].headers).toEqual({
      Accept: "image/webp",
    });
    expect(h.edgeRequest).toHaveBeenCalledOnce();
    expect(h.request).toHaveBeenCalledOnce();
  },
);

it("does not recover again if the bound server repair fails", async () => {
  const h = harness();
  h.edgeRequest.mockResolvedValueOnce(
    failure("capacity_exceeded", 503, "capacity", "fallback"),
  );
  h.sessionRequest.mockResolvedValueOnce(image(304));
  await h.read({ etag: `"${validator}"` });
  h.sessionRequest.mockResolvedValueOnce(new Response(null, { status: 503 }));
  await expect(h.read()).rejects.toMatchObject({ code: "unavailable" });
  expect(h.sessionRequest).toHaveBeenCalledTimes(2);
  expect(h.edgeRequest).toHaveBeenCalledOnce();
  expect(h.request).toHaveBeenCalledOnce();
});

it.each([
  new TypeError("Failed to fetch"),
  new TypeError("Network request failed"),
])(
  "allows fetch network rejection but not arbitrary exceptions to use the pinned fallback",
  async (error) => {
    const h = harness();
    h.edgeRequest.mockRejectedValue(error);
    await h.read();
    expect(h.sessionRequest).toHaveBeenCalledOnce();
  },
);
it.each([
  new Error("unknown"),
  new TypeError("programming fault"),
  { status: 503 },
])("fails closed for unknown callback exceptions", async (error) => {
  const h = harness();
  h.edgeRequest.mockRejectedValue(error);
  await expect(h.read()).rejects.toMatchObject({ code: "delivery-terminal" });
  expect(h.sessionRequest).not.toHaveBeenCalled();
});

it.each([
  ["access_denied", 401, "denial", "unauthorized"],
  ["origin_denied", 403, "denial", "forbidden"],
  ["withdrawn", 404, "withdrawal", "not-found"],
  ["revision_changed", 409, "revision", "revision-changed"],
  ["range_not_satisfiable", 416, "range", "delivery-terminal"],
  ["integrity_failed", 502, "integrity", "delivery-terminal"],
  ["invalid_authority", 502, "integrity", "delivery-terminal"],
  ["configuration_error", 502, "configuration", "delivery-terminal"],
  ["cancelled", 499, "cancel", "obsolete"],
  ["invalid_request", 400, "request", "delivery-terminal"],
] as const)(
  "does not renew or fallback for finite terminal %s",
  async (code, status, category, expected) => {
    const h = harness();
    h.edgeRequest.mockResolvedValueOnce(
      failure(code, status, category, "none"),
    );
    await expect(h.read()).rejects.toMatchObject({ code: expected });
    expect(h.sessionRequest).not.toHaveBeenCalled();
  },
);

it.each([
  ["transport_unavailable", 502, "transport", "fallback"],
  ["capability_expired", 401, "denial", "renew"],
  ["configuration_error", 502, "configuration", "fallback"],
  ["unknown", 503, "transport", "fallback"],
] as const)(
  "rejects inconsistent/unknown Worker envelope %s",
  async (code, status, category, action) => {
    const h = harness();
    h.edgeRequest.mockResolvedValueOnce(
      failure(code, status, category, action),
    );
    await expect(h.read()).rejects.toMatchObject({ code: "delivery-terminal" });
    expect(h.sessionRequest).not.toHaveBeenCalled();
  },
);

it.each([
  { selection: { ...descriptor().selection, item_id: 43 } },
  { selection: { ...descriptor().selection, variant: "cover-large" } },
  { selection: { ...descriptor().selection, revision: null } },
  { version: "1" },
  { validator: "A".repeat(64) },
  { provider: "forbidden" },
  { server: { ...server, url: `${backend}${server.url}` } },
  { server: { ...server, url: `${server.url}&access_token=secret` } },
  { server: { ...server, url: `${server.url}&revision=rev1` } },
  { server: { ...server, url: server.url.replace("rev1", "%72ev1") } },
  { server: { ...server, capability: "secret" } },
])("rejects malformed selections and session route tricks", async (patch) => {
  const h = harness();
  h.request.mockResolvedValueOnce(json({ ...descriptor(), ...patch }));
  await expect(h.read()).rejects.toMatchObject({ code: "delivery-terminal" });
  expect(h.edgeRequest).not.toHaveBeenCalled();
  expect(h.sessionRequest).not.toHaveBeenCalled();
});

it.each([
  { url: "http://edge.test/v1/read" },
  { url: "https://edge.test:443/v1/read" },
  { url: "https://edge.test:8443/v1/read" },
  { url: "https://secret@edge.test/v1/read" },
  { url: "https://edge.test/v1/read?" },
  { url: "https://edge.test/v1/read#" },
  { url: "https://edge.test/v1/x/../read" },
  { url: "https://edge.test/v1/%72ead" },
  { capability: "x".repeat(32 * 1024 + 1) },
  { capability: "snow☃" },
  { capability: "newline\n" },
  { expires_at: 1 },
  { expires_at: "later" },
  { provider: "forbidden" },
])("rejects malformed edge authority before callbacks", async (patch) => {
  const h = harness();
  h.request.mockResolvedValueOnce(
    json({ ...descriptor(), read: { ...descriptor().read, ...patch } }),
  );
  await expect(h.read()).rejects.toMatchObject({ code: "delivery-terminal" });
  expect(h.edgeRequest).not.toHaveBeenCalled();
});

it("bounds capability lifetime to five minutes", async () => {
  vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
  const h = harness();
  h.request.mockResolvedValueOnce(
    json({
      ...descriptor(),
      read: {
        ...descriptor().read,
        expires_at: Math.floor(Date.now() / 1000) + 301,
      },
    }),
  );
  await expect(h.read()).rejects.toMatchObject({ code: "delivery-terminal" });
  expect(h.edgeRequest).not.toHaveBeenCalled();
});

it.each(["revision", "validator", "selection"])(
  "rejects renewal changing first %s",
  async (field) => {
    const h = harness();
    h.edgeRequest.mockResolvedValueOnce(
      failure("capability_expired", 401, "renewal", "renew"),
    );
    const next = descriptor();
    if (field === "revision") next.selection.revision = "rev2";
    if (field === "validator") next.validator = "b".repeat(64);
    if (field === "selection") next.selection.item_id = 43;
    next.server = {
      ...server,
      url: `/api/content/delivery/read/book-cover/${next.selection.item_id}/cover-thumb?revision=${next.selection.revision}&validator=${next.validator}`,
    };
    h.sessionRequest.mockResolvedValueOnce(json(next));
    await expect(h.read()).rejects.toMatchObject({ code: "delivery-terminal" });
    expect(h.edgeRequest).toHaveBeenCalledOnce();
    expect(h.sessionRequest).toHaveBeenCalledOnce();
  },
);

it.each([
  "invalid-json",
  "declared-oversize",
  "stream-oversize",
  "unknown-field",
])("bounds and rejects %s descriptors", async (kind) => {
  const h = harness();
  const cancel = vi.fn();
  let response: Response;
  if (kind === "unknown-field")
    response = json({ ...descriptor(), provider: "secret" });
  else
    response = new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(
            new TextEncoder().encode(
              kind === "stream-oversize"
                ? " ".repeat(64 * 1024 + 1)
                : "not-json",
            ),
          );
          if (kind === "invalid-json") controller.close();
        },
        cancel,
      }),
      {
        headers: {
          "Content-Type": "application/vnd.noquitlingo.delivery+json",
          "Cache-Control": "private, no-store",
          ...(kind === "declared-oversize"
            ? { "Content-Length": String(64 * 1024 + 1) }
            : {}),
        },
      },
    );
  h.request.mockResolvedValueOnce(response);
  await expect(h.read()).rejects.toMatchObject({ code: "delivery-terminal" });
  if (kind.includes("oversize")) expect(cancel).toHaveBeenCalledOnce();
  expect(h.edgeRequest).not.toHaveBeenCalled();
});

it("rejects duplicate JSON members including escaped aliases", async () => {
  const h = harness();
  const text = JSON.stringify(descriptor()).replace(
    '"version":1',
    '"version":1,"\\u0076ersion":1',
  );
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
});

it.each<Record<string, string>>([
  { ETag: `W/"${validator}"` },
  { ETag: `"${"b".repeat(64)}"` },
  { "Content-Type": "image/png" },
  { "Cache-Control": "public, max-age=300" },
  { "Content-Length": "200" },
])("validates managed image response metadata", async (headers) => {
  const h = harness();
  h.edgeRequest.mockResolvedValueOnce(image(200, headers));
  await expect(h.read()).rejects.toMatchObject({ code: "delivery-terminal" });
  expect(h.sessionRequest).not.toHaveBeenCalled();
});
it("keeps ordinary raster validation and the stricter 2MiB edge bound", async () => {
  for (const bytes of [
    new Uint8Array(12),
    new Uint8Array(2 * 1024 * 1024 + 1),
  ]) {
    const h = harness();
    h.edgeRequest.mockResolvedValueOnce(image(200, {}, bytes));
    await expect(h.read()).rejects.toMatchObject({ code: "delivery-terminal" });
  }
});

it.each(["redirected", "opaqueredirect", "redirect-status"])(
  "rejects %s without following or falling back",
  async (kind) => {
    const h = harness();
    const response =
      kind === "redirect-status"
        ? new Response(null, { status: 302 })
        : image();
    if (kind === "redirected")
      Object.defineProperty(response, "redirected", { value: true });
    if (kind === "opaqueredirect")
      Object.defineProperty(response, "type", { value: "opaqueredirect" });
    h.edgeRequest.mockResolvedValueOnce(response);
    await expect(h.read()).rejects.toMatchObject({ code: "delivery-terminal" });
    expect(h.edgeRequest.mock.calls[0][1].redirect).toBe("manual");
    expect(h.sessionRequest).not.toHaveBeenCalled();
  },
);

it("aborts a descriptor reader on lifecycle retirement and starts no edge request", async () => {
  const h = harness();
  const cancel = vi.fn();
  h.request.mockResolvedValueOnce(
    new Response(new ReadableStream({ cancel }), {
      headers: {
        "Content-Type": "application/vnd.noquitlingo.delivery+json",
        "Cache-Control": "private, no-store",
      },
    }),
  );
  const reading = h.read();
  const failed = expect(reading).rejects.toMatchObject({ code: "obsolete" });
  await vi.waitFor(() => expect(h.request).toHaveBeenCalledOnce());
  h.controller.abort();
  await failed;
  expect(cancel).toHaveBeenCalledOnce();
  expect(h.edgeRequest).not.toHaveBeenCalled();
});

it("shares the absolute deadline across image calls and cancels stalled edge body without fallback", async () => {
  vi.useFakeTimers();
  const h = harness();
  await h.read();
  await vi.advanceTimersByTimeAsync(14_000);
  const cancel = vi.fn();
  h.edgeRequest.mockResolvedValueOnce(
    new Response(new ReadableStream({ cancel }), {
      headers: {
        "Content-Type": "image/webp",
        "Cache-Control": "private, no-store",
        ETag: `"${validator}"`,
      },
    }),
  );
  const failed = expect(h.read()).rejects.toMatchObject({
    code: "delivery-terminal",
  });
  await vi.advanceTimersByTimeAsync(1000);
  await failed;
  expect(cancel).toHaveBeenCalledOnce();
  expect(h.sessionRequest).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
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
