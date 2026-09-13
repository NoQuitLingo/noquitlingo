import { describe, expect, it, vi } from "vitest";
import { createPdfPageProgressHost } from "./pdfPageProgressBridge";
import { pageProgressKey, type PageBookmark } from "./pageProgress";
import { createPageProgressStore } from "./pageProgressStore";

const session = {
  version: 1 as const,
  id: "pdf-session",
  scope: "alice",
  sourceId: "pdf:book:0",
  baseUrl: "https://example.test",
  displayUntil: Date.now() + 60_000,
};
const row: PageBookmark = {
  schema: 1,
  scope: "alice",
  sourceType: "pdf",
  sourceId: session.sourceId,
  revision: `sha256:${"a".repeat(64)}`,
  pageCount: 100,
  pageIndex: 30,
  completed: false,
  pending: true,
  baseVersion: "1".repeat(64),
  writeId: "device:1",
};
const packet = (requestId: number, fields: Record<string, unknown>) => ({
  type: "PDF_PROGRESS_REQUEST",
  requestId,
  expiresAt: Date.now() + 1_500,
  ...fields,
});
function setup() {
  const rows = new Map<string, string>();
  const store = createPageProgressStore({
    getItem: (key) => rows.get(key) ?? null,
    setItem: (key, raw) => {
      rows.set(key, raw);
    },
    keys: () => [...rows.keys()],
  });
  const postMessage = vi.fn();
  const host = createPdfPageProgressHost({
    session,
    store,
    isCurrent: () => true,
    postMessage,
  });
  return { rows, store, postMessage, host };
}
describe("native PDF business bookmark bridge", () => {
  it("stores and restores the same native bookmark with exact CAS", async () => {
    const { host, postMessage, rows } = setup();
    const key = pageProgressKey(row),
      next = JSON.stringify(row);
    host.handle(
      packet(1, { operation: "compareAndSet", key, expected: null, next }),
    );
    await vi.waitFor(() =>
      expect(postMessage).toHaveBeenCalledWith({
        type: "PDF_PROGRESS_RESULT",
        requestId: 1,
        ok: true,
        result: true,
      }),
    );
    host.handle(packet(2, { operation: "read", key }));
    await vi.waitFor(() =>
      expect(postMessage).toHaveBeenCalledWith({
        type: "PDF_PROGRESS_RESULT",
        requestId: 2,
        ok: true,
        result: next,
      }),
    );
    host.handle(
      packet(3, { operation: "compareAndSet", key, expected: null, next }),
    );
    await vi.waitFor(() =>
      expect(postMessage).toHaveBeenCalledWith({
        type: "PDF_PROGRESS_RESULT",
        requestId: 3,
        ok: true,
        result: false,
      }),
    );
    expect(rows.get(key)).toBe(next);
  });
  it.each([
    { scope: "bob" },
    { sourceId: "pdf:other:0" },
    { sourceType: "comic" as const, sourceId: "comic:book:0" },
  ])("rejects foreign records %j", async (patch) => {
    const { host, rows, postMessage } = setup();
    const foreign = { ...row, ...patch };
    host.handle(
      packet(1, {
        operation: "compareAndSet",
        key: pageProgressKey(foreign),
        expected: null,
        next: JSON.stringify(foreign),
      }),
    );
    await vi.waitFor(() =>
      expect(postMessage).toHaveBeenCalledWith({
        type: "PDF_PROGRESS_RESULT",
        requestId: 1,
        ok: false,
      }),
    );
    expect(rows.size).toBe(0);
  });
  it("cannot erase bookmarks or operate after retirement", async () => {
    const { host, rows, postMessage } = setup();
    rows.set(pageProgressKey(row), JSON.stringify(row));
    host.handle(packet(1, { operation: "clear", key: pageProgressKey(row) }));
    await vi.waitFor(() =>
      expect(postMessage).toHaveBeenCalledWith({
        type: "PDF_PROGRESS_RESULT",
        requestId: 1,
        ok: false,
      }),
    );
    host.dispose();
    host.handle(
      packet(2, {
        operation: "compareAndSet",
        key: pageProgressKey(row),
        expected: JSON.stringify(row),
        next: JSON.stringify({ ...row, pageIndex: 1 }),
      }),
    );
    await Promise.resolve();
    expect(rows.get(pageProgressKey(row))).toBe(JSON.stringify(row));
    expect(postMessage).toHaveBeenCalledTimes(1);
  });
});
