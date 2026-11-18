import { describe, expect, it, vi } from "vitest";
import { fetchConditionalCacheJson } from "./conditionalJson";
import { ClientReadCache } from "./clientReadCache";
import { createMemoryCacheStorage } from "./memoryStorage";

describe("explicit conditional JSON requests", () => {
  it.each(["deadline", "abort"])(
    "drains late headers and reader cancellation after %s without changing its mapped result",
    async (reason) => {
      vi.useFakeTimers();
      const controller = new AbortController();
      let headers!: (response: Response) => void;
      let finishCancel!: () => void;
      let transportSignal: AbortSignal | undefined;
      const late = new Promise<Response>((resolve) => {
        headers = resolve;
      });
      const cancellation = new Promise<void>((resolve) => {
        finishCancel = resolve;
      });
      const cancel = vi.fn(() => cancellation);
      const project = vi.fn();
      let settled = false;
      const pending = fetchConditionalCacheJson({
        signal: controller.signal,
        validators: {},
        drainOnAbort: true,
        request: ({ signal }) => {
          transportSignal = signal;
          return late;
        },
        project,
      }).finally(() => {
        settled = true;
      });
      const failed = expect(pending).rejects.toMatchObject({
        code: reason === "deadline" ? "unavailable" : "obsolete",
      });
      try {
        if (reason === "deadline") await vi.advanceTimersByTimeAsync(15_000);
        else controller.abort();
        await vi.advanceTimersByTimeAsync(0);
        expect(transportSignal?.aborted).toBe(true);
        expect(settled).toBe(false);
        headers(new Response(new ReadableStream({ cancel })));
        await vi.advanceTimersByTimeAsync(0);
        expect(cancel).toHaveBeenCalledOnce();
        expect(settled).toBe(false);
        finishCancel();
        await failed;
        expect(project).not.toHaveBeenCalled();
        expect(vi.getTimerCount()).toBe(0);
      } finally {
        finishCancel();
        vi.useRealTimers();
      }
    },
  );

  it("projects a response-specific body reader once under the existing deadline", async () => {
    const response = Response.json({ title: "unread" });
    const json = vi.spyOn(response, "json");
    const readJson = vi.fn(async () => ({ title: "safe" }));
    const project = vi.fn((value: unknown) => value);
    const result = await fetchConditionalCacheJson({
      signal: new AbortController().signal,
      validators: {},
      request: async () => response,
      readJson,
      project,
    });
    expect(result).toMatchObject({ data: { title: "safe" } });
    expect(readJson).toHaveBeenCalledWith(response, expect.any(AbortSignal));
    expect(json).not.toHaveBeenCalled();
    expect(project).toHaveBeenCalledExactlyOnceWith({ title: "safe" });
  });

  it("bounds a response-specific reader with the same whole-request deadline", async () => {
    vi.useFakeTimers();
    try {
      const readJson = vi.fn(() => new Promise<unknown>(() => undefined));
      const pending = fetchConditionalCacheJson({
        signal: new AbortController().signal,
        validators: {},
        request: async () => Response.json({}),
        readJson,
        project: (value) => value,
      });
      const failed = expect(pending).rejects.toMatchObject({
        code: "unavailable",
      });
      await vi.advanceTimersByTimeAsync(15_000);
      await failed;
      expect(readJson).toHaveBeenCalledOnce();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("bounds a stuck body read and reports it as a recoverable outage", async () => {
    vi.useFakeTimers();
    try {
      const response = new Response("{}");
      vi.spyOn(response, "json").mockReturnValue(new Promise(() => undefined));
      const pending = fetchConditionalCacheJson({
        request: async () => response,
        project: (json) => json,
        signal: new AbortController().signal,
        validators: {},
      });
      const failed = expect(pending).rejects.toMatchObject({
        code: "unavailable",
      });
      await vi.advanceTimersByTimeAsync(15_000);
      await failed;
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("preserves obsolete cancellation rather than falling back to stale data", async () => {
    const controller = new AbortController();
    const request = vi.fn(() => new Promise<Response>(() => undefined));
    const pending = fetchConditionalCacheJson({
      request,
      project: (json) => json,
      signal: controller.signal,
      validators: {},
    });
    controller.abort();
    await expect(pending).rejects.toMatchObject({ code: "obsolete" });
    expect(request.mock.calls[0]).toBeDefined();
  });

  it("prefers ETag, handles 304 without trying to parse an absent body", async () => {
    const request = vi.fn(
      async () =>
        new Response(null, { status: 304, headers: { ETag: '"next"' } }),
    );
    const project = vi.fn();
    const controller = new AbortController();
    await expect(
      fetchConditionalCacheJson({
        request,
        project,
        signal: controller.signal,
        validators: { etag: '"old"', lastModified: "yesterday" },
      }),
    ).resolves.toMatchObject({ status: "not-modified", etag: '"next"' });
    expect(request).toHaveBeenCalledWith({
      signal: expect.any(AbortSignal),
      headers: { "If-None-Match": '"old"' },
    });
    expect(project).not.toHaveBeenCalled();
  });

  it("uses Last-Modified when no ETag is available and projects the persistent representation", async () => {
    const request = vi.fn(async () =>
      Response.json(
        { title: "safe", access_token: "must-not-persist" },
        { headers: { "Last-Modified": "today" } },
      ),
    );
    const result = await fetchConditionalCacheJson({
      request,
      project: (json) => ({ title: (json as { title: string }).title }),
      signal: new AbortController().signal,
      validators: { lastModified: "yesterday" },
    });
    expect(request).toHaveBeenCalledWith(
      expect.objectContaining({
        headers: { "If-Modified-Since": "yesterday" },
      }),
    );
    expect(result).toMatchObject({
      data: { title: "safe" },
      lastModified: "today",
    });
  });

  it.each([401, 403, 404, 410, 500])(
    "maps %i without exposing the response message",
    async (status) => {
      const promise = fetchConditionalCacheJson({
        request: async () =>
          Response.json({ detail: "secret backend path" }, { status }),
        project: (json) => json,
        signal: new AbortController().signal,
        validators: {},
      });
      await expect(promise).rejects.not.toHaveProperty(
        "message",
        expect.stringContaining("secret"),
      );
    },
  );

  it("maps malformed success JSON to a fixed error", async () => {
    await expect(
      fetchConditionalCacheJson({
        request: async () => new Response("not-json"),
        project: (json) => json,
        signal: new AbortController().signal,
        validators: {},
      }),
    ).rejects.toMatchObject({ code: "invalid-response" });
  });

  it("a no-store response removes an older persisted copy but still returns fresh data", async () => {
    const storage = createMemoryCacheStorage();
    const cache = new ClientReadCache(storage);
    cache.setScope("fixture-account");
    const resource = {
      domain: "navigation" as const,
      representation: "v1",
      id: "home",
      validate: (json: unknown): json is { title: string } =>
        typeof (json as { title?: unknown })?.title === "string",
      fetch: async () => ({
        status: "modified" as const,
        data: { title: "old" },
      }),
    };
    await cache.read(resource);
    expect((await storage.usage()).entries).toBe(1);
    const result = await cache.read(
      {
        ...resource,
        fetch: ({ signal, validators }) =>
          fetchConditionalCacheJson({
            signal,
            validators,
            request: async () =>
              Response.json(
                { title: "new" },
                { headers: { "Cache-Control": "private, no-store" } },
              ),
            project: (json) => json as { title: string },
          }),
      },
      { force: true },
    );
    expect(result.data.title).toBe("new");
    expect((await storage.usage()).entries).toBe(0);
  });
});
