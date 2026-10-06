import { afterEach, describe, expect, it, vi } from "vitest";
import { AuthService } from "./auth";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function service() {
  const auth = new AuthService({
    getItem: (key) =>
      key === "access_token"
        ? "avatar-bearer"
        : key === "token_expiry"
          ? String(Date.now() + 300_000)
          : null,
    setItem() {},
    removeItem() {},
  });
  auth.setBaseUrl("https://api.example.test");
  auth.setSessionScope("account-a");
  return auth;
}

// React Native's abort-controller signal exposes aborted/events, but neither
// the modern instance method nor reason. Preserve real event/abort behavior.
function nativeController() {
  const controller = new AbortController();
  Object.defineProperties(controller.signal, {
    throwIfAborted: { value: undefined },
    reason: { value: undefined },
  });
  return controller;
}

const profile = {
  id: "1",
  avatar_url: "/api/auth/avatars/11111111-1111-4111-8111-111111111111",
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("AuthService avatar upload ownership", () => {
  it("admits a live native signal without throwIfAborted", async () => {
    const auth = service();
    const fetch = vi.fn().mockResolvedValue(Response.json(profile));
    vi.stubGlobal("fetch", fetch);
    const controller = nativeController();
    expect(controller.signal.throwIfAborted).toBeUndefined();
    const data = new FormData();

    await expect(
      auth.uploadAvatar(data, { signal: controller.signal }),
    ).resolves.toEqual(profile);
    expect(fetch).toHaveBeenCalledExactlyOnceWith(
      "https://api.example.test/api/auth/me/avatar",
      expect.objectContaining({ body: data, signal: controller.signal }),
    );
  });

  it("rejects an already-cancelled native signal before upload", async () => {
    const auth = service();
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const controller = nativeController();
    controller.abort();

    await expect(
      auth.uploadAvatar(new FormData(), { signal: controller.signal }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([200, 409])(
    "rejects native cancellation during asynchronous %s JSON parsing",
    async (status) => {
      const auth = service();
      const body = deferred<unknown>();
      const response = Response.json(profile, { status });
      const json = vi.spyOn(response, "json").mockReturnValue(body.promise);
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response));
      const controller = nativeController();
      const publish = vi.fn();
      const pending = auth
        .uploadAvatar(new FormData(), { signal: controller.signal })
        .then(publish);
      const rejected = expect(pending).rejects.toMatchObject({
        name: "AbortError",
      });
      await vi.waitFor(() => expect(json).toHaveBeenCalledOnce());
      controller.abort();
      body.resolve(profile);
      await rejected;
      expect(publish).not.toHaveBeenCalled();
    },
  );

  it("preserves an explicit browser cancellation reason", async () => {
    const controller = new AbortController();
    const reason = new Error("Owned cancellation");
    controller.abort(reason);
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    await expect(
      service().uploadAvatar(new FormData(), { signal: controller.signal }),
    ).rejects.toBe(reason);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("keeps the one-argument call compatible and forwards cancellation without overriding multipart headers", async () => {
    const auth = service();
    const fetch = vi
      .fn()
      .mockImplementation(async () => Response.json(profile));
    vi.stubGlobal("fetch", fetch);
    const data = new FormData();
    data.append("file", new Blob(["avatar"]), "avatar.webp");
    const controller = new AbortController();

    await expect(auth.uploadAvatar(data)).resolves.toEqual(profile);
    await expect(
      auth.uploadAvatar(data, { signal: controller.signal }),
    ).resolves.toEqual(profile);
    expect(fetch).toHaveBeenLastCalledWith(
      "https://api.example.test/api/auth/me/avatar",
      expect.objectContaining({
        method: "POST",
        body: data,
        signal: controller.signal,
      }),
    );
    const headers = fetch.mock.calls[1][1].headers as Headers;
    expect(headers.get("authorization")).toBe("Bearer avatar-bearer");
    expect(headers.has("content-type")).toBe(false);
  });

  it.each([200, 409])(
    "rejects a late %s JSON body after A -> B -> A",
    async (status) => {
      const auth = service();
      const body = deferred<unknown>();
      const response = Response.json(profile, { status });
      const json = vi.spyOn(response, "json").mockReturnValue(body.promise);
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response));
      const publish = vi.fn();
      const pending = auth.uploadAvatar(new FormData()).then(publish);
      const rejected = expect(pending).rejects.toMatchObject({
        name: "AuthRuntimeChangedError",
      });
      await vi.waitFor(() => expect(json).toHaveBeenCalledOnce());
      auth.setSessionScope("account-b");
      auth.setSessionScope("account-a");
      body.resolve(profile);
      await rejected;
      expect(publish).not.toHaveBeenCalled();
    },
  );

  it("checks runtime invalidation even when the scope string never changes", async () => {
    const auth = service();
    const body = deferred<unknown>();
    const response = Response.json(profile);
    const json = vi.spyOn(response, "json").mockReturnValue(body.promise);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response));
    const pending = auth.uploadAvatar(new FormData());
    const rejected = expect(pending).rejects.toMatchObject({
      name: "AuthRuntimeChangedError",
    });
    await vi.waitFor(() => expect(json).toHaveBeenCalledOnce());
    auth.invalidateRuntime();
    body.resolve(profile);
    await rejected;
  });

  it("rejects cancellation during asynchronous JSON parsing", async () => {
    const auth = service();
    const body = deferred<unknown>();
    const response = Response.json(profile);
    const json = vi.spyOn(response, "json").mockReturnValue(body.promise);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response));
    const controller = new AbortController();
    const pending = auth.uploadAvatar(new FormData(), {
      signal: controller.signal,
    });
    const rejected = expect(pending).rejects.toMatchObject({
      name: "AbortError",
    });
    await vi.waitFor(() => expect(json).toHaveBeenCalledOnce());
    controller.abort();
    body.resolve(profile);
    await rejected;
  });

  it("does not start an already-cancelled upload", async () => {
    const auth = service();
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const controller = new AbortController();
    controller.abort();
    await expect(
      auth.uploadAvatar(new FormData(), { signal: controller.signal }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("AuthService native host renewal cancellation", () => {
  it.each([false, true])(
    "checks a native signal after host renewal (cancelled=%s)",
    async (cancelled) => {
      const auth = service();
      auth.setTokenRefreshOwner("host");
      const controller = nativeController();
      const renew = vi.fn(async () => {
        if (cancelled) controller.abort();
      });
      auth.setHostTokenRefreshHandler(renew);
      const fetch = vi
        .fn()
        .mockResolvedValueOnce(new Response(null, { status: 401 }))
        .mockResolvedValueOnce(new Response(null, { status: 200 }));
      vi.stubGlobal("fetch", fetch);

      const pending = auth.authFetch("/api/content/bundle", {
        signal: controller.signal,
      });
      if (cancelled) {
        await expect(pending).rejects.toMatchObject({ name: "AbortError" });
        expect(fetch).toHaveBeenCalledOnce();
      } else {
        await expect(pending).resolves.toHaveProperty("status", 200);
        expect(fetch).toHaveBeenCalledTimes(2);
        expect(fetch.mock.calls[1][1]).toMatchObject({
          signal: controller.signal,
          credentials: "omit",
        });
      }
      expect(renew).toHaveBeenCalledExactlyOnceWith("avatar-bearer");
    },
  );
});
