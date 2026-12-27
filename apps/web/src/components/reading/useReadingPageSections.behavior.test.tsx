import { StrictMode } from "react";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { authService } from "@noquitlingo/api";
import {
  ClientReadCache,
  CLIENT_CACHE_LIMITS,
  createCacheScope,
  createMemoryCacheStorage,
  readingCoreResource,
} from "@noquitlingo/shared/client-cache";
import type { EpubTocItem } from "@noquitlingo/shared";
import { useReadingPageSections } from "./useReadingPageSections";
import type { PageReadingLoadedSection } from "./PageReadingRenderer";

const fixture = vi.hoisted(() => ({
  cache: null as unknown as ClientReadCache,
  request: vi.fn(),
}));
vi.mock("../../lib/webClientCache", () => ({
  getWebClientCache: () => fixture.cache,
}));
vi.mock("../../api/auth", () => ({ authFetch: fixture.request }));
vi.mock("../../utils/actionFailureReporting", () => ({
  reportWebActionFailure: vi.fn(),
}));

const revision = "a".repeat(64);
const id = (index: number) => `epub:book@u3:${index}`;
const root: PageReadingLoadedSection = {
  sourceId: id(1),
  title: "One",
  documentRevision: revision,
  blocks: [{ type: "image", image_path: "Images/1.png" }],
};
const toc: EpubTocItem[] = [0, 1, 2, 3].map((index) => ({
  id: String(index),
  title: String(index),
  source_id: id(index),
}));
const core = (index: number, version = revision) => ({
  requested_source_id: id(index),
  id: id(index),
  source_type: "epub",
  core_revision: version,
  title: String(index),
  full_text: "",
  sentence_count: 0,
  blocks: [{ type: "image", image_path: `Images/${index}.png` }],
  metadata: {
    artifact_key: version,
    filename: "Book.epub",
    progress_unit: "page",
    content_profile: "image_pages",
  },
});
const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { resolve, promise };
};
let storage: ReturnType<typeof createMemoryCacheStorage>;
let scope: string;
let generation: number;
let clockOffset: number;
const expiry = vi.fn();
const bind = () => {
  fixture.cache = new ClientReadCache(storage, {
    now: () => Date.now() + clockOffset,
  });
  fixture.cache.setScope(scope);
};
const seed = (index: number) =>
  fixture.cache.read(
    readingCoreResource(
      async () =>
        Response.json(core(index), { headers: { ETag: `"${index}"` } }),
      {
        sourceId: id(index),
        locale: "en-US",
        includeSentences: false,
      },
    ),
  );
const mount = (strict = false) =>
  renderHook(
    ({
      section = root,
      enabled = true,
    }: {
      section?: PageReadingLoadedSection;
      enabled?: boolean;
    }) =>
      useReadingPageSections({
        root: section,
        toc,
        enabled,
        onExpiryChange: expiry,
      }),
    { initialProps: {}, wrapper: strict ? StrictMode : undefined },
  );

beforeEach(() => {
  storage = createMemoryCacheStorage();
  scope = createCacheScope("https://reader.test", "a");
  generation = 0;
  clockOffset = 0;
  expiry.mockReset();
  fixture.request.mockReset().mockImplementation(async (path: string) => {
    const url = new URL(path, "https://reader.test");
    expect(url.pathname).toBe("/api/content/reading/core");
    expect(url.searchParams.get("include_sentences")).toBe("false");
    return Response.json(
      core(Number(url.searchParams.get("source_id")!.split(":").at(-1))),
    );
  });
  vi.spyOn(authService, "getSessionScope").mockImplementation(() => scope);
  vi.spyOn(authService, "captureRuntimeGuard").mockImplementation(() => {
    const captured = generation;
    return () => captured === generation;
  });
  bind();
});
afterEach(() => {
  cleanup();
  fixture.cache.dispose();
  vi.restoreAllMocks();
});

