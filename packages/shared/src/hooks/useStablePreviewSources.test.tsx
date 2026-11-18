import * as React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CacheAdmission } from "../clientCache/admission";
import { useStablePreviewSources } from "./useStablePreviewSources";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
type Source = { id: string; title: string; coverImage?: string };
let renderer: ReactTestRenderer | undefined;
let selected: Record<"reading", Source[]>;
let sources: Record<"reading", Source[]>;
let counts: Record<"reading", number>;
let seed: number;
let admission: CacheAdmission;
const a: Source = { id: "a", title: "First book" };
const b: Source = { id: "b", title: "Second book" };
const c: Source = { id: "c", title: "Another book", coverImage: "c.jpg" };
function View() {
  selected = useStablePreviewSources({
    sources,
    counts,
    limit: 2,
    seed,
    admission,
  });
  return null;
}
async function render() {
  await act(async () => {
    if (renderer) renderer.update(<View />);
    else renderer = create(<View />);
  });
}
beforeEach(() => {
  const log = console.error;
  vi.spyOn(console, "error").mockImplementation((...args) => {
    if (!String(args[0]).includes("react-test-renderer is deprecated"))
      log(...args);
  });
  sources = { reading: [a, b] };
  counts = { reading: 262 };
  seed = 1;
  admission = { scope: "account-a", epoch: 1 };
});
afterEach(async () => {
  await act(async () => renderer?.unmount());
  renderer = undefined;
  vi.restoreAllMocks();
});

describe("Home visit preview selection", () => {
  it("retains sampled-out books and slot order, but adopts matching metadata and late artwork", async () => {
    await render();
    const originalIds = selected.reading.map((item) => item.id);
    const updatedB = { ...b, title: "Translated book", coverImage: "b.jpg" };
    sources = { reading: [c, updatedB] };
    counts = { reading: 262 };
    await render();
    expect(selected.reading.map((item) => item.id)).toEqual(originalIds);
    expect(selected.reading.find((item) => item.id === "b")).toBe(updatedB);
    expect(sources.reading).toEqual([c, updatedB]);

    // A sparse saved sample can acquire more slots without replacing its first.
    counts = { reading: 263 };
    sources = { reading: [a] };
    await render();
    sources = { reading: [b, c] };
    await render();
    expect(selected.reading[0]).toBe(a);
    expect(selected.reading).toHaveLength(2);
  });

  it("selects from the latest sample when the visit explicitly rotates", async () => {
    await render();
    sources = { reading: [c] };
    await render();
    expect(selected.reading.map((item) => item.id).sort()).toEqual(["a", "b"]);
    seed += 1;
    await render();
    expect(selected.reading).toEqual([c]);
  });

  it("honors changed inventory and authoritative empty results", async () => {
    await render();
    sources = { reading: [c] };
    counts = { reading: 1 };
    await render();
    expect(selected.reading).toEqual([c]);
    sources = { reading: [] };
    counts = { reading: 0 };
    await render();
    expect(selected.reading).toEqual([]);
  });

  it("retires retained books on withdrawal and a new admission epoch, even for the same account", async () => {
    await render();
    admission = { scope: null, epoch: 2 };
    await render();
    expect(selected.reading).toEqual([]);
    sources = { reading: [c] };
    admission = { scope: "account-a", epoch: 3 };
    await render();
    expect(selected.reading).toEqual([c]);
    sources = { reading: [a] };
    admission = { scope: "account-a", epoch: 4 };
    await render();
    expect(selected.reading).toEqual([a]);
  });
});
