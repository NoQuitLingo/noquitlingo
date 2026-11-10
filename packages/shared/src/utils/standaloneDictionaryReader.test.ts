import { describe, expect, it, vi } from "vitest";
import { observeStandaloneDictionaryLookup } from "./standaloneDictionaryReader";
import type {
  DictionaryReader,
  DictionaryLookupState,
  DictionarySnapshot,
} from "./dictionaryLookupReader";
import type {
  DictionaryMultiLookupResult,
  DictionarySourceListResult,
} from "./dictionaryLookupModel";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}
const flush = async () => {
  for (let i = 0; i < 8; i++) await Promise.resolve();
};

describe("standalone source publication", () => {
  it("publishes a fast source while another is pending, distinguishing failure and unavailability", async () => {
    const slow = deferred<DictionarySnapshot<DictionaryMultiLookupResult>>();
    const fast = deferred<DictionarySnapshot<DictionaryMultiLookupResult>>();
    const lookup = vi.fn<DictionaryReader["lookup"]>((_word, ids) =>
      ids[0] === "slow" ? slow.promise : fast.promise,
    );
    const states: DictionaryLookupState[] = [];
    const owner = observeStandaloneDictionaryLookup({
      reader: {
        sources: async () => ({
          data: {
            runtime: { state: "ready" },
            items: ["slow", "fast", "missing"].map((id) => ({
              source_id: id,
              display_name: id,
              kind: "free",
              capabilities: ["entry"],
              status: id === "missing" ? "missing" : "ready",
            })),
          },
        }),
        lookup,
      },
      word: "complete expression",
      sourceIds: ["slow", "missing", "fast"],
      exactQuery: true,
      onChange: (state) => states.push(state),
      onScopeRetired: vi.fn(),
    });
    await flush();
    expect(lookup.mock.calls.map(([word, ids]) => [word, ids])).toEqual([
      ["complete expression", ["slow"]],
      ["complete expression", ["fast"]],
    ]);
    fast.resolve({
      data: {
        word: "complete expression",
        found: true,
        results: [
          {
            source_id: "fast",
            word: "complete expression",
            found: true,
            entry: {
              word: "complete expression",
              definitions: [{ text: "An independently available definition." }],
            },
          },
        ],
      },
    });
    await flush();
    expect(
      states.at(-1)?.data?.sources.map((s) => [s.sourceId, s.status]),
    ).toEqual([
      ["slow", "pending"],
      ["missing", "unavailable"],
      ["fast", "found"],
    ]);
    expect(states.at(-1)).toMatchObject({
      pending: true,
      data: { found: true },
    });
    slow.reject(new Error("controlled source failure"));
    await flush();
    expect(states.at(-1)).toMatchObject({
      pending: false,
      data: { found: true, refreshFailed: true },
    });
    expect(states.at(-1)?.data?.sources[0].status).toBe("error");
    owner.dispose();
  });

  it("cancels a held catalog without reading or publishing after disposal", async () => {
    const catalog = deferred<DictionarySnapshot<DictionarySourceListResult>>();
    const lookup = vi.fn<DictionaryReader["lookup"]>();
    let signal: AbortSignal | undefined;
    const onChange = vi.fn();
    const owner = observeStandaloneDictionaryLookup({
      reader: {
        sources: (options) => {
          signal = options.signal;
          return catalog.promise;
        },
        lookup,
      },
      word: "hello",
      onChange,
      onScopeRetired: vi.fn(),
    });
    const before = onChange.mock.calls.length;
    owner.dispose();
    catalog.resolve({ data: { items: [] } });
    await flush();
    expect(signal?.aborted).toBe(true);
    expect(lookup).not.toHaveBeenCalled();
    expect(onChange).toHaveBeenCalledTimes(before);
  });
});
