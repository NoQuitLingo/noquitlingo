import { expect, it } from "vitest";
import { createClientCacheDiagnostics } from "./diagnostics";
import { createClientCacheRuntime } from "./clientCacheRuntime";
import { createMemoryCacheStorage } from "./memoryStorage";
import type { MediaStorage } from "./media/types";

it("uses bounded counters and detached snapshots with no resource or account data", () => {
  const metrics = createClientCacheDiagnostics();
  metrics.record("ocr-result", "hit");
  metrics.record("ocr-result", "miss", -1);
  metrics.readDuration?.("ocr-result", 10);
  metrics.readDuration?.("ocr-result", 30);
  metrics.readDuration?.("ocr-result", Infinity);
  const first = metrics.snapshot();
  expect(first["ocr-result"]).toMatchObject({
    events: { hit: 1, miss: 0 },
    averageReadMs: 20,
    maxReadMs: 30,
    readCount: 2,
  });
  first["ocr-result"].events.hit = 100;
  expect(metrics.snapshot()["ocr-result"].events.hit).toBe(1);
});
it("wires counters into actual runtime reads instead of publishing unused diagnostics", async () => {
  // JSON-only test: no media method should be called on these reads.
  const runtime = createClientCacheRuntime(
    createMemoryCacheStorage(),
    {} as MediaStorage,
  );
  runtime.cache.setScope("private-account");
  const resource = {
    domain: "ocr-result" as const,
    id: "private-source",
    representation: "v1",
    validate: (value: unknown): value is string => typeof value === "string",
    fetch: async () => ({
      status: "modified" as const,
      data: "private-content",
    }),
  };
  await runtime.cache.read(resource);
  await runtime.cache.read(resource);
  const snapshot = runtime.diagnostics.snapshot();
  expect(snapshot["ocr-result"].events).toMatchObject({
    miss: 1,
    hit: 1,
    revalidate: 1,
  });
  expect(JSON.stringify(snapshot)).not.toMatch(/private-/);
  runtime.dispose();
});

it("rejects unknown dimensions and non-finite values while capping numeric totals", () => {
  const metrics = createClientCacheDiagnostics();
  const record = metrics.record as (
    domain: string,
    event: string,
    count?: number,
  ) => void;
  record("private-account", "hit");
  record("__proto__", "hit");
  record("navigation", "private-token");
  record("navigation", "__proto__");
  for (const count of [NaN, Infinity, -1, 0.5])
    record("navigation", "miss", count);
  record("navigation", "hit", Number.MAX_SAFE_INTEGER);
  record("navigation", "hit", 1);
  metrics.readDuration?.("navigation", Number.MAX_VALUE);
  metrics.readDuration?.("navigation", -1);
  metrics.readDuration?.("navigation", NaN);
  const snapshot = metrics.snapshot();
  expect(snapshot.navigation).toMatchObject({
    events: { hit: Number.MAX_SAFE_INTEGER, miss: 0 },
    readCount: 1,
    averageReadMs: 86_400_000,
    maxReadMs: 86_400_000,
  });
  expect(
    Object.values(snapshot)
      .flatMap((row) => [
        ...Object.values(row.events),
        row.readCount,
        row.averageReadMs,
        row.maxReadMs,
      ])
      .every(Number.isFinite),
  ).toBe(true);
  expect(JSON.stringify(snapshot)).not.toMatch(/private-|__proto__/);
});
