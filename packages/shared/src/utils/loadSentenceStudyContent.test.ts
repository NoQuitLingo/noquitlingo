import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ClientReadCache,
  createMemoryCacheStorage,
  readingCoreResource,
} from "../clientCache";
import {
  loadSentenceStudyContent,
  readSentenceStudyProgress,
} from "./loadSentenceStudyContent";

const id = "epub:book@u3:1",
  revision = "a".repeat(64);
const core = {
  requested_source_id: id,
  id,
  source_type: "epub",
  core_revision: revision,
  title: "Saved study",
  full_text: "One. Two.",
  sentence_count: 2,
  blocks: [
    { type: "paragraph", text: "One. Two.", sentences: ["One.", "Two."] },
  ],
  sentences: [
    { index: 0, text: "One." },
    { index: 1, text: "Two." },
  ],
  metadata: { artifact_key: revision },
};
const state = {
  requested_source_id: id,
  id,
  source_type: "epub",
  core_revision: revision,
  study_highlights: [],
  unclear_sentences: [],
  metadata: { resume_anchor: { kind: "sentence", index: 1 } },
  reader_bootstrap: {
    schema_version: 1,
    navigation: { previous: null, next: null },
    lookup: { count: 0, capped: false },
    revisions: { core: revision, study: "content:1" },
  },
};
const progress = {
  source_id: id,
  learning_language: "en" as const,
  studied_count: 1,
  clear_count: 1,
  unclear_count: 0,
  current_index: 1,
};
const deferred = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};
let cache: ClientReadCache;
let request: ReturnType<
  typeof vi.fn<(path: string, init: RequestInit) => Promise<Response>>
>;
const options = () => ({
  cache,
  request,
  sourceId: id,
  locale: "en-US",
  signal: new AbortController().signal,
});
beforeEach(() => {
  cache = new ClientReadCache(createMemoryCacheStorage());
  cache.setScope("a");
  request = vi.fn(async (path: string) =>
    Response.json(
      path.includes("/core?")
        ? core
        : path.includes("/state?")
          ? state
          : progress,
    ),
  );
});
afterEach(() => {
  cache.dispose();
  vi.useRealTimers();
});
describe("Sentence Study content/state separation", () => {
  it.each([401, 403, 503])(
    "normalizes thrown transport HTTP %s at the shared counter boundary",
    async (status) => {
      await expect(
        readSentenceStudyProgress(
          async () => {
            throw { status };
          },
          id,
          new AbortController().signal,
        ),
      ).rejects.toMatchObject({
        code:
          status === 401
            ? "unauthorized"
            : status === 403
              ? "forbidden"
              : "unavailable",
      });
    },
  );
  it("publishes durable sentences before held learning state, with no private state in the core", async () => {
    await cache.read(
      readingCoreResource(request, {
        sourceId: id,
        locale: "en-US",
        includeSentences: true,
      }),
    );
    const held = deferred<Response>();
    request.mockImplementation(async (path: string, init?: RequestInit) => {
      if (path.includes("/state?")) return Response.json(state);
      expect(init?.cache).toBe("no-store");
      return held.promise;
    });
    const onCore = vi.fn(),
      ready = vi.fn();
    const loading = loadSentenceStudyContent({ ...options(), onCore }).then(
      (value) => {
        ready(value);
        return value;
      },
    );
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(3));
    expect(onCore.mock.calls[0][0].data.sentences).toHaveLength(2);
    expect(onCore.mock.calls[0][0].data.metadata.resume_anchor).toBeUndefined();
    expect(ready).not.toHaveBeenCalled();
    held.resolve(Response.json(progress));
    const result = await loading;
    expect(result.article.metadata.resume_anchor).toEqual({
      kind: "sentence",
      index: 1,
    });
    expect(result.progress.studied_count).toBe(1);
  });
  it.each([503, 401, 403, 404])(
    "does not replace failed learning counters with zero (HTTP %s)",
    async (status) => {
      request.mockImplementation(async (path: string) =>
        path.endsWith("/progress?learning_language=en")
          ? new Response(null, { status })
          : Response.json(path.includes("/core?") ? core : state),
      );
      const changes: string[] = [];
      cache.subscribe((change) => {
        changes.push(change.kind);
      });
      await expect(loadSentenceStudyContent(options())).rejects.toMatchObject({
        code:
          status === 503
            ? "unavailable"
            : status === 401
              ? "unauthorized"
              : status === 403
                ? "forbidden"
                : "not-found",
      });
      expect(changes.includes("denied")).toBe(status !== 503);
    },
  );
  it("queries canonical learning state and rejects a mismatched source", async () => {
    const canonical = "epub:book@u4:1";
    request.mockImplementation(async (path: string) =>
      Response.json(
        path.includes("/core?")
          ? { ...core, id: canonical }
          : path.includes("/state?")
            ? { ...state, id: canonical }
            : progress,
      ),
    );
    await expect(loadSentenceStudyContent(options())).rejects.toMatchObject({
      code: "invalid-response",
    });
    expect(request.mock.lastCall![0]).toBe(
      `/api/sentence-study/${encodeURIComponent(canonical)}/progress?learning_language=en`,
    );
  });
  it("cancels a held learning read across A to B to A", async () => {
    const held = deferred<Response>();
    request.mockImplementation(async (path: string) =>
      path.endsWith("/progress?learning_language=en")
        ? held.promise
        : Response.json(path.includes("/core?") ? core : state),
    );
    const loading = loadSentenceStudyContent(options());
    const failure = expect(loading).rejects.toMatchObject({ code: "obsolete" });
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(3));
    cache.setScope("b");
    cache.setScope("a");
    await failure;
    held.resolve(Response.json(progress));
  });
  it("has a deadline for live learning state", async () => {
    vi.useFakeTimers();
    request.mockImplementation(async (path: string) =>
      path.endsWith("/progress?learning_language=en")
        ? new Promise(() => {})
        : Response.json(path.includes("/core?") ? core : state),
    );
    const loading = loadSentenceStudyContent(options());
    const failure = expect(loading).rejects.toMatchObject({
      code: "unavailable",
    });
    await vi.advanceTimersByTimeAsync(15_010);
    await failure;
  });
});