describe("Web continuous Reading core cache", () => {
  it("keeps sparse original-image hints on adjacent sections without acquiring image bytes", async () => {
    fixture.request.mockImplementation(async (path: string) => {
      const index = Number(
        new URL(path, "https://reader.test").searchParams
          .get("source_id")!
          .split(":")
          .at(-1),
      );
      const value = core(index);
      return Response.json({
        ...value,
        metadata: {
          ...value.metadata,
          image_delivery_urls: {
            [`Images/${index}.png`]: `/api/content/delivery/image/42/images/${"b".repeat(64)}?revision=${revision}`,
            "Images/unreferenced.png": `/api/content/delivery/image/42/images/${"c".repeat(64)}?revision=${revision}`,
          },
        },
      });
    });
    const view = mount();
    await waitFor(() =>
      expect(view.result.current.cached[id(2)]).toBeDefined(),
    );
    expect(view.result.current.cached[id(2)].imageDeliveryUrls).toEqual({
      "Images/2.png": `/api/content/delivery/image/42/images/${"b".repeat(64)}?revision=${revision}`,
    });
    expect(
      fixture.request.mock.calls.every(([path]) =>
        path.startsWith("/api/content/reading/core?"),
      ),
    ).toBe(true);
    await act(async () => {
      await view.result.current.loadAdjacent("next");
    });
    expect(view.result.current.sections[1].imageDeliveryUrls).toEqual(
      view.result.current.cached[id(2)].imageDeliveryUrls,
    );
  });

  it("stages a persisted section before held validation and coalesces a click with prefetch", async () => {
    clockOffset = -CLIENT_CACHE_LIMITS.domains["reading-core"].freshMs - 60_000;
    await seed(0);
    await seed(2);
    fixture.cache.dispose();
    clockOffset = 0;
    bind();
    const held = deferred<Response>();
    fixture.request.mockImplementation(() => held.promise);
    const view = mount(true);
    await waitFor(() =>
      expect(view.result.current.cached[id(2)]).toBeDefined(),
    );
    const section = view.result.current.cached[id(2)];
    await act(async () =>
      expect(await view.result.current.loadAdjacent("next")).toBe("ready"),
    );
    expect(view.result.current.sections.map((item) => item.sourceId)).toEqual([
      id(1),
      id(2),
    ]);
    expect(section.documentRevision).toBe(revision);
    expect(section).not.toHaveProperty("metadata.resume_anchor");
    expect(
      fixture.request.mock.calls.filter(
        ([path]) =>
          new URL(path, "https://reader.test").searchParams.get("source_id") ===
          id(2),
      ),
    ).toHaveLength(1);
    const before = view.result.current.sections;
    await act(async () => {
      held.resolve(new Response(null, { status: 304 }));
    });
    expect(view.result.current.sections).toBe(before);
    expect(view.result.current.cached[id(2)]).toBe(section);
  });

  it("waits for a cold section without requesting private state and shares simultaneous navigation", async () => {
    const held = deferred<Response>();
    fixture.request.mockImplementation((path: string) =>
      path.includes(encodeURIComponent(id(2)))
        ? held.promise
        : Response.json(core(0)),
    );
    const view = mount();
    await waitFor(() => expect(fixture.request).toHaveBeenCalledTimes(2));
    let first!: Promise<unknown>, second!: Promise<unknown>;
    act(() => {
      first = view.result.current.loadAdjacent("next");
      second = view.result.current.loadAdjacent("next");
    });
    expect(view.result.current.sections).toEqual([root]);
    await act(async () => {
      held.resolve(Response.json(core(2)));
      await Promise.all([first, second]);
    });
    expect(view.result.current.sections.map((item) => item.sourceId)).toEqual([
      id(1),
      id(2),
    ]);
    expect(
      fixture.request.mock.calls.filter(([path]) =>
        path.includes(encodeURIComponent(id(2))),
      ),
    ).toHaveLength(1);
  });

  it("never appends a section from a different artifact", async () => {
    fixture.request.mockImplementation(() =>
      Response.json(core(2, "b".repeat(64))),
    );
    const view = mount();
    await act(async () =>
      expect(await view.result.current.loadAdjacent("next")).toBe(
        "unavailable",
      ),
    );
    expect(view.result.current.sections).toEqual([root]);
    expect(view.result.current.cached[id(2)]).toBeUndefined();
  });

  it("retires a warm section when background access is denied", async () => {
    clockOffset = -CLIENT_CACHE_LIMITS.domains["reading-core"].freshMs - 60_000;
    await seed(2);
    clockOffset = 0;
    const held = deferred<Response>();
    fixture.request.mockImplementation(() => held.promise);
    const view = mount();
    await waitFor(() =>
      expect(view.result.current.cached[id(2)]).toBeDefined(),
    );
    await act(async () => {
      await view.result.current.loadAdjacent("next");
    });
    await act(async () => {
      held.resolve(new Response(null, { status: 403 }));
    });
    await waitFor(() =>
      expect(view.result.current.cached[id(2)]).toBeUndefined(),
    );
    expect(
      expiry.mock.calls.some(
        ([value]) => typeof value === "number" && value <= Date.now(),
      ),
    ).toBe(true);
    expect(await view.result.current.loadAdjacent("next")).toBe("obsolete");
  });

  it("fences A to B to A even when the old transport ignores cancellation", async () => {
    const held = deferred<Response>();
    fixture.request.mockImplementation(() => held.promise);
    const view = mount();
    await waitFor(() => expect(fixture.request).toHaveBeenCalledTimes(2));
    const navigation = view.result.current.loadAdjacent("next");
    await act(async () => {
      generation++;
      scope = createCacheScope("https://reader.test", "b");
      fixture.cache.setScope(scope);
      generation++;
      scope = createCacheScope("https://reader.test", "a");
      fixture.cache.setScope(scope);
      held.resolve(Response.json(core(2)));
      expect(await navigation).toBe("obsolete");
    });
    expect(view.result.current.sections).toEqual([root]);
    expect(view.result.current.cached).toEqual({});
  });

  it("does not publish the previous root's late chapter into a new document", async () => {
    const held = deferred<Response>();
    fixture.request.mockImplementation(() => held.promise);
    const view = mount();
    await waitFor(() => expect(fixture.request).toHaveBeenCalledTimes(2));
    const navigation = view.result.current.loadAdjacent("next");
    const replacement = {
      ...root,
      sourceId: "epub:other@u3:1",
      documentRevision: "b".repeat(64),
    };
    view.rerender({ section: replacement });
    await act(async () => {
      held.resolve(Response.json(core(2)));
      expect(await navigation).toBe("obsolete");
    });
    expect(view.result.current.sections).toEqual([replacement]);
  });

  it("reports the earliest staged lease and does not reuse an expired early result", async () => {
    clockOffset =
      -CLIENT_CACHE_LIMITS.domains["reading-core"].displayMs + 60_000;
    await seed(2);
    clockOffset = 0;
    const held = deferred<Response>();
    fixture.request.mockImplementation(() => held.promise);
    const view = mount();
    await waitFor(() =>
      expect(view.result.current.cached[id(2)]).toBeDefined(),
    );
    expect(expiry.mock.lastCall![0]).toBeLessThanOrEqual(Date.now() + 60_000);
    const realNow = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(realNow + 61_000);
    await act(async () =>
      expect(await view.result.current.loadAdjacent("next")).toBe(
        "unavailable",
      ),
    );
    expect(view.result.current.sections).toEqual([root]);
  });

  it("cancels on unmount and does not prefetch for prose or an unversioned root", async () => {
    const held = deferred<Response>();
    fixture.request.mockImplementation(() => held.promise);
    const view = mount();
    await waitFor(() => expect(fixture.request).toHaveBeenCalledTimes(2));
    const signals = fixture.request.mock.calls.map(
      ([, init]) => init.signal as AbortSignal,
    );
    view.unmount();
    expect(signals.every((signal) => signal.aborted)).toBe(true);
    const calls = expiry.mock.calls.length;
    await act(async () => {
      held.resolve(Response.json(core(2)));
    });
    expect(expiry).toHaveBeenCalledTimes(calls);
    const disabled = mount();
    disabled.rerender({ enabled: false });
    fixture.request.mockClear();
    await act(async () => {});
    expect(fixture.request).not.toHaveBeenCalled();
    disabled.rerender({ section: { ...root, documentRevision: undefined } });
    await act(async () => {});
    expect(fixture.request).not.toHaveBeenCalled();
  });
});
