import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  runtime: { owner: "selected-business-store", context: vi.fn() },
  local: {
    list: vi.fn(),
    create: vi.fn(),
    remove: vi.fn(),
    subscribe: vi.fn(),
  },
  native: {
    list: vi.fn(),
    create: vi.fn(),
    remove: vi.fn(),
    subscribe: vi.fn(),
    dispose: vi.fn(),
  },
  createLocalPdfAnnotationsPort: vi.fn(),
  getLocalDataRuntime: vi.fn(),
  newPdfAnnotationClientId: vi.fn(() => "8b6fd4ae-f312-4eba-a116-c06f4813f450"),
  getNativePdfSession: vi.fn(),
  isNativePdfSessionActive: vi.fn(),
  createNativePdfAnnotationsPort: vi.fn(),
  apiGet: vi.fn(),
  apiPost: vi.fn(),
  apiDelete: vi.fn(),
}));
vi.mock("@lumoralingo/shared/pdf-annotations", () => ({
  createLocalPdfAnnotationsPort: mocks.createLocalPdfAnnotationsPort,
  getLocalDataRuntime: mocks.getLocalDataRuntime,
  newPdfAnnotationClientId: mocks.newPdfAnnotationClientId,
}));
vi.mock("../lib/nativePdfSession", () => ({
  getNativePdfSession: mocks.getNativePdfSession,
  isNativePdfSessionActive: mocks.isNativePdfSessionActive,
}));
vi.mock("../lib/nativePdfAnnotations", () => ({
  createNativePdfAnnotationsPort: mocks.createNativePdfAnnotationsPort,
}));
vi.mock("./auth", () => ({
  apiGet: mocks.apiGet,
  apiPost: mocks.apiPost,
  apiDelete: mocks.apiDelete,
}));

import {
  createContentAnnotation,
  deleteContentAnnotation,
  getContentAnnotations,
  subscribeContentAnnotations,
  newPdfAnnotationClientId,
} from "./contentAnnotations";

const revision = `sha256:${"a".repeat(64)}`,
  sourceId = "pdf:book-one:0";
const clientId = "8b6fd4ae-f312-4eba-a116-c06f4813f450";
const payload = {
  source_type: "pdf" as const,
  source_id: sourceId,
  annotation_type: "highlight" as const,
  document_revision: revision,
  page_index: 2,
  text: "selected phrase",
  rects: [{ left: 0.1, top: 0.2, width: 0.3, height: 0.04 }],
  color: "blue" as const,
};
const annotation = {
  ...payload,
  id: `client:${clientId}`,
  status: "pending" as const,
};

beforeEach(() => {
  vi.resetAllMocks();
  mocks.newPdfAnnotationClientId.mockReturnValue(clientId);
  mocks.getLocalDataRuntime.mockReturnValue(mocks.runtime);
  mocks.runtime.context.mockResolvedValue(undefined);
  mocks.createLocalPdfAnnotationsPort.mockReturnValue(mocks.local);
  mocks.getNativePdfSession.mockReturnValue(null);
  mocks.isNativePdfSessionActive.mockReturnValue(true);
  mocks.createNativePdfAnnotationsPort.mockReturnValue(mocks.native);
  for (const owner of [mocks.local, mocks.native]) {
    owner.list.mockResolvedValue({ items: [], complete: false, next: null });
    owner.create.mockResolvedValue(annotation);
    owner.remove.mockResolvedValue(undefined);
    owner.subscribe.mockReturnValue(vi.fn());
  }
  vi.stubGlobal("fetch", vi.fn());
});
afterEach(() => vi.unstubAllGlobals());

