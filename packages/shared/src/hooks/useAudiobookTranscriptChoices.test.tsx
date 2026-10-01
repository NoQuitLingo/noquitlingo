// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from "vitest";
import { ApiError, audiobookApi, authService } from "@lumoralingo/api";
import { ClientReadCache } from "../clientCache/clientReadCache";
import { createMemoryCacheStorage } from "../clientCache/memoryStorage";
import {
  useAudiobookTranscriptChoices,
  type AudiobookTranscriptChoicesOptions,
} from "./useAudiobookTranscriptChoices";

const choice = {
  publication_id: "private-publication",
  transcript_revision: "revision",
  language: "und",
  segment_count: 0,
  created_at: "2026-09-10T12:00:00Z",
};
const page = {
  book_id: "book",
  track_id: "track",
  source_revision: "source",
  selected_publication_id: null,
  default_publication_id: choice.publication_id,
  items: [choice],
  next_cursor: null,
};
const selected = {
  book_id: "book",
  track_id: "track",
  source_revision: "source",
  selected: choice,
};
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
let cache: ClientReadCache;
let options: AudiobookTranscriptChoicesOptions;
let list: MockInstance<typeof audiobookApi.listTranscriptChoices>;
let select: MockInstance<typeof audiobookApi.selectTranscript>;
beforeEach(() => {
  cache = new ClientReadCache(createMemoryCacheStorage());
  cache.setScope("account-a");
  options = {
    cache,
    bookId: "book",
    trackId: "track",
    sourceRevision: "source",
    enabled: true,
    onSelected: vi.fn(async () => {}),
  };
  list = vi
    .spyOn(audiobookApi, "listTranscriptChoices")
    .mockResolvedValue(page);
  select = vi
    .spyOn(audiobookApi, "selectTranscript")
    .mockResolvedValue(selected);
});
afterEach(() => {
  cleanup();
  cache.dispose();
  vi.restoreAllMocks();
});
const mount = () =>
  renderHook(
    (props: AudiobookTranscriptChoicesOptions) =>
      useAudiobookTranscriptChoices(props),
    { initialProps: options },
  );

