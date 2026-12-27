import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PdfDeliverySession, projectPdfDeliveryUrl } from "./pdfDelivery";

const revision = `sha256:${"a".repeat(64)}`;
const validator = "b".repeat(64);
const url = `/api/content/delivery/pdf/17?${new URLSearchParams({ revision })}`;
const serverUrl = `/api/content/delivery/read/pdf-document/17/document?${new URLSearchParams({ revision, validator })}`;
const etag = `"${validator}"`;
const now = 1_900_000_000_000;
const descriptor = () => ({
  version: 1,
  selection: {
    kind: "pdf-document",
    item_id: 17,
    variant: "document",
    revision,
  },
  validator,
  read: {
    url: "https://edge.test/v1/read",
    authorization: "capability",
    capability: "ephemeral-grant",
    expires_at: now / 1000 + 120,
  },
  server: {
    url: serverUrl,
    authorization: "session",
    capability: null,
    expires_at: null,
  },
});
const json = (
  value: unknown,
  status = 200,
  mime = "application/vnd.noquitlingo.delivery+json",
) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { "Content-Type": mime, "Cache-Control": "private, no-store" },
  });
function pdf(
  options: {
    status?: number;
    head?: boolean;
    length?: number;
    range?: string;
    body?: ReadableStream<Uint8Array>;
    headers?: Record<string, string>;
  } = {},
) {
  const status = options.status ?? 200;
  return new Response(
    options.head || status === 304
      ? null
      : (options.body ?? new Uint8Array(options.length ?? 10)),
    {
      status,
      headers: {
        ETag: etag,
        "Cache-Control": "private, no-store",
        "Accept-Ranges": "bytes",
        ...(status === 304
          ? {}
          : {
              "Content-Type": "application/pdf",
              "Content-Length": String(options.length ?? 10),
            }),
        ...(options.range ? { "Content-Range": options.range } : {}),
        ...options.headers,
      },
    },
  );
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
function harness() {
  const signal = new AbortController();
  const sessionRequest =
    vi.fn<(_url: string, _init: RequestInit) => Promise<Response>>();
  const edgeRequest =
    vi.fn<(_url: string, _init: RequestInit) => Promise<Response>>();
  let epoch = 0;
  const session = new PdfDeliverySession({
    url,
    revision,
    signal: signal.signal,
    isCurrent: () => epoch === 0,
    sessionRequest,
    edgeRequest,
  });
  return {
    session,
    sessionRequest,
    edgeRequest,
    signal,
    retire: () => {
      epoch++;
    },
  };
}
const sessions: PdfDeliverySession[] = [];
const owner = () => {
  const h = harness();
  sessions.push(h.session);
  return h;
};
const consume = async (response: Response) => {
  const reader = response.body?.getReader();
  let count = 0;
  if (reader)
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      count += part.value.length;
    }
  return count;
};

