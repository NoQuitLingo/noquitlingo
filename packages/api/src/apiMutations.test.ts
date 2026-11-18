import { afterEach, describe, expect, it, vi } from "vitest";
import { AuthService, type FetchImplementation } from "./auth";
import { publishApiMutation, subscribeApiMutations } from "./apiMutations";

const subscriptions: (() => void)[] = [];
afterEach(() => {
  subscriptions.splice(0).forEach((remove) => remove());
  vi.unstubAllGlobals();
});
function setup() {
  const service = new AuthService({
    getItem: () => null,
    setItem: () => undefined,
    removeItem: () => undefined,
  });
  service.setSessionScope("account-a");
  const listener = vi.fn();
  subscriptions.push(subscribeApiMutations(listener));
  return { service, listener };
}

describe("committed mutation notifications", () => {
  it("emits successful writes without credentials, query strings, bodies or response text", async () => {
    const { service, listener } = setup();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ private: "response content" })),
    );
    await service.post("/api/podcast/subscribe?access_token=secret", {
      rss_url: "private subscription",
    });
    expect(listener).toHaveBeenCalledExactlyOnceWith({
      scope: "account-a",
      method: "POST",
      path: "/api/podcast/subscribe",
    });
    expect(Object.isFrozen(listener.mock.calls[0][0])).toBe(true);
    await service.get("/api/content/continue");
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("publishes only allowlisted progress confirmation and strips notification metadata from transport", async () => {
    const { service, listener } = setup();
    const identity = {
      sourceType: "epub",
      sourceId: "epub:book@u38:2",
      documentRevision: "publication-1",
    };
    const response = {
      source_type: identity.sourceType,
      source_id: identity.sourceId,
      document_revision: null,
      anchor: { kind: "sentence", index: 6 },
      updated_at: "2026-11-01T10:00:00Z",
      private: "response content",
    };
    const fetcher = vi.fn<FetchImplementation>(async () =>
      Response.json(response),
    );
    vi.stubGlobal("fetch", fetcher);
    const result = await service.post(
      "/api/content/progress/replay",
      {
        source_id: identity.sourceId,
        anchor: { kind: "sentence", index: 3 },
        token: "private",
      },
      {
        contentProgressMutation: {
          ...identity,
          token: "private",
        } as typeof identity,
      },
    );
    expect(listener).toHaveBeenCalledExactlyOnceWith({
      scope: "account-a",
      method: "POST",
      path: "/api/content/progress/replay",
      contentProgress: {
        ...identity,
        accepted: { anchor: response.anchor, updatedAt: response.updated_at },
      },
    });
    expect(result).toEqual(response);
    expect(Object.isFrozen(listener.mock.calls[0][0].contentProgress)).toBe(
      true,
    );
    expect(fetcher.mock.calls[0]?.[1]).not.toHaveProperty(
      "contentProgressMutation",
    );
  });

  it("lets endpoint owners suppress notifications for writes that do not change read models", async () => {
    const { service, listener } = setup();
    const fetcher = vi.fn<FetchImplementation>(async () =>
      Response.json({ accepted: 1 }),
    );
    vi.stubGlobal("fetch", fetcher);

    await service.post(
      "/api/analytics/events/batch",
      { events: [{ event_name: "mobile_screen_view" }] },
      { mutationNotification: "none" },
    );

    expect(listener).not.toHaveBeenCalled();
    expect(fetcher.mock.calls[0]?.[1]).not.toHaveProperty(
      "mutationNotification",
    );
  });

  it("does not notify a failed response or a stream before its owner's completion event", async () => {
    const { service, listener } = setup();
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(Response.json({}, { status: 503 }))
        .mockResolvedValueOnce(
          new Response("data: pending\n\n", {
            headers: { "Content-Type": "text/event-stream" },
          }),
        ),
    );
    await expect(service.post("/api/podcast/subscribe")).rejects.toMatchObject({
      status: 503,
    });
    await service.authFetch("/api/podcast/opml/import/stream", {
      method: "POST",
    });
    expect(listener).not.toHaveBeenCalled();
    publishApiMutation("account-a", "POST", "/api/podcast/opml/import/stream");
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("invalidates the captured old account when a server commit finishes after switching", async () => {
    const { service, listener } = setup();
    let finish!: (response: Response) => void;
    const fetcher = vi.fn(
      () =>
        new Promise<Response>((done) => {
          finish = done;
        }),
    );
    const identity = {
      sourceType: "epub",
      sourceId: "epub:book@u38:2",
      documentRevision: "publication-1",
    };
    const pending = service.authFetch(
      "/api/content/progress",
      { method: "PUT", contentProgressMutation: identity },
      fetcher,
    );
    const rejected = expect(pending).rejects.toMatchObject({
      name: "AuthRuntimeChangedError",
    });
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledOnce());
    service.setSessionScope("account-b");
    service.setSessionScope("account-a");
    finish(
      Response.json({
        source_type: identity.sourceType,
        source_id: identity.sourceId,
        document_revision: identity.documentRevision,
        anchor: { kind: "sentence", index: 3 },
        updated_at: "2026-11-01T10:00:00Z",
      }),
    );
    await rejected;
    expect(listener).toHaveBeenCalledExactlyOnceWith({
      scope: "account-a",
      method: "PUT",
      path: "/api/content/progress",
      contentProgress: identity,
    });
  });

  it("does not turn a listener failure into a failed server mutation", async () => {
    const { service, listener } = setup();
    subscriptions.push(
      subscribeApiMutations(() => {
        throw new Error("cache unavailable");
      }),
    );
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ saved: true })),
    );
    await expect(service.put("/api/content/progress", {})).resolves.toEqual({
      saved: true,
    });
    expect(listener).toHaveBeenCalledOnce();
  });
});