describe("private transcript choices", () => {
  it("reads only on open, keeps the imported default separate from the null CAS basis, and refreshes only after selection", async () => {
    const { result } = mount();
    expect(list).not.toHaveBeenCalled();
    act(() => result.current.actions.open());
    await waitFor(() => expect(result.current.data.page).toEqual(page));
    expect(list).toHaveBeenCalledWith("book", "track", {
      after: null,
      limit: 20,
      signal: expect.any(AbortSignal),
    });
    expect(select).not.toHaveBeenCalled();
    expect(options.onSelected).not.toHaveBeenCalled();
    await act(() => result.current.actions.choose(choice.publication_id));
    expect(select).toHaveBeenCalledExactlyOnceWith(
      "book",
      "track",
      {
        source_revision: "source",
        publication_id: choice.publication_id,
        expected_publication_id: null,
      },
      { signal: expect.any(AbortSignal) },
    );
    expect(options.onSelected).toHaveBeenCalledWith(
      selected,
      expect.objectContaining({ isCurrent: expect.any(Function) }),
    );
    expect(result.current.data.open).toBe(false);
    expect((await cache.usage()).entries).toBe(0);
  });
  it("has an empty result and bounded page navigation without retaining transcript history", async () => {
    const { result } = mount();
    list.mockResolvedValueOnce({ ...page, items: [], next_cursor: null });
    act(() => result.current.actions.open());
    await waitFor(() => expect(result.current.data.page?.items).toEqual([]));
    expect(result.current.data.canNext).toBe(false);
    list.mockImplementation(async (_book, _track, request) => ({
      ...page,
      items: [{ ...choice, publication_id: request?.after ?? "head" }],
      next_cursor: `${Number(request?.after ?? 0) + 1}`,
    }));
    act(() => result.current.actions.retry());
    await waitFor(() => expect(result.current.data.canNext).toBe(true));
    for (let index = 0; index < 24; index++) {
      await act(async () => result.current.actions.next());
      expect(result.current.data.page?.items).toHaveLength(1);
    }
    for (let index = 0; index < 20; index++)
      await act(async () => result.current.actions.back());
    expect(result.current.data.canBack).toBe(false);
    expect(result.current.data.page?.items[0].publication_id).toBe("4");
    expect(select).not.toHaveBeenCalled();
  });
  it.each([409, 404, 500])(
    "requires a fresh list and explicit reselection after %s, never a silent mutation retry",
    async (status) => {
      const { result } = mount();
      await act(async () => result.current.actions.open());
      select.mockRejectedValueOnce(
        new ApiError(status, "private /provider/path"),
      );
      await act(() => result.current.actions.choose(choice.publication_id));
      expect(result.current.data.error).toBe(
        status === 409
          ? "conflict"
          : status === 404
            ? "unavailable"
            : "selection",
      );
      expect(options.onSelected).not.toHaveBeenCalled();
      await act(() => result.current.actions.choose(choice.publication_id));
      expect(select).toHaveBeenCalledTimes(1);
      list.mockResolvedValueOnce({
        ...page,
        selected_publication_id: "new-basis",
      });
      await act(async () => result.current.actions.retry());
      expect(select).toHaveBeenCalledTimes(1);
      await act(() => result.current.actions.choose(choice.publication_id));
      expect(select.mock.calls[1][2].expected_publication_id).toBe("new-basis");
    },
  );
  it("retains a recoverable list error and keeps committed refresh failure distinct from a failed mutation", async () => {
    list.mockRejectedValueOnce(new Error("private backend path"));
    const { result } = mount();
    await act(async () => result.current.actions.open());
    expect(result.current.data.error).toBe("load");
    await act(async () => result.current.actions.retry());
    options.onSelected = vi.fn(async () => {
      throw new Error("private path");
    });
    const second = mount();
    await act(async () => second.result.current.actions.open());
    await act(() =>
      second.result.current.actions.choose(choice.publication_id),
    );
    expect(second.result.current.data.error).toBe("refresh");
    expect(select).toHaveBeenCalledTimes(1);
    await act(async () => second.result.current.actions.retry());
    expect(select).toHaveBeenCalledTimes(1);
  });
  it.each([
    "navigation",
    "source",
    "account",
    "runtime",
    "close",
    "unmount",
  ] as const)(
    "retires late GET and PUT callbacks on %s",
    async (retirement) => {
      let runtime = 1;
      vi.spyOn(authService, "captureRuntimeGuard").mockImplementation(() => {
        const captured = runtime;
        return () => runtime === captured;
      });
      const pendingList = deferred<typeof page>();
      list.mockReturnValueOnce(pendingList.promise);
      const { result, rerender, unmount } = mount();
      act(() => result.current.actions.open());
      const firstSignal = list.mock.calls[0][2]!.signal!;
      const retire = () => {
        if (retirement === "navigation")
          rerender({ ...options, trackId: "other" });
        else if (retirement === "source")
          rerender({ ...options, sourceRevision: "new-source" });
        else if (retirement === "account") {
          cache.setScope("account-b");
          cache.setScope("account-a");
        } else if (retirement === "runtime") runtime += 1;
        else if (retirement === "close") result.current.actions.close();
        else unmount();
      };
      act(retire);
      await act(async () => pendingList.resolve(page));
      expect(result.current.data.page).toBeNull();
      if (retirement !== "runtime") expect(firstSignal.aborted).toBe(true);
      expect(options.onSelected).not.toHaveBeenCalled();
      unmount();

      const pendingSelection = deferred<typeof selected>();
      select.mockReturnValueOnce(pendingSelection.promise);
      const next = mount();
      await act(async () => next.result.current.actions.open());
      let mutation!: Promise<void>;
      act(() => {
        mutation = next.result.current.actions.choose(choice.publication_id);
      });
      act(() => {
        cache.setScope("account-b");
        cache.setScope("account-a");
      });
      await act(async () => {
        pendingSelection.resolve(selected);
        await mutation;
      });
      expect(select.mock.calls[0][3]!.signal!.aborted).toBe(true);
      expect(options.onSelected).not.toHaveBeenCalled();
    },
  );
  it("does not admit device content or apply a changed source to the loaded recording", async () => {
    const { result, rerender } = mount();
    rerender({ ...options, enabled: false });
    act(() => result.current.actions.open());
    expect(list).not.toHaveBeenCalled();
    rerender(options);
    list.mockResolvedValueOnce({ ...page, source_revision: "different" });
    await act(async () => result.current.actions.open());
    expect(result.current.data.error).toBe("conflict");
    await act(() => result.current.actions.choose(choice.publication_id));
    expect(select).not.toHaveBeenCalled();
  });
});
