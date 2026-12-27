// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { message } from "@noquitlingo/i18n";
const mocks = vi.hoisted(() => ({
  admission: { scope: "a", epoch: 1 },
  epoch: 1,
  scopeListeners: new Set<() => void>(),
  listener: (() => {}) as () => void,
  get: vi.fn(),
  create: vi.fn(),
  remove: vi.fn(),
}));
vi.mock("../../lib/webClientCache", () => {
  const cache = {
    getAdmission: () => mocks.admission,
    subscribe: (listener: (change: { kind: string }) => void) => {
      const notify = () => listener({ kind: "scope" });
      mocks.scopeListeners.add(notify);
      return () => mocks.scopeListeners.delete(notify);
    },
  };
  return { getWebClientCache: () => cache };
});
vi.mock("@noquitlingo/api", () => ({
  authService: {
    captureLocalAdmissionGuard: () => {
      const epoch = mocks.epoch;
      return () => mocks.epoch === epoch;
    },
  },
  runWithRequestDeadline: (
    work: (signal: AbortSignal) => Promise<unknown>,
    _ms: number,
    signal: AbortSignal,
  ) => work(signal),
}));
vi.mock("../../api/contentAnnotations", () => ({
  getContentAnnotations: mocks.get,
  createContentAnnotation: mocks.create,
  deleteContentAnnotation: mocks.remove,
  subscribeContentAnnotations: (
    _source: string,
    _revision: string,
    listener: () => void,
  ) => {
    mocks.listener = listener;
    return vi.fn();
  },
}));
import { usePdfAnnotationState } from "./usePdfAnnotationState";
const revision = `sha256:${"a".repeat(64)}`,
  sourceId = "pdf:book:0",
  clientId = "8b6fd4ae-f312-4eba-a116-c06f4813f450";
const input = {
  source_type: "pdf" as const,
  source_id: sourceId,
  annotation_type: "highlight" as const,
  document_revision: revision,
  page_index: 0,
  text: "highlight",
  color: "blue" as const,
  rects: [{ left: 0.1, top: 0.1, width: 0.2, height: 0.1 }],
};
const created = {
  ...input,
  id: `client:${clientId}`,
  status: "pending",
  client_id: clientId,
};
const deferred = <T,>() => {
  let resolve!: (value: T) => void, reject!: (error: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
};
beforeEach(() => {
  vi.clearAllMocks();
  mocks.scopeListeners.clear();
  mocks.admission = { scope: "a", epoch: ++mocks.epoch };
  mocks.get.mockReset().mockResolvedValue({ items: [], complete: false });
  mocks.create.mockReset().mockResolvedValue(created);
  mocks.remove.mockReset().mockResolvedValue({ status: "ok" });
});
describe("PDF annotation observation owner", () => {
  it("re-reads accepted local state so a late create reply cannot resurrect a newer delete", async () => {
    const reply = deferred<typeof created>();
    let items: unknown[] = [];
    mocks.get.mockImplementation(async () => ({ items, complete: false }));
    mocks.create.mockImplementation(() => {
      items = [created];
      return reply.promise;
    });
    mocks.remove.mockImplementation(async () => {
      items = [];
      return { status: "ok" };
    });
    const { result } = renderHook(() =>
      usePdfAnnotationState(sourceId, revision),
    );
    await waitFor(() => expect(mocks.get).toHaveBeenCalled());
    let writing!: Promise<unknown>;
    act(() => {
      writing = result.current.actions.create(input, clientId);
      mocks.listener();
    });
    await waitFor(() => expect(result.current.data.items).toEqual([created]));
    await act(async () => {
      await result.current.actions.remove(created.id);
    });
    expect(result.current.data.items).toEqual([]);
    await act(async () => {
      reply.resolve(created);
      await writing;
    });
    expect(result.current.data.items).toEqual([]);
    expect(
      mocks.get.mock.calls.some((call) => call[3].localOnly === true),
    ).toBe(true);
  });
  it("discards held reads and failed writes from an old A -> B -> A activation", async () => {
    const oldRead = deferred<{ items: unknown[] }>(),
      oldWrite = deferred<typeof created>();
    mocks.get
      .mockImplementationOnce(() => oldRead.promise)
      .mockResolvedValue({ items: [], complete: false });
    mocks.create.mockImplementationOnce(() => oldWrite.promise);
    const { result } = renderHook(() =>
      usePdfAnnotationState(sourceId, revision),
    );
    await waitFor(() => expect(mocks.get).toHaveBeenCalled());
    let writing!: Promise<unknown>;
    act(() => {
      writing = result.current.actions.create(input, clientId);
    });
    act(() => {
      mocks.admission = { scope: "b", epoch: ++mocks.epoch };
      mocks.scopeListeners.forEach((listener) => listener());
      mocks.admission = { scope: "a", epoch: ++mocks.epoch };
      mocks.scopeListeners.forEach((listener) => listener());
    });
    await waitFor(() => expect(mocks.get.mock.calls.length).toBeGreaterThan(1));
    await act(async () => {
      oldRead.resolve({ items: [created] });
      oldWrite.reject(new Error("private old failure"));
      await writing;
    });
    expect(result.current.data.items).toEqual([]);
    expect(result.current.data.error).toBeUndefined();
  });
  it("exposes empty restricted admission and clears only a successfully refreshed admission", async () => {
    mocks.get.mockResolvedValueOnce({
      items: [],
      complete: false,
      issue: "restricted",
    });
    const { result } = renderHook(() =>
      usePdfAnnotationState(sourceId, revision),
    );
    await waitFor(() => expect(result.current.data.issue).toBe("restricted"));
    await act(async () => {
      await result.current.actions.refresh();
    });
    expect(result.current.data.issue).toBeUndefined();
    expect(mocks.get).toHaveBeenLastCalledWith("pdf", sourceId, revision, {
      signal: expect.any(AbortSignal),
      localOnly: false,
      refresh: true,
    });
  });
  it("maps a capacity failure to fixed copy and keeps an independently saved projection", async () => {
    mocks.get.mockResolvedValueOnce({ items: [created], complete: false });
    const { result } = renderHook(() =>
      usePdfAnnotationState(sourceId, revision),
    );
    await waitFor(() => expect(result.current.data.items).toEqual([created]));
    mocks.get.mockRejectedValueOnce(
      Object.assign(new Error("private provider path"), { code: "capacity" }),
    );
    await act(async () => {
      await result.current.actions.refresh();
    });
    expect(result.current.data.items).toEqual([created]);
    expect(result.current.data.error).toEqual(
      message("content:pdf.highlightCapacity"),
    );
  });
});
