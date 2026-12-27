import { describe, expect, it, vi } from "vitest";
import type {
  StandaloneLookupExplainRequest,
  StandaloneLookupExplainResponse,
} from "@noquitlingo/api";
import {
  createStandaloneLookupSession,
  type StandaloneLookupAccess,
  type StandaloneLookupDependencies,
} from "./standaloneLookupSession";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}
const flush = async () => {
  await Promise.resolve();
  await Promise.resolve();
};
function fixture(
  initial: StandaloneLookupAccess = "online",
  learningLanguage?: string | null,
) {
  let access = initial;
  let localCurrent = true;
  let remoteCurrent = true;
  const observers: Array<
    Parameters<StandaloneLookupDependencies["observeDictionary"]>[0]
  > = [];
  const disposed = vi.fn();
  const replies: Array<
    ReturnType<typeof deferred<StandaloneLookupExplainResponse>>
  > = [];
  const signals: AbortSignal[] = [];
  const explain = vi.fn(
    (_payload: StandaloneLookupExplainRequest, signal: AbortSignal) => {
      const reply = deferred<StandaloneLookupExplainResponse>();
      replies.push(reply);
      signals.push(signal);
      return reply.promise;
    },
  );
  const session = createStandaloneLookupSession({
    access: () => access,
    learningLanguage: () => learningLanguage,
    explanationLocale: () => "zh-CN",
    captureLocalGuard: () => () => localCurrent,
    captureRemoteGuard: () => () => remoteCurrent,
    observeDictionary: (options) => {
      observers.push(options);
      return { dispose: disposed, retry: vi.fn() };
    },
    explain,
  });
  return {
    session,
    observers,
    disposed,
    replies,
    signals,
    explain,
    setAccess: (value: StandaloneLookupAccess) => {
      access = value;
      session.accessChanged();
    },
    expire: () => {
      remoteCurrent = false;
      access = "guest";
      session.accessChanged();
    },
    retire: () => {
      localCurrent = false;
      session.accessChanged();
    },
  };
}

describe("standalone lookup lifetime", () => {
  it("does not turn a disabled language preference into an English lookup or explanation", () => {
    const f = fixture("online", "es");
    f.session.submit("el pan");
    f.session.retryExplanation();
    expect(f.observers).toHaveLength(0);
    expect(f.explain).not.toHaveBeenCalled();
    expect(f.session.getSnapshot().dictionary.data?.dictionaryReason).toBe(
      "unsupported_language",
    );
  });
  it("never starts either AI stage for a single word, including retry actions", () => {
    const f = fixture();
    f.session.submit("hello");
    f.session.explainMore();
    f.session.retryExplanation();
    expect(f.observers.map((o) => [o.text, o.remote])).toEqual([
      ["hello", true],
    ]);
    expect(f.session.getSnapshot()).toMatchObject({
      mode: "dictionary",
      requestedMode: "dictionary",
      pendingStage: null,
    });
    expect(f.explain).not.toHaveBeenCalled();
    f.session.dispose();
  });

  it("retries a failed expression without a mode override", async () => {
    const f = fixture();
    f.session.submit("in spite of");
    f.replies[0].reject(new Error("controlled failure"));
    await flush();
    expect(f.session.getSnapshot()).toMatchObject({
      mode: "explain",
      pendingStage: null,
      explanationErrorStage: "brief",
    });
    f.session.retryExplanation();
    expect(f.session.getSnapshot()).toMatchObject({
      mode: "explain",
      pendingStage: "brief",
    });
    expect(f.explain).toHaveBeenCalledTimes(2);
    f.replies[1].resolve({ stage: "brief", explanation: "Despite something." });
    await flush();
    expect(f.session.getSnapshot().brief).toBe("Despite something.");
    f.session.dispose();
  });
  it("keeps guest expressions local-only and never sends them on reconnect", () => {
    const f = fixture("guest");
    f.session.submit("in spite of");
    expect(f.observers.map((o) => [o.text, o.remote])).toEqual([
      ["in spite of", false],
    ]);
    expect(f.explain).not.toHaveBeenCalled();
    expect(f.session.getSnapshot().mode).toBe("dictionary");
    f.setAccess("online");
    expect(f.explain).not.toHaveBeenCalled();
    expect(f.observers).toHaveLength(1);
    f.session.dispose();
  });

  it("starts brief assistance independently and retains it if detail fails", async () => {
    const f = fixture();
    f.session.submit("take it for granted");
    expect(f.observers[0].remote).toBe(true);
    expect(f.explain).toHaveBeenCalledWith(
      {
        text: "take it for granted",
        learning_language: "en",
        stage: "brief",
        explanation_locale: "zh-CN",
      },
      expect.any(AbortSignal),
      expect.any(Function),
    );
    f.replies[0].resolve({
      stage: "brief",
      explanation: "Assume it is always available.",
    });
    await flush();
    f.session.explainMore();
    f.session.explainMore();
    expect(f.explain).toHaveBeenCalledTimes(2);
    expect(f.session.getSnapshot()).toMatchObject({
      brief: "Assume it is always available.",
      pendingStage: "detail",
    });
    f.replies[1].reject(new Error("controlled failure"));
    await flush();
    expect(f.session.getSnapshot()).toMatchObject({
      brief: "Assume it is always available.",
      detail: "",
      pendingStage: null,
      mode: "explain",
    });
    f.session.dispose();
  });

  it("retires replaced work and never publishes its late answer", async () => {
    const f = fixture();
    f.session.submit("first expression");
    f.session.submit("second expression");
    expect(f.signals[0].aborted).toBe(true);
    expect(f.disposed).toHaveBeenCalledTimes(1);
    f.replies[1].resolve({ stage: "brief", explanation: "Current answer." });
    f.replies[0].resolve({ stage: "brief", explanation: "Obsolete answer." });
    await flush();
    f.observers[0].onChange({ data: null, pending: true });
    expect(f.session.getSnapshot()).toMatchObject({
      text: "second expression",
      brief: "Current answer.",
      pendingStage: null,
    });
    f.session.dispose();
    expect(f.signals[1].aborted).toBe(true);
    expect(f.session.getSnapshot().text).toBe("");
  });

  it("withdraws online results immediately but preserves device results on expiry", () => {
    const f = fixture();
    f.session.submit("hello");
    f.observers[0].onChange({
      pending: false,
      data: {
        word: "hello",
        found: false,
        sources: [
          {
            sourceId: "device:one",
            displayName: "Device",
            found: false,
            entries: [],
            status: "not-found",
          },
          {
            sourceId: "remote_dictionary",
            displayName: "Remote",
            found: false,
            entries: [],
            status: "not-found",
          },
        ],
      },
    });
    expect(f.observers[0].remote).toBe(true);
    f.expire();
    expect(
      f.session.getSnapshot().dictionary.data?.sources.map((s) => s.sourceId),
    ).toEqual(["device:one"]);
    expect(f.observers.at(-1)?.remote).toBe(false);
    expect(f.explain).not.toHaveBeenCalled();
    f.retire();
    expect(f.session.getSnapshot()).toMatchObject({
      text: "",
      brief: null,
      detail: null,
    });
    f.session.dispose();
  });
});
