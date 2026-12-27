import { authService } from "@noquitlingo/api";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createWebChapterDelivery } from "./webChapterDelivery";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

const url = "https://edge.test/v1/read";
let epoch: number;
const fetch = vi.fn<typeof globalThis.fetch>();
const delivery = () => {
  const captured = epoch;
  return createWebChapterDelivery(() => captured === epoch);
};
beforeEach(() => {
  epoch = 0;
  fetch.mockReset().mockResolvedValue(new Response("core"));
  vi.stubGlobal("fetch", fetch);
  vi.spyOn(authService, "authFetch").mockRejectedValue(
    new Error("Session transport must not receive the edge capability"),
  );
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Web chapter delivery adapter", () => {
  it.each(["record", "headers", "pairs"])(
    "forwards only capability/Accept headers from %s with credential-free GET options",
    async (kind) => {
      const values = {
        Accept: "application/json",
        "X-NoQuitLingo-Delivery-Capability": "synthetic-capability",
        Authorization: "Bearer synthetic-session",
        Cookie: "synthetic-cookie",
        "X-NoQuitLingo-Local-Profile": "synthetic-profile",
        "If-None-Match": '"not-an-edge-validator"',
      };
      const headers: HeadersInit =
        kind === "headers"
          ? new Headers(values)
          : kind === "pairs"
            ? Object.entries(values)
            : values;
      const controller = new AbortController();
      const response = await delivery().edgeRequest(url, {
        method: "POST",
        body: "must-not-be-forwarded",
        credentials: "include",
        redirect: "follow",
        cache: "force-cache",
        referrer: "https://backend.test/private",
        referrerPolicy: "unsafe-url",
        headers,
        signal: controller.signal,
      });
      expect(response).toBe(await fetch.mock.results[0].value);
      expect(fetch).toHaveBeenCalledExactlyOnceWith(url, {
        method: "GET",
        headers: expect.any(Headers),
        signal: controller.signal,
        credentials: "omit",
        redirect: "manual",
        cache: "no-store",
        referrer: "",
        referrerPolicy: "no-referrer",
      });
      const forwarded = fetch.mock.calls[0][1]?.headers as Headers;
      expect(Object.fromEntries(forwarded.entries())).toEqual({
        accept: "application/json",
        "x-noquitlingo-delivery-capability": "synthetic-capability",
      });
      expect(new Headers(headers).get("Authorization")).toBe(
        "Bearer synthetic-session",
      );
      expect(authService.authFetch).not.toHaveBeenCalled();
    },
  );

  it.each(["runtime", "abort"])(
    "does not fetch after pre-request %s retirement",
    async (reason) => {
      const owned = delivery();
      const controller = new AbortController();
      if (reason === "runtime")
        epoch += 2; // A -> B -> A is not the original A.
      else controller.abort();
      await expect(
        owned.edgeRequest(url, { signal: controller.signal }),
      ).rejects.toMatchObject({ code: "obsolete" });
      expect(fetch).not.toHaveBeenCalled();
    },
  );

  it.each(["runtime", "abort"])(
    "awaits late body cancellation after %s retirement",
    async (reason) => {
      const headers = deferred<Response>();
      const drain = deferred<void>();
      fetch.mockReturnValueOnce(headers.promise);
      const response = new Response("late core");
      const cancel = vi
        .spyOn(response.body!, "cancel")
        .mockReturnValue(drain.promise);
      const controller = new AbortController();
      let settled = false;
      const outcome = delivery()
        .edgeRequest(url, { signal: controller.signal })
        .catch((error: unknown) => error)
        .finally(() => {
          settled = true;
        });
      if (reason === "runtime") epoch += 2;
      else controller.abort();
      headers.resolve(response);
      await vi.waitFor(() => expect(cancel).toHaveBeenCalledOnce());
      expect(settled).toBe(false);
      drain.resolve();
      expect(await outcome).toMatchObject({ code: "obsolete" });
    },
  );

  it("preserves current fetch failures but normalizes late rejection to obsolete", async () => {
    const error = new TypeError("synthetic transport failure");
    fetch.mockRejectedValueOnce(error);
    await expect(delivery().edgeRequest(url, {})).rejects.toBe(error);
    const headers = deferred<Response>();
    fetch.mockReturnValueOnce(headers.promise);
    const pending = delivery().edgeRequest(url, {});
    epoch += 2;
    headers.reject(error);
    await expect(pending).rejects.toMatchObject({ code: "obsolete" });
  });

  it("keeps retirement authoritative if body cancellation rejects", async () => {
    const response = new Response("late core");
    const cancel = vi
      .spyOn(response.body!, "cancel")
      .mockRejectedValue(new Error("closed"));
    fetch.mockImplementationOnce(async () => {
      epoch += 2;
      return response;
    });
    await expect(delivery().edgeRequest(url, {})).rejects.toMatchObject({
      code: "obsolete",
    });
    expect(cancel).toHaveBeenCalledOnce();
  });
});
