import { afterEach, describe, expect, it, vi } from "vitest";
import { createPdfTextWindows, PDF_TEXT_WINDOW_LIMITS } from "./pdfTextWindows";
import { utf8ByteLength } from "../clientCache/identity";

const identity = {
  sourceId: "pdf:book:0",
  revision: `sha256:${"a".repeat(64)}`,
  pageCount: 100,
};
function response(min = 0, max = 2, text = "native text") {
  return {
    id: identity.sourceId,
    source_type: "pdf",
    metadata: {
      document_revision: identity.revision,
      page_count: identity.pageCount,
      text_layer: {
        pages: Array.from({ length: max - min + 1 }, (_, offset) => ({
          page_index: min + offset,
          spans: [{ id: `span-${min + offset}`, text, tokens: [] }],
        })),
      },
    },
  };
}
const owners: ReturnType<typeof createPdfTextWindows>[] = [];
function setup(
  request = vi.fn(
    async ({
      minPage,
      maxPage,
    }: {
      minPage: number;
      maxPage: number;
      signal: AbortSignal;
    }): Promise<unknown> => response(minPage, maxPage),
  ),
) {
  const onFailure = vi.fn();
  const owner = createPdfTextWindows({ ...identity, request, onFailure });
  owners.push(owner);
  return { owner, request, onFailure };
}
const settle = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};
afterEach(() => {
  owners.splice(0).forEach((owner) => owner.dispose());
  vi.useRealTimers();
});

