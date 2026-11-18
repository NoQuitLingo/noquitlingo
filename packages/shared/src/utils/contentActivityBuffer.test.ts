import { describe, expect, it, vi } from "vitest";
import type { ContentActivityRequest } from "@lumoralingo/api";
import { ContentActivityBuffer } from "./contentActivityBuffer";

const basis = {
  source_type: "epub",
  source_id: "book:unit",
  mode: "reading" as const,
  update_resume: false,
};

describe("measured Reading activity acceptance", () => {
  it("drains every whole second in bounded commands across local midnight", async () => {
    const buffer = new ContentActivityBuffer();
    const end = Date.parse("2026-10-05T00:07:00Z");
    buffer.record(end - 840_500, end, "UTC");
    const saved: ContentActivityRequest[] = [];
    await buffer.flush(
      basis,
      async (request) => {
        saved.push(request);
      },
      () => true,
    );
    expect(
      saved.map((request) => [
        request.local_date,
        request.active_seconds_delta,
      ]),
    ).toEqual([
      ["2026-10-04", 300],
      ["2026-10-04", 120],
      ["2026-10-05", 300],
      ["2026-10-05", 120],
    ]);
    expect(new Set(saved.map((request) => request.event_id)).size).toBe(4);
    expect(buffer.pendingMilliseconds).toBe(500);
  });

  it("retries a lost acceptance with the same identity and frozen source", async () => {
    const buffer = new ContentActivityBuffer();
    const end = Date.parse("2026-10-04T12:00:00Z");
    buffer.record(end - 10_000, end, "UTC");
    let first: ContentActivityRequest | undefined;
    const committed = new Map<string, ContentActivityRequest>();
    await expect(
      buffer.flush(
        basis,
        async (request) => {
          first = request;
          committed.set(request.event_id!, request);
          throw new Error("response lost after persistence");
        },
        () => true,
      ),
    ).rejects.toThrow();
    await buffer.flush(
      { ...basis, source_id: "different-unit" },
      async (request) => {
        expect(request).toEqual(first);
        committed.set(request.event_id!, request);
      },
      () => true,
    );
    expect(committed.size).toBe(1);
    expect(buffer.pendingMilliseconds).toBe(0);
  });

  it("serializes overlapping lifecycle flushes and stops at scope retirement", async () => {
    const buffer = new ContentActivityBuffer();
    buffer.record(1_700_000_000_000, 1_700_000_700_000, "UTC");
    let release!: () => void;
    let current = true;
    const send = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    const first = buffer.flush(basis, send, () => current);
    const second = buffer.flush(basis, send, () => current);
    expect(first).toBe(second);
    expect(send).toHaveBeenCalledTimes(1);
    current = false;
    release();
    await first;
    expect(send).toHaveBeenCalledTimes(1);
    expect(buffer.pendingMilliseconds).toBe(400_000);
  });

  it("attributes a DST transition to the frozen calendar zone", async () => {
    const buffer = new ContentActivityBuffer();
    const start = Date.parse("2026-11-01T05:59:30Z");
    buffer.record(start, start + 60_000, "America/New_York");
    const send = vi.fn(async () => undefined);
    await buffer.flush(basis, send, () => true);
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        local_date: "2026-11-01",
        active_seconds_delta: 60,
      }),
    );
  });
});
