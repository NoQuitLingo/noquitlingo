import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  WordWiseClient,
  WordWiseResponse,
  WordWiseTarget,
} from "@noquitlingo/api";
import { buildWordWiseTarget, createReadingWordWise } from "./readingWordWise";

const responseFor = (items: WordWiseTarget[]): WordWiseResponse => ({
  items: items.map(({ id }) => ({
    id,
    status: "ready",
    gloss: "easy meaning",
  })),
});
const deferred = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("Reading WordWise owner", () => {
  it("keeps long context target-centered and meanings context-specific", () => {
    const target = buildWordWiseTarget(
      "Fragile",
      `${"some text ".repeat(90)}not fragile at all`,
    )!;
    expect(target.context.length).toBeLessThanOrEqual(280);
    expect(target.context).toContain("not fragile");
    expect(target.term).toBe("fragile");
    expect(buildWordWiseTarget(" ", "context")).toBeNull();
    expect(buildWordWiseTarget("bank", "river bank")!.key).not.toBe(
      buildWordWiseTarget("bank", "bank account")!.key,
    );
  });

  it("auto-loads only visible targets; retained cache survives hide/show", async () => {
    const client = vi
      .fn<WordWiseClient>()
      .mockImplementation(async (items) => responseFor(items));
    const owner = createReadingWordWise(client);
    const row = Symbol();
    owner.register(row, {
      sentence: "A fragile box",
      terms: ["fragile"],
      visible: false,
    });
    owner.configure({ autoEnabled: true, active: true });
    await vi.advanceTimersByTimeAsync(500);
    expect(client).not.toHaveBeenCalled();
    expect(owner.getSnapshot("A fragile box")).toEqual([]);
    owner.setVisible(row, true);
    await vi.advanceTimersByTimeAsync(180);
    expect(client).toHaveBeenCalledTimes(1);
    const result = owner.getSnapshot("A fragile box");
    expect(result[0].gloss).toBe("easy meaning");
    owner.setVisible(row, false);
    expect(owner.getSnapshot("A fragile box")).toBe(result);
    owner.setVisible(row, true);
    owner.configure({ autoEnabled: false, active: true });
    expect(owner.getSnapshot("A fragile box")).toEqual([]);
    owner.configure({ autoEnabled: true, active: true });
    expect(owner.getSnapshot("A fragile box")[0]).toBe(result[0]);
    await vi.advanceTimersByTimeAsync(500);
    expect(client).toHaveBeenCalledTimes(1);
  });

  it("defaults to highlights and switches collocation demand without retaining unwanted cached hints", async () => {
    const client = vi
      .fn<WordWiseClient>()
      .mockImplementation(async (items) => responseFor(items));
    const owner = createReadingWordWise(client);
    const sentence = "A fragile box takes off";
    owner.register(Symbol(), {
      sentence,
      terms: ["fragile"],
      collocationTerms: ["takes off"],
      visible: true,
    });
    owner.configure({ autoEnabled: true, active: true });
    await vi.advanceTimersByTimeAsync(500);
    expect(client.mock.calls[0][0].map((item) => item.term)).toEqual([
      "fragile",
    ]);

    owner.configure({
      autoEnabled: true,
      active: true,
      includeUnhighlightedCollocations: true,
    });
    await vi.advanceTimersByTimeAsync(500);
    expect(client.mock.calls[1][0].map((item) => item.term)).toEqual([
      "takes off",
    ]);
    expect(owner.getSnapshot(sentence).map((hint) => hint.term)).toEqual([
      "fragile",
      "takes off",
    ]);

    owner.configure({
      autoEnabled: true,
      active: true,
      includeUnhighlightedCollocations: false,
    });
    expect(owner.getSnapshot(sentence).map((hint) => hint.term)).toEqual([
      "fragile",
    ]);
    owner.reveal("takes off", sentence);
    expect(owner.getSnapshot(sentence).map((hint) => hint.term)).toEqual([
      "fragile",
      "takes off",
    ]);
    await vi.advanceTimersByTimeAsync(500);
    expect(client).toHaveBeenCalledTimes(2);
    owner.configure({ autoEnabled: false, active: false });
  });

  it("drops queued collocations and ignores late results after opting out", async () => {
    const response = deferred<WordWiseResponse>();
    const client = vi.fn<WordWiseClient>().mockReturnValue(response.promise);
    const owner = createReadingWordWise(client);
    const sentence = "We take off and look back";
    owner.register(Symbol(), {
      sentence,
      terms: [],
      collocationTerms: ["take off", "look back"],
      visible: true,
    });
    owner.configure({
      autoEnabled: true,
      active: true,
      includeUnhighlightedCollocations: true,
    });
    owner.configure({ autoEnabled: true, active: true });
    await vi.advanceTimersByTimeAsync(500);
    expect(client).not.toHaveBeenCalled();
    expect(owner.getSnapshot(sentence)).toEqual([]);

    owner.configure({
      autoEnabled: true,
      active: true,
      includeUnhighlightedCollocations: true,
    });
    await vi.advanceTimersByTimeAsync(180);
    expect(client).toHaveBeenCalledTimes(1);
    owner.configure({ autoEnabled: true, active: true });
    response.resolve(responseFor(client.mock.calls[0][0]));
    await vi.advanceTimersByTimeAsync(500);
    expect(owner.getSnapshot(sentence)).toEqual([]);
    expect(client).toHaveBeenCalledTimes(1);
    owner.configure({ autoEnabled: false, active: false });
  });

  it("reveals only the explicitly marked term when automatic hints are off", async () => {
    const client = vi
      .fn<WordWiseClient>()
      .mockImplementation(async (items) => responseFor(items));
    const owner = createReadingWordWise(client);
    owner.register(Symbol(), {
      sentence: "A fragile box",
      terms: ["box"],
      sentenceIndex: 4,
      visible: false,
    });
    owner.setVisibleRange({ start: 4, end: 4 });
    owner.configure({ autoEnabled: false, active: true });
    expect(owner.getSnapshot("A fragile box")).toEqual([]);
    owner.reveal("fragile", "A fragile box");
    owner.reveal("Fragile", "A fragile box");
    await vi.advanceTimersByTimeAsync(180);
    expect(client.mock.calls[0][0].map((item) => item.term)).toEqual([
      "fragile",
    ]);
    expect(owner.getSnapshot("A fragile box")[0].status).toBe("ready");
    expect(client).toHaveBeenCalledTimes(1);
  });

  it("traces the clicked target through demand gates and a successful batch with an item error", async () => {
    const client = vi
      .fn<WordWiseClient>()
      .mockImplementation(async (items) => ({
        items: items.map(({ id, term }) =>
          term === "fragile box"
            ? { id, status: "error" }
            : { id, status: "ready", gloss: "a pleasant sound" },
        ),
      }));
    const owner = createReadingWordWise(client);
    const record = vi.fn();
    const sentence = "A fragile box rattled to the melody";
    owner.configure({ autoEnabled: true, active: true });
    owner.reveal("fragile box", sentence, { id: 9, sentenceIndex: 4, record });
    owner.register(Symbol(), {
      sentence,
      terms: ["melody"],
      sentenceIndex: 4,
      visible: false,
    });
    await vi.advanceTimersByTimeAsync(500);
    expect(client).not.toHaveBeenCalled();

    owner.setVisibleRange({ start: 4, end: 4 });
    await vi.advanceTimersByTimeAsync(180);

    expect(record.mock.calls).toEqual([
      ["waiting-for-registration"],
      ["waiting-for-visibility"],
      ["queued"],
      ["request-start"],
      ["response-item-error"],
    ]);
    const hints = owner.getSnapshot(sentence);
    const target = hints.find((hint) => hint.term === "fragile box")!;
    expect(target.status).toBe("error");
    expect(hints.find((hint) => hint.term === "melody")?.status).toBe("ready");
    expect(owner.getTraceId(target.key, 4)).toBe(9);
    expect(owner.getTraceId(target.key, 5)).toBeUndefined();
  });

  it("dismisses a mastered manual term across mounted sentences without hiding other hints or admitting late results", async () => {
    const response = deferred<WordWiseResponse>();
    const client = vi.fn<WordWiseClient>().mockReturnValue(response.promise);
    const owner = createReadingWordWise(client);
    const first = "A fragile box",
      second = "The fragile vase";
    owner.register(Symbol(), { sentence: first, terms: [], visible: true });
    owner.register(Symbol(), { sentence: second, terms: [], visible: true });
    owner.configure({ autoEnabled: false, active: true });
    owner.reveal("fragile", first);
    owner.reveal("box", first);
    owner.reveal("fragile", second);
    await vi.advanceTimersByTimeAsync(180);
    owner.dismiss("Fragile");
    response.resolve(responseFor(client.mock.calls[0][0]));
    await vi.advanceTimersByTimeAsync(500);
    expect(owner.getSnapshot(first).map((hint) => hint.term)).toEqual(["box"]);
    expect(owner.getSnapshot(second)).toEqual([]);
    owner.reveal("fragile", second);
    expect(owner.getSnapshot(second)[0].status).toBe("ready");
    await vi.advanceTimersByTimeAsync(500);
    expect(client).toHaveBeenCalledTimes(1);
    owner.configure({ autoEnabled: false, active: false });
  });

  it("bounds batches and active requests, re-evaluating visibility before each batch", async () => {
    const first = deferred<WordWiseResponse>();
    const client = vi
      .fn<WordWiseClient>()
      .mockImplementationOnce(() => first.promise)
      .mockImplementation(async (items) => responseFor(items));
    const owner = createReadingWordWise(client);
    const row = Symbol();
    const terms = Array.from(
      { length: 20 },
      (_, index) => `sample${String.fromCharCode(97 + index)}`,
    );
    owner.register(row, { sentence: terms.join(" "), terms, visible: true });
    owner.configure({ autoEnabled: true, active: true });
    await vi.advanceTimersByTimeAsync(180);
    expect(client.mock.calls[0][0]).toHaveLength(8);
    await vi.advanceTimersByTimeAsync(500);
    expect(client).toHaveBeenCalledTimes(1);
    owner.setVisible(row, false);
    first.resolve(responseFor(client.mock.calls[0][0]));
    await vi.advanceTimersByTimeAsync(500);
    expect(client).toHaveBeenCalledTimes(1);
    owner.setVisible(row, true);
    await vi.advanceTimersByTimeAsync(500);
    expect(client.mock.calls.map(([items]) => items.length)).toEqual([8, 8, 4]);
  });

  it("defers off-screen placeholder mounting and new footer layout until scrolling settles", async () => {
    const client = vi
      .fn<WordWiseClient>()
      .mockImplementation(async (items) => responseFor(items));
    const owner = createReadingWordWise(client);
    owner.register(Symbol(), {
      sentence: "A fragile box",
      terms: ["fragile"],
      sentenceIndex: 0,
      visible: false,
    });
    owner.register(Symbol(), {
      sentence: "The river bank",
      terms: ["bank"],
      sentenceIndex: 1,
      visible: false,
    });
    owner.setVisibleRange({ start: 0, end: 0 });
    owner.configure({ autoEnabled: true, active: true });
    await vi.advanceTimersByTimeAsync(180);
    const first = owner.getSnapshot("A fragile box");
    expect(first[0].status).toBe("ready");
    expect(owner.getSnapshot("The river bank")).toEqual([]);
    owner.configure({ autoEnabled: true, active: true, paused: true });
    owner.setVisibleRange({ start: 1, end: 1 });
    await vi.advanceTimersByTimeAsync(500);
    expect(owner.getSnapshot("The river bank")).toEqual([]);
    expect(owner.getSnapshot("A fragile box")).toBe(first);
    owner.configure({ autoEnabled: true, active: true });
    await vi.advanceTimersByTimeAsync(180);
    expect(client).toHaveBeenCalledTimes(2);
    expect(owner.getSnapshot("The river bank")[0].status).toBe("ready");
  });

  it("drops queued unmounted demand and pauses work during scrolling", async () => {
    const client = vi.fn<WordWiseClient>();
    const owner = createReadingWordWise(client);
    const remove = owner.register(Symbol(), {
      sentence: "A fragile box",
      terms: ["fragile"],
      visible: true,
    });
    owner.configure({ autoEnabled: true, active: true, paused: true });
    await vi.advanceTimersByTimeAsync(500);
    expect(client).not.toHaveBeenCalled();
    owner.configure({ autoEnabled: true, active: true });
    remove();
    await vi.advanceTimersByTimeAsync(500);
    expect(client).not.toHaveBeenCalled();
  });

  it("does not publish stale requests after owner deactivation or into a new scope", async () => {
    const first = deferred<WordWiseResponse>();
    const client = vi.fn<WordWiseClient>().mockReturnValue(first.promise);
    const owner = createReadingWordWise(client);
    owner.register(Symbol(), {
      sentence: "A fragile box",
      terms: ["fragile"],
      visible: true,
    });
    owner.configure({ autoEnabled: true, active: true });
    await vi.advanceTimersByTimeAsync(180);
    const signal = client.mock.calls[0][1];
    owner.configure({ autoEnabled: true, active: false });
    expect(signal.aborted).toBe(true);
    first.resolve(responseFor(client.mock.calls[0][0]));
    await vi.advanceTimersByTimeAsync(500);
    expect(owner.getSnapshot("A fragile box")[0].status).toBe("pending");
    expect(vi.getTimerCount()).toBe(0);
    expect(createReadingWordWise(client).getSnapshot("A fragile box")).toEqual(
      [],
    );
  });

  it("hides denied and queued hints, reports once, and keeps automatic work paused after an explicit reveal", async () => {
    const client = vi
      .fn<WordWiseClient>()
      .mockImplementationOnce(async (items) => responseFor(items))
      .mockRejectedValueOnce({ code: "usage.quota_exhausted" })
      .mockImplementation(async (items) => responseFor(items));
    const onDenied = vi.fn();
    const owner = createReadingWordWise(client, onDenied);
    owner.register(Symbol(), {
      sentence: "A cached box",
      terms: ["cached"],
      visible: true,
    });
    owner.configure({ autoEnabled: true, active: true });
    await vi.advanceTimersByTimeAsync(180);
    for (let i = 0; i < 10; i++)
      owner.register(Symbol(), {
        sentence: `A fragile box ${i}`,
        terms: ["fragile"],
        visible: true,
      });
    await vi.advanceTimersByTimeAsync(5000);
    expect(client).toHaveBeenCalledTimes(2);
    expect(owner.getSnapshot("A cached box")[0].status).toBe("ready");
    for (let i = 0; i < 10; i++)
      expect(owner.getSnapshot(`A fragile box ${i}`)).toEqual([]);
    expect(onDenied).toHaveBeenCalledExactlyOnceWith(
      { code: "usage.quota_exhausted" },
      true,
    );
    owner.configure({ autoEnabled: true, active: true, paused: false });
    owner.register(Symbol(), {
      sentence: "Another fragile box",
      terms: ["fragile"],
      visible: true,
    });
    await vi.advanceTimersByTimeAsync(5000);
    expect(client).toHaveBeenCalledTimes(2);
    expect(owner.getSnapshot("Another fragile box")).toEqual([]);
    owner.reveal("fragile", "A fragile box 0");
    await vi.advanceTimersByTimeAsync(1000);
    expect(client).toHaveBeenCalledTimes(3);
    expect(client.mock.calls[2][0]).toHaveLength(1);
    expect(owner.getSnapshot("A fragile box 0")[0].status).toBe("ready");
    expect(owner.getSnapshot("A fragile box 9")).toEqual([]);
    expect(onDenied).toHaveBeenCalledTimes(1);
  });

  it("has explicit retry without automatic request storms or raw error text", async () => {
    const client = vi
      .fn<WordWiseClient>()
      .mockRejectedValueOnce(new Error("secret backend address"))
      .mockImplementation(async (items) => responseFor(items));
    const owner = createReadingWordWise(client);
    owner.register(Symbol(), {
      sentence: "A fragile box",
      terms: ["fragile"],
      visible: true,
    });
    owner.configure({ autoEnabled: true, active: true });
    await vi.advanceTimersByTimeAsync(5000);
    expect(client).toHaveBeenCalledTimes(1);
    const hint = owner.getSnapshot("A fragile box")[0];
    expect(hint.status).toBe("error");
    expect(JSON.stringify(hint)).not.toContain("secret");
    owner.retry(hint.key);
    await vi.advanceTimersByTimeAsync(180);
    expect(owner.getSnapshot("A fragile box")[0].status).toBe("ready");
  });

  it("deduplicates identical mounted occurrences and keeps other sentence snapshots stable", async () => {
    const client = vi
      .fn<WordWiseClient>()
      .mockImplementation(async (items) => responseFor(items));
    const owner = createReadingWordWise(client);
    for (let n = 0; n < 2; n++)
      owner.register(Symbol(), {
        sentence: "A fragile box",
        terms: ["fragile"],
        visible: true,
      });
    owner.register(Symbol(), {
      sentence: "The river bank",
      terms: ["bank"],
      visible: false,
    });
    owner.configure({ autoEnabled: true, active: true });
    const bank = owner.getSnapshot("The river bank");
    await vi.advanceTimersByTimeAsync(180);
    expect(client.mock.calls[0][0]).toHaveLength(1);
    expect(owner.getSnapshot("The river bank")).toBe(bank);
  });
});