beforeEach(() => {
  vi.spyOn(Date, "now").mockReturnValue(now);
});
afterEach(() => {
  sessions.splice(0).forEach((session) => session.dispose());
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("PDF delivery binding", () => {
  it("projects only exact numeric token-free hints without deriving a route", () => {
    expect(projectPdfDeliveryUrl(url, revision)).toBe(url);
    for (const input of [
      undefined,
      null,
      "",
      `${url}&token=secret`,
      `${url}&revision=x`,
      `${url}#x`,
      `https://backend.test${url}`,
      url.replace("/17?", "/017?"),
      url.replace("/17?", "/2147483648?"),
      url.replace("%3A", ":"),
      url.replace("pdf/17", "pdf/%31%37"),
      url.replace("pdf/17", "pdf/../17"),
    ]) {
      expect(projectPdfDeliveryUrl(input, revision)).toBeUndefined();
    }
    expect(
      projectPdfDeliveryUrl(url, `sha256:${"c".repeat(64)}`),
    ).toBeUndefined();
  });

  it.each([
    [
      "kind",
      (d: ReturnType<typeof descriptor>) => {
        d.selection.kind = "book-cover";
      },
    ],
    [
      "item",
      (d: ReturnType<typeof descriptor>) => {
        d.selection.item_id = 18;
      },
    ],
    [
      "variant",
      (d: ReturnType<typeof descriptor>) => {
        d.selection.variant = "cover-thumb";
      },
    ],
    [
      "revision",
      (d: ReturnType<typeof descriptor>) => {
        d.selection.revision = `sha256:${"c".repeat(64)}`;
      },
    ],
    [
      "validator",
      (d: ReturnType<typeof descriptor>) => {
        d.validator = "bad";
      },
    ],
    [
      "absolute server",
      (d: ReturnType<typeof descriptor>) => {
        d.server.url = `https://backend.test${serverUrl}`;
      },
    ],
    [
      "extra query",
      (d: ReturnType<typeof descriptor>) => {
        d.server.url += "&token=secret";
      },
    ],
    [
      "duplicate query",
      (d: ReturnType<typeof descriptor>) => {
        d.server.url += `&validator=${validator}`;
      },
    ],
    [
      "server auth",
      (d: ReturnType<typeof descriptor>) => {
        d.server.authorization = "capability";
      },
    ],
    [
      "edge session",
      (d: ReturnType<typeof descriptor>) => {
        d.read.authorization = "session";
      },
    ],
    [
      "edge http",
      (d: ReturnType<typeof descriptor>) => {
        d.read.url = "http://edge.test/v1/read";
      },
    ],
    [
      "edge credentials",
      (d: ReturnType<typeof descriptor>) => {
        d.read.url = "https://user:secret@edge.test/v1/read";
      },
    ],
    [
      "edge query",
      (d: ReturnType<typeof descriptor>) => {
        d.read.url += "?capability=secret";
      },
    ],
    [
      "edge port",
      (d: ReturnType<typeof descriptor>) => {
        d.read.url = "https://edge.test:123/v1/read";
      },
    ],
    [
      "long grant",
      (d: ReturnType<typeof descriptor>) => {
        d.read.capability = "x".repeat(32 * 1024 + 1);
      },
    ],
    [
      "empty grant",
      (d: ReturnType<typeof descriptor>) => {
        d.read.capability = "";
      },
    ],
    [
      "expired",
      (d: ReturnType<typeof descriptor>) => {
        d.read.expires_at = now / 1000;
      },
    ],
    [
      "long expiry",
      (d: ReturnType<typeof descriptor>) => {
        d.read.expires_at = now / 1000 + 301;
      },
    ],
  ] as const)(
    "rejects %s binding before any edge request",
    async (_name, mutate) => {
      const h = owner();
      const d = descriptor();
      mutate(d);
      h.sessionRequest.mockResolvedValue(json(d));
      await expect(h.session.request()).rejects.toMatchObject({
        name: "PdfDeliveryError",
      });
      expect(h.edgeRequest).not.toHaveBeenCalled();
      expect(h.sessionRequest).toHaveBeenCalledOnce();
    },
  );

  it.each(["duplicate", "extra", "large", "redirect"])(
    "rejects %s control metadata",
    async (kind) => {
      const h = owner();
      const response =
        kind === "duplicate"
          ? new Response(
              JSON.stringify(descriptor()).replace(
                '"version":1',
                '"version":1,"vers\\u0069on":1',
              ),
              {
                headers: {
                  "Content-Type": "application/vnd.noquitlingo.delivery+json",
                  "Cache-Control": "private, no-store",
                },
              },
            )
          : kind === "extra"
            ? json({ ...descriptor(), provider: "private" })
            : kind === "large"
              ? json({ ...descriptor(), padding: "x".repeat(64 * 1024) })
              : new Response(null, { status: 302 });
      h.sessionRequest.mockResolvedValue(response);
      await expect(h.session.request()).rejects.toMatchObject({
        name: "PdfDeliveryError",
      });
      expect(h.edgeRequest).not.toHaveBeenCalled();
    },
  );
});

describe("PDF document recovery", () => {
  it.each([new Uint8Array(0), new Uint8Array([1, 2, 3])])(
    "discards a non-null HEAD stream without reading representation bytes (%j)",
    async (body) => {
      const h = owner();
      const response = new Response(body, {
        headers: pdf({ head: true, length: 1_000_000_000 }).headers,
      });
      const read = vi.spyOn(response.body!, "getReader");
      const cancelBody = vi.spyOn(response.body!, "cancel");
      h.sessionRequest.mockResolvedValueOnce(response);
      const head = await h.session.request({ method: "HEAD" });
      expect(head.body).toBeNull();
      expect(head.headers.get("Content-Length")).toBe("1000000000");
      expect(read).not.toHaveBeenCalled();
      expect(cancelBody).toHaveBeenCalledOnce();
      expect(h.sessionRequest).toHaveBeenCalledOnce();
      expect(h.edgeRequest).not.toHaveBeenCalled();
    },
  );

  it.each([false, true])(
    "retains the HEAD response queue through physical cancellation (aborted=%s)",
    async (aborted) => {
      const h = owner();
      let started!: () => void;
      let finish!: () => void;
      const cancellationStarted = new Promise<void>((resolve) => {
        started = resolve;
      });
      const cancellationFinished = new Promise<void>((resolve) => {
        finish = resolve;
      });
      const pull = vi.fn();
      const cancelBody = vi.fn(() => {
        started();
        return cancellationFinished;
      });
      h.sessionRequest
        .mockResolvedValueOnce(
          pdf({
            body: new ReadableStream(
              { pull, cancel: cancelBody },
              { highWaterMark: 0 },
            ),
          }),
        )
        .mockResolvedValueOnce(pdf({ head: true }));
      const controller = new AbortController();
      let settled = false;
      const first = h.session
        .request({ method: "HEAD", signal: controller.signal })
        .then(
          (response) => {
            settled = true;
            return response;
          },
          (error: unknown) => {
            settled = true;
            throw error;
          },
        );
      await cancellationStarted;
      expect(settled).toBe(false);
      if (aborted) {
        const rejected = expect(first).rejects.toMatchObject({
          name: "AbortError",
        });
        controller.abort();
        await rejected;
      }
      const second = h.session.request({ method: "HEAD" });
      await Promise.resolve();
      expect(h.sessionRequest).toHaveBeenCalledOnce();
      finish();
      if (!aborted) expect((await first).body).toBeNull();
      expect((await second).body).toBeNull();
      expect(pull).not.toHaveBeenCalled();
      expect(cancelBody).toHaveBeenCalledOnce();
      expect(h.sessionRequest).toHaveBeenCalledTimes(2);
      expect(h.edgeRequest).not.toHaveBeenCalled();
    },
  );

  it("discards a browser-exposed 304 stream and retains the queue until cancellation settles", async () => {
    const h = owner();
    let started!: () => void;
    let finish!: () => void;
    const cancellationStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    const cancellationFinished = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const pull = vi.fn();
    const cancelBody = vi.fn(() => {
      started();
      return cancellationFinished;
    });
    const stream = new ReadableStream<Uint8Array>(
      { pull, cancel: cancelBody },
      { highWaterMark: 0 },
    );
    const getReader = vi.spyOn(stream, "getReader");
    const read = vi.spyOn(ReadableStreamDefaultReader.prototype, "read");
    const response = pdf({ status: 304 });
    Object.defineProperty(response, "body", { value: stream });
    h.sessionRequest
      .mockResolvedValueOnce(response)
      .mockResolvedValueOnce(pdf({ head: true }));
    let settled = false;
    const first = h.session
      .request({ headers: { "If-None-Match": etag } })
      .then((result) => {
        settled = true;
        return result;
      });
    await cancellationStarted;
    const second = h.session.request({ method: "HEAD" });
    await Promise.resolve();
    expect(settled).toBe(false);
    expect(h.sessionRequest).toHaveBeenCalledOnce();
    expect(cancelBody).toHaveBeenCalledOnce();
    finish();
    const result = await first;
    expect(result.status).toBe(304);
    expect(result.body).toBeNull();
    expect(result.headers.get("ETag")).toBe(etag);
    expect((await second).body).toBeNull();
    expect(getReader).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
    expect(pull).not.toHaveBeenCalled();
    expect(cancelBody).toHaveBeenCalledOnce();
    expect(h.sessionRequest).toHaveBeenCalledTimes(2);
    expect(h.edgeRequest).not.toHaveBeenCalled();
  });

  it("keeps ordinary PDF, HEAD and conditional 304 on one authenticated request without a grant", async () => {
    const h = owner();
    h.sessionRequest
      .mockResolvedValueOnce(pdf({ head: true }))
      .mockResolvedValueOnce(pdf({ status: 304 }))
      .mockResolvedValueOnce(pdf());
    expect((await h.session.request({ method: "HEAD" })).body).toBeNull();
    expect(
      (await h.session.request({ headers: { "If-None-Match": etag } })).status,
    ).toBe(304);
    expect(await consume(await h.session.request())).toBe(10);
    expect(h.edgeRequest).not.toHaveBeenCalled();
    expect(h.sessionRequest).toHaveBeenCalledTimes(3);
    expect(
      new Headers(h.sessionRequest.mock.calls[0][1].headers).has(
        "X-NoQuitLingo-Accept-Delivery",
      ),
    ).toBe(false);
    expect(
      new Headers(h.sessionRequest.mock.calls[2][1].headers).get(
        "X-NoQuitLingo-Accept-Delivery",
      ),
    ).toBe("v3");
  });

  it.each(["capacity_exceeded", "transport_unavailable", "deadline_exceeded"])(
    "falls back once for %s and pins all later ranges to fresh session requests",
    async (code) => {
      const h = owner();
      const init = {
        headers: {
          Range: "bytes=2-5",
          "If-Range": etag,
          "If-None-Match": '"old"',
          Authorization: "Bearer never-edge",
          Cookie: "never-edge",
          "X-NoQuitLingo-Local-Profile-Id": "never-edge",
          Accept: "never-edge",
        },
      };
      h.sessionRequest
        .mockResolvedValueOnce(json(descriptor()))
        .mockImplementation(async () =>
          pdf({ status: 206, length: 4, range: "bytes 2-5/10" }),
        );
      h.edgeRequest.mockResolvedValueOnce(
        failure(
          code,
          code === "deadline_exceeded" ? 504 : 503,
          code === "capacity_exceeded" ? "capacity" : "transport",
          "fallback",
        ),
      );
      expect(await consume(await h.session.request(init))).toBe(4);
      expect(await consume(await h.session.request(init))).toBe(4);
      expect(h.edgeRequest).toHaveBeenCalledOnce();
      expect(h.sessionRequest.mock.calls.map(([route]) => route)).toEqual([
        url,
        serverUrl,
        serverUrl,
      ]);
      const [, edge] = h.edgeRequest.mock.calls[0];
      expect(edge).toMatchObject({
        method: "GET",
        credentials: "omit",
        redirect: "manual",
        cache: "no-store",
        referrer: "",
        referrerPolicy: "no-referrer",
      });
      expect(Object.fromEntries(new Headers(edge.headers))).toEqual({
        range: "bytes=2-5",
        "if-range": etag,
        "if-none-match": '"old"',
        "x-noquitlingo-delivery-capability": "ephemeral-grant",
      });
      for (const [, fallback] of h.sessionRequest.mock.calls.slice(1)) {
        expect(Object.fromEntries(new Headers(fallback.headers))).toEqual({
          range: "bytes=2-5",
          "if-range": etag,
          "if-none-match": '"old"',
        });
      }
    },
  );

  it.each(["capability_expired", "route_retired"])(
    "allows one %s renewal total, not per range",
    async (code) => {
      const h = owner();
      h.sessionRequest.mockImplementation(async () => json(descriptor()));
      const expired = () =>
        failure(code, code === "route_retired" ? 410 : 401, "renewal", "renew");
      h.edgeRequest
        .mockResolvedValueOnce(expired())
        .mockResolvedValueOnce(
          pdf({ status: 206, length: 4, range: "bytes 2-5/10" }),
        )
        .mockResolvedValueOnce(expired());
      const init = { headers: { Range: "bytes=2-5", "If-Range": etag } };
      await consume(await h.session.request(init));
      expect(h.sessionRequest.mock.calls[1][0]).toBe(
        `${url}&validator=${validator}`,
      );
      expect(
        Object.fromEntries(
          new Headers(h.sessionRequest.mock.calls[1][1].headers),
        ),
      ).toEqual({
        range: "bytes=2-5",
        "if-range": etag,
        "x-noquitlingo-accept-delivery": "v3",
      });
      await expect(h.session.request(init)).rejects.toMatchObject({
        name: "PdfDeliveryError",
      });
      expect(h.sessionRequest).toHaveBeenCalledTimes(2);
      expect(h.edgeRequest).toHaveBeenCalledTimes(3);
    },
  );

  it("shares negotiation and recovery budgets across concurrent ranges", async () => {
    const h = owner();
    h.sessionRequest
      .mockResolvedValueOnce(json(descriptor()))
      .mockResolvedValueOnce(json(descriptor()))
      .mockImplementation(async () => pdf());
    h.edgeRequest
      .mockResolvedValueOnce(
        failure("capability_expired", 401, "renewal", "renew"),
      )
      .mockResolvedValueOnce(
        failure("capacity_exceeded", 503, "capacity", "fallback"),
      );
    const results = await Promise.all([
      h.session.request(),
      h.session.request(),
      h.session.request(),
    ]);
    await Promise.all(results.map(consume));
    expect(h.edgeRequest).toHaveBeenCalledTimes(2);
    expect(h.sessionRequest.mock.calls.map(([route]) => route)).toEqual([
      url,
      `${url}&validator=${validator}`,
      serverUrl,
      serverUrl,
      serverUrl,
    ]);
  });

  it("accepts a pinned ordinary renewal when delivery is disabled, without renegotiating", async () => {
    const h = owner();
    h.sessionRequest
      .mockResolvedValueOnce(json(descriptor()))
      .mockImplementation(async () => pdf());
    h.edgeRequest.mockResolvedValueOnce(
      failure("route_retired", 410, "renewal", "renew"),
    );
    await consume(await h.session.request());
    await consume(await h.session.request());
    expect(h.edgeRequest).toHaveBeenCalledOnce();
    expect(h.sessionRequest.mock.calls.map(([route]) => route)).toEqual([
      url,
      `${url}&validator=${validator}`,
      serverUrl,
    ]);
  });

  it("rejects a renewal with a different validator", async () => {
    const h = owner();
    const d = descriptor();
    d.validator = "c".repeat(64);
    d.server.url = serverUrl.replace(validator, d.validator);
    h.sessionRequest
      .mockResolvedValueOnce(json(descriptor()))
      .mockResolvedValueOnce(json(d));
    h.edgeRequest.mockResolvedValueOnce(
      failure("capability_expired", 401, "renewal", "renew"),
    );
    await expect(h.session.request()).rejects.toMatchObject({ status: 409 });
    expect(h.edgeRequest).toHaveBeenCalledOnce();
  });

  it.each([
    ["access_denied", 401, "denial"],
    ["origin_denied", 403, "denial"],
    ["withdrawn", 404, "withdrawal"],
    ["not_found", 404, "request"],
    ["revision_changed", 409, "revision"],
    ["range_not_satisfiable", 416, "range"],
    ["integrity_failed", 502, "integrity"],
    ["invalid_authority", 502, "integrity"],
    ["configuration_error", 502, "configuration"],
    ["cancelled", 499, "cancel"],
    ["unknown", 503, "transport"],
  ])("never falls back on %s", async (code, status, category) => {
    const h = owner();
    h.sessionRequest.mockResolvedValueOnce(json(descriptor()));
    h.edgeRequest.mockResolvedValueOnce(
      failure(String(code), Number(status), String(category), "none"),
    );
    await expect(h.session.request()).rejects.toBeInstanceOf(Error);
    await expect(h.session.request()).rejects.toBeInstanceOf(Error);
    expect(h.sessionRequest).toHaveBeenCalledOnce();
    expect(h.edgeRequest).toHaveBeenCalledOnce();
  });

  it.each(["redirect", "wrong-category", "network", "arbitrary", "abort"])(
    "classifies %s without widening recovery",
    async (kind) => {
      const h = owner();
      h.sessionRequest
        .mockResolvedValueOnce(json(descriptor()))
        .mockResolvedValueOnce(pdf());
      if (kind === "redirect")
        h.edgeRequest.mockResolvedValueOnce(
          new Response(null, { status: 302 }),
        );
      if (kind === "wrong-category")
        h.edgeRequest.mockResolvedValueOnce(
          failure("capacity_exceeded", 503, "transport", "fallback"),
        );
      if (kind === "network")
        h.edgeRequest.mockRejectedValueOnce(new TypeError("Failed to fetch"));
      if (kind === "arbitrary")
        h.edgeRequest.mockRejectedValueOnce(
          new Error("private provider detail"),
        );
      if (kind === "abort")
        h.edgeRequest.mockRejectedValueOnce(
          new DOMException("cancelled", "AbortError"),
        );
      if (kind === "network")
        expect(await consume(await h.session.request())).toBe(10);
      else await expect(h.session.request()).rejects.toBeInstanceOf(Error);
      expect(h.sessionRequest).toHaveBeenCalledTimes(
        kind === "network" ? 2 : 1,
      );
    },
  );
});

describe("PDF byte response and lifetime", () => {
  it.each(["bytes=2-5", "bytes=2-", "bytes=-4"])(
    "preserves %s Range parity",
    async (range) => {
      const h = owner();
      const start = range === "bytes=-4" ? 6 : 2;
      const end = range === "bytes=2-5" ? 5 : 9;
      h.sessionRequest.mockResolvedValueOnce(json(descriptor()));
      h.edgeRequest.mockResolvedValueOnce(
        pdf({
          status: 206,
          length: end - start + 1,
          range: `bytes ${start}-${end}/10`,
        }),
      );
      expect(
        await consume(await h.session.request({ headers: { Range: range } })),
      ).toBe(end - start + 1);
    },
  );

  it("retains whole 200 for a nonmatching If-Range and weak conditional 304", async () => {
    const h = owner();
    h.sessionRequest.mockResolvedValueOnce(json(descriptor()));
    h.edgeRequest
      .mockResolvedValueOnce(pdf())
      .mockResolvedValueOnce(pdf({ status: 304 }));
    await consume(
      await h.session.request({
        headers: { Range: "bytes=2-5", "If-Range": '"old"' },
      }),
    );
    expect(
      (await h.session.request({ headers: { "If-None-Match": `W/${etag}` } }))
        .status,
    ).toBe(304);
  });

  it.each([
    ["MIME", { "Content-Type": "text/html" }],
    ["missing length", { "Content-Length": "" }],
    ["unsafe length", { "Content-Length": "9007199254740992" }],
    ["compressed", { "Content-Encoding": "gzip" }],
    ["weak etag", { ETag: `W/${etag}` }],
    ["foreign etag", { ETag: `"${"c".repeat(64)}"` }],
    ["public cache", { "Cache-Control": "public, max-age=60" }],
    ["unasked range", { "Content-Range": "bytes 0-9/10" }],
  ] as const)(
    "rejects %s before exposing bytes without fallback",
    async (_kind, headers) => {
      const h = owner();
      const cancelBody = vi.fn();
      h.sessionRequest.mockResolvedValueOnce(json(descriptor()));
      h.edgeRequest.mockResolvedValueOnce(
        pdf({ headers, body: new ReadableStream({ cancel: cancelBody }) }),
      );
      await expect(h.session.request()).rejects.toMatchObject({
        name: "PdfDeliveryError",
      });
      expect(cancelBody).toHaveBeenCalledOnce();
      expect(h.sessionRequest).toHaveBeenCalledOnce();
    },
  );

  it.each([
    ["Content-Length", { "Content-Length": "0" }],
    ["Content-Range", { "Content-Range": "bytes 0-9/10" }],
  ] as const)(
    "rejects conditional 304 with %s metadata",
    async (_kind, headers) => {
      const h = owner();
      h.sessionRequest.mockResolvedValueOnce(pdf({ status: 304, headers }));
      await expect(
        h.session.request({ headers: { "If-None-Match": etag } }),
      ).rejects.toMatchObject({ name: "PdfDeliveryError" });
      expect(h.sessionRequest).toHaveBeenCalledOnce();
      expect(h.edgeRequest).not.toHaveBeenCalled();
    },
  );

  it.each([
    "wrong-window",
    "wrong-length",
    "changed-total",
    "whole-for-range",
    "unasked-304",
  ])("rejects %s metadata", async (kind) => {
    const h = owner();
    h.sessionRequest
      .mockResolvedValueOnce(pdf({ head: true }))
      .mockResolvedValueOnce(json(descriptor()));
    await h.session.request({ method: "HEAD" });
    h.edgeRequest.mockResolvedValueOnce(
      kind === "whole-for-range"
        ? pdf()
        : kind === "unasked-304"
          ? pdf({ status: 304 })
          : pdf({
              status: 206,
              length: kind === "wrong-length" ? 5 : 4,
              range:
                kind === "changed-total"
                  ? "bytes 2-5/11"
                  : kind === "wrong-window"
                    ? "bytes 3-6/10"
                    : "bytes 2-5/10",
            }),
    );
    await expect(
      h.session.request({ headers: { Range: "bytes=2-5" } }),
    ).rejects.toMatchObject({ name: "PdfDeliveryError" });
    expect(h.sessionRequest).toHaveBeenCalledTimes(2);
  });

  it("streams on demand, cancels the actual reader, and never buffers the full PDF", async () => {
    const h = owner();
    const pull = vi.fn((c: ReadableStreamDefaultController<Uint8Array>) =>
      c.enqueue(new Uint8Array([1, 2])),
    );
    const cancelled = vi.fn();
    const response = pdf({
      length: 1_000_000_000,
      body: new ReadableStream(
        { pull, cancel: cancelled },
        { highWaterMark: 0 },
      ),
    });
    const arrayBuffer = vi.spyOn(response, "arrayBuffer");
    const blob = vi.spyOn(response, "blob");
    h.sessionRequest.mockResolvedValueOnce(json(descriptor()));
    h.edgeRequest.mockResolvedValueOnce(response);
    const result = await h.session.request();
    expect(pull).not.toHaveBeenCalled();
    const reader = result.body!.getReader();
    expect((await reader.read()).value).toEqual(new Uint8Array([1, 2]));
    expect(pull).toHaveBeenCalledOnce();
    await reader.cancel();
    expect(cancelled).toHaveBeenCalledOnce();
    expect(arrayBuffer).not.toHaveBeenCalled();
    expect(blob).not.toHaveBeenCalled();
  });

  it.each(["truncate", "overflow", "network"])(
    "never retries or splices a midbody %s",
    async (kind) => {
      const h = owner();
      let part = 0;
      const body = new ReadableStream<Uint8Array>(
        {
          pull(c) {
            if (part++ === 0) c.enqueue(new Uint8Array(2));
            else if (kind === "truncate") c.close();
            else if (kind === "overflow") c.enqueue(new Uint8Array(20));
            else c.error(new TypeError("fetch failed"));
          },
        },
        { highWaterMark: 0 },
      );
      h.sessionRequest.mockResolvedValueOnce(json(descriptor()));
      h.edgeRequest.mockResolvedValueOnce(pdf({ body }));
      const reader = (await h.session.request()).body!.getReader();
      expect((await reader.read()).value).toHaveLength(2);
      await expect(reader.read()).rejects.toMatchObject({
        name: "PdfDeliveryError",
      });
      await expect(h.session.request()).rejects.toMatchObject({
        name: "PdfDeliveryError",
      });
      expect(h.sessionRequest).toHaveBeenCalledOnce();
      expect(h.edgeRequest).toHaveBeenCalledOnce();
    },
  );

  it("cancels a pending body on document retirement, including A-B-A admission", async () => {
    const h = owner();
    const cancelled = vi.fn();
    h.sessionRequest.mockResolvedValueOnce(json(descriptor()));
    h.edgeRequest.mockResolvedValueOnce(
      pdf({
        body: new ReadableStream({ cancel: cancelled }, { highWaterMark: 0 }),
      }),
    );
    const reader = (await h.session.request()).body!.getReader();
    const reading = reader.read();
    h.retire();
    h.signal.abort();
    await expect(reading).rejects.toMatchObject({ name: "AbortError" });
    expect(cancelled).toHaveBeenCalledOnce();
    await expect(h.session.request()).rejects.toMatchObject({
      name: "AbortError",
    });
  });

  it("rejects and cancels late headers after runtime A-B-A even without signal dispatch", async () => {
    const h = owner();
    let release!: (response: Response) => void;
    h.sessionRequest.mockResolvedValueOnce(json(descriptor()));
    h.edgeRequest.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    const pending = h.session.request();
    await vi.waitFor(() => expect(h.edgeRequest).toHaveBeenCalledOnce());
    const cancelled = vi.fn();
    h.retire();
    release(pdf({ body: new ReadableStream({ cancel: cancelled }) }));
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(cancelled).toHaveBeenCalledOnce();
    expect(h.sessionRequest).toHaveBeenCalledOnce();
  });

  it("cancels bounded control reads and never renews after cancellation", async () => {
    const h = owner();
    const cancelled = vi.fn();
    h.sessionRequest.mockResolvedValueOnce(
      new Response(new ReadableStream({ cancel: cancelled }), {
        headers: {
          "Content-Type": "application/vnd.noquitlingo.delivery+json",
          "Cache-Control": "private, no-store",
        },
      }),
    );
    const pending = h.session.request();
    await vi.waitFor(() => expect(h.sessionRequest).toHaveBeenCalledOnce());
    h.signal.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(cancelled).toHaveBeenCalledOnce();
    expect(h.edgeRequest).not.toHaveBeenCalled();
  });

  it("rejects new requests immediately after retirement even while old headers are physically pending", async () => {
    const h = owner();
    let release!: (response: Response) => void;
    h.sessionRequest.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    const pending = h.session.request();
    await vi.waitFor(() => expect(h.sessionRequest).toHaveBeenCalledOnce());
    h.session.dispose();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    await expect(h.session.request()).rejects.toMatchObject({
      name: "AbortError",
    });
    const cancelled = vi.fn();
    release(pdf({ body: new ReadableStream({ cancel: cancelled }) }));
    await vi.waitFor(() => expect(cancelled).toHaveBeenCalledOnce());
    expect(h.sessionRequest).toHaveBeenCalledOnce();
  });

  it("bounds stalled header negotiation without falling back or starting a second owner", async () => {
    vi.useFakeTimers();
    const h = owner();
    h.sessionRequest.mockImplementation(() => new Promise(() => {}));
    const pending = h.session.request();
    const rejected = expect(pending).rejects.toMatchObject({ status: 504 });
    await vi.advanceTimersByTimeAsync(15_000);
    await rejected;
    expect(h.sessionRequest).toHaveBeenCalledOnce();
    expect(h.edgeRequest).not.toHaveBeenCalled();
  });
});

it.each([8192, 32 * 1024])(
  "accepts an opaque printable capability of %i bytes in the header only",
  async (length) => {
    const d = descriptor();
    d.read.capability = "x".repeat(length);
    const h = owner();
    h.sessionRequest.mockResolvedValueOnce(json(d));
    h.edgeRequest.mockResolvedValueOnce(pdf());
    await consume(await h.session.request({ method: "GET" }));
    expect(h.edgeRequest.mock.calls[0][0]).toBe(d.read.url);
    expect(
      new Headers(h.edgeRequest.mock.calls[0][1].headers).get(
        "X-NoQuitLingo-Delivery-Capability",
      ),
    ).toBe(d.read.capability);
  },
);