describe("contentAnnotations document ports", () => {
  it("uses the ordinary app's selected local-data port for reads and subscriptions", async () => {
    const listener = vi.fn(),
      unsubscribe = vi.fn();
    mocks.local.list.mockResolvedValue({
      items: [annotation],
      complete: true,
      next: null,
    });
    mocks.local.subscribe.mockReturnValue(unsubscribe);
    await expect(
      getContentAnnotations("pdf", sourceId, revision, { localOnly: true }),
    ).resolves.toEqual({ items: [annotation], complete: true });
    expect(mocks.createLocalPdfAnnotationsPort).toHaveBeenCalledExactlyOnceWith(
      mocks.runtime,
    );
    expect(mocks.local.list).toHaveBeenCalledExactlyOnceWith(
      sourceId,
      revision,
      { localOnly: true, after: undefined, refresh: undefined },
    );
    const stop = subscribeContentAnnotations(sourceId, revision, listener);
    await vi.waitFor(() =>
      expect(mocks.local.subscribe).toHaveBeenCalledExactlyOnceWith(
        sourceId,
        revision,
        listener,
      ),
    );
    stop();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    expect(mocks.createNativePdfAnnotationsPort).not.toHaveBeenCalled();
    expect(mocks.apiGet).not.toHaveBeenCalled();
  });

  it("drains bounded pages with the same AbortSignal and refreshes only the first page", async () => {
    const controller = new AbortController(),
      next = { order: "server:16", id: "server:16" };
    mocks.local.list
      .mockResolvedValueOnce({ items: [annotation], complete: false, next })
      .mockResolvedValueOnce({
        items: [{ ...annotation, id: 42 }],
        complete: true,
        next: null,
      });
    await expect(
      getContentAnnotations("pdf", sourceId, revision, {
        signal: controller.signal,
        refresh: true,
      }),
    ).resolves.toEqual({
      items: [annotation, { ...annotation, id: 42 }],
      complete: true,
    });
    expect(mocks.local.list.mock.calls).toEqual([
      [
        sourceId,
        revision,
        { signal: controller.signal, refresh: true, after: undefined },
      ],
      [
        sourceId,
        revision,
        { signal: controller.signal, refresh: false, after: next },
      ],
    ]);
    expect(mocks.createLocalPdfAnnotationsPort).toHaveBeenCalledTimes(1);
  });

  it("rejects a repeated cursor instead of looping or publishing a partial success", async () => {
    const next = { order: "server:16", id: "server:16" };
    mocks.local.list.mockResolvedValue({
      items: [annotation],
      complete: false,
      next,
    });
    await expect(
      getContentAnnotations("pdf", sourceId, revision),
    ).rejects.toThrow("Invalid PDF annotation cursor");
    expect(mocks.local.list).toHaveBeenCalledTimes(2);
  });

  it("does not report a successful complete list after a later port page fails", async () => {
    mocks.local.list
      .mockResolvedValueOnce({
        items: [annotation],
        complete: false,
        next: { order: "server:16", id: "server:16" },
      })
      .mockRejectedValueOnce(new Error("page unavailable"));
    await expect(
      getContentAnnotations("pdf", sourceId, revision),
    ).rejects.toThrow("page unavailable");
    expect(mocks.local.list).toHaveBeenCalledTimes(2);
  });

  it.each(["before-read", "between-pages"] as const)(
    "honors cancellation %s without fetching another page",
    async (when) => {
      const controller = new AbortController();
      if (when === "before-read") controller.abort();
      else
        mocks.local.list.mockImplementationOnce(async () => {
          controller.abort();
          return {
            items: [annotation],
            complete: false,
            next: { order: "server:16", id: "server:16" },
          };
        });
      await expect(
        getContentAnnotations("pdf", sourceId, revision, {
          signal: controller.signal,
        }),
      ).rejects.toThrow("PDF annotation read cancelled");
      expect(mocks.local.list).toHaveBeenCalledTimes(
        when === "before-read" ? 0 : 1,
      );
    },
  );

  it("retries a create with the specified UUID and removes its client ID in the exact document", async () => {
    mocks.local.create
      .mockRejectedValueOnce(new Error("commit unavailable"))
      .mockResolvedValueOnce(annotation);
    await expect(createContentAnnotation(payload, clientId)).rejects.toThrow(
      "commit unavailable",
    );
    await expect(createContentAnnotation(payload, clientId)).resolves.toEqual(
      annotation,
    );
    expect(mocks.local.create.mock.calls).toEqual([
      [clientId, payload],
      [clientId, payload],
    ]);
    expect(mocks.newPdfAnnotationClientId).not.toHaveBeenCalled();
    await expect(
      deleteContentAnnotation(annotation.id, revision, sourceId),
    ).resolves.toEqual({ status: "ok" });
    expect(mocks.local.remove).toHaveBeenCalledExactlyOnceWith(
      sourceId,
      revision,
      annotation.id,
    );
    expect(mocks.apiPost).not.toHaveBeenCalled();
    expect(mocks.apiDelete).not.toHaveBeenCalled();
  });

  it("generates a UUID only when the caller has not supplied its retry identity", async () => {
    await createContentAnnotation(payload);
    expect(mocks.newPdfAnnotationClientId).toHaveBeenCalledTimes(1);
    expect(mocks.local.create).toHaveBeenCalledExactlyOnceWith(
      clientId,
      payload,
    );
    expect(newPdfAnnotationClientId()).toBe(clientId);
  });

  it("keeps numeric historical IDs and propagates a failed delete commit", async () => {
    mocks.local.remove.mockRejectedValueOnce(new Error("delete-disk-full"));
    await expect(
      deleteContentAnnotation(42, revision, sourceId),
    ).rejects.toThrow("delete-disk-full");
    expect(mocks.local.remove).toHaveBeenCalledExactlyOnceWith(
      sourceId,
      revision,
      42,
    );
  });

  it("uses the native owner for reads, writes and subscriptions without the Web business runtime", async () => {
    const session = { sessionId: "native-session", sourceId },
      listener = vi.fn();
    mocks.getNativePdfSession.mockReturnValue(session);
    mocks.native.list.mockResolvedValue({
      items: [annotation],
      complete: true,
      next: null,
    });
    await getContentAnnotations("pdf", sourceId, revision);
    await createContentAnnotation(payload, clientId);
    await deleteContentAnnotation(annotation.id, revision, sourceId);
    const stop = subscribeContentAnnotations(sourceId, revision, listener);
    await vi.waitFor(() =>
      expect(mocks.native.subscribe).toHaveBeenCalledExactlyOnceWith(
        sourceId,
        revision,
        listener,
      ),
    );
    stop();
    expect(
      mocks.createNativePdfAnnotationsPort,
    ).toHaveBeenCalledExactlyOnceWith(session);
    expect(mocks.native.list).toHaveBeenCalledWith(sourceId, revision, {
      after: undefined,
      refresh: undefined,
    });
    expect(mocks.native.create).toHaveBeenCalledExactlyOnceWith(
      clientId,
      payload,
    );
    expect(mocks.native.remove).toHaveBeenCalledExactlyOnceWith(
      sourceId,
      revision,
      annotation.id,
    );
    expect(mocks.native.subscribe).toHaveBeenCalledExactlyOnceWith(
      sourceId,
      revision,
      listener,
    );
    expect(mocks.getLocalDataRuntime).not.toHaveBeenCalled();
    expect(mocks.createLocalPdfAnnotationsPort).not.toHaveBeenCalled();
    expect(mocks.apiGet).not.toHaveBeenCalled();
    expect(mocks.apiPost).not.toHaveBeenCalled();
    expect(mocks.apiDelete).not.toHaveBeenCalled();
  });

  it("refuses a retired native session without falling through to a Web owner", async () => {
    mocks.getNativePdfSession.mockReturnValue({ sessionId: "retired" });
    mocks.isNativePdfSessionActive.mockReturnValue(false);
    await expect(
      getContentAnnotations("pdf", sourceId, revision),
    ).rejects.toThrow("PDF annotation session retired");
    expect(mocks.getLocalDataRuntime).not.toHaveBeenCalled();
    expect(mocks.createLocalPdfAnnotationsPort).not.toHaveBeenCalled();
  });

  it("fails when durable ownership is missing without an HTTP fallback", async () => {
    mocks.getLocalDataRuntime.mockReturnValue(undefined);
    mocks.createLocalPdfAnnotationsPort.mockImplementation(() => {
      throw new Error("storage-unavailable");
    });
    await expect(
      getContentAnnotations("pdf", sourceId, revision),
    ).rejects.toThrow("storage-unavailable");
    await expect(createContentAnnotation(payload, clientId)).rejects.toThrow(
      "storage-unavailable",
    );
    await expect(
      deleteContentAnnotation(42, revision, sourceId),
    ).rejects.toThrow("storage-unavailable");
    expect(mocks.createLocalPdfAnnotationsPort).toHaveBeenCalledWith(undefined);
    expect(mocks.apiGet).not.toHaveBeenCalled();
    expect(mocks.apiPost).not.toHaveBeenCalled();
    expect(mocks.apiDelete).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("requires an exact revision before resolving any owner", async () => {
    await expect(getContentAnnotations("pdf", sourceId)).rejects.toThrow(
      "PDF annotation revision required",
    );
    expect(mocks.getLocalDataRuntime).not.toHaveBeenCalled();
    expect(mocks.createLocalPdfAnnotationsPort).not.toHaveBeenCalled();
    expect(mocks.createNativePdfAnnotationsPort).not.toHaveBeenCalled();
  });
});
