import { authService } from "@lumoralingo/api";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { nativeMultipartFetch } from "./nativeMultipartFetch";

class NativeUriFormData {
  readonly parts: unknown[][] = [];
  append(name: string, value: unknown) {
    this.parts.push([name, value]);
  }
}

class NativeXhr {
  static requests: NativeXhr[] = [];
  method = "";
  url = "";
  response = "";
  responseURL = "https://backend.test/api/content/uploads";
  responseType = "";
  status = 202;
  statusText = "Accepted";
  readyState = 1;
  headers: Record<string, string> = {};
  withCredentials = false;
  onload = () => {};
  onabort = () => {};
  onerror = () => {};
  ontimeout = () => {};
  onreadystatechange = () => {};
  send = vi.fn();
  abort = vi.fn(() => {
    this.readyState = 4;
    this.onreadystatechange();
    this.onabort();
  });

  constructor() {
    NativeXhr.requests.push(this);
  }
  open(method: string, url: string) {
    this.method = method;
    this.url = url;
  }
  setRequestHeader(name: string, value: string) {
    this.headers[name.toLowerCase()] = value;
  }
  getAllResponseHeaders() {
    return "content-type: application/json\r\n";
  }
  finish(status = 202, body = '{"status":"queued"}') {
    this.status = status;
    this.response = body;
    this.readyState = 4;
    this.onreadystatechange();
    this.onload();
  }
}

async function sentRequest() {
  await vi.waitFor(() =>
    expect(NativeXhr.requests[0]?.send).toHaveBeenCalledOnce(),
  );
  return NativeXhr.requests[0]!;
}

describe("Native multipart fetch", () => {
  beforeEach(() => {
    NativeXhr.requests = [];
    vi.spyOn(authService, "captureRuntimeGuard").mockReturnValue(() => true);
    vi.stubGlobal("FormData", NativeUriFormData);
    vi.stubGlobal("XMLHttpRequest", NativeXhr);
    vi.stubGlobal(
      "fetch",
      vi.fn(() => {
        throw new Error("Expo fetch must not encode native URI parts");
      }),
    );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("passes the exact native URI form to XHR without JS byte hydration or a forced boundary", async () => {
    const form = new FormData();
    const part = {
      uri: "content://documents/document/msf%3A42",
      name: "Picked.epub",
      type: "application/epub+zip",
      bytes: vi.fn(() => {
        throw new Error("must not hydrate the file");
      }),
    };
    form.append("file", part as unknown as Blob);
    const pending = nativeMultipartFetch(
      "https://backend.test/api/content/uploads",
      {
        method: "POST",
        headers: new Headers({
          Authorization: "Bearer admitted-test-token",
          Accept: "application/json",
        }),
        credentials: "omit",
        body: form,
      },
    );
    const xhr = await sentRequest();
    expect(xhr.url).toBe("https://backend.test/api/content/uploads");
    expect(xhr.method).toBe("POST");
    expect(xhr.send).toHaveBeenCalledExactlyOnceWith(form);
    expect(xhr.headers).toEqual({
      authorization: "Bearer admitted-test-token",
      accept: "application/json",
    });
    expect(xhr.withCredentials).toBe(false);
    expect(part.bytes).not.toHaveBeenCalled();
    xhr.finish();
    const response = await pending;
    expect(response.status).toBe(202);
    await expect(response.json()).resolves.toEqual({ status: "queued" });
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it("does not start native I/O for an already canceled request", async () => {
    const signal = AbortSignal.abort();
    await expect(
      nativeMultipartFetch("https://backend.test/api/content/uploads", {
        method: "POST",
        signal,
      }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(NativeXhr.requests).toHaveLength(0);
  });

  it("does not send old-account headers after lazy transport loading retires", async () => {
    let current = true;
    vi.mocked(authService.captureRuntimeGuard).mockReturnValue(() => current);
    const pending = nativeMultipartFetch(
      "https://backend.test/api/content/uploads",
      {
        method: "POST",
        body: new FormData(),
      },
    );
    current = false;
    await expect(pending).rejects.toMatchObject({
      name: "AuthRuntimeChangedError",
    });
    expect(NativeXhr.requests).toHaveLength(0);
  });

  it("propagates cancellation to the active native transfer", async () => {
    const controller = new AbortController();
    const pending = nativeMultipartFetch(
      "https://backend.test/api/content/uploads",
      { method: "POST", body: new FormData(), signal: controller.signal },
    );
    const rejected = expect(pending).rejects.toMatchObject({
      name: "AbortError",
    });
    const xhr = await sentRequest();
    controller.abort();
    await rejected;
    expect(xhr.abort).toHaveBeenCalledOnce();
  });

  it("leaves structured HTTP failures for the shared authenticated client", async () => {
    const pending = nativeMultipartFetch(
      "https://backend.test/api/content/uploads",
      { method: "POST", body: new FormData() },
    );
    const xhr = await sentRequest();
    xhr.finish(415, '{"error":"content_upload.unsupported_format"}');
    const response = await pending;
    expect(response.ok).toBe(false);
    expect(response.status).toBe(415);
    await expect(response.json()).resolves.toEqual({
      error: "content_upload.unsupported_format",
    });
  });
});
