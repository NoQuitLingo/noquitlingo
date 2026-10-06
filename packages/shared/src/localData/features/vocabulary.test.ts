import { afterEach, describe, expect, it, vi } from "vitest";
import {
  apiGet,
  apiPut,
  authService,
  highlightStateApi,
  lexicalMasteryApi,
} from "@lumoralingo/api";
import { createLocalSqliteFixture } from "../testing/sqliteFixture";
import { LocalDataRuntime } from "../runtime";
import { createCacheScope } from "../../clientCache/identity";
import { canonicalizeLexicalText } from "../../utils/lexicalIdentity";
import {
  highlightsLocalResource,
  registerVocabulary,
  wordbooksLocalResource,
} from "./vocabulary";

vi.mock("@lumoralingo/api", async (original) => ({
  ...(await original<typeof import("@lumoralingo/api")>()),
  apiGet: vi.fn(),
  apiPut: vi.fn(),
}));
const dispose: Array<() => void> = [];
afterEach(() => {
  dispose
    .splice(0)
    .reverse()
    .forEach((fn) => fn());
  vi.restoreAllMocks();
  vi.mocked(apiGet).mockReset();
  vi.mocked(apiPut).mockReset();
});
async function fixture() {
  const { storage, close } = await createLocalSqliteFixture();
  dispose.push(close);
  const runtime = new LocalDataRuntime(async () => storage);
  runtime.setAvailable(false);
  dispose.push(() => runtime.dispose());
  runtime.setScope(createCacheScope("https://vocabulary.test", "a"));
  await runtime.context();
  vi.spyOn(authService, "captureLocalAdmissionGuard").mockReturnValue(
    () => true,
  );
  dispose.push(registerVocabulary(runtime));
  return { runtime, storage };
}
const snapshot = () => ({
  schema_version: 2 as const,
  revision: "v2:sha256:server",
  generated_at: "2026-10-04T00:00:00Z",
  wordbook: { words: ["word"], phrases: [] },
  unfamiliar: { words: ["word"], phrases: [] },
  mastered: { words: [], phrases: [] },
});

describe("local vocabulary", () => {
  it("does not turn an omitted wordbook list into deletion of saved books", async () => {
    const { runtime } = await fixture();
    const book = {
      id: 1,
      name: "Saved",
      is_active: true,
      word_count: 1,
      phrase_count: 0,
      entry_count: 1,
      created_at: "2026-10-04T00:00:00Z",
      updated_at: "2026-10-04T00:00:00Z",
    };
    const resource = wordbooksLocalResource(),
      context = await runtime.context();
    vi.mocked(apiGet).mockResolvedValueOnce({ items: [book] });
    await resource.synchronize(context);
    vi.mocked(apiGet).mockResolvedValueOnce({});
    await expect(resource.synchronize(context)).rejects.toThrow("invalid-data");
    expect((await resource.read(context)).data?.items).toEqual([book]);
  });
  it("keeps an offline mastery override after restoration and excludes it from unfamiliar highlights", async () => {
    const { runtime } = await fixture();
    vi.spyOn(highlightStateApi, "fetchRemote").mockResolvedValue({
      notModified: false,
      etag: null,
      snapshot: snapshot(),
    });
    const resource = highlightsLocalResource(),
      context = await runtime.context();
    await resource.synchronize(context);
    await lexicalMasteryApi.set({ text: "WORD", mastered: true });
    const read = await resource.read(context);
    expect(read.data?.mastered.words).toContain("word");
    expect(read.data?.unfamiliar.words).not.toContain("word");
    runtime.setScope(createCacheScope("https://vocabulary.test", "b"));
    expect((await resource.read(await runtime.context())).data).toBeUndefined();
    runtime.setScope(createCacheScope("https://vocabulary.test", "a"));
    expect(
      (await resource.read(await runtime.context())).data?.mastered.words,
    ).toContain("word");
  });
  it("rejects a pre-edit snapshot even when the new edit has already been acknowledged", async () => {
    const { runtime, storage } = await fixture();
    let release!: (value: unknown) => void;
    vi.spyOn(highlightStateApi, "fetchRemote").mockImplementation(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }) as never,
    );
    const resource = highlightsLocalResource(),
      context = await runtime.context();
    const refreshing = resource.synchronize(context);
    await vi.waitFor(() => expect(release).toBeDefined());
    await lexicalMasteryApi.set({ text: "word", mastered: true });
    vi.mocked(apiPut).mockResolvedValue({
      canonical_text: "word",
      item_type: "word",
      mastered: true,
    });
    runtime.setAvailable(true);
    await runtime.flush();
    runtime.setAvailable(false);
    expect(await storage.operations(runtime.getAdmission()!.scope, 20)).toEqual(
      [],
    );
    release({ notModified: false, etag: null, snapshot: snapshot() });
    await expect(refreshing).rejects.toThrow("conflict");
    expect((await resource.read(context)).data?.mastered.words).toContain(
      "word",
    );
  });
  it.each([
    [" Straße ", "strasse"],
    ["ΟΣ", "οσ"],
    ["‘ＳＴＵＤＹ’\u0085ＴＩＭＥ", "'study' time"],
    ["\ufeffword", "\ufeffword"],
  ])("uses server lexical identity for %s", (input, expected) => {
    expect(canonicalizeLexicalText(input)).toBe(expected);
  });
});
