import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FetchImplementation } from "../auth";

const mocks = vi.hoisted(() => ({
  authFetch: vi.fn(),
  captureRuntimeGuard: vi.fn<() => () => boolean>(),
}));
vi.mock("../auth", () => ({
  apiDelete: vi.fn(),
  apiGet: vi.fn(),
  apiPatch: vi.fn(),
  authFetch: mocks.authFetch,
  authService: { captureRuntimeGuard: mocks.captureRuntimeGuard },
}));

import {
  bindLocalWordbooks,
  userSettingsApi,
  type LocalWordbooks,
} from "./user-settings";

// Native FormData retains URI parts; it does not coerce them to browser strings.
class NativeFormData {
  readonly parts: unknown[][] = [];
  append(...part: unknown[]) {
    this.parts.push(part);
  }
}
const result = {
  item: {
    id: 3,
    name: "Practice",
    lifetime_id: "11111111-1111-4111-8111-111111111111",
    learning_language: "en",
  },
  imported_count: 3,
};

describe("Wordbook import", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.captureRuntimeGuard.mockReturnValue(() => true);
    mocks.authFetch.mockResolvedValue(new Response(JSON.stringify(result)));
  });
  afterEach(() => vi.unstubAllGlobals());

  it("passes native URI multipart through the caller's admitted transport", async () => {
    vi.stubGlobal("FormData", NativeFormData);
    const file = {
      uri: "content://documents/42",
      name: "Practice.csv",
      type: "text/csv",
    };
    const fetchImplementation: FetchImplementation = vi.fn();
    await expect(
      userSettingsApi.importWordbook(file, undefined, { fetchImplementation }),
    ).resolves.toEqual(result);
    const [path, init, transport] = mocks.authFetch.mock.calls[0];
    expect(path).toBe("/api/settings/wordbooks/import");
    expect(init.method).toBe("POST");
    expect(init.headers).toEqual({
      Accept: "application/json",
      "X-NoQuitLingo-Wordbook-Filename-Encoding": "percent-utf8",
    });
    expect(init.body.parts).toEqual([
      ["learning_language", "en"],
      ["file", file],
    ]);
    expect(transport).toBe(fetchImplementation);
  });

  it("keeps browser files and filenames on the default authenticated transport", async () => {
    const file = new Blob(["harbor\nquiet\nriver\n"], { type: "text/plain" });
    await expect(
      userSettingsApi.importWordbook(file, "Practice.txt"),
    ).resolves.toEqual(result);
    const [, init, transport] = mocks.authFetch.mock.calls[0];
    expect(init.body.get("learning_language")).toBe("en");
    const part = init.body.get("file") as File;
    expect(await part.text()).toBe(await file.text());
    expect(part.name).toBe("Practice.txt");
    expect(part.type).toBe("text/plain");
    expect(transport).toBeUndefined();
    const headers = new Headers(init.headers);
    expect(headers.has("content-type")).toBe(false);
    expect(headers.has("X-NoQuitLingo-Wordbook-Filename-Encoding")).toBe(false);
  });

  it("does not upload recognized unsupported material as an English wordbook", async () => {
    await expect(
      userSettingsApi.importWordbook(
        new Blob(["la casa de mi amigo es el libro"]),
        "words.txt",
      ),
    ).rejects.toThrow("wordbook_language_invalid");
    expect(mocks.authFetch).not.toHaveBeenCalled();
  });

  it("rejects a completed import after its account runtime retires", async () => {
    let current = true;
    mocks.captureRuntimeGuard.mockReturnValue(() => current);
    const ingest = vi.fn();
    const unbind = bindLocalWordbooks({ ingest } as unknown as LocalWordbooks);
    mocks.authFetch.mockResolvedValue({
      ok: true,
      json: async () => {
        current = false;
        return result;
      },
    });
    try {
      await expect(
        userSettingsApi.importWordbook(new Blob(["harbor"]), "Practice.txt"),
      ).rejects.toThrow("wordbook_runtime_retired");
      expect(ingest).not.toHaveBeenCalled();
    } finally {
      unbind();
    }
  });
});
