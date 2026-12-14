import { afterEach, describe, expect, it, vi } from "vitest";
import { apiGet, apiPost } from "../auth";
import { dictionaryApi } from "./dictionary";

vi.mock("../auth", () => ({
  apiGet: vi.fn().mockResolvedValue({}),
  apiPost: vi.fn(),
}));
afterEach(() => vi.clearAllMocks());

describe("standalone dictionary transport", () => {
  it("rejects explicitly unsupported languages before using any English endpoint", async () => {
    await expect(
      dictionaryApi.lookupSource("free_dictionary", "pan", {
        learningLanguage: null,
      }),
    ).rejects.toThrow("unsupported_language");
    await expect(
      dictionaryApi.lookupSources("pan", undefined, { learningLanguage: "es" }),
    ).rejects.toThrow("unsupported_language");
    expect(apiGet).not.toHaveBeenCalled();
  });
  it("opts out of HTTP storage only when requested and preserves the whole expression", async () => {
    const signal = new AbortController().signal;
    const isCurrent = () => true;
    const options = { signal, cache: "no-store" as const, isCurrent };
    await dictionaryApi.listSources(options);
    expect(apiGet).toHaveBeenLastCalledWith("/api/dictionary/sources", {
      signal,
      isCurrent,
      cache: "no-store",
      headers: { "Cache-Control": "no-store" },
    });
    await dictionaryApi.lookupSources(
      "in spite of",
      ["free_dictionary"],
      options,
    );
    expect(apiGet).toHaveBeenLastCalledWith(
      "/api/dictionary/sources/lookup/in%20spite%20of?source_id=free_dictionary",
      {
        signal,
        isCurrent,
        cache: "no-store",
        headers: { "Cache-Control": "no-store" },
      },
    );
    await dictionaryApi.lookupSource("free_dictionary", "in spite of", options);
    expect(apiGet).toHaveBeenLastCalledWith(
      "/api/dictionary/sources/free_dictionary/lookup/in%20spite%20of",
      { ...options, headers: { "Cache-Control": "no-store" } },
    );
    await dictionaryApi.listSources();
    expect(apiGet).toHaveBeenLastCalledWith(
      "/api/dictionary/sources",
      undefined,
    );
  });

  it("forwards cancellation and nonpersisting, nonmutating explanation options", async () => {
    vi.mocked(apiPost).mockImplementation(() => new Promise<never>(() => {}));
    const parent = new AbortController();
    const payload = {
      text: "in spite of",
      stage: "brief" as const,
      learning_language: "en" as const,
      explanation_locale: "en-US" as const,
    };
    const isCurrent = () => true;
    const request = dictionaryApi.explainSelection(payload, {
      signal: parent.signal,
      isCurrent,
    });
    expect(apiPost).toHaveBeenCalledWith(
      "/api/dictionary/explain-selection",
      payload,
      expect.objectContaining({
        signal: expect.any(AbortSignal),
        isCurrent,
        cache: "no-store",
        headers: { "Cache-Control": "no-store" },
        mutationNotification: "none",
      }),
    );
    const signal = vi.mocked(apiPost).mock.calls[0][2]?.signal;
    parent.abort();
    await expect(request).rejects.toMatchObject({ name: "AbortError" });
    expect(signal?.aborted).toBe(true);
  });
});