describe("bounded native PDF text windows", () => {
  it("captures document identity before caller options can change", async () => {
    const options = {
      ...identity,
      request: vi.fn(async () => response()),
      onFailure: vi.fn(),
    };
    const owner = createPdfTextWindows(options);
    owners.push(owner);
    options.sourceId = "pdf:other:0";
    options.revision = `sha256:${"b".repeat(64)}`;
    options.pageCount = 1;
    owner.select(1);
    await settle();
    expect(options.request).toHaveBeenCalledOnce();
    expect(owner.getSnapshot().pages).toHaveLength(3);
    expect(owner.getSnapshot().error).toBeNull();
    expect(options.onFailure).not.toHaveBeenCalled();
  });

  it("reuses two live windows, cancels oldest work on a third, and cannot publish retired results", async () => {
    const pending: Array<{
      signal: AbortSignal;
      resolve: (value: unknown) => void;
    }> = [];
    const state = setup(
      vi.fn(
        ({ signal }) =>
          new Promise((resolve) => {
            pending.push({ signal, resolve });
          }),
      ),
    );
    state.owner.select(1);
    state.owner.select(10);
    state.owner.select(1);
    expect(pending).toHaveLength(2);
    state.owner.select(20);
    expect(pending).toHaveLength(3);
    expect(pending[0].signal.aborted).toBe(true);
    expect(pending[1].signal.aborted).toBe(false);
    pending[0].resolve(response());
    await settle();
    expect(state.owner.getSnapshot().pages).toEqual([]);
    state.owner.dispose();
    pending[1].resolve(response(9, 11));
    pending[2].resolve(response(19, 21));
    await settle();
    expect(pending.every((item) => item.signal.aborted)).toBe(true);
    expect(state.owner.getSnapshot().pages).toEqual([]);
    expect(state.onFailure).not.toHaveBeenCalled();
  });

  it.each(["source", "revision", "count", "range", "duplicates"])(
    "rejects a %s mismatch instead of marking an empty checked window",
    async (kind) => {
      const value = response();
      if (kind === "source") value.id = "pdf:other:0";
      if (kind === "revision")
        value.metadata.document_revision = `sha256:${"b".repeat(64)}`;
      if (kind === "count") value.metadata.page_count = 101;
      if (kind === "range") value.metadata.text_layer.pages[0].page_index = 10;
      if (kind === "duplicates")
        value.metadata.text_layer.pages[0].page_index = 1;
      const state = setup(vi.fn(async () => value));
      state.owner.select(1);
      await settle();
      expect(state.owner.getSnapshot().error).toBeTruthy();
      expect(state.owner.getSnapshot().pages).toEqual([]);
      state.owner.select(1);
      expect(state.request).toHaveBeenCalledTimes(1);
      state.request.mockResolvedValueOnce(response());
      state.owner.retry();
      await settle();
      expect(state.request).toHaveBeenCalledTimes(2);
      expect(state.owner.getSnapshot().error).toBeNull();
      expect(state.owner.getSnapshot().pages).toHaveLength(3);
    },
  );

  it("bounds retained text and empty-page checks while preserving current pages", async () => {
    const state = setup();
    for (let page = 1; page < 40; page += 3) {
      state.owner.select(page);
      await settle();
    }
    expect(state.owner.getSnapshot().pages.length).toBeLessThanOrEqual(
      PDF_TEXT_WINDOW_LIMITS.maxPages,
    );
    expect(state.owner.getSnapshot().pages.at(-1)?.page_index).toBe(38);
    const before = state.request.mock.calls.length;
    state.owner.select(1);
    await settle();
    expect(state.request).toHaveBeenCalledTimes(before + 1);
    const empty = setup(
      vi.fn(async () => ({
        ...response(),
        metadata: { ...response().metadata, text_layer: { pages: [] } },
      })),
    );
    empty.owner.select(1);
    await settle();
    empty.owner.select(1);
    expect(empty.request).toHaveBeenCalledTimes(1);
    for (let page = 4; page < 40; page += 3) {
      empty.owner.select(page);
      await settle();
    }
    const emptyBefore = empty.request.mock.calls.length;
    empty.owner.select(1);
    await settle();
    expect(empty.request).toHaveBeenCalledTimes(emptyBefore + 1);
  });

  it("enforces per-page and aggregate byte budgets without persisting partial windows", async () => {
    const state = setup(
      vi.fn(async ({ minPage, maxPage }) =>
        response(minPage, maxPage, "x".repeat(400_000)),
      ),
    );
    for (let page = 1; page < 25; page += 3) {
      state.owner.select(page);
      await settle();
    }
    expect(
      state.owner
        .getSnapshot()
        .pages.reduce(
          (total, page) => total + utf8ByteLength(JSON.stringify(page)),
          0,
        ),
    ).toBeLessThanOrEqual(PDF_TEXT_WINDOW_LIMITS.maxBytes);
    state.request.mockResolvedValueOnce(
      response(29, 31, "x".repeat(PDF_TEXT_WINDOW_LIMITS.maxPageBytes)),
    );
    state.owner.select(30);
    await settle();
    expect(state.owner.getSnapshot().error).toBeTruthy();
    expect(
      state.owner.getSnapshot().pages.some((page) => page.page_index >= 29),
    ).toBe(false);
  });

  it("times out the entire window, aborts its request and waits for explicit retry", async () => {
    vi.useFakeTimers();
    let signal!: AbortSignal;
    const state = setup(
      vi.fn((options) => {
        signal = options.signal;
        return new Promise(() => {});
      }),
    );
    state.owner.select(1);
    await vi.advanceTimersByTimeAsync(PDF_TEXT_WINDOW_LIMITS.timeoutMs);
    expect(signal.aborted).toBe(true);
    expect(state.owner.getSnapshot().error).toMatchObject({
      name: "RequestTimeoutError",
    });
    state.owner.select(1);
    expect(state.request).toHaveBeenCalledTimes(1);
    state.owner.retry();
    expect(state.request).toHaveBeenCalledTimes(2);
  });

  it("does not treat the provider's HTTP-200 page extraction failure as empty text", async () => {
    const value = {
      ...response(),
      metadata: {
        ...response().metadata,
        text_layer: {
          pages: [
            {
              page_index: 1,
              status: "unavailable",
              error_code: "pdf_text_extraction_failed",
            },
          ],
        },
      },
    };
    const state = setup(vi.fn(async () => value));
    state.owner.select(1);
    await settle();
    expect(state.owner.getSnapshot().error).toMatchObject({
      code: "unavailable",
    });
    expect(state.owner.getSnapshot().pages).toEqual([]);
    state.request.mockResolvedValueOnce(response());
    state.owner.retry();
    await settle();
    expect(state.owner.getSnapshot().pages).toHaveLength(3);
  });
});
