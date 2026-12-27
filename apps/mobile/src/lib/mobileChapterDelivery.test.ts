import { createHash, webcrypto } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FetchImplementation } from "@noquitlingo/api";
import {
  mobileChapterDelivery,
  mobileReadingRequest,
} from "./mobileChapterDelivery";

const fixture = vi.hoisted(() => ({
  epoch: 0,
  nativeLoads: 0,
  digest: vi.fn<typeof import("expo-crypto").digest>(),
  digestStringAsync: vi.fn(),
  fetch: vi.fn<FetchImplementation>(),
  authFetch:
    vi.fn<
      (
        url: string,
        init: RequestInit,
        implementation: FetchImplementation,
      ) => Promise<Response>
    >(),
}));
vi.mock("expo/fetch", () => {
  fixture.nativeLoads += 1;
  return { fetch: fixture.fetch };
});
vi.mock("expo-crypto", () => ({
  CryptoDigestAlgorithm: { SHA256: "SHA-256" },
  digest: fixture.digest,
  digestStringAsync: fixture.digestStringAsync,
}));
vi.mock("@noquitlingo/api", () => ({
  authService: {
    captureRuntimeGuard: () => {
      const epoch = fixture.epoch;
      return () => epoch === fixture.epoch;
    },
    authFetch: fixture.authFetch,
  },
}));
const nativeLoadsAtAdapterImport = fixture.nativeLoads;
const url = "https://edge.test/v1/read";
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
function invoke(kind: "edge" | "session", signal: AbortSignal) {
  const init = { signal, headers: { Accept: "application/json" } };
  return kind === "edge"
    ? mobileChapterDelivery.edgeRequest(url, init)
    : mobileReadingRequest("/api/content/reading/core", init);
}
beforeEach(() => {
  fixture.epoch = 0;
  fixture.digest.mockReset().mockImplementation((algorithm, bytes) => {
    // SDK 57 Android's native digest receives TypedArray, not ArrayBuffer.
    if (!(bytes instanceof Uint8Array))
      throw new TypeError("Native binary digest requires a TypedArray");
    const input = new Uint8Array(
      bytes.buffer,
      bytes.byteOffset,
      bytes.byteLength,
    );
    return webcrypto.subtle.digest(algorithm, input);
  });
  fixture.digestStringAsync.mockReset();
  fixture.fetch.mockReset().mockResolvedValue(new Response("streamed core"));
  fixture.authFetch
    .mockReset()
    .mockImplementation((target, init, implementation) =>
      implementation(target, init),
    );
  vi.stubGlobal(
    "fetch",
    vi.fn().mockRejectedValue(new Error("RN global fetch has no reader")),
  );
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Mobile chapter transports", () => {
  it.each(["binary", "offset"])(
    "hashes exact %s bytes through Expo's binary digest API",
    async (kind) => {
      const values = [0, 255, 128, 195, 40, 1, 0, 127];
      const bytes =
        kind === "offset"
          ? new Uint8Array([0xa5, ...values, 0x5a]).subarray(
              1,
              1 + values.length,
            )
          : new Uint8Array(values);
      const expected = createHash("sha256")
        .update(new Uint8Array(values))
        .digest("hex");
      const result = await mobileChapterDelivery.sha256!(bytes);
      expect(result).toBe(expected);
      expect(fixture.digest).toHaveBeenCalledExactlyOnceWith(
        "SHA-256",
        expect.any(Uint8Array),
      );
      const supplied = fixture.digest.mock.calls[0][1] as Uint8Array;
      expect(Array.from(supplied)).toEqual(values);
      expect(supplied.byteLength).toBe(values.length);
      expect(supplied.byteOffset).toBe(0);
      expect(supplied.buffer.byteLength).toBe(values.length);
      if (kind === "offset") expect(bytes.byteOffset).toBe(1);
      expect(fixture.digestStringAsync).not.toHaveBeenCalled();
      expect(fixture.authFetch).not.toHaveBeenCalled();
      expect(fixture.fetch).not.toHaveBeenCalled();
    },
  );

  it("awaits physical native digest completion before hex encoding", async () => {
    const physical = deferred<ArrayBuffer>();
    fixture.digest.mockReturnValueOnce(physical.promise);
    const settled = vi.fn();
    const pending = mobileChapterDelivery.sha256!(new Uint8Array([255])).then(
      settled,
    );
    await vi.waitFor(() => expect(fixture.digest).toHaveBeenCalledOnce());
    expect(settled).not.toHaveBeenCalled();
    physical.resolve(new Uint8Array(32).fill(10).buffer);
    await pending;
    expect(settled).toHaveBeenCalledExactlyOnceWith("0a".repeat(32));
  });

  it("propagates native digest failures instead of substituting another hash", async () => {
    const failure = new Error("synthetic native digest failure");
    fixture.digest.mockRejectedValueOnce(failure);
    await expect(
      mobileChapterDelivery.sha256!(new Uint8Array([128])),
    ).rejects.toBe(failure);
    expect(fixture.digestStringAsync).not.toHaveBeenCalled();
  });

  it("keeps expo/fetch lazy and skips both transports for an already-aborted request", async () => {
    expect(nativeLoadsAtAdapterImport).toBe(0);
    const loads = fixture.nativeLoads;
    const controller = new AbortController();
    controller.abort();
    for (const kind of ["edge", "session"] as const)
      await expect(invoke(kind, controller.signal)).rejects.toMatchObject({
        code: "obsolete",
      });
    expect(fixture.nativeLoads).toBe(loads);
    expect(fixture.authFetch).not.toHaveBeenCalled();
    expect(fixture.fetch).not.toHaveBeenCalled();
  });

  it("injects streaming fetch into authenticated negotiation without capturing credentials or routing", async () => {
    const controller = new AbortController();
    const init = {
      signal: controller.signal,
      headers: { "X-NoQuitLingo-Accept-Delivery": "v3" },
    };
    const response = await mobileReadingRequest(
      "/api/content/reading/core",
      init,
    );
    expect(fixture.authFetch).toHaveBeenCalledExactlyOnceWith(
      "/api/content/reading/core",
      init,
      expect.any(Function),
    );
    expect(fixture.fetch).toHaveBeenCalledExactlyOnceWith(
      "/api/content/reading/core",
      init,
    );
    expect(response.body?.getReader).toBeTypeOf("function");
    expect(await response.text()).toBe("streamed core");
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it("uses a fresh header allowlist and credential-free GET only on the native edge transport", async () => {
    const signal = new AbortController().signal;
    const headers = new Headers({
      Accept: "application/json",
      "X-NoQuitLingo-Delivery-Capability": "synthetic-capability",
      Authorization: "Bearer synthetic-session",
      Cookie: "synthetic-cookie",
      "X-NoQuitLingo-Local-Profile": "synthetic-profile",
    });
    await mobileChapterDelivery.edgeRequest(url, {
      headers,
      signal,
      method: "POST",
      body: "private payload",
      credentials: "include",
      redirect: "follow",
      referrer: "https://backend.test/private",
    });
    expect(fixture.authFetch).not.toHaveBeenCalled();
    expect(globalThis.fetch).not.toHaveBeenCalled();
    expect(fixture.fetch).toHaveBeenCalledExactlyOnceWith(url, {
      method: "GET",
      signal,
      headers: expect.any(Headers),
      credentials: "omit",
      redirect: "manual",
      cache: "no-store",
      referrer: "",
      referrerPolicy: "no-referrer",
    });
    const sent = fixture.fetch.mock.calls[0][1]?.headers as Headers;
    expect(sent).not.toBe(headers);
    expect(Object.fromEntries(sent.entries())).toEqual({
      accept: "application/json",
      "x-noquitlingo-delivery-capability": "synthetic-capability",
    });
    expect(headers.get("Authorization")).toBe("Bearer synthetic-session");
  });

  describe.each(["edge", "session"] as const)(
    "%s transport ownership",
    (kind) => {
      it.each(["runtime", "abort"])(
        "drains a late response before rejecting %s retirement",
        async (reason) => {
          const received = deferred<Response>();
          const drain = deferred<void>();
          fixture.fetch.mockReturnValueOnce(received.promise);
          const response = new Response("late core");
          const cancel = vi
            .spyOn(response.body!, "cancel")
            .mockReturnValue(drain.promise);
          const controller = new AbortController();
          let settled = false;
          const outcome = invoke(kind, controller.signal)
            .catch((error: unknown) => error)
            .finally(() => {
              settled = true;
            });
          await vi.waitFor(() => expect(fixture.fetch).toHaveBeenCalledOnce());
          if (reason === "runtime")
            fixture.epoch += 2; // A -> B -> A.
          else controller.abort();
          received.resolve(response);
          await vi.waitFor(() => expect(cancel).toHaveBeenCalledOnce());
          expect(settled).toBe(false);
          drain.resolve();
          expect(await outcome).toMatchObject({ code: "obsolete" });
        },
      );

      it("preserves live failures but rejects failures from a retired runtime as obsolete", async () => {
        const failure = new TypeError("synthetic offline error");
        fixture.fetch.mockRejectedValueOnce(failure);
        await expect(invoke(kind, new AbortController().signal)).rejects.toBe(
          failure,
        );
        const received = deferred<Response>();
        fixture.fetch.mockReturnValueOnce(received.promise);
        const pending = invoke(kind, new AbortController().signal);
        await vi.waitFor(() => expect(fixture.fetch).toHaveBeenCalledTimes(2));
        fixture.epoch += 2;
        received.reject(failure);
        await expect(pending).rejects.toMatchObject({ code: "obsolete" });
      });

      it("preserves obsolete classification when native cancellation fails", async () => {
        const response = new Response("late core");
        const cancel = vi
          .spyOn(response.body!, "cancel")
          .mockRejectedValue(new Error("closed"));
        fixture.fetch.mockImplementationOnce(async () => {
          fixture.epoch += 2;
          return response;
        });
        await expect(
          invoke(kind, new AbortController().signal),
        ).rejects.toMatchObject({ code: "obsolete" });
        expect(cancel).toHaveBeenCalledOnce();
      });
    },
  );

  it("does not dispatch native work if authentication retires before invoking its injected fetch", async () => {
    const authentication = deferred<void>();
    fixture.authFetch.mockImplementationOnce(
      async (target, init, implementation) => {
        await authentication.promise;
        return implementation(target, init);
      },
    );
    const pending = mobileReadingRequest("/api/content/reading/core", {
      signal: new AbortController().signal,
      headers: {},
    });
    fixture.epoch += 2;
    authentication.resolve();
    await expect(pending).rejects.toMatchObject({ code: "obsolete" });
    expect(fixture.fetch).not.toHaveBeenCalled();
  });

  it("also drains a response retired after the authenticated implementation returns", async () => {
    const response = new Response("late authenticated core");
    const cancel = vi.spyOn(response.body!, "cancel");
    fixture.authFetch.mockImplementationOnce(async () => {
      fixture.epoch += 2;
      return response;
    });
    await expect(
      invoke("session", new AbortController().signal),
    ).rejects.toMatchObject({ code: "obsolete" });
    expect(cancel).toHaveBeenCalledOnce();
  });
});
